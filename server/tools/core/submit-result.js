'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const auto = require('../../../auto');

const MAX_BYTES = 1024 * 1024;
const TASK_ID = /^\d{14}-[a-f0-9]{4}$/;

// Publish the complete answer in one step. A rename could overwrite a competing
// answer. A hard link fails if the destination exists, even across processes.
async function publish(file, content, checkCurrent) {
  const temp = path.join(path.dirname(file), '.answer-' + randomUUID());
  const handle = await fs.open(temp, 'wx', 0o600);
  try {
    try { await handle.writeFile(content); } finally { await handle.close(); }
    checkCurrent();
    await fs.link(temp, file);
  } finally {
    await fs.unlink(temp);
  }
}

async function workspace(ctx, { pathGuard, getProjectRoot }) {
  const project = getProjectRoot();
  const root = await fs.realpath(project);
  function checkCurrent() {
    if (ctx.signal?.aborted || getProjectRoot() !== project) throw new Error('Submission cancelled or project changed.');
  }
  async function checked(name, directory = false) {
    const file = path.join(root, name);
    const stat = await fs.lstat(file);
    if (!(directory ? stat.isDirectory() : stat.isFile()) || await fs.realpath(file) !== file) {
      throw new Error('Expected an ordinary connector task without links.');
    }
    checkCurrent();
    pathGuard.assertNotSensitive(file);
    return { file, stat };
  }

  return { root, checkCurrent, checked, pathGuard };
}

async function pending(id, { root, checkCurrent, checked, pathGuard }) {
  const rel = '.delegate/' + id;
  await checked('.delegate', true);
  await checked(rel, true);
  const brief = await checked(rel + '/task.md');
  const status = await checked(rel + '/status.json');
  if (status.stat.size > 16384) throw new Error('Invalid task status.');
  const task = JSON.parse(await fs.readFile(status.file, 'utf8'));
  if (task?.state !== 'web' || task.acceptResult !== true || task.pid !== 0 ||
      (task.worker != null && task.worker !== 'connector') || typeof task.started !== 'string' || !Number.isFinite(Date.parse(task.started))) {
    throw new Error('This task is not waiting for a connector answer.');
  }
  const dest = rel + '/result.md';
  const file = path.join(root, dest);
  checkCurrent();
  pathGuard.assertNotSensitive(file);
  pathGuard.assertNotGitInternal(file, { forceBlock: true });
  return { file, dest, brief, queued: task.worker === 'connector' };
}

async function active(base) {
  try { return auto.webEnabled(auto.modeOf(await fs.readFile(path.join(base, 'mode'), 'utf8'))); }
  catch (e) { if (e.code === 'ENOENT') return false; throw e; }
}

// A lease belongs to this server, project and client. A missed run expires
// without modifying project files. A stale submission cannot finish a new lease.
const LEASE_MS = 30 * 60 * 1000;
async function claim(args, ctx, deps) {
  if (Object.keys(args).length) throw new Error('claim_task takes no arguments.');
  const ws = await workspace(ctx, deps);
  const base = auto.location(ws.root);
  if (!await active(base)) return { text: 'Queue paused.' };
  const folder = path.join(base, 'pending');
  let ids;
  try { ids = await fs.readdir(folder); }
  catch (e) { if (e.code === 'ENOENT') return { text: 'Queue empty.' }; throw e; }
  const claims = deps.taskClaims;
  for (const [key, lease] of claims) if (lease.until <= Date.now()) claims.delete(key);
  let blocked = false;
  for (const id of ids.filter(x => TASK_ID.test(x)).sort()) {
    const key = path.join(folder, id);
    if (claims.has(key)) continue;
    let payload;
    try {
      const { file, brief, queued } = await pending(id, ws);
      if (!queued || brief.stat.size > 400000) continue;
      try { await fs.lstat(file); continue; } catch (e) { if (e.code !== 'ENOENT') throw e; }
      const ticket = JSON.parse(await fs.readFile(key, 'utf8'));
      const task = await fs.readFile(brief.file, 'utf8');
      if (!task.trim() || auto.hash(task) !== ticket.digest) throw new Error('Task changed.');
      payload = { task_id: id, context: ticket.context, task };
    } catch { blocked = true; continue; }
    ws.checkCurrent();
    // No await between the final check and insertion, including simultaneous polls.
    if (claims.has(key)) continue;
    const lease = { id: randomUUID(), client: ctx.authCtx?.clientId, until: Date.now() + LEASE_MS };
    claims.set(key, lease);
    return { text: JSON.stringify({ ...payload, claim_id: lease.id, expires: new Date(lease.until).toISOString() }) };
  }
  if (blocked) throw new Error('A queued task is unavailable. Check the project rules and task files.');
  return { text: 'Queue empty.' };
}

