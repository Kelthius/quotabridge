'use strict';

/**
 * Uses the real panel in an installed Chrome or Edge, with a fake worker behind it.
 * Skipped where there is no such browser, or where Node.js has no WebSocket (before 22).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const net = require('net');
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

/** A temporary folder, and programs that are stopped before it is deleted. */
function workshop(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ALongFolderNameThatDoesNotFitInANarrowWindow')));
  const closers = [];
  t.after(async () => {
    for (const close of closers.reverse()) await close();
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {} // the browser may still hold a file
  });
  const closing = child => closers.push(() => new Promise((done) => { if (child.exitCode !== null) return done(); child.once('exit', done); child.kill(); }));
  return { root, closers, closing };
}

/** A new page in the installed browser, driven over its debugging connection. */
async function openPage(root, closers, closing) {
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
  return { cdp, contexts, problems };
}

async function openPanel(t) {
  const { root, closers, closing } = workshop(t);
  const dirs = {};
  for (const name of ['bin', 'home', 'A', 'B', 'x/Shop', 'y/Shop']) fs.mkdirSync(dirs[name] = path.join(root, name), { recursive: true });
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

  // Never the real clipboard and never a real window: what would be opened is written down, and the answer comes from a file.
  const stub = path.join(root, 'desktop.js');
  fs.writeFileSync(stub, `if (/antigravity.server\\.js$/.test(process.argv[1] || '')) { const fs = require('fs'); const w = require(${JSON.stringify(path.join(ROOT, 'webchat.js'))});
w.geminiApp = () => 'gemini-app'; w.openOnDesktop = (x) => { fs.appendFileSync(${JSON.stringify(path.join(root, 'opened.txt'))}, x + '\\n'); return true; };
w.watchForAnswer = (id, done) => { const timer = setInterval(() => { let text = ''; try { text = fs.readFileSync(${JSON.stringify(path.join(root, 'clipboard.txt'))}, 'utf8'); } catch {}
  if (text === 'EXPIRE') { clearInterval(timer); done(''); } else if (w.isAnswer(text, id)) { clearInterval(timer); done(text); } }, 50); return () => clearInterval(timer); }; }`);
  env.NODE_OPTIONS = `--require "${stub.replace(/\\/g, '/')}"`;

  const panel = startAndRead(process.execPath, [path.join(ROOT, 'quotabridge.js'), 'panel', dirs.A, '--no-open'], { cwd: root, env }, /http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}/);
  closing(panel.child);
  const url = await panel.found;
  assert.ok(url, 'the panel started');
  const page = await openPage(root, closers, closing);
  if (!page) return null;
  const { cdp, contexts, problems } = page;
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
    /** What the stand-in for your clipboard holds. */
    copied: text => fs.writeFileSync(path.join(root, 'clipboard.txt'), text),
    opened: () => { try { return fs.readFileSync(path.join(root, 'opened.txt'), 'utf8').split('\n').filter(Boolean); } catch { return []; } },
    /** Lets the page copy, or refuses it as some windows do. `ms` delays the answer. */
    clipboard: (works, ms = 0) => inPanel(`window.copies ||= []; document.execCommand = () => false; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (x) => { await new Promise(r => setTimeout(r, ${ms})); if (!${works}) throw new Error('no'); window.copies.push(x); } } })`),
    press: (text, n = 0) => inPanel(`const b = [...document.querySelectorAll('button')].filter(b => b.textContent === ${JSON.stringify(text)} && b.offsetParent)[${n}]; if (!b) throw new Error('No button: ${text}'); b.click()`),
    /** A real mouse click: without one, the browser lets no embedded page move the focus. */
    touch: async () => { for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x: 3, y: 300, button: 'left', clickCount: 1 }); },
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
  await until(`$('clear').textContent === 'Delete 1 finished task from A?'`, 'the question');
  await click('clear');
  await sleep(500);
  assert.equal(p.tasks(A), 1, 'a double click only asks');
  await click('clear');
  await until(`!$('empty').hidden`, 'the list is empty');
  assert.equal(p.tasks(A), 0);
  assert.ok(fs.existsSync(path.join(A, '.delegate', '.gitignore')) && fs.existsSync(path.join(A, 'a.txt')));
  assert.deepEqual(p.problems, []);
});

/** A task as the plugin writes it: finished, or what `status` says. */
function finished(dir, n, status = {}, second = '00') {
  const id = `202601010000${second}-${n.toString(16).padStart(4, '0')}`;
  const at = path.join(dir, '.delegate', id);
  fs.mkdirSync(at, { recursive: true });
  fs.writeFileSync(path.join(at, 'status.json'), JSON.stringify({ state: 'done', started: '2026-01-01T00:00:00Z', worker: 'codex', write: false, ...status }));
  fs.writeFileSync(path.join(at, 'task.md'), `old task ${n}`);
  if (!['running', 'web'].includes(status.state)) fs.writeFileSync(path.join(at, 'result.md'), 'old answer');
  if (status.state === 'web') fs.writeFileSync(path.join(at, 'for-web-chat.md'), `text of ${n}`);
  return id;
}

/** Shows another project, as if it had been used before. */
const goTo = async (p, dir) => {
  await p.inPanel(`if (![...$('folder').options].some(o => o.value === ${JSON.stringify(dir)})) $('folder').append(el('option', { value: ${JSON.stringify(dir)} }))`);
  await p.set('folder', dir);
  await p.until(`folder === ${JSON.stringify(dir)} && last && !$('startButton').disabled`, `${dir} is shown`);
};

/** Opens this task and closes the others, ready to copy. */
const only = async (p, id) => {
  await p.inPanel(`open.clear(); open.set(${JSON.stringify(id)}, null); redraw()`);
  await p.until(`document.querySelectorAll('.detail').length === 1 && [...document.querySelectorAll('.detail button')].some(b => b.textContent === 'Copy and open Gemini' && !b.disabled)`, 'the text to copy');
};

