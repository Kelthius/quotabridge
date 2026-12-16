'use strict';

/**
 * Measures how the Antigravity plugin copes with a long history, through the real server process.
 *   node tools/bench-history.js [folder of another QuotaBridge version to compare]
 * Everything happens in a temporary folder. No AI plan is used. Writing the sample records is timed apart.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');
const { performance } = require('perf_hooks');

const SIZES = (process.env.BENCH_SIZES || '100,1000,5000,10000').split(',').map(Number);
const WARM = 15;
const STATES = ['done', 'done', 'done', 'failed', 'cancelled', 'stopped', 'done', 'web'];
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'qb-bench-'));
fs.mkdirSync(path.join(base, 'home'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ms = n => `${n.toFixed(n < 10 ? 1 : 0)} ms`;
const at = (list, share) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * share))];

// Loaded into the server: tells its memory and the longest time it could not answer anything.
const probe = path.join(base, 'probe.js');
fs.writeFileSync(probe, `if (process.send) {
  let last = performance.now(), worst = 0;
  setInterval(() => { const now = performance.now(); worst = Math.max(worst, now - last - 5); last = now; }, 5).unref();
  process.on('message', () => { global.gc?.(); const m = process.memoryUsage(); process.send({ worst, heap: m.heapUsed, rss: m.rss }); worst = 0; last = performance.now(); });
  process.channel.unref();
}`);

function fixture(n) {
  const dir = path.join(base, `history-${n}`);
  const began = performance.now();
  for (let i = 0; i < n; i++) {
    const when = new Date(Date.UTC(2026, 0, 1) + i * 60000);
    const id = `${when.toISOString().replace(/\D/g, '').slice(0, 14)}-${(i % 65536).toString(16).padStart(4, '0')}`;
    const at = path.join(dir, '.delegate', id);
    // At most 20 tasks wait for an answer, as in real use.
    const state = STATES[i % 8] === 'web' && i < n - 160 ? 'done' : STATES[i % 8];
    fs.mkdirSync(at, { recursive: true });
    fs.writeFileSync(path.join(at, 'status.json'), JSON.stringify({ state, kind: 'think', worker: state === 'web' ? 'web' : 'codex', model: 'sample', started: when.toISOString(), ended: when.toISOString(), pid: 0 }));
    fs.writeFileSync(path.join(at, 'task.md'), `Sample task ${i}: explain how the ${i % 7 ? 'cart' : 'checkout'} works\n`);
    if (state === 'done') fs.writeFileSync(path.join(at, 'result.md'), 'A sample answer. '.repeat(300));
  }
  return { dir, took: performance.now() - began };
}

async function connect(version, dir) {
  const home = path.join(base, 'home');
  const child = spawn(process.execPath, ['--expose-gc', '--require', probe, path.join(version, 'antigravity', 'server.js')],
    { cwd: dir, env: { ...process.env, HOME: home, USERPROFILE: home, QUOTABRIDGE_HOME: path.join(home, 'qb'), QUOTABRIDGE_TUNNEL: 'none' }, stdio: ['pipe', 'pipe', 'inherit', 'ipc'] });
  const waiting = new Map();
  let id = 0;
  let buffer = '';
  const send = m => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  child.stdout.on('data', (d) => {
    buffer += d;
    for (let i; (i = buffer.indexOf('\n')) >= 0;) {
      const m = JSON.parse(buffer.slice(0, i));
      buffer = buffer.slice(i + 1);
      if (m.method === 'roots/list') send({ id: m.id, result: { roots: [{ uri: pathToFileURL(dir).href }] } });
      else waiting.get(m.id)?.(m.result);
    }
  });
  const request = (method, params) => new Promise((resolve) => { waiting.set(++id, resolve); send({ id, method, params }); });
  const call = async (name, args = {}) => {
    const began = performance.now();
    const r = await request('tools/call', { name, arguments: { folder: dir, ...args } });
    return { took: performance.now() - began, data: r.structuredContent || {}, error: r.isError };
  };
  const inside = () => new Promise((resolve) => { child.once('message', resolve); child.send('tell'); });
  await request('initialize', { protocolVersion: '2025-11-25', capabilities: { roots: {} } });
  send({ method: 'notifications/initialized' });
  await sleep(500);
  return { call, request, inside, close: () => new Promise((done) => { child.once('exit', done); child.kill(); }) };
}

async function measure(version, dir) {
  const s = await connect(version, dir);
  try { return await samplesOf(s); } finally { await s.close(); }
}

async function samplesOf(s) {
  await s.inside();
  const out = {};
  const first = await s.call('panel_state');
  // A refused call is quick too. Never measure one.
  if (first.error || first.data.problem || !first.data.tasks?.length) throw new Error(`The server showed no tasks: ${JSON.stringify(first).slice(0, 400)}`);
  out['first list'] = ms(first.took);
  // Newer versions show the first tasks early and read the rest afterwards.
  const began = performance.now();
  for (let left = first.data.unread; left; await sleep(20)) left = (await s.call('panel_state')).data.unread;
  out['all read after'] = ms(first.took + (first.data.unread ? performance.now() - began : 0));
  out['longest pause, first read'] = ms((await s.inside()).worst);

  const samples = async (name, args) => { const list = []; for (let i = 0; i < WARM; i++) { const r = await s.call(name, args); if (r.error) return 'not there'; list.push(r.took); } return `${ms(at(list, .5))} / ${ms(at(list, .95))}`; };
  out['poll, median / 95%'] = await samples('panel_state');
  out['search, median / 95%'] = 'counts' in first.data ? await samples('panel_state', { search: { text: 'checkout', workers: [], states: [] } }) : 'not there';
  out['cleanup question, median / 95%'] = await samples('panel_finished');
  const inside = await s.inside();
  out['longest pause, afterwards'] = ms(inside.worst);

  // What "Stop" or a change of folder would feel: a small request sent during a poll.
  const during = [];
  for (let i = 0; i < WARM; i++) {
    const poll = s.call('panel_state');
    const asked = performance.now();
    await s.request('ping', {});
    during.push(performance.now() - asked);
    await poll;
  }
  out['small request during a poll, 95%'] = ms(at(during, .95));
  out['memory: heap / process'] = `${(inside.heap / 1048576).toFixed(0)} / ${(inside.rss / 1048576).toFixed(0)} MB`;
  return out;
}

(async () => {
  const versions = [...process.argv.slice(2), path.join(__dirname, '..')].map(v => path.resolve(v));
  console.log(`Node ${process.version}, ${os.type()} ${os.release()}, ${os.cpus()[0].model.trim()}, ${os.cpus().length} threads, ${Math.round(os.totalmem() / 2 ** 30)} GB`);
  for (const n of SIZES) {
    const { dir, took } = fixture(n);
    console.log(`\n${n} tasks (writing the samples took ${ms(took)}, not counted below)`);
    // One run that is not shown, so that no version profits from files the system has just read.
    await measure(versions[0], dir);
    const rows = {};
    for (const version of versions) {
      const name = require(path.join(version, 'package.json')).version;
      for (const [what, value] of Object.entries(await measure(version, dir))) (rows[what] ||= {})[name] = value;
    }
    console.table(rows);
  }
})().catch((e) => { console.error(e.message); process.exitCode = 1; }).finally(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 }));
