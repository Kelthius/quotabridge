'use strict';

/**
 * Uses the real panel in an installed Chrome or Edge, with a fake worker behind it.
 * Skipped where there is no such browser, or where Node.js has no WebSocket (before 22).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const browser = [
  ...['ProgramFiles', 'ProgramFiles(x86)'].flatMap(v => process.env[v] ? [path.join(process.env[v], 'Google/Chrome/Application/chrome.exe'), path.join(process.env[v], 'Microsoft/Edge/Application/msedge.exe')] : []),
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
].find(f => fs.existsSync(f));
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Starts a program and waits for a text in its output. */
function startAndRead(cmd, args, options, pattern) {
  const child = spawn(cmd, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
  const found = new Promise((resolve) => {
    let out = '';
    for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { out += d; const m = pattern.exec(out); if (m) resolve(m[0]); });
    child.once('error', () => resolve(''));
    child.once('exit', () => resolve(''));
    setTimeout(resolve, 20000, '').unref();
  });
  return { child, found };
}

async function openPanel(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ALongFolderNameThatDoesNotFitInANarrowWindow')));
  const closers = [];
  t.after(async () => {
    for (const close of closers.reverse()) await close();
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {} // the browser may still hold a file
  });
  const closing = child => closers.push(() => new Promise((done) => { if (child.exitCode !== null) return done(); child.once('exit', done); child.kill(); }));
  const dirs = {};
  for (const name of ['bin', 'home', 'A', 'B']) fs.mkdirSync(dirs[name] = path.join(root, name));
  // The fake worker writes down where it ran.
  const js = path.join(dirs.bin, 'codex-fake.js');
  fs.writeFileSync(js, `const fs = require('fs'); const a = process.argv; fs.readFileSync(0); fs.appendFileSync('ran.txt', 'x');
fs.writeFileSync(a[a.indexOf('--output-last-message') + 1], 'The answer');`);
  fs.writeFileSync(path.join(dirs.bin, 'codex.cmd'), `@"${process.execPath}" "${js}" %*\r\n`);
  fs.writeFileSync(path.join(dirs.bin, 'codex'), `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`, { mode: 0o755 });
  const env = { ...process.env, HOME: dirs.home, USERPROFILE: dirs.home, LOCALAPPDATA: dirs.home, APPDATA: dirs.home };
  for (const name of ['QUOTABRIDGE_DELEGATED', 'QUOTABRIDGE_HOME', 'OPENCODE_API_KEY', 'GEMINI_API_KEY']) delete env[name];
  const pathKey = Object.keys(env).find(k => k.toLowerCase() === 'path');
  env[pathKey] = [dirs.bin, process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32') : '/usr/bin:/bin'].join(path.delimiter);

  const panel = startAndRead(process.execPath, [path.join(ROOT, 'quotabridge.js'), 'panel', dirs.A, '--no-open'], { cwd: root, env }, /http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}/);
  closing(panel.child);
  const url = await panel.found;
  assert.ok(url, 'the panel started');
  const chrome = startAndRead(browser, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${path.join(root, 'profile')}`, '--no-first-run', '--disable-features=IsolateSandboxedIframes', 'about:blank'], {}, /ws:\/\/127\.0\.0\.1:\d+\/\S+/);
  closing(chrome.child);
  const address = await chrome.found;
  if (!address) return null;
  const page = (await (await fetch(`http://${new URL(address).host}/json`)).json()).find(p => p.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve) => { ws.onopen = resolve; });
  closers.push(() => ws.close());
  const waiting = new Map();
  const contexts = new Map();
  const problems = [];
  let id = 0;
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) waiting.get(m.id)(m.result);
    if (m.method === 'Runtime.executionContextCreated') contexts.set(m.params.context.auxData.frameId, m.params.context.id);
    if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  };
  const cdp = (method, params = {}) => new Promise((resolve) => { waiting.set(++id, resolve); ws.send(JSON.stringify({ id, method, params })); });
  await cdp('Page.enable');
  await cdp('Runtime.enable');
  // window.slow = { text, ms }: answers to requests that contain the text come late.
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `if (window === top) { const real = fetch; window.slow = { text: 'panel_state', ms: 1500 };
window.fetch = async (u, o) => { const s = window.slow; const r = await real(u, o); if (s && o.body.includes(s.text)) await new Promise(x => setTimeout(x, s.ms)); return r; }; }` });
  await cdp('Page.navigate', { url });
  let frames;
  for (let i = 0; i < 100 && !(contexts.has(frames?.child) && contexts.has(frames?.top)); i++) {
    await sleep(50);
    const { frameTree } = await cdp('Page.getFrameTree');
    frames = { top: frameTree.frame.id, child: frameTree.childFrames?.[0].frame.id };
  }
  // The frame exists before the panel's own script has run in it.
  for (let i = 0; ; i++) {
    const r = await cdp('Runtime.evaluate', { expression: `document.readyState === 'complete' && typeof showTarget === 'function'`, contextId: contexts.get(frames.child) });
    if (r?.result?.value === true) break;
    assert.ok(i < 200, 'the panel loaded');
    await sleep(50);
  }
  const evaluate = frame => async (expression) => {
    const r = await cdp('Runtime.evaluate', { expression: `(() => { ${expression} })()`, returnByValue: true, awaitPromise: true, contextId: contexts.get(frames[frame]) });
    assert.ok(!r.exceptionDetails, r.exceptionDetails?.exception?.description);
    return r.result.value;
  };
  const inPanel = evaluate('child');
  const until = async (condition, what) => {
    for (let i = 0; i < 100; i++) { if (await inPanel(`return !!(${condition})`)) return; await sleep(100); }
    assert.fail(`${what}. Shown: ${await inPanel('return document.body.innerText')}`);
  };
  return {
    ...dirs, inPanel, until, problems,
    width: w => cdp('Emulation.setDeviceMetricsOverride', { width: w, height: 900, deviceScaleFactor: 1, mobile: false }),
    slow: (text, ms) => evaluate('top')(`window.slow = ${text ? JSON.stringify({ text, ms }) : 'null'}`),
    set: (field, value) => inPanel(`const f = $(${JSON.stringify(field)}); f.value = ${JSON.stringify(value)}; f.dispatchEvent(new Event('change'));`),
    click: field => inPanel(`$(${JSON.stringify(field)}).click()`),
    runs: dir => { try { return fs.readFileSync(path.join(dir, 'ran.txt'), 'utf8').length; } catch { return 0; } },
    tasks: dir => { try { return fs.readdirSync(path.join(dir, '.delegate')).filter(n => /^\d{14}-/.test(n)).length; } catch { return 0; } }
  };
}