test('work under way stays in the list however old it is, and while you watch it finish', { skip }, async (t) => {
  const p = await openPanel(t);
  if (!p) return t.skip('the browser did not start');
  const { A, inPanel, until, click } = p;
  const running = finished(A, 1, { state: 'running', pid: process.pid, step: 'working' });
  const web = finished(A, 2, { state: 'web', worker: 'web' });
  for (let n = 0; n < 40; n++) finished(A, 100 + n, {}, '30');
  await p.slow('');
  await until(`last?.tasks.length === 32`, 'the list');
  assert.deepEqual(await inPanel(`return [...document.querySelectorAll('#tasks .title')].slice(0, 2).map(x => x.textContent)`), ['old task 1', 'old task 2']);
  await inPanel(`return toggle(${JSON.stringify(running)})`);
  assert.match(await inPanel(`return $('tasks').textContent`), /started in another window, chat, or terminal. Stop it there/);
  finished(A, 1);
  await until(`/old answer/.test($('tasks').textContent)`, 'its answer, although 40 newer ones exist');
  // Cleaning up knows the ones outside the list, and leaves the waiting one.
  await click('clear');
  await until(`$('clear').textContent.startsWith('Delete 41 finished')`, 'all of them');
  await sleep(450);
  await click('clear');
  await until(`/Deleted 41 finished tasks. Kept 1 running or waiting/.test($('cleared').textContent)`, 'the result');
  assert.deepEqual(await inPanel(`return last.tasks.map(t => t.id)`), [web]);
  assert.deepEqual(p.problems, []);
});

test('waiting for a copied answer is always visible, can always be stopped, and never starts by itself', { skip }, async (t) => {
  const p = await openPanel(t);
  if (!p) return t.skip('the browser did not start');
  const { A, B, inPanel, until } = p;
  const [a, b] = [finished(A, 1, { state: 'web', worker: 'web' }), finished(A, 2, { state: 'web', worker: 'web' })];
  const far = finished(B, 3, { state: 'web', worker: 'web' });
  await p.slow('');
  await until(`last?.tasks.length === 2`, 'both tasks');
  await only(p, b);
  await p.clipboard(true);
  const box = on => inPanel(`const c = document.querySelector('.check input'); if (c.checked !== ${on}) c.click(); return c.checked`);
  const waitsFor = () => inPanel(`return [last.watching?.id || null, $('watching').hidden]`);
  const settle = () => inPanel(`return poll()`);

  // The checkbox is a preference. Redrawing, notes, and switching it on start nothing.
  await box(false);
  await p.press('Copy and open Gemini');
  await until(`/Copied/.test(document.querySelector('.detail').textContent)`, 'copied');
  await settle();
  await box(true);
  await inPanel(`redraw()`);
  await settle();
  assert.deepEqual(await waitsFor(), [null, true], 'nothing waits');

  // A copy starts it. It stays visible with the task closed and in another project.
  await p.press('Copy and open Gemini');
  await until(`last.watching?.id === ${JSON.stringify(b)}`, 'waiting for b');
  await inPanel(`return toggle(${JSON.stringify(b)})`);
  await goTo(p, B);
  assert.match(await inPanel(`return $('watching').innerText`), /Waiting for your Gemini answer[^]*old task 2. in A[^]*15 minutes/);
  // A copy in another project replaces it, and says so.
  await only(p, far);
  await p.press('Copy and open Gemini');
  await until(`last.watching?.id === ${JSON.stringify(far)}`, 'waiting for the other one');
  await until(`/old task 2. in A no longer waits/.test($('tasks').textContent)`, 'told about the replaced one');

  // A stop for the replaced one that comes late ends nothing. A failed stop stays visible and can be repeated.
  const token = await inPanel(`return last.watching.token`);
  await inPanel(`return stopWaiting(${token - 1})`);
  assert.deepEqual(await waitsFor(), [far, false]);
  await inPanel(`window.real = call; call = async (n, ...x) => { if (n === 'panel_web_stop') throw new Error('offline'); return real(n, ...x); }`);
  await p.press('Stop waiting');
  await until(`/offline/.test($('problem').textContent)`, 'the failure');
  assert.deepEqual([await waitsFor(), await inPanel(`return $('stopWatching').disabled`)], [[far, false], false]);
  await inPanel(`call = window.real`);
  await p.press('Stop waiting');
  await until(`$('watching').hidden`, 'stopped');

  // Switching the preference off ends the waiting and keeps later copies from starting one.
  await p.press('Start waiting for answer');
  await until(`last.watching?.id === ${JSON.stringify(far)}`, 'started by hand');
  await box(false);
  await until(`$('watching').hidden`, 'ended with the preference');
  await goTo(p, A);
  await only(p, a);
  await p.press('Copy and open Gemini');
  await until(`!copying && /Copied/.test($('tasks').textContent)`, 'copied');
  assert.deepEqual(await waitsFor(), [null, true]);

  // Switched off while the copy is still on its way.
  await box(true);
  await p.slow('panel_web_open', 500);
  await p.press('Copy and open Gemini');
  await sleep(100);
  await box(false);
  await until(`!copying`, 'answered');
  await p.slow('');
  await settle();
  assert.deepEqual(await waitsFor(), [null, true]);

  // The answer arrives, and nothing claims to wait any more.
  await box(true);
  await p.press('Copy and open Gemini');
  await until(`last.watching?.id === ${JSON.stringify(a)}`, 'waiting for a');
  p.copied(`It is 7.\nQuotaBridge answer ${a}`);
  await until(`$('watching').hidden && /It is 7/.test($('tasks').textContent)`, 'the answer');
  assert.deepEqual(p.problems, []);
});

