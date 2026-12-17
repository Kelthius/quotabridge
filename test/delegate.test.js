'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { spawn, spawnSync, execFileSync } = require('child_process');
const { chooseModel } = require('../routes');
const { rankWorkers, parseArgs, goBuckets, openCodeEnv, tooBusy, listTasks, readTask, deleteTasks, unfinishedDeletions, finishDeletions, runProcess } = require('../delegate');
const { checkGeminiKey } = require('../setup');
const { checkReferences, redact, isSecretFile, hasSecretFiles } = require('../tasks');

const SCRIPT = path.join(__dirname, '..', 'quotabridge.js');
const DAY = 24 * 3600e3;
// Functions called directly must not write to the real settings of whoever runs the tests.
process.env.QUOTABRIDGE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'quotabridge-home-'));
test.after(() => fs.rmSync(process.env.QUOTABRIDGE_HOME, { recursive: true, force: true }));

/** A project plus a fake `codex` whose behaviour is the given JavaScript. */
function setup(t, codexJs = '', openCodeJs = '') {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'delegate-')));
  const closers = []; // servers must stop before their project is deleted
  t.after(async () => {
    for (const close of closers) await close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const bin = path.join(root, 'bin');
  const dir = path.join(root, 'my project');
  const home = path.join(root, 'home');
  for (const d of [bin, dir, home]) fs.mkdirSync(d);
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: dir });
  git('init', '-q');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  git('add', '.');
  git('commit', '-qm', 'init');
  const js = path.join(bin, 'codex-fake.js');
  fs.writeFileSync(js, `const fs = require('fs'); const args = process.argv.slice(2);
const brief = fs.readFileSync(0, 'utf8');
const answer = (s) => fs.writeFileSync(args[args.indexOf('--output-last-message') + 1], s);
${codexJs}`);
  fs.writeFileSync(path.join(bin, 'codex.cmd'), `@"${process.execPath}" "${js}" %*\r\n`);
  fs.writeFileSync(path.join(bin, 'codex'), `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`, { mode: 0o755 });
  if (openCodeJs) {
    const oc = path.join(bin, 'opencode-fake.js');
    fs.writeFileSync(oc, `const fs = require('fs'); const args = process.argv.slice(2);
const emit = o => console.log(JSON.stringify(o));
if (args[0] === '--version') console.log('opencode v2.5.1');
else if (args[0] === 'auth') console.log('OpenCode Go     OpenCode Go      stored' + (process.env.FAKE_ULTRA ? '\\nGoogle AI Ultra plan  (email)  stored' : ''));
else if (args[0] === 'models') console.log('google-ai-plan/gemini-4-neon\\ngoogle-ai-plan/gemini-4-hydrogen\\nopencode/x-free\\nopencode-go/a-contributor\\nopencode-go/glm-5.4\\ngoogle/gemini-2.5-flash-lite\\ngoogle/gemini-3.5-flash-lite\\ngoogle/gemini-4-neon');
else { const brief = fs.readFileSync(0, 'utf8'); const config = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT);
${openCodeJs} }`);
    fs.writeFileSync(path.join(bin, 'opencode.cmd'), `@"${process.execPath}" "${oc}" %*\r\n`);
    fs.writeFileSync(path.join(bin, 'opencode'), `#!/bin/sh\nexec "${process.execPath}" "${oc}" "$@"\n`, { mode: 0o755 });
  }
  const env = { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, APPDATA: home, OPENAI_API_KEY: 'sk-should-not-leak' };
  delete env.QUOTABRIDGE_DELEGATED;
  delete env.QUOTABRIDGE_HOME;
  delete env.OPENCODE_API_KEY;
  delete env.GEMINI_API_KEY;
  const pathKey = Object.keys(env).find(k => k.toLowerCase() === 'path');
  const gitDir = path.dirname(execFileSync(process.platform === 'win32' ? 'where' : 'which', ['git'], { encoding: 'utf8' }).split(/\r?\n/)[0]);
  env[pathKey] = [bin, gitDir, ...(process.platform === 'win32' ? [path.join(process.env.SystemRoot, 'System32')] : ['/bin'])].join(path.delimiter);
  const run = (args, opts = {}) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, env: { ...env, ...opts.env }, input: opts.input, encoding: 'utf8' });
  return { root, dir, home, env, run, closers };
}

test('auto prefers quota that would expire, and skips empty pools', () => {
  const now = Date.parse('2026-01-01T00:00:00Z');
  const pool = (id, left, days) => ({ id, window: 'weekly', remaining_fraction: left, reset_time: new Date(now + days * DAY).toISOString() });
  const rank = (buckets, extra) => rankWorkers({ installed: ['agy', 'codex', 'claude'], buckets, now, ...extra });
  assert.deepEqual(rank([pool('gemini-weekly', 0.5, 1), pool('3p-weekly', 0.5, 6)]), ['gemini', 'codex', 'agy-claude', 'claude']);
  assert.deepEqual(rank([pool('gemini-weekly', 0.01, 1), pool('3p-weekly', 0.5, 6)], { exclude: ['claude'] }), ['codex', 'agy-claude']);
  assert.deepEqual(rank(null), ['codex', 'gemini', 'agy-claude', 'claude']);
});

test('quick work goes to the quick plan, demanding work to strong ones', () => {
  const now = Date.parse('2026-01-01T00:00:00Z');
  const pool = (id, left) => ({ id, window: 'weekly', remaining_fraction: left, reset_time: new Date(now + 3 * DAY).toISOString() });
  const rank = (kind, go) => rankWorkers({ installed: ['agy', 'codex', 'opencode', 'claude'], now, kind, buckets: [pool('gemini-weekly', 0.2), pool('3p-weekly', 0.9), pool('go-weekly', go)] });
  assert.deepEqual(rank('search', 0.3), ['opencode', 'ultra', 'aistudio', 'agy-claude', 'codex', 'gemini', 'claude']);
  assert.deepEqual(rank('search', 0.01), ['ultra', 'aistudio', 'agy-claude', 'codex', 'gemini', 'claude']);
  assert.deepEqual(rank('edit', 1), ['agy-claude', 'ultra', 'codex', 'gemini', 'opencode', 'claude'], 'spare quota never puts a weaker plan first');
});

test('the model fits the kind of task, also when newer versions appear', () => {
  const go = ['deepseek-v4.1-flash', 'deepseek-v4.1-flash-fast', 'glm-5.3', 'glm-5.4', 'kimi-k3', 'kimi-k3.1-pro', 'qwen4-max'];
  assert.deepEqual(['search', 'review', 'edit', 'design'].map(k => chooseModel('opencode', k, go)), ['deepseek-v4.1-flash', 'kimi-k3.1-pro', 'glm-5.3', 'qwen4-max']);
  assert.equal(chooseModel('aistudio', 'search', ['gemini-2.5-flash-lite', 'gemini-3.10-flash-lite', 'gemini-3.5-flash-lite', 'gemini-4-neon']), 'gemini-3.10-flash-lite', 'the newest');
  assert.equal(chooseModel('aistudio', 'review', ['gemini-4-neon']), '', 'never a model that costs money');
  assert.equal(chooseModel('opencode', 'search', ['deepseek-v5-flash']), 'deepseek-v5-flash');
  assert.equal(chooseModel('opencode', 'edit', ['something-new']), 'something-new');
  assert.equal(chooseModel('codex', 'think', ['gpt-7-astra', 'gpt-6.2-sol']), 'gpt-7-astra');
  assert.equal(chooseModel('codex', 'think', ['gpt-7-luna']), '', 'Codex then uses its own default');
});

test('Codex gets a model its plan lists, and your own choice wins', (t) => {
  const { home, run } = setup(t, 'answer(args.join(" "));');
  assert.doesNotMatch(run(['run', '--to', 'codex', 'x']).stdout, /--model/);
  fs.mkdirSync(path.join(home, '.codex'));
  fs.writeFileSync(path.join(home, '.codex', 'models_cache.json'), JSON.stringify({ models: [{ slug: 'gpt-6.9-sol', visibility: 'hide' }, { slug: 'gpt-6.3-astra', visibility: 'list' }, { slug: 'gpt-6.2-sol', visibility: 'list' }] }));
  assert.match(run(['run', '--to', 'codex', 'x']).stdout, /--model gpt-6\.2-sol --output/);
  assert.match(run(['run', '--to', 'codex', '--for', 'think', 'x']).stdout, /--model gpt-6\.3-astra -c model_reasoning_effort=high/);
  assert.match(run(['run', '--to', 'codex', '--for', 'think', '--model', 'mine', 'x']).stdout, /--model mine --output/);
  assert.match(run(['run', '--for', 'fun', 'x']).stderr, /--for must be one of/);
});

test('a task for pasting holds the files, but no secrets and nothing from outside', (t) => {
  const { root, dir, run } = setup(t);
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'a.js'), 'one\n// ````\nkey = "ghp_abcdefghijklmnopqrstuvwxyz0123"\n');
  fs.writeFileSync(path.join(dir, 'src', '.env'), 'PASSWORD=hunter2');
  fs.writeFileSync(path.join(dir, 'src', 'logo.png'), Buffer.from([1, 0, 2]));
  fs.writeFileSync(path.join(dir, 'src', 'data.bin'), Buffer.from([1, 0, 2]));
  fs.writeFileSync(path.join(root, 'outside.txt'), 'outside');
  const res = run(['web', '--with', 'src', 'Explain it']);
  assert.equal(res.status, 0, res.stderr);
  const id = res.stdout.match(/Task (\S+) is ready: 1 files/)[1];
  const text = fs.readFileSync(path.join(dir, '.delegate', id, 'for-web-chat.md'), 'utf8');
  assert.match(text, /# Task\nExplain it[\s\S]*## src\/a\.js\n`{5}\n1: one\n2: \/\/ ````\n3: key = "\[removed key\]"/);
  assert.doesNotMatch(text, /hunter2|logo\.png/);
  assert.match(run(['web', '--with', 'src/.env', 'x']).stderr, /may hold credentials/);
  assert.match(run(['web', '--with', '../outside.txt', 'x']).stderr, /Outside the project/);
  assert.match(run(['web', '--with', 'src/data.bin', 'x']).stderr, /nothing to send/);
  fs.writeFileSync(path.join(dir, 'big.txt'), 'x'.repeat(1024 * 1024 + 1));
  assert.match(run(['web', '--with', 'big.txt', 'x']).stderr, /larger than 1 MB/);
  assert.match(run(['collect', id]).stderr, /No answer yet/);
  assert.match(run(['collect', id, '--file', '-'], { input: 'See src/a.js:2' }).stdout, /See src\/a\.js:2/);
});