const skip = !browser ? 'needs Chrome or Edge' : typeof WebSocket === 'undefined' ? 'needs Node.js 22' : false;

test('the panel never starts a task in a project you did not confirm', { skip }, async (t) => {
  const p = await openPanel(t);
  if (!p) return t.skip('the browser did not start');
  const { A, B, inPanel, until, set, click } = p;
  const submit = () => inPanel(`$('form').requestSubmit($('startButton').disabled ? undefined : $('startButton'))`);

  // Before the project is known, nothing starts.
  assert.equal(await inPanel(`return $('startButton').disabled && !!$('worker').value`), true);
  await set('task', 'too early');
  await submit();
  await until(`!$('startButton').disabled`, 'ready after loading');
  await p.slow('');
  assert.equal(p.tasks(A), 0);
  assert.match(await inPanel(`return $('target').textContent`), /^Project: A$/);

  // "Other folder…" is open, but the new folder is not confirmed: neither a click nor Enter may start in A.
  await set('kind', 'edit');
  await set('folder', '');
  await set('task', 'change something');
  await inPanel(`$('other').value = ${JSON.stringify(B)}`);
  await click('startButton');
  await submit();
  assert.match(await inPanel(`return $('target').textContent`), /Use this folder/);
  for (const wrong of ['', path.join(B, 'missing')]) {
    await inPanel(`$('other').value = ${JSON.stringify(wrong)}`);
    await click('useOther');
    await until(`!$('problem').hidden`, 'a wrong folder is reported');
    await submit();
  }
  await sleep(300);
  assert.deepEqual([p.tasks(A), p.tasks(B)], [0, 0]);

  // Cancel goes back to A.
  await click('keepFolder');
  assert.deepEqual(await inPanel(`return [$('folder').value, $('startButton').disabled, $('task').value]`), [A, false, 'change something']);

  // Confirmed, it runs in B, once, although Start is pressed twice.
  await set('folder', '');
  await inPanel(`$('other').value = ${JSON.stringify(B)}`);
  await click('useOther');
  await until(`$('target').textContent === 'Will change files in B'`, 'B is shown');
  await set('worker', 'codex');
  await inPanel(`$('startButton').click(); $('startButton').click();`);
  await until(`document.querySelector('#tasks .ok')`, 'the task finished');
  assert.deepEqual([p.tasks(A), p.tasks(B), p.runs(A), p.runs(B)], [0, 1, 0, 1]);

  // A late answer about A changes nothing after B was chosen again, also after quick changes.
  await p.slow(JSON.stringify(A).slice(1, -1), 1200);
  await set('folder', A);
  assert.equal(await inPanel(`return $('startButton').disabled`), true, 'A is not loaded yet');
  await set('folder', B);
  await set('folder', A);
  await set('folder', B);
  await until(`!$('startButton').disabled`, 'B is ready');
  await sleep(1500);
  assert.deepEqual(await inPanel(`return [folder, $('folder').value]`), [B, B]);
  assert.deepEqual(p.problems, []);
});