test('a copy that fails leaves the waiting alone and shows another way', { skip }, async (t) => {
  const p = await openPanel(t);
  if (!p) return t.skip('the browser did not start');
  const { A, inPanel, until } = p;
  const [a, b] = [finished(A, 1, { state: 'web', worker: 'web' }), finished(A, 2, { state: 'web', worker: 'web' })];
  await p.slow('');
  await until(`last?.tasks.length === 2`, 'both tasks');
  await only(p, b);
  await p.clipboard(true);
  await p.press('Copy and open Gemini');
  await until(`last.watching?.id === ${JSON.stringify(b)}`, 'waiting for b');
  await inPanel(`$('answer-${b}').value = 'half an answer'; $('answer-${b}').dispatchEvent(new Event('input')); return toggle(${JSON.stringify(b)})`);
  await inPanel(`return toggle(${JSON.stringify(a)})`);
  await until(`packs.size > 1`, 'a is open');
  await p.clipboard(false);
  await p.press('Copy and open Gemini');
  await until(`/was not copied/.test($('tasks').textContent)`, 'the failure');
  await inPanel(`return poll()`);
  assert.equal(await inPanel(`return last.watching.id`), b, 'b still waits');
  assert.match(await inPanel(`return document.querySelector('.detail').textContent`), new RegExp(`${a}.*for-web-chat\\.md`));
  // There is nothing to attach, yet the folder with the text can be opened.
  await p.press('Open the folder with this file');
  for (let i = 0; i < 50 && !p.opened().length; i++) await sleep(50);
  assert.deepEqual(p.opened(), [path.join(A, '.delegate', a)]);
  assert.equal(await inPanel(`return last.watching.id`), b);
  // Uploaded by hand: waiting starts only with this click.
  await p.press('Start waiting for answer');
  await until(`last.watching?.id === ${JSON.stringify(a)}`, 'waiting for a');
  await inPanel(`return toggle(${JSON.stringify(b)})`);
  assert.equal(await inPanel(`return $('answer-${b}').value`), 'half an answer', 'a draft survives');

  // A double click copies once. Opening Gemini can fail although copying worked.
  await p.clipboard(true, 200);
  await inPanel(`window.realRequest = request; request = async (m, ...x) => { if (m === 'ui/open-link') throw new Error('no'); return realRequest(m, ...x); }`);
  await inPanel(`window.copies = []; const x = [...document.querySelectorAll('button')].find(x => x.textContent === 'Copy and open Gemini'); x.click(); x.click();`);
  await until(`!copying && /Copied\\. Gemini could not be opened/.test($('tasks').textContent)`, 'two outcomes');
  assert.equal(await inPanel(`return window.copies.length`), 1);
  await inPanel(`request = window.realRequest`);
  p.copied('EXPIRE');
  await until(`$('watching').hidden`, 'the time is over');
  assert.match(await inPanel(`return $('tasks').textContent`), /Not waiting for a copied answer now/);
  assert.deepEqual(p.problems, []);
});

test('a deletion that did not finish stays visible and can be repeated', { skip }, async (t) => {
  const p = await openPanel(t);
  if (!p) return t.skip('the browser did not start');
  const { A, B, inPanel, until } = p;
  const ids = [1, 2, 3, 4].map(n => finished(A, n));
  const web = finished(A, 5, { state: 'web', worker: 'web' });
  finished(B, 1);
  await p.slow('');
  await until(`last?.tasks.length === 5`, 'the list');
  // The same answers a blocked file leads to.
  const left = path.join(A, '.delegate', `deleted-${ids[0]}`);
  fs.renameSync(path.join(A, '.delegate', ids[0]), left);
  await inPanel(`window.real = call; call = async (n, ...x) => n === 'panel_delete' && !x[0].finish ? window.answer : real(n, ...x);
window.answer = { deleted: ['${ids[1]}'], kept: [{ id: '${web}', state: 'web' }], failed: [{ id: '${ids[2]}', error: 'EPERM' }], pending: [{ id: '${ids[0]}', error: 'EBUSY' }], absent: ['${ids[3]}'] }`);
  await inPanel(`return removeTasks(folder, ['x'])`);
  assert.equal(await inPanel(`return $('cleared').textContent`), 'Deleted 1 finished task. Kept 1 that changed meanwhile. 1 was already gone.');
  assert.match(await inPanel(`return $('problem').textContent`), /Could not delete 1 task; nothing in it was changed[^]*1 task is only partly deleted/);
  await until(`!$('unfinished').hidden && $('unfinishedText').textContent.includes('deleted-${ids[0]}')`, 'what is left');
  // Reported also when you moved on to another project meanwhile.
  await inPanel(`const deleting = removeTasks(folder, ['x']); $('folder').append(el('option', { value: ${JSON.stringify(B)} })); $('folder').value = ${JSON.stringify(B)}; $('folder').onchange({ target: $('folder') }); return deleting`);
  await until(`folder === ${JSON.stringify(B)} && /^A: Could not delete/.test($('problem').textContent)`, 'the project is named');
  assert.equal(await inPanel(`return $('cleared').textContent`), '');
  await inPanel(`call = window.real`);
  await goTo(p, A);
  await until(`!$('unfinished').hidden`, 'still listed');
  await p.press('Try again');
  await until(`$('unfinished').hidden && $('cleared').textContent === 'Deleted 1 task.'`, 'finished');
  assert.ok(!fs.existsSync(left));
  // A waiting task is deleted when you mean exactly that one.
  if (!await inPanel(`return open.has(${JSON.stringify(web)})`)) await inPanel(`return toggle(${JSON.stringify(web)})`);
  await p.press('Delete task');
  await until(`[...document.querySelectorAll('button')].some(x => x.textContent === 'Delete it? It still waits for an answer.')`, 'the question');
  await sleep(450);
  await p.press('Delete it? It still waits for an answer.');
  await until(`!last.tasks.some(t => t.id === ${JSON.stringify(web)})`, 'gone');
  assert.deepEqual(p.problems, []);
});