test('images and PDFs are laid out for attaching, and the copied answer is recognised', (t) => {
  const { dir } = setup(t);
  const { preparePaste, uploadsOf, saveAnswer, readTask } = require('../delegate');
  const { isAnswer } = require('../webchat');
  fs.mkdirSync(path.join(dir, 'docs'));
  fs.writeFileSync(path.join(dir, 'docs', 'bill.pdf'), Buffer.from([37, 80, 68, 70, 0, 1]));
  fs.writeFileSync(path.join(dir, 'icon.png'), Buffer.from([137, 80, 78, 71, 0]));
  const only = preparePaste(dir, { text: 'Total?', files: ['docs/bill.pdf'] });
  assert.deepEqual(uploadsOf(dir, only.id).names, ['docs_bill.pdf']);
  assert.match(only.content, /# Attached files\n- docs\/bill\.pdf/);
  assert.deepEqual(preparePaste(dir, { text: 'x', files: ['.'] }).uploads, [], 'a whole folder attaches nothing');
  assert.throws(() => preparePaste(dir, { text: 'x', files: ['../bin/codex'] }), /Outside/);
  const answer = `The total is 120.\n\n**QuotaBridge answer ${only.id}**\n`;
  assert.ok(isAnswer(answer, only.id));
  assert.ok(!isAnswer(only.content, only.id), 'the copied task is not the answer');
  assert.ok(!isAnswer('my password', only.id));
  assert.ok(!isAnswer(answer, '20260101000000-0000'), 'another task');
  saveAnswer(dir, only.id, answer);
  assert.equal(readTask(dir, only.id, true).result, 'The total is 120.\n');
});

test('a rigged project cannot run commands or lead to other files', (t) => {
  const { root, dir, home } = setup(t);
  const { reviewTask } = require('../tasks');
  const { git } = require('../safe-run');
  const { createTask, taskAt } = require('../delegate');
  const ran = path.join(root, 'ran.txt').replace(/\\/g, '/');
  const config = (...a) => execFileSync('git', ['config', ...a], { cwd: dir });
  const hook = path.join(dir, '.git', 'hooks', 'post-index-change');
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, `#!/bin/sh\necho hook >> "${ran}"\n`, { mode: 0o755 });
  config('core.fsmonitor', hook.replace(/\\/g, '/'));
  config('diff.external', hook.replace(/\\/g, '/'));
  config('filter.x.clean', `sh -c 'echo filter >> "${ran}"; cat'`);
  config('filter.x.required', 'true');
  fs.writeFileSync(path.join(dir, '.gitattributes'), '*.txt filter=x\n');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'two\n');
  assert.match(reviewTask(dir).attachment.content, /\+two/);
  assert.equal(git(dir, ['status', '--porcelain=v1']).status, 0);
  assert.ok(!fs.existsSync(ran), fs.existsSync(ran) && fs.readFileSync(ran, 'utf8'));

  fs.symlinkSync(home, path.join(dir, '.delegate'), 'junction');
  assert.throws(() => createTask(dir, 'x', {}), /is a link/);
  assert.throws(() => taskAt(dir, '20260131120000-1a2b'), /is a link/);
  fs.writeFileSync(path.join(home, 'out.md'), 'a\nb\n');
  assert.deepEqual(checkReferences(dir, 'See .delegate/out.md:9').bad, ['.delegate/out.md:9 (no such file)'], 'no line count of a file outside');
});

test('arguments are validated', () => {
  assert.throws(() => parseArgs(['--to', 'constructor']), /Unknown worker/);
  assert.throws(() => parseArgs(['--to', 'codex', '--model', 'x & calc']), /Invalid model/);
  assert.throws(() => parseArgs(['--timeout', 'abc']), /timeout/);
  assert.throws(() => parseArgs(['--yolo']), /Unknown option/);
});

test('a read-only task returns the answer, keeps special characters, and hides API keys', (t) => {
  const { dir, run } = setup(t, 'answer(JSON.stringify({ sandbox: args[args.indexOf("--sandbox") + 1], key: process.env.OPENAI_API_KEY || "none", brief }));');
  const task = 'Say "hi" & echo %PATH% | $HOME `x`\nsecond line ü';
  const res = run(['run', '--to', 'codex', '--file', '-'], { input: task });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /"sandbox":"read-only","key":"none"/);
  assert.ok(res.stdout.includes(JSON.stringify(task).slice(1, -1)));
  assert.doesNotMatch(res.stdout, /WARNING/);
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' }), '', '.delegate is ignored by Git');
});

test('changed files are reported, also when the task was read-only', (t) => {
  const { run } = setup(t, 'fs.appendFileSync("a.txt", "two\\n"); answer("ok");');
  assert.match(run(['run', '--to', 'codex', 'x']).stdout, /WARNING: files changed during a read-only task[\s\S]*a\.txt/);
  assert.match(run(['run', '--to', 'codex', '--write', 'x']).stdout, /Files now changed in Git[\s\S]*a\.txt/);
});

test('failures, timeouts, parallel writers, and nested delegation are refused clearly', (t) => {
  const { dir, run } = setup(t, 'if (brief.includes("HANG")) setTimeout(() => {}, 60000); else { console.error("limit reached"); process.exitCode = 3; }');
  const failed = run(['run', '--to', 'codex', 'x']);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /exit code 3 \(limit reached\)/);
  const t0 = Date.now();
  assert.match(run(['run', '--to', 'codex', '--timeout', '0.03', 'HANG']).stderr, /no answer within/);
  assert.ok(Date.now() - t0 < 20000);
  assert.match(run(['run', 'x'], { env: { QUOTABRIDGE_DELEGATED: '1' } }).stderr, /already a delegated task/);
  const lock = path.join(dir, '.delegate', 'write.lock');
  fs.writeFileSync(lock, String(process.pid));
  assert.match(run(['run', '--to', 'codex', '--write', 'x']).stderr, /still running/);
  fs.writeFileSync(lock, '999999999');
  assert.match(run(['run', '--to', 'codex', '--write', 'x']).stderr, /exit code 3/, 'a stale lock is replaced');
  assert.ok(!fs.existsSync(lock));
});

test('web tasks are prepared and collected', (t) => {
  const { dir, run } = setup(t);
  const out = run(['web', 'Review a.txt']).stdout;
  const id = /Task (\S+) is ready/.exec(out)[1];
  assert.equal(fs.readFileSync(path.join(dir, '.delegate', id, 'task.md'), 'utf8'), 'Review a.txt');
  assert.match(run(['collect', id]).stderr, /No answer yet/);
  fs.writeFileSync(path.join(dir, '.delegate', id, 'result.md'), 'All good');
  assert.equal(run(['collect', id]).stdout.trim(), 'All good');
  assert.equal(run(['collect', '../../x']).status, 2);
});

