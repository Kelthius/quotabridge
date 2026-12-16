'use strict';

/**
 * Hands one task to another AI subscription on this machine and returns a short answer.
 *
 * It only starts the official command-line apps (Antigravity `agy`, Codex, OpenCode, Claude Code)
 * with the login you already have. It never reads, stores, or forwards their credentials.
 * One exception, only if you set it yourself: OPENCODE_API_KEY is sent to opencode.ai to read
 * what is left of an OpenCode Go plan.
 * Guide: docs/DELEGATION.md
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const { reviewTask, logTask, checkReferences, hasSecretFiles } = require('./tasks');

const IS_WIN = process.platform === 'win32';
const WORK_DIR = '.delegate';
const MAX_PRINTED_CHARS = 6000;
const MAX_ARG_CHARS = 20000;
const MIN_REMAINING = 0.05;
const WINDOW_MS = { weekly: 7 * 24 * 3600e3, '5h': 5 * 3600e3 };
// With one of these set, the CLIs may bill an API account instead of using the subscription.
const API_KEY_VARS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY'];

const WORKERS = {
  gemini: { bin: 'agy', label: 'Antigravity: Gemini models', group: /^gemini/ },
  'agy-claude': { bin: 'agy', label: 'Antigravity: Claude and GPT models', group: /^3p/ },
  codex: { bin: 'codex', label: 'Codex: ChatGPT plan' },
  opencode: { bin: 'opencode', label: 'OpenCode: Go plan', group: /^go-/ },
  claude: { bin: 'claude', label: 'Claude Code: Claude plan' }
};

class UsageError extends Error {}

const HELP = `Usage:
  node quotabridge.js serve [folder]         Connect a web AI to a project folder (serve --help)
  node quotabridge.js quota                  Show which subscriptions are ready and what is left
  node quotabridge.js run [options] "task"   Give a task to another subscription
  node quotabridge.js review ["focus"]       Let another subscription review your uncommitted changes
  node quotabridge.js log <file> ["question"]  Let another subscription explain a log file
  node quotabridge.js web "task"             Prepare a task for a web chat connected through QuotaBridge
  node quotabridge.js collect <id>           Print the answer of an earlier task
  node quotabridge.js install <claude|antigravity|codex|opencode>
                                             Add the "delegate" skill (Antigravity: a plugin with a panel)

Options for run, review, and log:
  --to <${Object.keys(WORKERS).join('|')}|auto>   Who does it (default: auto)
  --not <worker>     Leave a worker out of auto (repeatable)
  --write            Allow file edits (default: read-only)
  --file <path>      Read the task from a file ("-" reads standard input)
  --dir <folder>     Project folder (default: current folder)
  --model <id>       Exact model id, with --to
  --timeout <min>    Stop after this many minutes (default: 15)`;

// --- Starting programs -----------------------------------------------------

/** Apps started from the desktop often get a shorter PATH than a terminal does. */
function searchDirs() {
  const home = os.homedir();
  const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  return [
    ...(process.env.PATH || process.env.Path || '').split(path.delimiter),
    path.join(home, '.local', 'bin'),
    ...(IS_WIN
      ? [path.join(local, 'agy', 'bin'), path.join(local, 'Programs', 'OpenAI', 'Codex', 'bin'), path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'npm')]
      : ['/opt/homebrew/bin', '/usr/local/bin'])
  ];
}

function findBin(name) {
  for (const dir of searchDirs()) {
    if (!dir) continue;
    for (const ext of IS_WIN ? ['.exe', '.cmd'] : ['']) {
      const file = path.join(dir, name + ext);
      try {
        if (!fs.statSync(file).isFile()) continue;
        if (!IS_WIN) fs.accessSync(file, fs.constants.X_OK);
        return file;
      } catch {}
    }
  }
  return '';
}

function childEnv() {
  const env = { ...process.env, QUOTABRIDGE_DELEGATED: '1' };
  for (const key of Object.keys(env)) {
    if (API_KEY_VARS.includes(key) || /^CLAUDE_?CODE|^ELECTRON_RUN_AS_NODE$/.test(key)) delete env[key];
  }
  return env;
}

/** Windows `.cmd` launchers need cmd.exe. Only fixed, checked arguments ever reach one. */
function commandLine(bin, args) {
  if (!/\.cmd$/i.test(bin)) return { file: bin, args, opts: {} };
  for (const a of args) {
    if (!/^[\w.\-/\\:=,]*$/.test(a)) throw new Error(`Unsafe argument for ${path.basename(bin)}: ${a}`);
  }
  return {
    file: process.env.ComSpec || 'cmd.exe',
    args: ['/d', '/s', '/c', `""${bin}" ${args.join(' ')}"`],
    opts: { windowsVerbatimArguments: true }
  };
}