test('quota numbers show their age, and are read again at the right moments only', { skip }, async (t) => {
  const p = await openPanel(t);
  if (!p) return t.skip('the browser did not start');
  const { inPanel, until, set } = p;
  await p.slow('');
  await until(`!$('startButton').disabled && sampled && !loading`, 'ready');
  const t0 = Date.parse('2026-03-01T10:00:00Z');
  const at = m => new Date(t0 + m * 60e3).toISOString();
  const sample = (m, left, resets, orders = { search: [] }) => ({ at: at(m), workers: [{ name: 'gemini', installed: true, note: '', limits: [{ window: '5h', left, resets }] }], orders });
  await inPanel(`const real = Date; window.now = ${t0}; Date.now = () => window.now; sampled = 0; window.asked = 0; window.next = null;
call = async (n) => { if (n !== 'panel_quota') return new Promise(() => {}); window.asked++; await new Promise(r => setTimeout(r, 20)); if (!window.next) throw new Error('offline'); return window.next; }`);
  const clock = m => inPanel(`window.now = ${t0 + m * 60e3}; return Promise.resolve(quotaTick()).then(() => [window.asked, $('checked').className, $('checked').textContent.includes('old')])`);
  const draw = s => inPanel(`drawQuota(${JSON.stringify(s)})`);
  await set('worker', 'auto');
  await draw(sample(0, 0, at(60)));
  assert.equal(await inPanel(`return $('startButton').disabled`), true, 'empty, and just checked');
  assert.equal(await inPanel(`return $('checked').textContent`), await inPanel(`return 'Checked at ' + clock(${t0})`), 'when it was read, not when it was drawn');
  assert.match(await inPanel(`return $('plans').textContent`), /Resets in 1 hour|Resets in 60 minutes/);
  await clock(10);
  assert.match(await inPanel(`return $('plans').textContent`), /Resets in 50 minutes/, 'counts down without asking');
  await draw(sample(-5, .9, at(60)));
  assert.match(await inPanel(`return $('plans').textContent`), /0% left/, 'an older answer that comes late changes nothing');

  // The reset passes: one check. It fails: the old number stays, marked, and blocks nothing. No further checks.
  await set('task', 'my draft');
  assert.deepEqual(await clock(61), [1, 'warn', true]);
  assert.match(await inPanel(`return $('quotaNote').textContent + $('plans').textContent`), /offline[^]*0% left/);
  assert.equal(await inPanel(`return $('startButton').disabled`), false);
  for (const m of [62, 70, 500]) assert.equal((await clock(m))[0], 1);
  // The next one works.
  await inPanel(`window.next = ${JSON.stringify(sample(500, .8, 'no date', { search: ['gemini'] }))}; $('refresh').click(); $('refresh').click()`);
  await until(`/80% left/.test($('plans').textContent)`, 'new numbers');
  assert.deepEqual(await clock(501), [2, '', false], 'two clicks ask once, and an odd date asks never');
  assert.deepEqual(await inPanel(`return [$('task').value, $('worker').value, $('quotaNote').textContent]`), ['my draft', 'auto', '']);
  // A date that is already over when it was read leads to nothing either.
  await draw(sample(502, .8, at(400)));
  assert.equal((await clock(503))[0], 2);

  // Hidden: nothing. Visible again after a while: one check.
  const hidden = on => inPanel(`Object.defineProperty(document, 'hidden', { configurable: true, value: ${on} }); document.dispatchEvent(new Event('visibilitychange'))`);
  await draw(sample(504, .5, at(510)));
  await hidden(true);
  assert.equal((await clock(520))[0], 2);
  await inPanel(`window.next = ${JSON.stringify(sample(520, .6, at(900)))}`);
  await hidden(false);
  await until(`window.asked === 3 && !loading`, 'checked on return');
  await hidden(true);
  await hidden(false);
  assert.equal((await clock(521))[0], 3, 'not again after a short look away');
  // A task that ended used some: one check, a moment later.
  await inPanel(`folder = 'x'; tellNews([{ id: '1', state: 'running', task: 'a' }, { id: '2', state: 'running', task: 'b' }]); tellNews([{ id: '1', state: 'done', task: 'a' }, { id: '2', state: 'running', task: 'b' }]); tellNews([{ id: '1', state: 'done', task: 'a' }, { id: '2', state: 'done', task: 'b' }])`);
  assert.equal((await clock(521))[0], 3);
  assert.equal((await clock(522))[0], 4);
  assert.equal((await clock(523))[0], 4);
  assert.deepEqual(p.problems, []);
});

test('a draft survives going to another project and back, and is never overwritten', { skip }, async (t) => {
  const p = await openPanel(t);
  if (!p) return t.skip('the browser did not start');
  const { A, B, inPanel, until, set, click } = p;
  await p.slow('');
  await until(`!$('startButton').disabled && $('worker').options.length > 3`, 'ready');
  await goTo(p, B);
  await goTo(p, A);
  await set('worker', 'codex');
  await p.slow('delegate_task', 1500);
  await set('task', 'the same words');
  await click('startButton');
  await goTo2(p, B);
  await goTo2(p, A);
  await until(`!starting`, 'answered');
  assert.equal(await inPanel(`return $('task').value`), 'the same words', 'written for a new task by now');
  assert.match(await inPanel(`return $('formNote').textContent`), /^Started in A\./);

  // Typed again, letter by letter, to the same words.
  await click('startButton');
  await inPanel(`$('task').value = ''; $('task').dispatchEvent(new Event('input')); $('task').value = 'the same words'; $('task').dispatchEvent(new Event('input'));`);
  await until(`!starting`, 'answered');
  assert.equal(await inPanel(`return $('task').value`), 'the same words');
  await p.slow('');

  // An error about the new draft is not covered by the news about the old one.
  await p.slow('delegate_task', 800);
  await click('startButton');
  await inPanel(`$('task').value = ''; $('task').dispatchEvent(new Event('input')); $('formNote').textContent = 'Write the task first.'; $('formNote').className = 'bad'`);
  await until(`!starting`, 'answered');
  assert.equal(await inPanel(`return $('formNote').textContent`), 'Write the task first.');
  await p.slow('');

  // Nothing is put over a draft that consists of a log file or files only.
  for (const field of ['log', 'files']) {
    await set(field, 'x.txt');
    await inPanel(`return useAgain('search', 'older words')`);
    assert.deepEqual(await inPanel(`return [$('task').value, $('${field}').value, /already writing/.test($('problem').textContent)]`), ['', 'x.txt', true]);
    await set(field, '');
  }
  await inPanel(`$('formNote').textContent = 'Write the task first.'; $('formNote').className = 'bad'; return useAgain('search', 'older words')`);
  assert.deepEqual(await inPanel(`return [$('task').value, $('formNote').className, $('problem').hidden, /back in the form/.test($('formNote').textContent)]`), ['older words', 'note', true, true]);
  assert.deepEqual(p.problems, []);
});