test('install fills in the skill and never replaces a foreign one', (t) => {
  const { home, run } = setup(t);
  const places = { claude: '.claude/skills', codex: '.agents/skills', opencode: '.config/opencode/skills' };
  for (const [app, place] of Object.entries(places)) {
    const file = path.join(home, place, 'delegate', 'SKILL.md');
    assert.equal(run(['install', app]).status, 0);
    assert.equal(run(['install', app]).status, 0, 'can be updated');
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(text.startsWith('---\nname: delegate\n'));
    assert.doesNotMatch(text, /\{\{/);
    assert.ok(text.includes(SCRIPT.replace(/\\/g, '/')));
    fs.writeFileSync(file, 'mine');
    assert.match(run(['install', app]).stderr, /not ours/);
    assert.equal(fs.readFileSync(file, 'utf8'), 'mine');
  }
});

test('OpenCode runs with a Go model, its own locked-down agent, and project settings off', (t) => {
  const { dir, run } = setup(t, '', `
emit({ type: 'text', part: { messageID: '1', text: 'let me look' } });
emit({ type: 'step_finish', part: { tokens: { input: 100, output: 5, reasoning: 5, cache: { read: 40, write: 0 } } } });
emit({ type: 'text', part: { messageID: '2', text: JSON.stringify({ model: args[args.indexOf('--model') + 1], agent: args[args.indexOf('--agent') + 1],
  off: process.env.OPENCODE_DISABLE_PROJECT_CONFIG, allowed: config.agents.quotabridge.permissions.filter(p => p.effect === 'allow').map(p => p.action) }) } });`);
  const got = (res) => JSON.parse(res.stdout.split('\n')[0]);
  const res = run(['run', '--to', 'opencode', 'x']);
  assert.deepEqual(got(res), { model: 'opencode-go/glm-5.4', agent: 'quotabridge', off: '1', allowed: ['read', 'glob', 'grep'] });
  assert.match(res.stdout, /used 110 tokens \(plus 40 from its cache\)/);
  fs.writeFileSync(path.join(dir, '.env'), 'A=1');
  assert.deepEqual(got(run(['run', '--to', 'opencode', '--write', 'x'])).allowed, ['read', 'glob', 'edit'], 'no search next to a .env file');
  const rules = JSON.parse(openCodeEnv(true, true).OPENCODE_CONFIG_CONTENT).permissions;
  assert.deepEqual(rules[0], { action: '*', resource: '*', effect: 'deny' });
  assert.ok(rules.findIndex(p => p.action === 'edit' && p.resource === '.git/*' && p.effect === 'deny') > rules.findIndex(p => p.action === 'edit' && p.effect === 'allow'));
});

test('AI Studio is used only after setup agreed to this key, and only for quick work', (t) => {
  const { home, run } = setup(t, 'answer("codex did it");', 'emit({ type: "text", part: { messageID: "m", text: [args[args.indexOf("--model") + 1], process.env.GEMINI_API_KEY || "no key"].join(" ") } });');
  const env = { GEMINI_API_KEY: 'test-key' };
  assert.match(run(['run', '--to', 'aistudio', 'x']).stderr, /Off\. Run/);
  assert.match(run(['run', '--to', 'aistudio', 'x'], { env }).stderr, /not turned on/);
  assert.doesNotMatch(run(['quota'], { env }).stdout, /auto for search and log: .*aistudio/);
  const turnOn = key => {
    fs.mkdirSync(path.join(home, '.quotabridge'), { recursive: true });
    fs.writeFileSync(path.join(home, '.quotabridge', 'settings.json'), JSON.stringify({ aistudio: { key: require('crypto').createHash('sha256').update(key).digest('hex').slice(0, 16), paid: false } }));
  };
  turnOn('test-key');
  assert.match(run(['run', '--for', 'search', '--not', 'opencode', 'x'], { env }).stdout, /google\/gemini-3\.5-flash-lite test-key/);
  assert.match(run(['run', '--for', 'search', 'x'], { env }).stdout, /opencode-go\/glm-5\.4 no key/, 'other workers never see the key');
  assert.match(run(['run', '--for', 'review', 'x'], { env }).stdout, /codex did it/);
  turnOn('another-key');
  assert.match(run(['run', '--to', 'aistudio', 'x'], { env }).stderr, /not turned on/, 'a changed key needs a new check');
});

test('the AI Ultra extra is used only when connected and agreed to, and never sees a key', (t) => {
  const { home, run } = setup(t, 'answer("codex did it");', 'emit({ type: "text", part: { messageID: "m", text: [args[args.indexOf("--model") + 1], process.env.GEMINI_API_KEY || "no key"].join(" ") } });');
  const env = { FAKE_ULTRA: '1', GEMINI_API_KEY: 'test-key' };
  assert.match(run(['run', '--to', 'ultra', 'x']).stderr, /Only for AI Ultra/);
  assert.match(run(['run', '--to', 'ultra', 'x'], { env }).stderr, /not turned on/);
  const res = run(['setup'], { env: { FAKE_ULTRA: '1', QUOTABRIDGE_SETUP_PIPE: '1' }, input: '\ny\ny\nnone\nn\n' });
  assert.match(res.stdout, /losing this extra for good[^]*Turned on/);
  assert.match(run(['run', '--to', 'ultra', 'x'], { env }).stdout, /google-ai-plan\/gemini-4-neon no key/);
  assert.match(run(['run', '--for', 'search', '--not', 'opencode', 'x'], { env }).stdout, /google-ai-plan\/gemini-4-hydrogen/);
  assert.match(run(['run', '--to', 'ultra', 'x']).stderr, /Only for AI Ultra/, 'signed out again');
  assert.ok(fs.existsSync(path.join(home, '.quotabridge', 'settings.json')));
});

test('the browser panel works, and refuses other websites', async (t) => {
  const { dir, env, closers } = setup(t);
  const child = spawn(process.execPath, [SCRIPT, 'panel', '--no-open'], { cwd: dir, env });
  closers.push(() => new Promise((done) => { child.once('exit', done); child.kill(); }));
  let out = '';
  const address = await new Promise((resolve) => child.stdout.on('data', (d) => { out += d; const m = /http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}/.exec(out); if (m) resolve(m[0]); }));
  const url = new URL(address).origin;
  assert.equal((await fetch(url)).status, 404, 'the address alone is not enough');
  const page = await (await fetch(address)).text();
  const key = /Panel': '([0-9a-f]{64})'/.exec(page)[1];
  const call = (headers) => fetch(`${url}/call`, { method: 'POST', headers, body: JSON.stringify({ name: 'panel_state', arguments: {} }) });
  const ok = await call({ 'X-Quotabridge-Panel': key, Origin: url });
  assert.ok((await ok.text()).includes(JSON.stringify(dir).slice(1, -1).slice(-10)));
  assert.equal((await call({ Origin: url })).status, 403);
  assert.equal((await call({ 'X-Quotabridge-Panel': key, Origin: 'https://evil.test' })).status, 403);
  const status = await new Promise((resolve) => require('http').get(address, { headers: { Host: 'evil.test' } }, (res) => { res.resume(); resolve(res.statusCode); }));
  assert.equal(status, 403, 'a foreign name for this computer is refused');
});

test('a plan that keeps refusing is left quickly', (t) => {
  const retry = (attempt, retryAfterMs) => JSON.stringify({ type: 'retry', attempt, error: { message: 'high demand', retryAfterMs } });
  assert.equal(tooBusy(retry(1, 2000)), '');
  assert.equal(tooBusy(retry(3, 2000)), 'high demand');
  assert.equal(tooBusy(retry(1, 3600000)), 'high demand');
  assert.equal(tooBusy('{"type":"text","part":{"text":"\\"retry\\""}}'), '');
  const { run } = setup(t, 'answer("codex did it");', `console.log(${JSON.stringify(retry(3, 1))}); setTimeout(() => {}, 60000);`);
  const t0 = Date.now();
  const res = run(['run', '--for', 'search', 'x']);
  assert.match(res.stderr, /opencode failed: high demand/);
  assert.match(res.stdout, /codex did it/);
  assert.ok(Date.now() - t0 < 30000);
});

test('setup tells a free key from a paid one, and stays careful when unsure', async (t) => {
  const real = global.fetch;
  t.after(() => { global.fetch = real; });
  const answers = (...list) => { global.fetch = async () => { const [status, message] = list.shift(); return { status, json: async () => ({ error: { message } }) }; }; };
  const state = async (...list) => { answers(...list); return (await checkGeminiKey('k')).state; };
  assert.equal(await state([200], [429, 'Quota exceeded for metric: x/generate_content_free_tier_requests, limit: 0, model: gemini-4-neon']), 'free');
  assert.equal(await state([200], [200]), 'paid');
  assert.equal(await state([200], [429, 'Quota exceeded for metric: x/paid_requests, limit: 10']), 'unknown');
  assert.equal(await state([200], [503, 'high demand']), 'unknown');
  assert.equal(await state([400, 'API key not valid']), 'invalid');
});

test('setup asks before each change, and only checks without a terminal', (t) => {
  const { home, run } = setup(t, 'answer("the name is quotabridge");');
  assert.match(run(['setup']).stdout, /Only checking/);
  const res = run(['setup'], { env: { QUOTABRIDGE_SETUP_PIPE: '1' }, input: '\nnone\ny\n' });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /\[optional\] Antigravity[^]*cli\/install[^]*need OpenCode[^]*Nothing was added[^]*the name is quotabridge[^]*It works/);
  assert.ok(!fs.existsSync(path.join(home, '.agents')));
  assert.equal(run(['setup', '--yolo']).status, 2);
});

test('an OpenCode error is reported, and Go usage becomes what is left', (t) => {
  const { run } = setup(t, '', "emit({ type: 'error', error: { message: 'limit reached' } }); process.exit(1);");
  assert.match(run(['run', '--to', 'opencode', 'x']).stderr, /limit reached/);
  const left = goBuckets({ rolling: { status: 'ok', percent: 30 }, weekly: { status: 'rate-limited', percent: 99 }, monthly: {} });
  assert.deepEqual(left.map(b => [b.window, b.remaining_fraction]), [['5h', 0.7], ['weekly', 0]]);
  assert.deepEqual(goBuckets(undefined), []);
});

test('invented file references are found, and other text is left alone', (t) => {
  const { dir } = setup(t);
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'b.js'), '1\n2\n3\n');
  const check = text => checkReferences(dir, text);
  assert.deepEqual(check('`src/b.js:3`, [b](src/b.js:1-2), b.js:2, (a.txt:1) [a.txt:1]'), { checked: 4, bad: [] });
  assert.deepEqual(check('src/b.js:4').bad, ['src/b.js:4 (the file has 3 lines)']);
  assert.deepEqual(check('src/nope.js:1').bad, ['src/nope.js:1 (no such file)']);
  assert.deepEqual(check('https://example.com/x.js:12 example.com:443 127.0.0.1:80 at 10:30 ../../etc/passwd.txt:1').bad, ['../../etc/passwd.txt:1 (no such file)']);
  assert.equal(check(`${path.join(dir, 'src', 'b.js')}:2`).checked, 1);
});

test('review sends the diff without secrets, and log keeps both ends', (t) => {
  const { dir, run } = setup(t, "const d = /\\.delegate\\/[\\w-]+/.exec(brief)[0]; answer(args[args.indexOf('--sandbox') + 1] + '\\n' + brief + fs.readFileSync(d + '/' + fs.readdirSync(d).find(f => /diff|log/.test(f)), 'utf8').slice(0, 1500));");
  assert.match(run(['review']).stderr, /no uncommitted changes/);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'two\nAuthorization: Bearer abcdefghijklmnop\n');
  fs.writeFileSync(path.join(dir, 'new.js'), 'x');
  fs.writeFileSync(path.join(dir, '.env'), 'TOKEN=zebra');
  const out = run(['review', 'empty input']).stdout;
  assert.match(out, /^read-only/);
  for (const part of ['+two', '- new.js', 'Left out because they may hold credentials: .env', 'empty input', 'Bearer [removed]']) assert.ok(out.includes(part), part);
  assert.doesNotMatch(out, /zebra|abcdefghijklmnop/);
  fs.writeFileSync(path.join(dir, 'build.log'), `first line\n${'x'.repeat(2 * 1024 * 1024)}\nlast line\n`);
  assert.match(run(['log', 'build.log', 'why?']).stdout, /start and the end of a longer log[^]*why\?[^]*first line/);
  assert.match(run(['log', '.env']).stderr, /credentials/);
  assert.equal(run(['review', '--write']).status, 2);
});