test('the panel keeps errors, shows late Gemini answers, and deletes only after a second click', { skip }, async (t) => {
  const p = await openPanel(t);
  if (!p) return t.skip('the browser did not start');
  const { A, inPanel, until, set, click } = p;
  await p.slow('');
  await until(`!$('startButton').disabled`, 'ready');
  fs.writeFileSync(path.join(A, 'a.txt'), 'one\n');
  await set('worker', 'web');
  await set('task', 'Count the lines');
  await set('files', 'missing.txt');
  await click('startButton');
  await until(`!$('problem').hidden`, 'a missing file is reported');
  await inPanel('return poll()');
  assert.equal(await inPanel(`return $('problem').hidden`), false, 'a refresh does not hide it');
  await set('files', 'a.txt');
  await click('startButton');
  await until(`document.querySelector('.steps')`, 'the copy steps');
  assert.equal(await inPanel(`return $('problem').hidden`), true);
  assert.match(await inPanel(`return document.querySelector('.steps').textContent`), /appears here by itself/);
  await inPanel(`document.querySelector('.check input').click()`);
  await until(`/press Save answer/.test(document.querySelector('.steps').textContent)`, 'the steps fit the checkbox');

  for (const w of [320, 480, 860]) {
    await p.width(w);
    await until(`innerWidth === ${w}`, 'the new width');
    assert.equal(await inPanel('return document.documentElement.scrollWidth > innerWidth'), false, `no sideways scrolling at ${w}px`);
  }

  // The answer arrives while its details were never loaded.
  const id = await inPanel('return last.tasks[0].id');
  await inPanel(`open.set(${JSON.stringify(id)}, null)`);
  fs.writeFileSync(path.join(A, '.delegate', id, 'result.md'), 'One line');
  await inPanel('return poll()');
  await until(`/One line/.test($('tasks').textContent)`, 'the answer');

  await click('clear');
  await sleep(200);
  assert.equal(p.tasks(A), 1, 'one click only asks');
  await click('clear');
  await until(`!$('empty').hidden`, 'the list is empty');
  assert.equal(p.tasks(A), 0);
  assert.ok(fs.existsSync(path.join(A, '.delegate', '.gitignore')) && fs.existsSync(path.join(A, 'a.txt')));
  assert.deepEqual(p.problems, []);
});