/** Like goTo while a task is being started, when Start is off. */
const goTo2 = async (p, dir) => { await p.set('folder', dir); await p.until(`folder === ${JSON.stringify(dir)} && last`, `${dir} is shown`); };

test('a deletion you confirm never reaches another project', { skip }, async (t) => {
  const p = await openPanel(t);
  if (!p) return t.skip('the browser did not start');
  const { A, B, inPanel, until, set, click } = p;
  const [X, Y] = [p['x/Shop'], p['y/Shop']];
  await p.slow('');
  for (const dir of [A, B, X, Y]) for (let n = 0; n < (dir === A ? 35 : 2); n++) finished(dir, n);
  fs.mkdirSync(path.join(A, '.delegate', '20260101000000-ffff')); // not ours
  const label = () => inPanel(`return $('clear').textContent`);
  const pick = async (dir) => {
    await inPanel(`if ([...$('folder').options].some(o => o.value === ${JSON.stringify(dir)})) return; $('folder').append(el('option', { value: ${JSON.stringify(dir)} }))`);
    await set('folder', dir);
  };
  const go = async (dir) => {
    await pick(dir);
    await until(`folder === ${JSON.stringify(dir)} && last && !$('clear').disabled && !$('clear').hidden`, `${dir} is shown`);
  };
  const ask = async () => { await click('clear'); await until(`$('clear').textContent.startsWith('Delete ') && $('clear').textContent.endsWith('?') || $('clear').textContent.includes('older')`, 'the question'); };
  const counts = () => [A, B, X, Y].map(p.tasks);
  const all = counts();
  await go(A);

  await ask();
  assert.equal(await label(), 'Delete 35 finished tasks from A? 5 of them are older than this list.');
  await sleep(450);
  await go(B);
  assert.equal(await label(), 'Delete finished tasks', 'the question does not move to B');
  await click('clear');
  await sleep(700);
  await go(A); // and back, with B's question open
  await click('clear');
  await sleep(700);
  await set('folder', '');
  assert.deepEqual(await inPanel(`return [$('clear').textContent, $('clear').disabled]`), ['Delete finished tasks', true], 'no deletion while another folder is chosen');
  await click('keepFolder');
  // The question is still on its way when the project changes.
  await p.slow('panel_finished', 600);
  await click('clear');
  await pick(B);
  await sleep(1100);
  await p.slow('');
  assert.equal(await label(), 'Delete finished tasks');
  await ask();
  await sleep(6300);
  assert.equal(await label(), 'Delete finished tasks', 'the question ends by itself');
  assert.deepEqual(counts(), all, 'nothing was deleted so far');

  // Confirmed in X, answered after switching to Y, which has the same name.
  await go(Y);
  await go(X);
  await ask();
  assert.match(await label(), /^Delete 2 finished tasks from x\/Shop\?$/);
  finished(X, 99); // finished after the question, so not part of it
  await inPanel('return poll()');
  await sleep(450);
  await p.slow('panel_delete', 700);
  await click('clear');
  await pick(Y);
  await sleep(1300);
  assert.deepEqual(counts(), [all[0], all[1], 1, 2]);
  assert.deepEqual(await inPanel(`return [folder, $('cleared').textContent, last.tasks.length]`), [Y, '', 2]);
  await p.slow('');
  await go(A);
  await ask();
  await sleep(450);
  await click('clear');
  await until(`/Deleted 35 finished tasks. Kept 1 that cannot be read/.test($('cleared').textContent)`, 'the result');
  assert.equal(p.tasks(A), 1);
  assert.deepEqual(p.problems, []);
});

test('a late answer never erases what you write next', { skip }, async (t) => {
  const p = await openPanel(t);
  if (!p) return t.skip('the browser did not start');
  const { A, B, inPanel, until, set, click } = p;
  await p.slow('');
  await until(`!$('startButton').disabled && $('worker').options.length > 3`, 'ready');
  await set('worker', 'codex');
  const form = () => inPanel(`return [$('task').value, $('kind').value, $('worker').value, $('log').value, folder]`);
  await p.slow('delegate_', 1000);
  await set('task', 'first');
  await click('startButton');
  await inPanel(`const o = [...$('folder').options].some(o => o.value === ${JSON.stringify(B)}); if (!o) $('folder').append(el('option', { value: ${JSON.stringify(B)} }))`);
  await inPanel(`call('panel_state', { key: PANEL_KEY, choose: true, folder: ${JSON.stringify(B)} })`);
  await set('folder', B);
  await set('task', 'second draft');
  await set('kind', 'edit');
  await until(`!starting`, 'the first start is answered');
  assert.deepEqual(await form(), ['second draft', 'edit', 'codex', '', B]);
  assert.match(await inPanel(`return $('formNote').textContent`), /^Started in A\./);
  assert.deepEqual([p.tasks(A), p.tasks(B)], [1, 0]);
  assert.equal(await inPanel(`return last.tasks.length`), 0, 'not shown in B');

  // The same project, and only another field changed.
  await set('kind', 'search');
  await set('task', 'third');
  await click('startButton');
  await set('worker', 'auto');
  await until(`!starting`, 'answered');
  assert.equal((await form())[0], 'third', 'something changed, so it stays');
  await set('worker', 'codex');
  await click('startButton');
  await click('startButton');
  await until(`!starting && $('task').value === ''`, 'an unchanged form is emptied');
  assert.equal(p.tasks(B), 2);

  // A refused start keeps everything.
  await set('kind', 'log');
  await set('log', 'missing.log');
  await set('task', 'why?');
  await click('startButton');
  await until(`!starting && !$('problem').hidden`, 'refused');
  assert.deepEqual((await form()).slice(0, 4), ['why?', 'log', 'codex', 'missing.log']);
  assert.deepEqual(p.problems, []);
});