test('secret files and keys are recognised', (t) => {
  const { dir } = setup(t);
  assert.equal(hasSecretFiles(dir), false);
  for (const f of ['.env', 'a/.env.local', 'prod.env', 'x\\id_rsa', 'k.pem']) assert.ok(isSecretFile(f), f);
  for (const f of ['.env.example', 'src/env.js', 'keys.md']) assert.ok(!isSecretFile(f), f);
  fs.writeFileSync(path.join(dir, '.gitignore'), '.env\n');
  fs.writeFileSync(path.join(dir, '.env'), 'A=1');
  assert.equal(hasSecretFiles(dir), true, 'also when Git ignores it');
  assert.equal(redact('postgres://me:hunter22@db'), 'postgres://me:[removed]@db');
});

// --- Antigravity plugin ------------------------------------------------------

/** Talks to the plugin server the way Antigravity does: JSON lines, with one open project. */
async function connect({ env, dir, closers }, server = path.join(__dirname, '..', 'antigravity', 'server.js')) {
  const child = spawn(process.execPath, [server], { env, cwd: path.dirname(server), stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = new Promise(resolve => child.on('exit', resolve));
  closers.push(() => { child.stdin.end(); return exited; });
  const waiting = new Map();
  let nextId = 1;
  let buffer = '';
  let sawRoots;
  const rootsSent = new Promise(resolve => { sawRoots = resolve; });
  const write = msg => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
  child.stdout.on('data', (d) => {
    buffer += d;
    for (let i; (i = buffer.indexOf('\n')) >= 0;) {
      const msg = JSON.parse(buffer.slice(0, i));
      buffer = buffer.slice(i + 1);
      if (msg.method === 'roots/list') { write({ id: msg.id, result: { roots: [{ uri: pathToFileURL(dir).href }] } }); sawRoots(); }
      else { waiting.get(msg.id)?.(msg); waiting.delete(msg.id); }
    }
  });
  const request = (method, params = {}) => new Promise((resolve) => { waiting.set(nextId, resolve); write({ id: nextId++, method, params }); });
  const init = await request('initialize', { protocolVersion: '2025-11-25', capabilities: { roots: {} } });
  write({ method: 'notifications/initialized' });
  await rootsSent;
  const call = async (name, args = {}) => (await request('tools/call', { name, arguments: args })).result;
  return { init, request, call };
}

test('the plugin offers its tools and panel, and rejects unknown requests', async (t) => {
  const { init, request } = await connect(setup(t));
  assert.equal(init.result.protocolVersion, '2025-11-25');
  assert.equal((await request('server/discover')).error.code, -32601);
  const { tools } = (await request('tools/list')).result;
  const tool = name => tools.find(x => x.name === name);
  assert.equal(tool('delegate_edit').annotations.destructiveHint, true);
  assert.deepEqual(tool('panel_cancel')._meta.ui.visibility, ['app']);
  const uri = tool('quotabridge_panel')._meta.ui.resourceUri;
  const [page] = (await request('resources/read', { uri })).result.contents;
  assert.equal(page.mimeType, 'text/html;profile=mcp-app');
  assert.doesNotMatch(page.text.replace("'https://gemini.google.com/app'", ''), /innerHTML|https?:/, 'self-contained, and answers are never treated as HTML');
  assert.ok((await request('resources/read', { uri: 'ui://quotabridge/../server.js' })).error);
});

test('auto delegation follows the project, mode and workload and leaves explicit workers alone', async t => {
  const ctx = setup(t, 'answer("local")');
  const { call } = await connect(ctx);
  const { dir, run } = ctx;
  const policy = async () => (await call('delegate_policy')).structuredContent;
  assert.equal((await policy()).mode, 'manual');
  assert.ok((await call('panel_auto', { folder: dir, mode: 'maximum' })).isError);
  assert.notEqual(run(['queue', 'not enabled']).status, 0);
  assert.equal(run(['auto', 'balanced']).status, 0);
  assert.equal((await policy()).mode, 'balanced');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { react: '18' } }));
  assert.match((await policy()).context, /react/);
  fs.writeFileSync(path.join(dir, 'pyproject.toml'), '');
  assert.match((await policy()).context, /Python/);
  const start = async args => (await call('delegate_task', { task: 'Read the project', ...args })).structuredContent.task;
  const queued = await start({ kind: 'search' });
  assert.equal(queued.worker, 'connector');
  assert.equal(queued.state, 'web');
  assert.equal(queued.write, false);
  assert.match((await call('delegate_result', { id: queued.id, wait_seconds: 0 })).content[0].text, /Queued/);
  assert.equal((await start({ worker: 'codex' })).worker, 'codex');
  assert.equal((await start({ size: 'small' })).worker, 'codex');
  assert.equal((await start({ kind: 'think' })).worker, 'codex');
  assert.equal((await start({ kind: 'think', size: 'large' })).worker, 'connector');
  assert.equal(run(['auto', 'maximum']).status, 0);
  assert.equal((await start({ kind: 'think' })).worker, 'connector');
  assert.ok((await call('delegate_log', { log: '../outside' })).isError);
  assert.equal((await call('delegate_review', {})).structuredContent.task.worker, 'connector');
  assert.equal(run(['auto', 'cli-codex']).status, 0);
  assert.equal((await policy()).worker, 'codex');
  assert.notEqual(run(['queue', 'web should be paused']).status, 0);
  assert.equal((await start({ kind: 'search' })).worker, 'codex');
  const auto = require('../auto');
  assert.equal(auto.pinned('cli-gemini', 'review', 'auto'), 'gemini');
  assert.equal(auto.pinned('cli-gemini', 'review', 'codex'), '');
  assert.equal(auto.pinned('cli-claude', 'edit'), '');
  assert.equal(auto.pinned('cli-claude', 'think', 'auto', 'small'), '');
  assert.equal(run(['auto', 'manual']).status, 0);
  assert.equal((await start({ kind: 'search' })).worker, 'codex');
});

test('the plugin runs a task in the open project and returns the answer', async (t) => {
  const { call } = await connect(setup(t, 'answer("sandbox " + args[args.indexOf("--sandbox") + 1] + ": " + brief);'));
  const res = await call('delegate_task', { task: 'Say "hi" & <b>' });
  assert.ok(!res.isError, res.content[0].text);
  assert.match(res.content[0].text, /sandbox read-only: [^]*Say "hi" & <b>/);
  const state = (await call('panel_state')).structuredContent;
  assert.equal(state.tasks.length, 1);
  assert.deepEqual([state.tasks[0].state, state.tasks[0].worker, state.tasks[0].write], ['done', 'codex', false]);
});