async function submit(args, ctx, deps) {
  const { task_id: id, content, claim_id } = args;
  if (Object.keys(args).some(k => !['task_id', 'content', 'claim_id'].includes(k)) ||
      typeof id !== 'string' || !TASK_ID.test(id)) throw new Error('Expected a valid task_id, content and optional claim_id.');
  if (typeof content !== 'string' || !content.trim() || content.includes('\0') || Buffer.byteLength(content) > MAX_BYTES) {
    throw new Error('Expected a nonempty text answer of at most 1 MiB.');
  }
  const ws = await workspace(ctx, deps);
  const { file, dest, queued } = await pending(id, ws);
  if (deps.tasksOnly && !queued) throw new Error('Task-only mode requires a queued task and current claim.');
  const base = auto.location(ws.root);
  const key = path.join(base, 'pending', id);
  if (queued && !await active(base)) throw new Error('Queue paused.');
  if (!queued && claim_id !== undefined) throw new Error('This task does not take a claim_id.');
  function checkCurrent() {
    ws.checkCurrent();
    if (!queued) return;
    const lease = deps.taskClaims.get(key);
    if (!lease || lease.id !== claim_id || lease.client !== ctx.authCtx?.clientId || lease.until <= Date.now()) {
      throw new Error('A current claim_id from claim_task is required.');
    }
  }
  checkCurrent();
  try {
    await publish(file, content, checkCurrent);
  } catch (err) {
    if (err.code === 'EEXIST') throw new Error('This task already has a result.');
    throw err;
  }
  // readTask already treats a web task with a nonempty result as done.
  if (queued) {
    deps.taskClaims.delete(key);
    await fs.unlink(key).catch(() => {}); // An existing result also prevents pickup.
  }
  return { text: 'Submitted answer for ' + id, meta: { path: dest, bytes: Buffer.byteLength(content) } };
}

module.exports.tools = [{
  name: 'submit_result',
  friendlyName: 'Submit Task Result',
  category: 'File Write',
  summary: 'Return one answer to a pending connector task.',
  description: 'Submit a complete Markdown answer once for a pending QuotaBridge web task. Use the supplied task ID. No path or overwrite is allowed.',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  inputSchema: {
    type: 'object',
    properties: {
      task_id: { type: 'string', pattern: TASK_ID.source, description: 'The ID returned by claim_task or printed by quotabridge.js web.' },
      claim_id: { type: 'string', description: 'Required only for queued tasks. Copy the claim_id from claim_task.' },
      content: { type: 'string', minLength: 1, maxLength: MAX_BYTES, description: 'Full answer, up to 1 MiB of UTF-8.' }
    },
    required: ['task_id', 'content'],
    additionalProperties: false
  },
  write: true,
  formatSummary: a => 'Submit answer for ' + (a.task_id || 'web task'),
  run: submit
}, {
  name: 'claim_task',
  friendlyName: 'Claim Next Task',
  category: 'Workflow',
  summary: 'Reserve a pending read-only task for 30 minutes.',
  description: 'Claim one queued QuotaBridge task for this project. If empty or paused, stop. Otherwise return the answer with submit_result using both task_id and claim_id.',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  write: true,
  formatSummary: () => 'Claim next queued task',
  run: claim
}];