test('Start is off only when it is certain that no plan can do it', { skip }, async (t) => {
  const p = await openPanel(t);
  if (!p) return t.skip('the browser did not start');
  const { inPanel, until, set } = p;
  await p.slow('');
  await until(`!$('startButton').disabled && $('worker').options.length > 3`, 'ready');
  const ready = async (orders, off = []) => {
    const workers = ['gemini', 'codex'].map(name => ({ name, installed: !off.includes(name), note: 'x', limits: [] }));
    await inPanel(`drawQuota(${JSON.stringify({ workers, orders })})`);
    return inPanel(`return !$('startButton').disabled`);
  };
  const some = { search: ['codex'], edit: [], review: [], log: [], think: [], design: [] };
  await set('worker', 'auto');
  assert.equal(await ready(some), true);
  await set('kind', 'edit');
  assert.match(await inPanel(`return $('startButton').disabled && $('target').textContent`), /No plan is available/);
  await set('worker', 'codex');
  assert.equal(await ready(some), true, 'a plan you name may still try');
  assert.equal(await ready(some, ['codex']), false);
  assert.deepEqual(await inPanel(`return [$('worker').value, $('target').textContent]`), ['codex', 'This plan is not available. Choose another one.']);
  await set('kind', 'search');
  await set('worker', 'web');
  assert.equal(await ready({ ...some, search: [] }), true, 'Gemini web needs no plan here');
  await set('worker', 'auto');
  assert.equal(await ready({ ...some, search: [] }), false);
  await inPanel(`const real = call; call = async () => { throw new Error('offline'); }; return loadQuota(true).then(() => { call = real; })`);
  assert.deepEqual(await inPanel(`return [$('startButton').disabled, /offline/.test($('quotaNote').textContent)]`), [false, true], 'unknown is not empty');
});

test('progress, earlier tries, and copying an answer', { skip }, async (t) => {
  const p = await openPanel(t);
  if (!p) return t.skip('the browser did not start');
  const { A, inPanel, until, set, click } = p;
  await p.slow('');
  await until(`!$('startButton').disabled && $('worker').options.length > 3`, 'ready');
  const task = (over) => ({ id: '20260101000000-0001', state: 'running', step: 'choosing', worker: '', model: '', kind: 'think', write: false, error: '', files: '', started: new Date(Date.now() - 65000).toISOString(), seconds: 0, tokens: null, references: null, tried: [], task: 'why?', canCancel: true, stopping: false, ...over });
  const draw = list => inPanel(`drawState({ ...last, folder, tasks: ${JSON.stringify(list)} }); return [...document.querySelectorAll('#tasks > li')].map(li => li.innerText.replace(/\\s+/g, ' '))`);
  const old = task({ id: '20260101000000-0002', state: 'done', canCancel: false });
  let rows = await draw([old, task()]);
  assert.match(rows[0], /^why\? Choosing a plan… read only .* 1 min [5-9] s Stop task$/, 'what is under way comes first, with Stop in reach');
  assert.match((await draw([task({ step: 'preparing', worker: 'codex' })]))[0], /Getting ready….*Codex/);
  assert.match((await draw([task({ step: 'working', worker: 'codex', model: 'gpt-x' })]))[0], /Working….*Codex · gpt-x/);
  const stopping = await draw([task({ stopping: true })]);
  assert.match(stopping[0], /Stopping….*Stopping…$/);
  await draw([task({ state: 'failed', canCancel: false })]);
  assert.equal(await inPanel(`return $('news').textContent`), 'Failed: why?', 'told to screen readers once');

  // "opencode" is not installed here, so a named one fails; the words go back into the form.
  await set('kind', 'think');
  await set('worker', 'codex');
  await set('task', 'real one');
  await click('startButton');
  await until(`document.querySelector('#tasks .ok')`, 'done');
  await inPanel(`window.copied = ''; document.execCommand = () => { window.copied = document.querySelector('textarea[style*=fixed]').value; return true; };
[...document.querySelectorAll('button')].find(b => b.textContent === 'Copy answer').click()`);
  assert.equal(await inPanel('return window.copied'), 'The answer');
  await inPanel(`useAgain('edit', 'once more')`);
  assert.deepEqual(await inPanel(`return [$('task').value, $('kind').value]`), ['once more', 'edit']);
  await inPanel(`useAgain('search', 'another')`);
  assert.equal(await inPanel(`return $('task').value`), 'once more', 'never over something you are writing');

  // A missing entry is marked on its field, until you type.
  await p.touch();
  await set('task', '');
  await click('startButton');
  assert.deepEqual(await inPanel(`return [document.activeElement.id, $('task').ariaInvalid, $('formNote').className]`), ['task', 'true', 'bad']);
  await inPanel(`$('task').dispatchEvent(new Event('input'))`);
  assert.deepEqual(await inPanel(`return [$('task').ariaInvalid, $('formNote').textContent]`), [null, '']);

  // Quota in words: which limit, odd dates, and used up plans.
  const now = Date.parse('2026-01-01T00:00:00Z');
  const texts = await inPanel(`return ['2026-01-01T03:00:00Z', '2026-01-01T00:20:00Z', '2026-01-04T00:00:00Z', '2025-12-31T00:00:00Z', 'soon', null].map(d => resetText(d, ${now}).split(' (')[0])`);
  assert.deepEqual(texts, ['Resets in 3 hours', 'Resets in 20 minutes', 'Resets in 3 days', 'The reset time has passed. Press Refresh', '', '']);
  const limits = [{ window: 'weekly', left: 0.31, resets: null }, { window: '5h', left: 0.004, resets: 'x' }];
  await inPanel(`drawQuota(${JSON.stringify({ workers: [{ name: 'gemini', installed: true, note: '', limits }], orders: { search: [] } })})`);
  assert.match(await inPanel(`return $('left').textContent`), /^Antigravity: Gemini: 31% left this week, under 1% left for 5 hours/);
  assert.match(await inPanel(`return $('plans').textContent`), /Automatic leaves it out for now/);
  assert.equal(p.tasks(A), 1);
  assert.deepEqual(p.problems, []);
});