test('the plugin prepares a task for Gemini web and takes the pasted answer', async (t) => {
  const project = setup(t);
  const { call } = await connect(project);
  fs.writeFileSync(path.join(project.dir, 'a.txt'), 'one\ntwo\n');
  const made = await call('delegate_web', { task: 'Count the lines', files: ['a.txt'] });
  assert.match(made.content[0].text, /waits for the user/);
  const { id } = made.structuredContent.task;
  assert.match((await call('panel_web_text', { id })).structuredContent.text, /Count the lines[^]*1: one\n2: two/);
  assert.match((await call('delegate_result', { id })).content[0].text, /waits for the user/);
  assert.ok((await call('panel_web_answer', { id, answer: ' ' })).isError);
  await call('panel_web_answer', { id, answer: 'Two lines, see a.txt:2' });
  assert.match((await call('delegate_result', { id })).content[0].text, /answered in a web chat[^]*Two lines[^]*All 1 file/);
  const review = await call('panel_web', { source: 'review' });
  assert.match((await call('panel_web_text', { id: review.structuredContent.task.id })).structuredContent.text, /Read changes\.diff[^]*\+two[^]*## a\.txt/);
  assert.match((await call('delegate_web', { task: 'x', files: [] })).content[0].text, /at least one file/);
  assert.match((await call('delegate_task', { task: 'x', kind: 'toString' })).content[0].text, /"kind" must be/);
});

test('the plugin reports edits and failures', async (t) => {
  const { call } = await connect(setup(t, `
if (brief.includes('FAIL')) { console.error('quota used up'); process.exit(1); }
fs.writeFileSync('a.txt', 'two'); answer('edited');`));
  const edit = await call('delegate_edit', { task: 'edit it' });
  assert.match(edit.content[0].text, /edited[^]*a\.txt/);
  const fail = await call('delegate_task', { task: 'FAIL', worker: 'codex' });
  assert.equal(fail.isError, true);
  assert.match(fail.content[0].text, /quota used up/);
});

test('the plugin can stop a running task and its worker', async (t) => {
  const ctx = setup(t, "fs.writeFileSync('worker.pid', String(process.pid)); setTimeout(() => {}, 60000);");
  const { call } = await connect(ctx);
  const { task } = (await call('delegate_edit', { task: 'never ends', worker: 'codex', wait_seconds: 0 })).structuredContent;
  assert.equal(task.state, 'running');
  const pidFile = path.join(ctx.dir, 'worker.pid');
  for (let i = 0; i < 100 && !(fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8')); i++) await new Promise(r => setTimeout(r, 100));
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  await call('panel_cancel', { id: task.id });
  const after = (await call('delegate_result', { id: task.id })).structuredContent.task;
  assert.equal(after.state, 'cancelled');
  for (let i = 0; i < 50; i++) { try { process.kill(pid, 0); } catch { break; } await new Promise(r => setTimeout(r, 100)); }
  assert.throws(() => process.kill(pid, 0), 'the worker is gone');
  assert.equal((await call('panel_state')).structuredContent.tasks[0].state, 'cancelled');
  assert.ok(!fs.existsSync(path.join(ctx.dir, '.delegate', 'write.lock')));
});

test('the plugin refuses unsafe folders, wrong input, and nested delegation', async (t) => {
  const ctx = setup(t, 'answer("ok")');
  const { call } = await connect(ctx);
  for (const folder of [ctx.home, ctx.root, path.parse(ctx.root).root]) {
    assert.match((await call('delegate_task', { folder, task: 'x' })).content[0].text, /home folder/, folder);
  }
  for (const [args, message] of [
    [{ task: 'x', folder: 'relative' }, /full path/], [{ task: ' ' }, /empty/], [{ task: 'x', worker: 'constructor' }, /must be one of/]
  ]) assert.match((await call('delegate_task', args)).content[0].text, message);
  const other = path.join(ctx.root, 'other project');
  fs.mkdirSync(other);
  assert.match((await call('delegate_task', { folder: other, task: 'x' })).content[0].text, /is not open here/);
  await call('panel_state', { folder: other });
  assert.match((await call('delegate_task', { folder: other, task: 'x' })).content[0].text, /is not open here/, 'only a person can choose it, in the panel');
  fs.writeFileSync(path.join(ctx.root, 'outside.log'), 'x');
  assert.match((await call('delegate_log', { log: '../outside.log' })).content[0].text, /inside the project/);
  assert.match((await call('delegate_review')).content[0].text, /no uncommitted changes/);
  assert.match((await call('delegate_result', { id: '../../etc' })).content[0].text, /task id/);
  const nested = await connect({ ...ctx, env: { ...ctx.env, QUOTABRIDGE_DELEGATED: '1' } });
  assert.match((await nested.call('delegate_task', { task: 'x' })).content[0].text, /already a delegated task/);
});

test('install antigravity copies a plugin that works on its own', async (t) => {
  const ctx = setup(t, 'answer("from the copy")');
  const oldSkill = path.join(ctx.home, '.gemini', 'config', 'skills', 'delegate', 'SKILL.md');
  fs.mkdirSync(path.dirname(oldSkill), { recursive: true });
  fs.writeFileSync(oldSkill, 'old\n<!-- installed by quotabridge -->\n');
  assert.equal(ctx.run(['install', 'antigravity']).status, 0);
  assert.equal(ctx.run(['install', 'antigravity']).status, 0, 'can be updated');
  assert.ok(!fs.existsSync(oldSkill), 'the older single skill is replaced');
  const plugin = path.join(ctx.home, '.gemini', 'config', 'plugins', 'quotabridge');
  assert.doesNotMatch(fs.readFileSync(path.join(plugin, 'skills', 'delegate', 'SKILL.md'), 'utf8'), /\{\{/);
  const { call } = await connect(ctx, path.join(plugin, 'server.js'));
  assert.match((await call('delegate_task', { task: 'x' })).content[0].text, /from the copy/);
  fs.writeFileSync(path.join(plugin, 'plugin.json'), '{"name":"quotabridge"}');
  assert.match(ctx.run(['install', 'antigravity']).stderr, /not ours/);
});

test('--version, the plugin, and the panel show the same version', () => {
  const root = path.join(__dirname, '..');
  const { version } = require('../package.json');
  assert.equal(execFileSync(process.execPath, [path.join(root, 'quotabridge.js'), '--version'], { encoding: 'utf8' }).trim(), version);
  assert.equal(require('../antigravity/plugin.json').version, version);
  assert.ok(fs.readFileSync(path.join(root, 'antigravity', 'panel.html'), 'utf8').includes(`version: '${version}'`));
});

test('panel --ask takes a dragged folder, and then offers it again', async (t) => {
  const { dir, env, closers } = setup(t);
  const project = path.join(dir, 'my project & more');
  fs.mkdirSync(project);
  const open = async (typed) => {
    const child = spawn(process.execPath, [SCRIPT, 'panel', '--ask', '--no-open'], { cwd: dir, env });
    closers.push(() => new Promise((done) => { if (child.exitCode !== null) return done(); child.once('exit', done); child.kill(); }));
    let out = '';
    const ready = new Promise((resolve) => child.stdout.on('data', (d) => { out += d; if (/127\.0\.0\.1:\d+\//.test(out)) resolve(); }));
    child.stdin.write(typed);
    await ready;
    return out;
  };
  const dragged = process.platform === 'win32' ? `"${project}"` : project.replace(/([ &])/g, '\\$1');
  const first = await open(`nowhere\n${dragged}\n`);
  assert.match(first, /Not a folder: nowhere/);
  assert.ok((await open('\n')).includes(`only Enter: ${project}`));
});

// --- Found by an independent review of 1.0.0-beta.2 ---------------------------

/** Talks to the plugin like Antigravity does. `folders` are the open projects, null: the host does not say. */
async function connectAs({ root, env, closers }, folders, extraEnv = {}) {
  const { pathToFileURL } = require('url');
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'antigravity', 'server.js')], { cwd: root, env: { ...env, ...extraEnv }, stdio: ['pipe', 'pipe', 'inherit'] });
  closers.push(() => new Promise((done) => { child.once('exit', done); child.kill(); }));
  const waiting = new Map();
  let id = 0;
  let buffer = '';
  const send = m => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  child.stdout.on('data', (d) => {
    buffer += d;
    for (let i; (i = buffer.indexOf('\n')) >= 0;) {
      const m = JSON.parse(buffer.slice(0, i));
      buffer = buffer.slice(i + 1);
      // Antigravity can be slow to answer this, so the first task must wait for it.
      if (m.method === 'roots/list') setTimeout(() => send({ id: m.id, result: { roots: folders.map(f => ({ uri: pathToFileURL(f).href })) } }), 300);
      else waiting.get(m.id)?.(m.result);
    }
  });
  const request = (method, params) => new Promise((resolve) => { waiting.set(++id, resolve); send({ id, method, params }); });
  await request('initialize', { protocolVersion: '2025-11-25', capabilities: folders ? { roots: {} } : {} });
  send({ method: 'notifications/initialized' });
  return { setFolders: (list) => { folders = list; send({ method: 'notifications/roots/list_changed' }); return new Promise(r => setTimeout(r, 600)); }, request, call: (name, args) => request('tools/call', { name, arguments: args }) };
}

test('a failed edit is never continued by a second worker, also without Git or in ignored files', (t) => {
  const second = `fs.writeFileSync('second.txt', 'x'); emit({ type: 'text', part: { text: 'ok', messageID: '1' } });`;
  for (const [file, prepare] of [
    ['half.txt', dir => fs.rmSync(path.join(dir, '.git'), { recursive: true, force: true, maxRetries: 5 })],
    ['ignored.txt', dir => fs.writeFileSync(path.join(dir, '.gitignore'), 'ignored.txt\n')]
  ]) {
    const { dir, run } = setup(t, `fs.writeFileSync('${file}', 'half'); process.exit(1);`, second);
    prepare(dir);
    const res = run(['run', '--write', 'change it']);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /Files changed before it failed, so no other worker was tried/);
    assert.ok(!fs.existsSync(path.join(dir, 'second.txt')), file);
  }
  const { dir, run } = setup(t, 'process.exit(1);', second);
  assert.equal(run(['run', '--write', 'change it']).status, 0, 'nothing changed, so the next one may try');
  assert.ok(fs.existsSync(path.join(dir, 'second.txt')));
});

test('a chat can only use open folders, and cannot choose another one itself', async (t) => {
  const project = setup(t, `answer('hi');`);
  const other = path.join(project.root, 'other project');
  fs.mkdirSync(other);
  const open = await connectAs(project, [project.dir]);
  const task = (folder) => ({ folder, task: 'x', worker: 'codex', wait_seconds: 20 });
  assert.ok(!(await open.call('delegate_task', task(project.dir))).isError, 'waits until the open folders are known');
  assert.match((await open.call('delegate_task', task(other))).content[0].text, /is not open here/);
  assert.match((await open.call('panel_state', { folder: other })).structuredContent.problem, /is not open here/);
  await open.call('panel_state', { folder: other, key: 'guess' });
  assert.ok((await open.call('delegate_task', task(other))).isError);
  const page = (await open.request('resources/read', { uri: 'ui://quotabridge/panel.html' })).contents[0].text;
  const key = /PANEL_KEY = '([0-9a-f]{32})'/.exec(page)[1];
  assert.match((await open.call('panel_state', { folder: other, key })).structuredContent.problem, /is not open here/, 'looking is not choosing');
  assert.equal((await open.call('panel_state', { folder: other, key, choose: true })).structuredContent.problem, '');
  assert.ok(!(await open.call('delegate_task', task(other))).isError, 'a person chose it in the panel');

  const silent = await connectAs(project, null);
  assert.match((await silent.call('delegate_task', task(project.dir))).content[0].text, /choose it in the QuotaBridge panel/);
});

test('files with the same name after preparing are all attached', async (t) => {
  const project = setup(t);
  fs.mkdirSync(path.join(project.dir, 'a'));
  fs.writeFileSync(path.join(project.dir, 'a', 'b.png'), 'FIRST');
  fs.writeFileSync(path.join(project.dir, 'A_b.png'), 'SECOND');
  const plugin = await connectAs(project, [project.dir]);
  const { structuredContent: { task } } = await plugin.call('panel_web', { task: 'compare', files: ['a/b.png', 'A_b.png'] });
  const pack = (await plugin.call('panel_web_text', { id: task.id })).structuredContent;
  assert.deepEqual([...pack.uploads].sort(), ['A_b-2.png', 'a_b.png']);
  assert.match(pack.text, /- a\/b\.png \(attached as a_b\.png\)\n- A_b\.png \(attached as A_b-2\.png\)/);
});

test('Stop says so when Windows does not end the task', { skip: process.platform !== 'win32' }, async (t) => {
  const project = setup(t, `setTimeout(() => {}, 60000);`);
  const stub = path.join(project.root, 'no-taskkill.js');
  fs.writeFileSync(stub, `const cp = require('child_process'); const real = cp.spawnSync;
cp.spawnSync = (file, ...rest) => /taskkill/i.test(file) ? { status: 1 } : real(file, ...rest);
const soon = cp.spawn; cp.spawn = (file, ...rest) => /taskkill/i.test(file) && !require('fs').existsSync(${JSON.stringify(path.join(project.root, 'allowed'))}) ? soon(process.execPath, ['-e', '']) : soon(file, ...rest);`);
  const plugin = await connectAs(project, [project.dir], { NODE_OPTIONS: `--require "${stub.replace(/\\/g, '/')}"` });
  const { structuredContent: { task } } = await plugin.call('delegate_edit', { task: 'x', worker: 'codex', wait_seconds: 0 });
  const started = Date.now();
  const [res, again] = await Promise.all([1, 2].map(() => plugin.call('panel_cancel', { id: task.id })).concat(
    plugin.call('panel_state').then(r => assert.equal(r.structuredContent.tasks[0].stopping, true, 'the panel still answers while it stops'))));
  assert.deepEqual(again, res, 'a second click joins the first');
  assert.ok(res.isError);
  assert.match(res.content[0].text, /Stop failed: the task is still running/);
  assert.ok(Date.now() - started < 12000);
  assert.equal((await plugin.call('delegate_result', { id: task.id, wait_seconds: 0 })).structuredContent.task.state, 'running', 'not shown as stopped');
  assert.ok(fs.existsSync(path.join(project.dir, '.delegate', 'write.lock')), 'nobody else may edit yet');
  fs.writeFileSync(path.join(project.root, 'allowed'), '');
  assert.ok(!(await plugin.call('panel_cancel', { id: task.id })).isError, 'trying again works');
  assert.equal((await plugin.call('delegate_result', { id: task.id, wait_seconds: 0 })).structuredContent.task.state, 'cancelled');
  assert.ok(!fs.existsSync(path.join(project.dir, '.delegate', 'write.lock')));
});

test('a project that was closed is no longer allowed, although the panel showed it', async (t) => {
  const project = setup(t, `answer('hi');`);
  const other = path.join(project.root, 'other project');
  fs.mkdirSync(other);
  const plugin = await connectAs(project, [project.dir, other]);
  const key = /PANEL_KEY = '([0-9a-f]{32})'/.exec((await plugin.request('resources/read', { uri: 'ui://quotabridge/panel.html' })).contents[0].text)[1];
  assert.equal((await plugin.call('panel_state', { key, folder: other })).structuredContent.folder, fs.realpathSync.native(other));
  await plugin.setFolders([project.dir]);
  const state = (await plugin.call('panel_state', { key, folder: other })).structuredContent;
  assert.deepEqual([state.folder, /is not open here/.test(state.problem)], ['', true]);
  assert.ok((await plugin.call('delegate_task', { folder: other, task: 'x' })).isError);
});

test('deleting tasks needs the panel, and leaves running tasks and other files', async (t) => {
  const project = setup(t, `if (brief.includes('SLOW')) setTimeout(() => answer('late'), 4000); else answer('hi');`);
  const plugin = await connectAs(project, [project.dir]);
  const key = /PANEL_KEY = '([0-9a-f]{32})'/.exec((await plugin.request('resources/read', { uri: 'ui://quotabridge/panel.html' })).contents[0].text)[1];
  await plugin.call('delegate_task', { task: 'one', worker: 'codex' });
  const web = (await plugin.call('delegate_web', { task: 'two', files: ['a.txt'] })).structuredContent.task.id;
  const slow = (await plugin.call('delegate_task', { task: 'SLOW', worker: 'codex', wait_seconds: 0 })).structuredContent.task.id;
  fs.writeFileSync(path.join(project.dir, '.delegate', 'my notes.txt'), 'mine');
  assert.ok((await plugin.call('panel_delete', { key: 'guess', ids: [web] })).isError);
  const { ids, active, unreadable } = (await plugin.call('panel_finished')).structuredContent;
  assert.deepEqual([ids.length, active, unreadable], [1, 2, 0]);
  for (const bad of [undefined, [], '', [''], ['../..'], [ids[0], null]]) assert.ok((await plugin.call('panel_delete', { key, ids: bad })).isError, `${bad} deletes nothing`);
  assert.deepEqual((await plugin.call('panel_delete', { key, ids: [...ids, slow] })).structuredContent, { deleted: ids, kept: [{ id: slow, state: 'running' }], failed: [], pending: [], absent: [] });
  assert.deepEqual((await plugin.call('panel_delete', { key, ids })).structuredContent, { deleted: [], kept: [], failed: [], pending: [], absent: ids }, 'again is harmless');
  assert.deepEqual(fs.readdirSync(path.join(project.dir, '.delegate')).sort(), ['.gitignore', 'my notes.txt', slow, web].sort());
  await plugin.call('delegate_result', { id: slow, wait_seconds: 20 });
});

test('OpenCode 1 never runs, also when a model is named', (t) => {
  const { root, dir, run } = setup(t, '', `fs.writeFileSync('ran.txt', 'x'); emit({ type: 'text', part: { text: 'ok', messageID: '1' } });`);
  const fake = path.join(root, 'bin', 'opencode-fake.js');
  fs.writeFileSync(fake, fs.readFileSync(fake, 'utf8').replace('opencode v2.5.1', '1.14.0'));
  const res = run(['run', '--to', 'opencode', '--model', 'glm-5.4', 'x']);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /OpenCode 2 or newer is needed/);
  assert.ok(!fs.existsSync(path.join(dir, 'ran.txt')));
});

/** Writes a task record the way a released version did. `status` as text is written as it is. */
function record(dir, n, status, files = {}) {
  const id = `202601010000${String(n % 60).padStart(2, '0')}-${n.toString(16).padStart(4, '0')}`;
  const at = path.join(dir, '.delegate', id);
  fs.mkdirSync(at, { recursive: true });
  if (status !== undefined) fs.writeFileSync(path.join(at, 'status.json'), typeof status === 'string' ? status : JSON.stringify({ started: '2026-01-01T00:00:00.000Z', pid: 0, ...status }));
  for (const [name, text] of Object.entries({ 'task.md': 'x', ...files })) if (text !== null) fs.writeFileSync(path.join(at, name), text);
  return id;
}

test('only records that are certainly finished are offered for deletion', (t) => {
  const { dir } = setup(t);
  const finished = [
    record(dir, 1, { state: 'done' }, { 'result.md': 'ok' }), record(dir, 2, { state: 'failed', error: 'x' }), record(dir, 3, { state: 'cancelled' }),
    record(dir, 4, { state: 'running', pid: 999999999 }), // the program is gone: interrupted
    record(dir, 5, { state: 'web', worker: 'web' }, { 'result.md': 'answered' }),
    ...Array.from({ length: 40 }, (_, i) => record(dir, 100 + i, { state: 'done' }))
  ];
  const stay = [
    record(dir, 10, { state: 'running', pid: process.pid }), record(dir, 11, { state: 'web', worker: 'web' }),
    record(dir, 12), record(dir, 13, '{"state": "do'), record(dir, 14, ''), record(dir, 15, '{}'), record(dir, 16, 'null'), record(dir, 17, '"done"'), record(dir, 18, { state: 'new-state' }),
    record(dir, 19, { state: 'done', started: 'never' }), record(dir, 20, undefined, { 'task.md': null, 'family.jpg': 'photo' }), record(dir, 21, { state: 'done' }, { 'task.md': null })
  ];
  for (const name of ['write.lock', 'my notes.txt', '.gitignore']) fs.writeFileSync(path.join(dir, '.delegate', name), '1');
  const all = listTasks(dir, Infinity);
  assert.equal(all.length, finished.length + stay.length, 'one damaged record does not hide the others');
  const state = Object.fromEntries(all.map(x => [x.id, x.state]));
  assert.deepEqual(stay.map(id => state[id]), ['running', 'web', ...Array(10).fill('unreadable')]);
  const res = deleteTasks(dir, [...finished, ...stay.filter(id => state[id] !== 'web')]);
  assert.deepEqual([res.deleted.sort(), res.kept.length, res.failed], [finished.sort(), 11, []]);
  assert.deepEqual(fs.readdirSync(path.join(dir, '.delegate')).sort(), [...stay, 'write.lock', 'my notes.txt', '.gitignore'].sort());
  assert.throws(() => deleteTasks(dir, ['']), /task id/);
  assert.throws(() => deleteTasks(dir, undefined), /Name the tasks/);
});

test('a task whose file is open elsewhere is kept whole, and the others are deleted', { skip: process.platform !== 'win32' && 'only Windows blocks this' }, async (t) => {
  const { dir } = setup(t);
  const [locked, free] = [record(dir, 1, { state: 'done' }, { 'result.md': 'ok' }), record(dir, 2, { state: 'done' })];
  const holder = spawn(process.execPath, ['-e', 'console.log(1); setTimeout(() => {}, 60000)'], { cwd: path.join(dir, '.delegate', locked) });
  await new Promise(r => holder.stdout.once('data', r));
  const res = deleteTasks(dir, [locked, free]);
  holder.kill();
  await new Promise(r => holder.once('exit', r));
  assert.deepEqual([res.deleted, res.failed.map(f => f.id)], [[free], [locked]]);
  assert.deepEqual(fs.readdirSync(path.join(dir, '.delegate', locked)).sort(), ['result.md', 'status.json', 'task.md']);
});

test('a task counts as finished only when its process is certainly gone', (t) => {
  const { dir } = setup(t);
  const odd = { missing: undefined, null: null, zero: 0, negative: -1, fraction: 1.5, text: 'abc', digits: '999999999', huge: 2 ** 40, big: 1e300, list: [1] };
  for (const [i, [name, pid]] of Object.entries(odd).entries()) {
    const id = record(dir, i + 1, { state: 'running', pid });
    assert.equal(readTask(dir, id).state, 'unreadable', name);
    assert.deepEqual(deleteTasks(dir, [id]).kept, [{ id, state: 'unreadable' }], name);
  }
  const kill = process.kill;
  const id = record(dir, 50, { state: 'running', pid: 4242 });
  const seen = {};
  for (const code of ['', 'EPERM', 'ESRCH', 'EINVAL', 'EIO']) {
    process.kill = () => { if (code) throw Object.assign(new Error(code), { code }); return true; };
    try { seen[code] = readTask(dir, id).state; } finally { process.kill = kill; }
  }
  assert.deepEqual(seen, { '': 'running', EPERM: 'running', ESRCH: 'stopped', EINVAL: 'unreadable', EIO: 'unreadable' });
  // Finished and web tasks have no process, so their number 0 is fine.
  assert.equal(readTask(dir, record(dir, 51, { state: 'done', pid: 0 })).state, 'done');
  assert.equal(readTask(dir, record(dir, 52, { state: 'web', worker: 'web', pid: 0 })).state, 'web');
});

test('a task that still waits for an answer is deleted only when it is meant', (t) => {
  const { dir } = setup(t);
  const [web, done] = [record(dir, 1, { state: 'web', worker: 'web' }), record(dir, 2, { state: 'done' })];
  const bulk = deleteTasks(dir, [web, done]); // it was finished when the list was made
  assert.deepEqual([bulk.deleted, bulk.kept], [[done], [{ id: web, state: 'web' }]]);
  assert.deepEqual(deleteTasks(dir, [web], { waiting: true }).deleted, [web]);
});

test('a deletion that gets stuck halfway is reported, listed, and finished on request', (t) => {
  const { dir } = setup(t);
  const ids = [1, 2, 3, 4].map(n => record(dir, n, { state: 'done' }, { 'result.md': 'ok' }));
  const [stuck, fine, untouched, gone] = ids;
  const at = name => path.join(dir, '.delegate', name);
  fs.rmSync(at(gone), { recursive: true });
  const real = { rmSync: fs.rmSync, renameSync: fs.renameSync };
  let locked = true;
  fs.rmSync = (p, o) => { if (locked && String(p).endsWith(`deleted-${stuck}`)) { fs.unlinkSync(path.join(p, 'task.md')); throw Object.assign(new Error('EBUSY: in use'), { code: 'EBUSY' }); } return real.rmSync(p, o); };
  fs.renameSync = (a, b) => { if (a.endsWith(untouched)) throw Object.assign(new Error('EPERM: in use'), { code: 'EPERM' }); return real.renameSync(a, b); };
  t.after(() => Object.assign(fs, real));
  const res = deleteTasks(dir, [...ids, fine]);
  assert.deepEqual([res.deleted, res.pending.map(p => p.id), res.failed.map(p => p.id), res.absent], [[fine], [stuck], [untouched], [gone]]);
  assert.deepEqual(fs.readdirSync(at(untouched)).sort(), ['result.md', 'status.json', 'task.md']);
  assert.deepEqual(listTasks(dir).map(x => x.id), [untouched], 'the half-deleted one is not a task any more');
  assert.deepEqual(unfinishedDeletions(dir), [stuck]);
  assert.deepEqual(finishDeletions(dir, [stuck]).pending.map(p => p.id), [stuck], 'still locked');
  // Nothing is swept by name: only a folder we know, with only our files in it.
  locked = false;
  fs.mkdirSync(at('deleted-holiday photos'));
  fs.writeFileSync(path.join(at(`deleted-${stuck}`), 'my photo.jpg'), 'x');
  assert.match(finishDeletions(dir, [stuck]).pending[0].error, /my photo\.jpg/);
  fs.unlinkSync(path.join(at(`deleted-${stuck}`), 'my photo.jpg'));
  assert.deepEqual(finishDeletions(dir, [stuck, gone]), { deleted: [stuck], pending: [], absent: [gone] });
  assert.deepEqual(unfinishedDeletions(dir), []);
  assert.ok(fs.existsSync(at('deleted-holiday photos')));
  // A folder of that name is already there: nothing is merged or replaced.
  const again = record(dir, 1, { state: 'done' });
  fs.mkdirSync(at(`deleted-${again}`));
  assert.match(deleteTasks(dir, [again]).failed[0].error, /in the way/);
  assert.ok(fs.existsSync(path.join(at(again), 'task.md')));
});

test('a file that another program holds open leaves a deletion that can be finished later', { skip: process.platform !== 'win32' && 'only Windows blocks this' }, async (t) => {
  const { dir } = setup(t);
  const id = record(dir, 1, { state: 'done' }, { 'result.md': 'ok' });
  const file = path.join(dir, '.delegate', id, 'result.md');
  // Shared for renaming but not for deleting is how many viewers open a file.
  const left = path.join(dir, '.delegate', `deleted-${id}`);
  const holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$f = [IO.File]::Open($env:HELD, 'Open', 'Read', 'Read'); 'held'; Start-Sleep 60`], { env: { ...process.env, HELD: path.join(left, 'result.md') } });
  fs.renameSync(path.dirname(file), left); // the state right after the move
  await new Promise(r => holder.stdout.once('data', r));
  const first = finishDeletions(dir, [id]);
  holder.kill();
  await new Promise(r => holder.once('exit', r));
  assert.deepEqual([first.deleted, first.pending.map(p => p.id), unfinishedDeletions(dir)], [[], [id], [id]]);
  assert.deepEqual(finishDeletions(dir, [id]).deleted, [id]);
  assert.ok(!fs.existsSync(left));
});

test('the panel always gets the tasks that are under way, however old they are', async (t) => {
  const project = setup(t);
  const other = path.join(project.root, 'other');
  fs.mkdirSync(other);
  const plugin = await connectAs(project, [project.dir, other]);
  const state = async (folder, keep) => (await plugin.call('panel_state', { folder, keep })).structuredContent;
  const named = (dir, n, status) => { const id = `2026${String(n + 1000)}120000-${n.toString(16).padStart(4, '0')}`; const from = record(dir, n, status); fs.renameSync(path.join(dir, '.delegate', from), path.join(dir, '.delegate', id)); return id; };
  const running = named(project.dir, 0, { state: 'running', pid: process.pid });
  const web = named(project.dir, 1, { state: 'web', worker: 'web' });
  const odd = named(project.dir, 2, '{');
  let made = 0;
  for (const newer of [0, 29, 30, 31, 40]) {
    while (made < newer) named(project.dir, 10 + made++, { state: ['done', 'failed', 'cancelled'][made % 3] });
    const s = await state(project.dir); // made by another program, after the first look
    assert.deepEqual(s.tasks.slice(0, 2).map(x => [x.id, x.state]), [[running, 'running'], [web, 'web']], `${newer} newer ones`);
    assert.equal(s.tasks.length, 3 + Math.min(newer, 30));
    assert.equal(new Set(s.tasks.map(x => x.id)).size, s.tasks.length, 'each once');
    assert.equal(s.tasks.filter(x => x.id === odd)[0].state, 'unreadable');
    const rest = s.tasks.slice(2).map(x => x.id);
    assert.deepEqual(rest, [...rest].sort().reverse(), 'newest first');
    assert.deepEqual((await state(project.dir)).tasks, s.tasks, 'always the same order');
  }
  assert.deepEqual((await state(other)).tasks, []);
  // It finishes: what you look at stays, and the cleanup knows the old ones.
  fs.writeFileSync(path.join(project.dir, '.delegate', running, 'status.json'), JSON.stringify({ state: 'done', started: '2026-01-01T00:00:00.000Z', pid: 0 }));
  assert.equal((await state(project.dir)).tasks.some(x => x.id === running), false);
  assert.equal((await state(project.dir, [running])).tasks.find(x => x.id === running).state, 'done');
  const finished = (await plugin.call('panel_finished', { folder: project.dir })).structuredContent;
  assert.deepEqual([finished.ids.length, finished.active, finished.unreadable], [41, 1, 1]);
  // A second plugin, as after a restart of Antigravity, finds the same.
  const fresh = await connectAs(project, [project.dir]);
  assert.equal((await fresh.call('panel_state')).structuredContent.tasks[0].id, web);
});

test('a task remembers what was filled in, and nothing it can read again elsewhere', async (t) => {
  const project = setup(t, `answer('ok');`);
  const { dir } = project;
  const plugin = await connectAs(project, [dir]);
  const git = (...args) => assert.equal(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: dir }).status, 0, args.join(' '));
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'x', '--allow-empty');
  fs.writeFileSync(path.join(dir, 'new.js'), 'let unique_content_of_the_change = 1;');
  fs.writeFileSync(path.join(dir, 'build.log'), 'Error: unique_content_of_the_log');
  const start = async (tool, args) => {
    const { id } = (await plugin.call(tool, args)).structuredContent.task;
    const status = fs.readFileSync(path.join(dir, '.delegate', id, 'status.json'), 'utf8');
    assert.doesNotMatch(status, /unique_content/);
    return [JSON.parse(status).form, (await plugin.call('panel_form', { id })).structuredContent, JSON.parse(status).state];
  };
  let [form, read, state] = await start('delegate_task', { task: 'first line\nsecond', kind: 'search', worker: 'codex' });
  assert.deepEqual([form, state], [{ source: 'task', worker: 'codex', kind: 'search' }, 'done'], 'kept while the worker writes its own news');
  assert.deepEqual([read.text, read.missing], ['first line\nsecond', []]);
  [form] = await start('delegate_review', { focus: 'the cart', worker: 'auto' });
  assert.deepEqual(form, { source: 'review', worker: 'auto', kind: 'review', text: 'the cart' });
  [form, read] = await start('delegate_log', { log: 'build.log', question: 'why?', worker: 'codex' });
  assert.deepEqual([form, read.text, read.log], [{ source: 'log', worker: 'codex', kind: 'log', text: 'why?', log: 'build.log' }, 'why?', 'build.log']);
  [form, read] = await start('panel_web', { source: 'task', kind: 'think', task: 'x', files: ['new.js'] });
  assert.deepEqual([form, read.files], [{ source: 'task', worker: 'web', kind: 'think', files: ['new.js'] }, ['new.js']]);
  // Whatever a damaged or foreign record says, only plain values come back.
  const odd = record(dir, 9, { state: 'failed', form: { source: 'log', text: { a: 1 }, log: ['x'], files: 'y', worker: 5 } });
  read = (await plugin.call('panel_form', { id: odd })).structuredContent;
  assert.deepEqual(read, { source: 'log', kind: '', text: '', missing: [] });
});

test('a worker that writes endlessly does not fill the memory, and a noisy one still answers', async (t) => {
  const { dir } = setup(t);
  const node = (code, opts) => runProcess(process.execPath, ['-e', code], { cwd: dir, timeoutMs: 60000, ...opts });
  const noisy = await node(`
for (let i = 0; i < 40; i++) process.stdout.write(JSON.stringify({ type: 'tool', text: 'x'.repeat(1e6) }) + '\\n');
process.stdout.write(JSON.stringify({ type: 'text', part: 'Grüße 👋' }) + '\\n');
for (let i = 0; i < 30; i++) process.stderr.write('e'.repeat(1e5) + '\\n');
process.stderr.write('the real reason');`, { keep: /"type":"text"/ });
  assert.deepEqual(JSON.parse(noisy.stdout), { type: 'text', part: 'Grüße 👋' });
  assert.ok(noisy.stderr.length < 1e6 && noisy.stderr.endsWith('the real reason'));
  const endless = await node(`const s = 'y'.repeat(1e6); (function go() { process.stdout.write(s, go); })();`);
  assert.match(endless.gaveUp, /far more than an answer/);
  assert.ok(endless.stdout.length < 40e6);
});

test('only one task waits for a copied answer, also across projects', async (t) => {
  const project = setup(t);
  const other = path.join(project.root, 'other');
  fs.mkdirSync(other);
  for (const d of [project.dir, other]) fs.writeFileSync(path.join(d, 'a.txt'), 'one');
  // Stands in for the clipboard: the answer "copied" is whatever this file holds.
  const clip = path.join(project.root, 'clipboard.txt');
  const stub = path.join(project.root, 'clipboard.js');
  fs.writeFileSync(stub, `if (/server\\.js$/.test(process.argv[1] || '')) { const w = require(${JSON.stringify(path.join(__dirname, '..', 'webchat.js'))}); const fs = require('fs');
w.watchForAnswer = (id, done) => { const timer = setInterval(() => { let text = ''; try { text = fs.readFileSync(${JSON.stringify(clip)}, 'utf8'); } catch {}
  if (text === 'EXPIRE') { clearInterval(timer); done(''); } else if (w.isAnswer(text, id)) { clearInterval(timer); done(text); } }, 50); return () => clearInterval(timer); }; }`);
  const plugin = await connectAs(project, [project.dir, other], { NODE_OPTIONS: `--require "${stub.replace(/\\/g, '/')}"` });
  const key = /PANEL_KEY = '([0-9a-f]{32})'/.exec((await plugin.request('resources/read', { uri: 'ui://quotabridge/panel.html' })).contents[0].text)[1];
  const make = async folder => (await plugin.call('panel_web', { folder, task: 'x', files: ['a.txt'] })).structuredContent.task.id;
  const wait = (folder, id) => plugin.call('panel_web_open', { folder, id, wait: true });
  const waiting = async folder => (await plugin.call('panel_state', { folder, key })).structuredContent.watching?.id;
  const state = async (folder, id) => (await plugin.call('delegate_result', { folder, id, wait_seconds: 0 })).structuredContent.task.state;
  const copy = async (text) => { fs.writeFileSync(clip, text); await new Promise(r => setTimeout(r, 300)); };
  const [a, b, c, b2] = [await make(project.dir), await make(project.dir), await make(other), await make(other)];
  await wait(project.dir, a);
  assert.equal(await waiting(other), a, 'seen from another project');
  await wait(other, c);
  await copy(`old\nQuotaBridge answer ${a}`);
  assert.deepEqual([await waiting(project.dir), await state(project.dir, a)], [c, 'web'], 'c replaced a');
  await plugin.call('panel_web_stop');
  await copy(`late\nQuotaBridge answer ${c}`);
  assert.deepEqual([await waiting(other), await state(other, c)], [undefined, 'web'], 'nothing is taken after stopping');
  await wait(other, c);
  await copy(`now\nQuotaBridge answer ${c}`);
  assert.deepEqual([await waiting(other), await state(other, c)], [undefined, 'done']);
  await wait(project.dir, a);
  // Asking for files or the folder, without "wait", leaves the waiting alone. So does a stop meant for an earlier one.
  const open = (await plugin.call('panel_web_open', { folder: project.dir, id: b, open: 'nothing' })).structuredContent;
  assert.deepEqual([open.watching.id, open.replaced], [a, null]);
  const old = open.watching.token;
  const next = (await wait(other, b2)).structuredContent;
  // The plugin expands short Windows paths such as RUNNER~1 to the native project path.
  assert.deepEqual([next.replaced.id, next.replaced.folder, next.watching.id, next.watching.title], [a, fs.realpathSync.native(project.dir), b2, 'x']);
  assert.equal((await plugin.call('panel_web_stop', { token: old })).structuredContent.watching.id, b2, 'the late stop was for a');
  assert.equal((await plugin.call('panel_web_stop', { token: next.watching.token })).structuredContent.watching, null);
  await wait(project.dir, a);
  await copy('EXPIRE');
  assert.equal(await waiting(project.dir), undefined);
  fs.rmSync(clip);
  await wait(project.dir, a);
  await plugin.call('panel_web_answer', { folder: project.dir, id: a, answer: 'by hand' });
  assert.equal(await waiting(project.dir), undefined, 'answered by hand');
  await wait(project.dir, b);
  await plugin.call('panel_delete', { folder: project.dir, key, ids: [b], waiting: true });
  assert.equal(await waiting(project.dir), undefined, 'deleted');
});

test('a task shows its step and model while it runs, and which plans were tried first', async (t) => {
  const { dir, run } = setup(t, `fs.copyFileSync(require('path').join(process.cwd(), '.delegate', fs.readdirSync('.delegate').filter(d => /^\\d/.test(d))[0], 'status.json'), '../seen.json'); console.error('limit reached'); process.exit(1);`,
    `emit({ type: 'text', part: { messageID: 'm', text: 'from opencode' } });`);
  assert.equal(run(['run', '--for', 'think', 'x']).status, 0);
  const seen = JSON.parse(fs.readFileSync(path.join(dir, '..', 'seen.json'), 'utf8'));
  assert.deepEqual([seen.state, seen.step, seen.worker], ['running', 'working', 'codex']);
  const [task] = listTasks(dir);
  assert.deepEqual([task.state, task.worker, task.kind, task.step], ['done', 'opencode', 'think', '']);
  assert.equal(task.tried.length, 1);
  assert.match(`${task.tried[0].worker}: ${task.tried[0].error}`, /^codex: .*exit code 1/);
});

test('an incomplete copy of the plugin is noticed during install, and setup shows its version', (t) => {
  const { root, home, run } = setup(t);
  assert.match(run(['setup']).stdout, /Antigravity plugin: not installed/);
  assert.match(run(['install', 'antigravity']).stdout, /Installed version \d/);
  assert.match(run(['setup']).stdout, /Antigravity plugin: [\w.-]+, up to date/);
  const manifest = path.join(home, '.gemini', 'config', 'plugins', 'quotabridge', 'plugin.json');
  fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, 'utf8')), version: '0.9.0' }));
  assert.match(run(['setup']).stdout, /Antigravity plugin: 0\.9\.0, but this folder has .*install antigravity/);
  // A download with a damaged file.
  const broken = path.join(root, 'broken');
  for (const f of ['quotabridge.js', 'delegate.js', 'auto.js', 'tasks.js', 'routes.js', 'webchat.js', 'safe-run.js', 'history.js', 'setup.js', 'package.json', 'LICENSE', 'antigravity', 'skills']) fs.cpSync(path.join(__dirname, '..', f), path.join(broken, f), { recursive: true });
  fs.writeFileSync(path.join(broken, 'antigravity', 'server.js'), 'throw new Error("half a file")');
  const res = spawnSync(process.execPath, [path.join(broken, 'quotabridge.js'), 'install', 'antigravity'], { encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home } });
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /not installed completely .*half a file.*run this again/);
});

test('setup says when OpenCode is too old', (t) => {
  const { root, run } = setup(t, '', ';');
  const fake = path.join(root, 'bin', 'opencode-fake.js');
  fs.writeFileSync(fake, fs.readFileSync(fake, 'utf8').replace('v2.5.1', '1.14.3'));
  assert.match(run(['setup']).stdout, /\[update\] +OpenCode[^]*version 2 or newer/);
});
