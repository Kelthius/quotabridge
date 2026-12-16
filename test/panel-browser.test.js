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

/** A finished task, as the plugin writes it. */
function finished(dir, n) {
  const at = path.join(dir, '.delegate', `20260101000000-${n.toString(16).padStart(4, '0')}`);
  fs.mkdirSync(at, { recursive: true });
  fs.writeFileSync(path.join(at, 'status.json'), JSON.stringify({ state: 'done', started: '2026-01-01T00:00:00Z', worker: 'codex', write: false }));
  fs.writeFileSync(path.join(at, 'task.md'), `old task ${n}`);
  fs.writeFileSync(path.join(at, 'result.md'), 'old answer');
}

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
  assert.equal(await label(), 'Delete 35 finished tasks from A? 6 of them are older than this list.');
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
  assert.deepEqual(await inPanel(`return [$('startButton').disabled, /offline/.test($('left').textContent)]`), [false, true], 'unknown is not empty');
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

test('the dashboard says who can reach it, and its windows work with the keyboard', { skip }, async (t) => {
  const { root, closers, closing } = workshop(t);
  const project = path.join(root, 'project');
  fs.mkdirSync(project);
  const port = 20000 + Math.floor(Math.random() * 20000);
  const env = { ...process.env, QUOTABRIDGE_HOME: path.join(root, 'home'), QUOTABRIDGE_TUNNEL: 'none', QUOTABRIDGE_TOKEN: 'test-token-for-the-dashboard-123456' };
  const server = startAndRead(process.execPath, [path.join(ROOT, 'server', 'index.js'), project, '--port', String(port), '--no-tunnel', '--confirm-writes'], { cwd: root, env }, new RegExp(`127\\.0\\.0\\.1:${port}`));
  closing(server.child);
  assert.ok(await server.found, 'the server started');
  const page = await openPage(root, closers, closing);
  if (!page) return t.skip('the browser did not start');
  const { cdp, problems } = page;
  await cdp('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  const run = async (code) => { const r = await cdp('Runtime.evaluate', { expression: `(() => { ${code} })()`, returnByValue: true }); return r?.result?.value; };
  const until = async (condition) => { for (let i = 0; i < 100; i++) { if (await run(`return !!(${condition})`)) return; await sleep(100); } assert.fail(`${condition}. Shown: ${await run('return location.href + document.body.innerText.slice(0, 400)')} ${problems}`); };
  const key = async (name, shift = false) => { for (const type of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: { Tab: 9, Escape: 27, Enter: 13 }[name], modifiers: shift ? 8 : 0, ...(name === 'Enter' && type === 'keyDown' ? { text: '\r' } : {}) }); };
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