/** The dashboard of a server that only this computer can reach. Returns null where the browser does not start. */
async function openDashboard(t, name = 'project') {
  const { root, closers, closing } = workshop(t);
  const project = path.join(root, name);
  fs.mkdirSync(project);
  const port = await new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port: free } = s.address(); s.close(() => resolve(free)); }); });
  const env = { ...process.env, QUOTABRIDGE_HOME: path.join(root, 'home'), QUOTABRIDGE_TUNNEL: 'none', QUOTABRIDGE_TOKEN: 'test-token-for-the-dashboard-123456' };
  const server = startAndRead(process.execPath, [path.join(ROOT, 'server', 'index.js'), project, '--port', String(port), '--no-tunnel', '--confirm-writes'], { cwd: root, env }, new RegExp(`127\\.0\\.0\\.1:${port}`));
  closing(server.child);
  assert.ok(await server.found, 'the server started');
  const page = await openPage(root, closers, closing);
  if (!page) return null;
  const { cdp, problems } = page;
  await cdp('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  const run = async (code) => { const r = await cdp('Runtime.evaluate', { expression: `(() => { ${code} })()`, returnByValue: true }); return r?.result?.value; };
  const until = async (condition) => { for (let i = 0; i < 100; i++) { if (await run(`return !!(${condition})`)) return; await sleep(100); } assert.fail(`${condition}. Shown: ${await run('return location.href + document.body.innerText.slice(0, 400)')} ${problems}`); };
  const key = async (name, shift = false) => { for (const type of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: { Tab: 9, Escape: 27, Enter: 13 }[name], modifiers: shift ? 8 : 0, ...(name === 'Enter' && type === 'keyDown' ? { text: '\r' } : {}) }); };
  const width = (w, h, mobile = false) => cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile });
  await until(`typeof lastDashboard !== 'undefined' && lastDashboard`);
  return { cdp, problems, run, until, key, width };
}

test('the dashboard says who can reach it, and its windows work with the keyboard', { skip }, async (t) => {
  const d = await openDashboard(t);
  if (!d) return t.skip('the browser did not start');
  const { problems, run, until, key } = d;
  await until(`/ONLY THIS COMPUTER · ASKS BEFORE CHANGES/.test(document.getElementById('statusLine')?.textContent)`);
  assert.equal(await run(`return document.getElementById('reachPill').textContent`), 'Only this computer');
  assert.deepEqual(await run(`return ['cloudflare', 'funnel'].map(m => [reachOf({ tunnelMode: m }).badge, reachOf({ tunnelMode: m, mcpBaseUrl: 'https://x/mcp' }).badge])`), Array(2).fill(['NO PUBLIC ADDRESS YET', 'PUBLIC ADDRESS']));
  await run(`closeIntro()`);
  await sleep(100);

  await run(`document.getElementById('toolsCell').focus()`);
  await key('Enter');
  await until(`document.activeElement.id === 'toolDrawer'`);
  assert.deepEqual(await run(`const d = document.getElementById('toolDrawer'); return [d.getAttribute('role'), document.getElementById(d.getAttribute('aria-labelledby')).textContent, d.inert, document.getElementById('securityDrawer').inert]`), ['dialog', 'Registered Tools', false, true]);
  await key('Tab', true);
  for (let i = 0; i < 5; i++) { assert.equal(await run(`return document.getElementById('toolDrawer').contains(document.activeElement)`), true, 'Tab stays inside'); await key('Tab'); }
  await key('Escape');
  await until(`document.activeElement.id === 'toolsCell'`);

  // A question never has the focus on its Yes button.
  await run(`document.getElementById('toolApprovalOverlay').style.display = 'flex'`);
  await until(`document.activeElement.id === 'toolApprovalOverlay'`);
  await run(`window.decided = 0; decideToolApproval = () => { window.decided++; }`);
  await key('Enter');
  assert.equal(await run(`return window.decided`), 0);
  assert.deepEqual(problems, []);
});