function runProcess(bin, args, { cwd, input = '', timeoutMs, env = {} }) {
  return new Promise((resolve) => {
    let cmd;
    try { cmd = commandLine(bin, args); } catch (e) { resolve({ code: -1, timedOut: false, stdout: '', stderr: e.message }); return; }
    const child = spawn(cmd.file, cmd.args, {
      cwd, env: { ...childEnv(), ...env }, windowsHide: true, detached: !IS_WIN, stdio: ['pipe', 'pipe', 'pipe'], ...cmd.opts
    });
    const out = [];
    const err = [];
    let timedOut = false;
    const stop = () => {
      if (IS_WIN) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
      else { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }
    };
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
    const onSignal = () => { stop(); process.exit(130); };
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
    const done = (code, failure) => {
      clearTimeout(timer);
      process.removeListener('SIGINT', onSignal);
      process.removeListener('SIGTERM', onSignal);
      resolve({ code, timedOut, stdout: Buffer.concat(out).toString('utf8'), stderr: failure || Buffer.concat(err).toString('utf8') });
    };
    child.stdout.on('data', d => out.push(d));
    child.stderr.on('data', d => err.push(d));
    child.on('error', e => done(-1, e.message));
    child.on('close', code => done(code));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

function parseJson(text) {
  try { return JSON.parse(text); } catch { return null; }
}

// --- Quota -----------------------------------------------------------------

/** Remaining quota per Antigravity pool, or null when it cannot be read. */
async function readAgyQuota() {
  const bin = findBin('agy');
  if (!bin) return null;
  const res = await runProcess(bin, ['usage', '--json'], { cwd: process.cwd(), timeoutMs: 45000 });
  const groups = parseJson(res.stdout)?.command?.data?.groups;
  if (!Array.isArray(groups)) return null;
  return groups.flatMap(g => g.buckets || []);
}

/** OpenCode Go reports what is used, as a whole percentage per limit. */
function goBuckets(usage) {
  return Object.entries({ rolling: '5h', weekly: 'weekly', monthly: 'monthly' }).flatMap(([key, window]) => {
    const limit = usage?.[key];
    if (typeof limit?.percent !== 'number') return [];
    const left = limit.status === 'rate-limited' ? 0 : Math.max(0, 1 - limit.percent / 100);
    return [{ id: `go-${window}`, window, remaining_fraction: left, reset_time: limit.resetsAt }];
  });
}

/** Documented at https://opencode.ai/docs/go/. Needs your own key; without one nothing is sent. */
async function readGoQuota() {
  if (!process.env.OPENCODE_API_KEY || !findBin('opencode')) return [];
  try {
    const res = await fetch('https://opencode.ai/inference/go/v1/usage', {
      headers: { Authorization: `Bearer ${process.env.OPENCODE_API_KEY}` }, redirect: 'error', signal: AbortSignal.timeout(10000)
    });
    return res.ok ? goBuckets((await res.json()).usage) : [];
  } catch { return []; }
}

async function readQuota() {
  const [agy, go] = await Promise.all([readAgyQuota(), readGoQuota()]);
  return [...(agy || []), ...go];
}

/**
 * `left` is the tightest limit. `pace` compares what is left with the time until the
 * weekly reset: above 1 means quota would expire unused, so that pool should go first.
 */
function poolState(buckets, group, now = Date.now()) {
  const mine = (buckets || []).filter(b => group.test(b.id) && typeof b.remaining_fraction === 'number');
  if (!mine.length) return null;
  const weekly = mine.find(b => b.window === 'weekly');
  const untilReset = weekly && Date.parse(weekly.reset_time) - now;
  const timeLeft = untilReset > 0 ? Math.min(1, untilReset / WINDOW_MS.weekly) : 1;
  return {
    left: Math.min(...mine.map(b => b.remaining_fraction)),
    pace: weekly ? weekly.remaining_fraction / timeLeft : 1,
    buckets: mine
  };
}

/** Order for `auto`: pools with quota to spare, then Codex, then the rest, Claude last. */
const FIXED_SCORE = { codex: 1, opencode: 0.5, claude: -1 };
function rankWorkers({ installed, buckets, exclude = [], now }) {
  const scored = [];
  for (const [name, w] of Object.entries(WORKERS)) {
    if (!installed.includes(w.bin) || exclude.includes(name)) continue;
    const state = w.group ? poolState(buckets, w.group, now) : null;
    if (state && state.left < MIN_REMAINING) continue;
    scored.push({ name, score: state ? state.pace : FIXED_SCORE[name] ?? 0 });
  }
  return scored.sort((a, b) => b.score - a.score).map(s => s.name);
}

/** Why there is no percentage to show for this worker. */
function quotaNote(name, w, installed, state) {
  if (!installed) return `Not installed ("${w.bin}" not found)`;
  if (state) return '';
  if (w.bin === 'agy') return 'Quota could not be read. Run "agy" once and sign in';
  if (name !== 'opencode') return 'Installed. Its quota is only shown in the app itself';
  return process.env.OPENCODE_API_KEY ? 'Quota could not be read. Check OPENCODE_API_KEY' : 'Installed. To see what is left, set OPENCODE_API_KEY';
}

/** What the quota command and the Antigravity panel show. */
async function getOverview(exclude = hostWorker()) {
  const buckets = await readQuota();
  const workers = Object.entries(WORKERS).map(([name, w]) => {
    const installed = !!findBin(w.bin);
    const state = installed && w.group ? poolState(buckets, w.group) : null;
    return {
      name, label: w.label, installed, note: quotaNote(name, w, installed, state),
      limits: state ? state.buckets.map(x => ({ window: x.window, left: x.remaining_fraction, resets: x.reset_time || null })) : []
    };
  });
  return { workers, order: rankWorkers({ installed: installedBins(), buckets, exclude }) };
}

function describeOverview({ workers, order }) {
  const lines = [];
  for (const w of workers) {
    lines.push(`${w.name.padEnd(11)} ${w.label}`);
    if (w.note) lines.push(`            ${w.note}`);
    for (const l of w.limits) {
      lines.push(`            ${Math.round(l.left * 100)}% of the ${l.window} limit left${l.resets ? `, resets ${new Date(l.resets).toLocaleString()}` : ''}`);
    }
  }
  lines.push('', `auto would try: ${order.join(', then ') || 'nothing (no worker available)'}`);
  return lines.join('\n');
}

const installedBins = () => [...new Set(Object.values(WORKERS).map(w => w.bin))].filter(findBin);
// Called from Claude Code, sending work to Claude Code would save nothing.
const hostWorker = () => (process.env.CLAUDECODE ? ['claude'] : []);

// --- Tasks -----------------------------------------------------------------

const ID_RE = /^\d{14}-[0-9a-f]{4}$/;

/** `attachment` is a file the task needs, such as a diff. The text calls its folder {{TASK_DIR}}. */
function createTask(dir, text, status, attachment) {
  const base = path.join(dir, WORK_DIR);
  fs.mkdirSync(base, { recursive: true });
  const ignore = path.join(base, '.gitignore');
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n');
  const id = new Date().toISOString().slice(0, 19).replace(/\D/g, '') + '-' + crypto.randomBytes(2).toString('hex');
  fs.mkdirSync(path.join(base, id));
  const task = taskAt(dir, id);
  if (attachment) {
    fs.writeFileSync(path.join(dir, task.rel, attachment.name), attachment.content);
    text = text.replaceAll('{{TASK_DIR}}', task.rel);
  }
  fs.writeFileSync(path.join(dir, task.rel, 'task.md'), text);
  saveStatus(task, { started: new Date().toISOString(), pid: process.pid, ...status });
  rememberProject(dir);
  return task;
}

function taskAt(dir, id) {
  if (!ID_RE.test(id || '')) throw new UsageError('A task id looks like 20260131120000-1a2b');
  const rel = `${WORK_DIR}/${id}`;
  return { id, rel, dir, resultFile: path.join(dir, rel, 'result.md') };
}

function readJsonFile(file) {
  try { return parseJson(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/** Every task keeps its progress in status.json, so other programs can follow it. */
function saveStatus(task, patch) {
  const file = path.join(task.dir, task.rel, 'status.json');
  fs.writeFileSync(file, JSON.stringify({ ...readJsonFile(file), ...patch }, null, 2) + '\n');
}

function isRunning(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function readTask(dir, id, full = false) {
  const task = taskAt(dir, id);
  const read = name => { try { return fs.readFileSync(path.join(dir, task.rel, name), 'utf8'); } catch { return ''; } };
  const status = readJsonFile(path.join(dir, task.rel, 'status.json')) || {};
  const result = read('result.md');
  let state = String(status.state || '');
  if (state === 'running' && !isRunning(status.pid)) state = 'stopped';
  if (!state || state === 'web') state = result ? 'done' : state || 'stopped';
  const text = read('task.md');
  return {
    id, state, write: typeof status.write === 'boolean' ? status.write : null, // null: not recorded
    worker: String(status.worker || ''), model: String(status.model || ''), error: String(status.error || ''), files: String(status.files || ''),
    started: String(status.started || id.replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d).*/, '$1-$2-$3T$4:$5:$6Z')), seconds: Number(status.seconds) || 0,
    tokens: status.tokens || null, references: status.references || null,
    task: full ? text : text.trim().split('\n')[0].slice(0, 200),
    ...(full ? { result } : {})
  };
}

function listTasks(dir, limit = 30) {
  let names = [];
  try { names = fs.readdirSync(path.join(dir, WORK_DIR)); } catch {}
  return names.filter(n => ID_RE.test(n)).sort().reverse().slice(0, limit).map(id => readTask(dir, id));
}

// --- Recently used projects (offered in the Antigravity panel) ---------------

const projectsFile = () => path.join(process.env.QUOTABRIDGE_HOME || path.join(os.homedir(), '.quotabridge'), 'projects.json');

function recentProjects() {
  const list = readJsonFile(projectsFile());
  return (Array.isArray(list) ? list : []).filter(d => typeof d === 'string' && fs.existsSync(d));
}

function rememberProject(dir) {
  try {
    fs.mkdirSync(path.dirname(projectsFile()), { recursive: true, mode: 0o700 });
    fs.writeFileSync(projectsFile(), JSON.stringify([dir, ...recentProjects().filter(d => d !== dir)].slice(0, 10), null, 2) + '\n', { mode: 0o600 });
  } catch {} // only a convenience; never a reason to fail a task
}

function buildBrief(task, write) {
  return [
    'You are doing one delegated task for another AI agent, which will check your work. Nobody can answer questions, so state any assumption you make.',
    write
      ? 'You may edit files inside this project. Change only what the task needs. Do not commit, push, install packages, or delete unrelated files.'
      : 'This is read-only. Do not change, create, or delete any file. Give the answer itself in your reply, not a plan or a link to a file.',
    'Do not open .env files, private keys, or other credentials.',
    'Keep the reply short: the result first, then file paths with line numbers as evidence, then anything you could not verify.',
    '', 'TASK', task
  ].join('\n');
}

async function pickModel(bin, name) {
  const { stdout } = await runProcess(bin, ['models'], { cwd: process.cwd(), timeoutMs: 45000 });
  const ids = stdout.split(/\r?\n/).map(l => l.split(/\s/)[0]).filter(id => /^[\w.-]+$/.test(id));
  const wanted = name === 'gemini' ? [/^gemini-\d.*-medium$/, /^gemini-\d/] : [/^claude-sonnet.*-medium$/, /^(claude|gpt)-/];
  for (const re of wanted) {
    const hit = ids.find(id => re.test(id));
    if (hit) return hit;
  }
  throw new Error(`"agy models" lists no model for ${name}`);
}

/** Runs one worker. Resolves to { ok, text, error, model }. */
/**
 * OpenCode starts from "everything is allowed", and a project may ship its own opencode.json.
 * So the worker gets its own agent that may only do what is listed, and project settings are off.
 * Its search would show lines from .env, so a project with such files gets no search.
 * The last matching rule wins. Git settings and hooks can run commands, so .git is never editable.
 */
function openCodeEnv(write, search) {
  const rule = (action, resource, effect) => ({ action, resource, effect });
  const permissions = [
    rule('*', '*', 'deny'),
    ...['read', 'glob', ...(search ? ['grep'] : []), ...(write ? ['edit'] : [])].map(a => rule(a, '*', 'allow')),
    rule('external_directory', '*', 'deny'),
    ...['*.env', '*.env.*', '*.pem', '*.key'].flatMap(f => [rule('read', f, 'deny'), rule('edit', f, 'deny')]),
    ...['.git', '.git/*', '*/.git', '*/.git/*'].map(f => rule('edit', f, 'deny'))
  ];
  return {
    OPENCODE_DISABLE_PROJECT_CONFIG: '1',
    OPENCODE_CONFIG_CONTENT: JSON.stringify({ permissions, agents: { quotabridge: { mode: 'primary', permissions } } })
  };
}

async function pickGoModel(bin) {
  const version = await runProcess(bin, ['--version'], { cwd: os.homedir(), timeoutMs: 30000 });
  // Version 1 has other permission names and would ignore the rules above.
  if (!(Number(version.stdout.match(/(\d+)\.\d+/)?.[1]) >= 2)) throw new Error('OpenCode 2 or newer is needed. Run "opencode upgrade"');
  const { stdout } = await runProcess(bin, ['models'], { cwd: os.homedir(), timeoutMs: 45000, env: openCodeEnv(false) });
  // "free" and "contributor" models may use requests for training.
  const ids = stdout.split(/\r?\n/).map(l => l.trim()).filter(id => /^opencode-go\/[\w.-]+$/.test(id) && !/free|contributor/.test(id));
  const hit = [/deepseek-v[\d.]+-pro$/, /glm-[\d.]+$/, /./].map(re => ids.find(id => re.test(id))).find(Boolean);
  if (!hit) throw new Error('No OpenCode Go models found. Run "opencode auth login" and choose OpenCode Go');
  return hit;
}

const jsonLines = (text) => text.split(/\r?\n/).map(parseJson).filter(Boolean);

/** `used` is what the worker read and wrote; repeated reading from its cache is counted apart. */
const countTokens = (fresh, output, cached) => {
  const used = (fresh || 0) + (output || 0);
  return used > 0 ? { used, cached: cached || 0 } : null;
};

async function runWorker(name, task, { write, model, timeoutMs }) {
  const bin = findBin(WORKERS[name].bin);
  if (!bin) return { ok: false, text: '', error: `"${WORKERS[name].bin}" is not installed` };
  const opts = { cwd: task.dir, timeoutMs };
  let res;
  let text = '';
  let failed = '';
  let tokens = null;
  if (WORKERS[name].bin === 'agy') {
    try { model = model || await pickModel(bin, name); } catch (e) { return { ok: false, text: '', error: e.message }; }
    // Long briefs do not fit on a Windows command line, so point at a file instead.
    // Without a person to ask, Antigravity refuses shell commands and can end with no answer.
    let prompt = `The project folder is ${task.dir}. Open files by their full path with your file viewing${write ? ' and editing' : ''} tools. Never use run_command: it is blocked in this run.\n${task.brief}`;
    if (prompt.length > MAX_ARG_CHARS) {
      fs.writeFileSync(path.join(task.dir, task.rel, 'brief.md'), prompt);
      prompt = `Read ${task.rel}/brief.md completely and follow it.`;
    }
    res = await runProcess(bin, ['--mode', write ? 'accept-edits' : 'plan', '--output-format', 'json', '--model', model, '-p', prompt], opts);
    const json = parseJson(res.stdout);
    text = json?.response || '';
    tokens = countTokens(json?.usage?.input_tokens, json?.usage?.output_tokens, json?.usage?.cache_read_tokens);
    if (!json || json.status !== 'SUCCESS') failed = json?.error?.message || json?.error || json?.status || 'no readable answer';
  } else if (name === 'codex') {
    res = await runProcess(bin, [
      'exec', '--sandbox', write ? 'workspace-write' : 'read-only', '--skip-git-repo-check', '--color', 'never', '--json',
      ...(model ? ['--model', model] : []), '--output-last-message', `${task.rel}/codex.md`, '-'
    ], { ...opts, input: task.brief });
    try { text = fs.readFileSync(path.join(task.dir, task.rel, 'codex.md'), 'utf8'); } catch {}
    const events = jsonLines(res.stdout);
    const u = events.findLast(e => e.type === 'turn.completed')?.usage;
    tokens = countTokens(u?.input_tokens - (u?.cached_input_tokens || 0), u?.output_tokens, u?.cached_input_tokens);
    const problem = events.findLast(e => e.type === 'turn.failed' || e.type === 'error');
    if (res.code !== 0 && problem) failed = String(problem.error?.message || problem.message || 'failed').slice(0, 400);
  } else if (name === 'opencode') {
    try { model = !model ? await pickGoModel(bin) : model.includes('/') ? model : `opencode-go/${model}`; } catch (e) { return { ok: false, text: '', error: e.message }; }
    // Started without the shared background service, which would not see these settings.
    res = await runProcess(bin, ['run', '--standalone', '--archived', '--format', 'json', '--agent', 'quotabridge', '--model', model],
      { ...opts, input: task.brief, env: openCodeEnv(write, !hasSecretFiles(task.dir)) });
    const events = jsonLines(res.stdout);
    const answers = events.filter(e => e.type === 'text' && e.part?.text);
    text = answers.filter(e => e.part.messageID === answers.at(-1).part.messageID).map(e => e.part.text).join('\n');
    const sum = pick => events.reduce((n, e) => n + (e.type === 'step_finish' && pick(e.part?.tokens || {}) || 0), 0);
    tokens = countTokens(sum(t => t.input + (t.cache?.write || 0)), sum(t => t.output + (t.reasoning || 0)), sum(t => t.cache?.read));
    const problem = events.findLast(e => e.type === 'error');
    if (problem) failed = String(problem.error?.message || 'failed').slice(0, 400);
  } else {
    res = await runProcess(bin, [
      '-p', '--output-format', 'json', ...(model ? ['--model', model] : []),
      ...(write ? ['--permission-mode', 'acceptEdits'] : ['--disallowedTools', 'Edit,Write,NotebookEdit,Bash,PowerShell'])
    ], { ...opts, input: task.brief });
    const json = parseJson(res.stdout);
    text = json?.result || '';
    const u = json?.usage;
    tokens = countTokens(u?.input_tokens + (u?.cache_creation_input_tokens || 0), u?.output_tokens, u?.cache_read_input_tokens);
    if (!json || json.is_error) failed = text || 'no readable answer';
  }
  if (res.timedOut) failed = 'timed out';
  else if (!failed && res.code !== 0) failed = `exit code ${res.code}`;
  else if (!failed && !text.trim()) failed = 'empty answer';
  const detail = res.stderr.trim().split(/\r?\n/).slice(-3).join(' ').slice(0, 400);
  return { ok: !failed, text, model, tokens, error: failed ? `${failed}${detail ? ` (${detail})` : ''}` : '' };
}

/** Content fingerprint of the working tree, so any change a worker makes is noticed. */
function treeState(dir) {
  const git = args => spawnSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  const status = git(['status', '--porcelain=v1', '-uall']);
  if (status.status !== 0) return null;
  const untracked = git(['ls-files', '--others', '--exclude-standard', '-z']).stdout.split('\0').filter(Boolean).map(f => {
    try { const st = fs.statSync(path.join(dir, f)); return `${f}|${st.size}|${st.mtimeMs}`; } catch { return f; }
  });
  return { files: status.stdout.trim(), print: [status.stdout, git(['diff', 'HEAD']).stdout, ...untracked].join('\n') };
}

function releaseLock(dir, pid) {
  const file = path.join(dir, WORK_DIR, 'write.lock');
  try { if (Number(fs.readFileSync(file, 'utf8')) === pid) fs.unlinkSync(file); } catch {}
}

/** One writer per project: two agents editing the same files overwrite each other. */
function lockForWriting(dir) {
  const file = path.join(dir, WORK_DIR, 'write.lock');
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(file, String(process.pid), { flag: 'wx' });
      process.once('exit', () => releaseLock(dir, process.pid));
      return;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const pid = Number(fs.readFileSync(file, 'utf8'));
      try { process.kill(pid, 0); } catch (err) {
        if (err.code !== 'EPERM') { fs.unlinkSync(file); continue; }
      }
      throw new Error(`Another --write task (process ${pid}) is still running in this project`);
    }
  }
}

function printResult(task, text) {
  const clipped = text.length > MAX_PRINTED_CHARS;
  console.log(clipped ? text.slice(0, MAX_PRINTED_CHARS) : text.trimEnd());
  if (clipped) console.log(`\n[${text.length - MAX_PRINTED_CHARS} more characters in ${task.rel}/result.md]`);
}

/** One line about what the task cost, and one about its file references. */
function describeChecks({ tokens, references }) {
  const n = v => v.toLocaleString('en');
  return [
    ...(tokens ? [`The worker used ${n(tokens.used)} tokens${tokens.cached ? ` (plus ${n(tokens.cached)} from its cache)` : ''}. The answer is about ${n(tokens.answer)}.`] : []),
    ...(references?.bad.length ? [`WARNING: ${references.bad.length} of ${references.checked} file references do not exist: ${references.bad.join(', ')}`]
      : references?.checked ? [`All ${references.checked} file references exist. Whether the statements are right is for you to check.`] : [])
  ];
}

async function runTask(opts) {
  const { text, dir, write } = opts;
  const task = opts.id ? taskAt(dir, opts.id) : createTask(dir, text, {}, opts.attachment);
  opts.text = readTask(dir, task.id, true).task;
  saveStatus(task, { state: 'running', pid: process.pid, write });
  try {
    return await runWorkers(task, opts);
  } catch (e) {
    saveStatus(task, { state: 'failed', error: e.message });
    throw e;
  }
}

async function runWorkers(task, opts) {
  const { text, dir, write } = opts;
  task.brief = buildBrief(text, write);
  if (write) lockForWriting(dir);
  const before = treeState(dir);
  if (write && !before) console.error('Warning: this folder is not a Git repository, so changes cannot be listed or undone with Git.');
  const candidates = opts.to !== 'auto' ? [opts.to] : rankWorkers({
    installed: installedBins(), buckets: await readQuota(), exclude: [...opts.not, ...hostWorker()]
  });
  if (!candidates.length) throw new Error('No worker is available. Run "node quotabridge.js quota" to see why');

  const errors = [];
  for (const name of candidates) {
    const started = Date.now();
    console.error(`Task ${task.id}: asking ${name} (${write ? 'may edit files' : 'read-only'})…`);
    saveStatus(task, { worker: name });
    const res = await runWorker(name, task, opts);
    const after = treeState(dir);
    const changed = !!before && before.print !== after?.print;
    const seconds = Math.round((Date.now() - started) / 1000);
    const summary = { model: res.model || '', seconds, files: changed ? after?.files || '' : '' };
    if (res.ok) {
      const warning = changed && !write ? 'Files changed during a read-only task' : '';
      const checks = {
        tokens: res.tokens && { ...res.tokens, answer: Math.ceil(res.text.length / 4) },
        references: checkReferences(dir, res.text)
      };
      fs.writeFileSync(task.resultFile, res.text);
      saveStatus(task, { state: 'done', ...summary, ...checks, error: warning });
      printResult(task, res.text);
      console.log(`\n--- ${name}${res.model ? ` (${res.model})` : ''}, ${seconds} s, task ${task.id}`);
      for (const line of describeChecks(checks)) console.log(line);
      if (changed) console.log(`${write ? 'Files now changed in Git (review with "git diff")' : `WARNING: ${warning.toLowerCase()}`}:\n${after?.files || ''}`);
      else if (write && before) console.log('No files were changed.');
      return 0;
    }
    console.error(`${name} failed: ${res.error}`);
    errors.push(`${name}: ${res.error}`);
    // A half-finished edit must be looked at, not continued by a second agent.
    if (changed) errors.push('Files changed before it failed, so no other worker was tried');
    saveStatus(task, { ...summary, error: errors.join('\n') });
    if (changed) {
      console.error(`Files changed before it failed, so no other worker was tried:\n${after?.files || ''}`);
      break;
    }
  }
  saveStatus(task, { state: 'failed' });
  return 1;
}

// --- Other commands --------------------------------------------------------

function prepareWeb(dir, text) {
  const task = createTask(dir, text, { state: 'web', pid: 0 });
  console.log(`Task ${task.id} is ready. Paste this into the web chat that is connected to QuotaBridge:

Use the QuotaBridge connector. Read ${task.rel}/task.md and do what it says in this project. Read only the files you need. Write your full answer to ${task.rel}/result.md with write_file, then reply "done".

When it says done: node quotabridge.js collect ${task.id}`);
}

function collect(dir, id) {
  const { rel } = taskAt(dir, id);
  let text;
  try { text = fs.readFileSync(path.join(dir, rel, 'result.md'), 'utf8'); }
  catch { throw new Error(`No answer yet for task ${id} in ${dir}`); }
  printResult({ rel }, text);
}

const SKILL_MARKER = '<!-- installed by quotabridge -->';
const SKILL_DIRS = { claude: ['.claude', 'skills'], codex: ['.agents', 'skills'], antigravity: ['.gemini', 'config', 'skills'], opencode: ['.config', 'opencode', 'skills'] };

function install(app) {
  if (!Object.hasOwn(SKILL_DIRS, app || '')) throw new UsageError('install needs one of: claude, antigravity, codex, opencode');
  const file = path.join(os.homedir(), ...SKILL_DIRS[app], 'delegate', 'SKILL.md');
  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const ours = existing.includes(SKILL_MARKER);
  if (app === 'antigravity') {
    const dir = installAntigravityPlugin();
    if (ours) fs.rmSync(path.dirname(file), { recursive: true }); // replaced by the skill inside the plugin
    console.log(`Installed ${dir}\nRestart Antigravity. In the desktop app, open Plugins > QuotaBridge, or type "/delegate …" in a chat.`);
    return;
  }
  if (existing && !ours) throw new Error(`${file} already exists and is not ours. Nothing was changed`);
  const skill = fs.readFileSync(path.join(__dirname, 'skills', 'delegate', 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n')
    .replaceAll('{{DELEGATE}}', `node "${path.join(__dirname, 'quotabridge.js').replace(/\\/g, '/')}"`)
    .replaceAll('{{NOT}}', app);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${skill.trimEnd()}\n\n${SKILL_MARKER}\n`);
  console.log(`Installed ${file}\nStart a new session, then say: "delegate this: …"`);
}

/** Copies a self-contained plugin, so it keeps working when this repository moves. */
function installAntigravityPlugin() {
  const dir = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'quotabridge');
  const source = path.join(__dirname, 'antigravity');
  const manifest = readJsonFile(path.join(source, 'plugin.json'));
  if (fs.existsSync(dir) && readJsonFile(path.join(dir, 'plugin.json'))?.repository !== manifest.repository) {
    throw new Error(`${dir} already exists and is not ours. Nothing was changed`);
  }
  fs.cpSync(source, dir, { recursive: true });
  for (const name of ['delegate.js', 'tasks.js', 'quotabridge.js', 'LICENSE']) fs.copyFileSync(path.join(__dirname, name), path.join(dir, name));
  return dir;
}

function parseArgs(argv) {
  const opts = { to: 'auto', not: [], write: false, dir: process.cwd(), model: '', timeoutMs: 15 * 60000, file: '' };
  const words = [];
  const isWorker = (v) => Object.hasOwn(WORKERS, v);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      if (argv[i + 1] === undefined) throw new UsageError(`${arg} needs a value`);
      return argv[++i];
    };
    if (arg === '--write') opts.write = true;
    else if (arg === '--to') opts.to = value();
    else if (arg === '--not') opts.not.push(value());
    else if (arg === '--file') opts.file = value();
    else if (arg === '--dir') opts.dir = path.resolve(value());
    else if (arg === '--model') opts.model = value();
    else if (arg === '--id') opts.id = value(); // internal: run a task that createTask() already wrote
    else if (arg === '--timeout') opts.timeoutMs = Number(value()) * 60000;
    else if (arg.startsWith('--')) throw new UsageError(`Unknown option ${arg}`);
    else words.push(arg);
  }
  if (opts.to !== 'auto' && !isWorker(opts.to)) throw new UsageError(`Unknown worker "${opts.to}"`);
  for (const n of opts.not) if (!isWorker(n)) throw new UsageError(`Unknown worker "${n}"`);
  if (opts.model && !/^[\w][\w.\-/:]*$/.test(opts.model)) throw new UsageError('Invalid model id');
  if (opts.model && opts.to === 'auto') throw new UsageError('--model needs --to');
  if (!(opts.timeoutMs > 0 && opts.timeoutMs <= 120 * 60000)) throw new UsageError('--timeout must be between 0 and 120 minutes');
  if (!fs.existsSync(opts.dir) || !fs.statSync(opts.dir).isDirectory()) throw new UsageError(`Not a folder: ${opts.dir}`);
  return { opts, words };
}

async function main(argv) {
  const [command, ...rest] = argv;
  if (!command || command === 'help' || command === '--help') { console.log(HELP); return 0; }
  const { opts, words } = parseArgs(rest);
  if (command === 'quota') { console.log(describeOverview(await getOverview())); return 0; }
  if (command === 'collect') { collect(opts.dir, words[0]); return 0; }
  if (command === 'install') { install(words[0]); return 0; }
  if (!['run', 'web', 'review', 'log'].includes(command)) throw new UsageError(`Unknown command "${command}"`);
  // A worker that has the same skill must not pass the task on again.
  if (process.env.QUOTABRIDGE_DELEGATED) throw new Error('This is already a delegated task. Do it directly');
  if (command === 'review' || command === 'log') {
    if (opts.write || opts.file || opts.id) throw new UsageError(`"${command}" does not take --write or --file`);
    if (command === 'log' && !words[0]) throw new UsageError('log needs a file');
    const made = command === 'review' ? reviewTask(opts.dir, words.join(' ')) : logTask(path.resolve(words[0]), words.slice(1).join(' '));
    return runTask({ ...opts, ...made });
  }
  opts.text = opts.id ? readTask(opts.dir, opts.id, true).task : opts.file ? fs.readFileSync(opts.file === '-' ? 0 : opts.file, 'utf8') : words.join(' ');
  if (!opts.text.trim()) throw new UsageError('The task is empty');
  if (command === 'web') { prepareWeb(opts.dir, opts.text); return 0; }
  return runTask(opts);
}

function start(argv) {
  main(argv).then((code) => { process.exitCode = code; }, (err) => {
    console.error(err instanceof UsageError ? `${err.message}\n\n${HELP}` : `Error: ${err.message}`);
    process.exitCode = err instanceof UsageError ? 2 : 1;
  });
}

module.exports = {
  WORKERS, start, poolState, goBuckets, rankWorkers, parseArgs, getOverview, describeOverview, describeChecks, openCodeEnv,
  createTask, readTask, listTasks, saveStatus, taskAt, recentProjects, releaseLock
};