test('the dashboard says exactly what may run and what a restart does, and restarts once', { skip }, async (t) => {
  const d = await openDashboard(t);
  if (!d) return t.skip('the browser did not start');
  const { problems, run, until, key } = d;
  const commands = async over => run(`return commandsOf(${JSON.stringify(over)})`);
  assert.equal(await commands({ disableShell: true, presetsCount: 0 }), 'FREE SHELL BLOCKED');
  assert.equal(await commands({ disableShell: true, presetsCount: 2 }), 'FREE SHELL BLOCKED, ALLOWED COMMANDS CAN RUN');
  assert.equal(await commands({ disableShell: true, profilesSummary: { activeProfileKind: 'node' } }), 'FREE SHELL BLOCKED, ALLOWED COMMANDS CAN RUN');
  assert.equal(await commands({ disableShell: false }), 'FREE SHELL ON');
  assert.equal(await commands({ disableShell: false, profilesSummary: { activeProfileShellDisabled: true } }), 'FREE SHELL BLOCKED');
  assert.equal(await commands({ readOnly: true, disableShell: false, presetsCount: 2 }), 'READ-ONLY, NO COMMANDS');
  assert.equal(await commands({ disableShell: false, profilesSummary: { activeProfileReadOnly: true } }), 'READ-ONLY, NO COMMANDS');
  assert.match(await run(`return document.getElementById('statusLine').textContent`), /FREE SHELL BLOCKED$/);
  assert.deepEqual(await run(`return [reachOf(null).text, restartEffects(null).full]`), ['Checking…', ''], 'nothing is claimed before it is known');

  const full = mode => run(`return restartEffects({ tunnelMode: '${mode}' }).full`);
  assert.match(await full('none'), /on this computer stays the same/);
  assert.match(await full('funnel'), /Tailscale address stays the same/);
  assert.match(await full('cloudflare'), /public address changes/);
  for (const id of ['restartQuickBtn', 'restartFullBtn']) {
    assert.ok(await run(`const b = document.getElementById('${id}'); const text = document.getElementById(b.getAttribute('aria-describedby')); return text.offsetParent && text.textContent.length > 30`), 'the consequence is on the page, not only in a tooltip');
  }
  // The real restart is never asked for: only what the page would send.
  await run(`closeIntro(); window.sent = []; window.asked = []; const real = fetch; fetch = async (u, o) => { if (u !== '/api/restart') return real(u, o); window.sent.push(JSON.parse(o.body).mode); return { json: async () => ({ success: false, error: 'test' }) }; };
confirm = (q) => { window.asked.push(q); return false; }; waitForRestart = async () => { window.waited = true; };`);
  await run(`document.getElementById('restartFullBtn').focus()`);
  await key('Enter');
  assert.deepEqual(await run(`return [window.sent, window.asked.length]`), [[], 1], 'No sends nothing');
  assert.match(await run(`return window.asked[0]`), /on this computer stays the same.*Running work is ended/);
  await run(`const b = document.getElementById('restartQuickBtn'); b.click(); b.click(); document.getElementById('restartFullBtn').click()`);
  await until(`/Restart failed: test/.test(document.getElementById('restartMsg').textContent)`);
  assert.deepEqual(await run(`return [window.sent, window.asked.length, document.getElementById('restartQuickBtn').disabled]`), [['soft'], 1, false]);
  await run(`confirm = () => true; document.getElementById('restartFullBtn').click()`);
  await until(`window.waited`);
  assert.deepEqual(await run(`return window.sent`), ['soft', 'hard']);
  assert.deepEqual(problems, []);
});

test('the dashboard fits phones, tablets, and small laptops', { skip }, async (t) => {
  const d = await openDashboard(t, 'a project folder with a name that is much longer than any field on a phone');
  if (!d) return t.skip('the browser did not start');
  const { problems, run, until, key, width } = d;
  await run(`closeIntro()`);
  for (const [w, h] of [[360, 800], [768, 1024], [1024, 768], [1366, 768]]) {
    await width(w, h, w < 800);
    // On a phone, content that is too wide makes the whole page wider, so this says what it is.
    await sleep(100);
    assert.deepEqual(await run(`return innerWidth === ${w} ? [] : [innerWidth, ...[...document.querySelectorAll('body *')].filter(x => x.getBoundingClientRect().right > ${w} + 1 && x.offsetParent).slice(0, 8).map(x => x.tagName + '#' + x.id + '.' + (x.className.baseVal ?? x.className))]`), [], `nothing is wider than ${w}`);
    const fits = async (what) => {
      const wide = await run(`return document.documentElement.scrollWidth > innerWidth ? [...document.querySelectorAll('body *')].filter(x => x.getBoundingClientRect().right > innerWidth + 1 && x.offsetParent).slice(0, 5).map(x => x.tagName + '#' + x.id + '.' + x.className) : []`);
      assert.deepEqual(wide, [], `${what} at ${w}×${h}`);
    };
    await fits('the page');
    // Everything for connecting can be reached and is not covered by something else.
    for (const id of ['mcpUrl', 'copyLinkBtn', 'linkModeUrlOnly', 'linkModeWithToken', 'tunCloudflare', 'tunFunnel', 'restartQuickBtn', 'restartFullBtn', 'projectPath', 'pickBtn']) {
      assert.equal(await run(`const b = document.getElementById('${id}'); b.scrollIntoView({ block: 'center', behavior: 'instant' }); const r = b.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
return r.left >= 0 && r.right <= innerWidth && (b === top || b.contains(top)) ? 'ok' : 'covered by ' + (top?.id || top?.className) + JSON.stringify(r)`), 'ok', `${id} at ${w}×${h}`);
    }
    await run(`scrollTo({ top: 0, behavior: 'instant' }); openSecurityDrawer()`);
    await until(`document.activeElement.id === 'securityDrawer' && document.getAnimations().every(a => a.effect.getComputedTiming().iterations === Infinity)`);
    await fits('the drawer');
    assert.equal(await run(`const e = document.getElementById('securityDrawer').getBoundingClientRect(); return e.left >= 0 && e.right <= innerWidth + 1 && e.bottom <= innerHeight + 1`), true, `the drawer is on the screen at ${w}×${h}`);
    await key('Escape');
    await until(`!document.querySelector('aside.open') && !document.body.classList.contains('scroll-locked')`);
    await run(`openRotateModal()`);
    await until(`document.activeElement.id === 'rotateTokenOverlay' && document.getAnimations().every(a => a.effect.getComputedTiming().iterations === Infinity)`);
    assert.equal(await run(`return [...document.querySelectorAll('#rotateTokenOverlay button')].every(b => { b.scrollIntoView({ block: 'nearest' }); const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; })`), true, `both answers can be reached at ${w}×${h}`);
    await key('Escape');
    await until(`getComputedStyle(document.getElementById('rotateTokenOverlay')).display === 'none' && !document.body.classList.contains('scroll-locked')`);
    await run(`scrollTo({ top: 1e6, behavior: 'instant' })`);
    assert.ok(await run(`return scrollY > 100`), 'the page scrolls again');
    await run(`scrollTo({ top: 0, behavior: 'instant' })`);
  }
  assert.deepEqual(problems, []);
});
