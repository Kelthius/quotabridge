'use strict';

/**
 * QuotaBridge inside Antigravity: a small MCP server (stdio, no dependencies) that offers
 * delegation as tools and serves the panel. The work itself is done by "quotabridge.js run"
 * in a separate process, so a long task never blocks the panel.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { fileURLToPath } = require('url');

// Installed, everything sits in one folder; in the repository, the shared files are one level up.
const APP_DIR = fs.existsSync(path.join(__dirname, 'delegate.js')) ? __dirname : path.join(__dirname, '..');
const core = require(path.join(APP_DIR, 'delegate.js'));
const auto = require(path.join(APP_DIR, 'auto.js'));
const { reviewTask, logTask } = require(path.join(APP_DIR, 'tasks.js'));
const { killTreeSoon, STOP_WAIT_MS } = require(path.join(APP_DIR, 'safe-run.js'));
const webchat = require(path.join(APP_DIR, 'webchat.js'));
const { openHistory, isActive, isFinished } = require(path.join(APP_DIR, 'history.js'));

const { KINDS } = require(path.join(APP_DIR, 'routes.js'));

const VERSION = require('./plugin.json').version;
const PANEL_URI = 'ui://quotabridge/panel.html';
const PANEL_MIME = 'text/html;profile=mcp-app';
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_WAIT_S = 50;
const MAX_TASK_CHARS = 100000;
const WORKER_NAMES = Object.keys(core.WORKERS);

const children = new Map(); // task id -> running process
let roots = [];
const chosen = new Set(); // folders the user picked in the panel
const PANEL_KEY = crypto.randomBytes(16).toString('hex'); // only the panel gets it, so a chat cannot choose a folder
let watch = null; // { id, dir, title, token, until, stop }: waiting for you to copy the answer in Gemini
let lastToken = 0; // every waiting gets its own number, so a late "stop" cannot end a newer one

class InputError extends Error {}

// --- Folders -----------------------------------------------------------------

function projectFolder(input) {
  if (!input) {
    if (roots.length === 1) return roots[0];
    throw new InputError(roots.length ? `Several folders are open. Pass one as "folder": ${roots.join(', ')}` : 'Pass the full path of the project as "folder"');
  }
  if (typeof input !== 'string' || !path.isAbsolute(input)) throw new InputError('"folder" must be a full path');
  let dir;
  try { dir = fs.realpathSync.native(input); } catch { throw new InputError(`Folder not found: ${input}`); }
  if (!fs.statSync(dir).isDirectory()) throw new InputError(`Not a folder: ${input}`);
  // A worker reads what it finds, so never point one at a whole disk or home folder.
  const toHome = path.relative(dir, fs.realpathSync.native(os.homedir()));
  if (path.dirname(dir) === dir || !toHome || (!toHome.startsWith('..') && !path.isAbsolute(toHome))) {
    throw new InputError('Choose a project folder, not your home folder or a whole disk');
  }
  return dir;
}

/** The AI may only name open folders: a hidden instruction in a file must not reach your other projects. */
function openFolder(input) {
  const dir = projectFolder(input);
  const inside = root => { const rel = path.relative(root, dir); return !rel.startsWith('..') && !path.isAbsolute(rel); };
  if (![...roots, ...chosen].some(inside)) throw new InputError(`${dir} is not open here. Open it in Antigravity, or choose it in the QuotaBridge panel`);
  return dir;
}

// --- Tasks -------------------------------------------------------------------

function checkTask(task) {
  if (typeof task !== 'string' || !task.trim()) throw new InputError('"task" is empty');
  if (task.length > MAX_TASK_CHARS) throw new InputError(`"task" is longer than ${MAX_TASK_CHARS} characters`);
}

/** `make` turns the checked folder into { text, attachment } for the ready-made tasks. */
function startTask({ folder, task, worker, kind, focus, log, question, size }, write, make) {
  // A worker that has this plugin as well must not pass its task on.
  if (process.env.QUOTABRIDGE_DELEGATED) throw new InputError('This is already a delegated task. Do it directly');
  const dir = openFolder(folder);
  if (!make) checkTask(task);
  if (kind !== undefined && !KINDS.includes(kind)) throw new InputError(`"kind" must be one of: ${KINDS.join(', ')}`);
  if (worker !== undefined && worker !== 'auto' && !WORKER_NAMES.includes(worker)) {
    throw new InputError(`"worker" must be one of: auto, ${WORKER_NAMES.join(', ')}`);
  }
  if (size !== undefined && !['small', 'large'].includes(size)) throw new InputError('Choose small or large for size');
  const category = kind || 'review';
  const mode = write ? 'manual' : auto.mode(dir);
  const pinned = auto.pinned(mode, category, worker, size);
  if (pinned) worker = pinned;
  if (auto.routes(mode, category, worker, size)) {
    // Keep the diff and log behind the connector's file policy. Never copy
    // attachments into a ticket that could expose ignored files.
    let brief = task;
    if (make && kind === 'review') {
      brief = 'Review uncommitted changes with the read-only git diff and status actions. Cite path:line for concrete issues. ' + (focus || '');
    } else if (make && kind === 'log') {
      const rel = path.relative(dir, logFile(dir, log)).split(path.sep).join('/');
      if (require(path.join(APP_DIR, 'tasks.js')).isSecretFile(rel)) throw new InputError('Choose a log without credentials');
      brief = 'Read ' + rel + ' and explain the first real error, its cause and a fix. ' + (question || '');
    }
    return core.queueTask(dir, brief, category, formOf({ source: make ? kind : 'task', kind, text: kind === 'review' ? focus : question, log, worker: 'auto' }));
  }
  const { text, attachment } = make ? make(dir) : { text: task };
  const record = core.createTask(dir, text, { state: 'running', write, form: formOf({ source: make ? kind : 'task', kind, text: kind === 'review' ? focus : question, log, worker: worker || 'auto' }) }, attachment);
  const args = [path.join(APP_DIR, 'quotabridge.js'), 'run', '--dir', dir, '--id', record.id, '--to', worker || 'auto'];
  // No worker named: the request came from a chat that most likely runs on Gemini already.
  if (!worker) args.push('--not', 'gemini');
  if (kind) args.push('--for', kind);
  if (write) args.push('--write');
  const child = spawn(process.execPath, args, { cwd: dir, stdio: 'ignore', windowsHide: true });
  children.set(record.id, child);
  child.finished = new Promise(resolve => { child.once('error', resolve); child.once('close', resolve); });
  const finish = (error) => {
    children.delete(record.id);
    try {
      if (['running', 'stopped'].includes(core.readTask(dir, record.id).state)) {
        core.saveStatus(record, child.cancelled ? { state: 'cancelled', error: '' } : { state: 'failed', error });
      }
    } catch {} // the task folder was deleted meanwhile
    if (write) core.releaseLock(dir, child.pid); // a stopped process cannot do it itself
  };
  child.on('error', e => finish(e.message));
  child.on('exit', code => finish(`Stopped unexpectedly (exit code ${code})`));
  return { dir, id: record.id };
}

/** Only what you filled in. The text of a plain task is already kept in its task.md. */
const formOf = ({ source, kind, text, log, files, worker }) => ({
  source, worker, ...(kind ? { kind } : {}), ...(source !== 'task' && text ? { text: String(text).slice(0, MAX_TASK_CHARS) } : {}),
  ...(source === 'log' ? { log: String(log) } : {}), ...(source === 'task' && files ? { files } : {})
});

/** Clicking Stop again joins the attempt that is under way. After a failed one, it tries again. */
function cancelTask(id) {
  const child = children.get(id);
  if (!child) throw new InputError('This task was not started from this window, or it has already finished');
  child.stopping ||= stopChild(child).finally(() => { child.stopping = null; });
  return child.stopping;
}

async function stopChild(child) {
  child.cancelled = true;
  if (process.platform === 'win32') killTreeSoon(child.pid);
  else child.kill('SIGTERM'); // quotabridge.js then stops its worker
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(resolve, STOP_WAIT_MS, true); });
  const stuck = await Promise.race([child.finished.then(() => false), late]); // so the next look shows "cancelled"
  clearTimeout(timer);
  if (stuck) {
    child.cancelled = false;
    throw new InputError(`Stop failed: the task is still running (process ${child.pid}). End it in the Task Manager, or try again`);
  }
}

async function waitForTask(dir, id, seconds) {
  const until = Date.now() + Math.min(MAX_WAIT_S, Math.max(0, Number(seconds) || 0)) * 1000;
  for (;;) {
    const task = core.readTask(dir, id, true);
    if ((task.state !== 'running' && !(task.state === 'web' && task.worker === 'connector')) || Date.now() >= until) return task;
    await new Promise(r => setTimeout(r, 500));
  }
}

function describeTask(t) {
  const who = `${t.worker || 'no worker yet'}${t.model ? ` (${t.model})` : ''}`;
  if (t.state === 'unreadable') return `The record of task ${t.id} cannot be read. Look at the folder .delegate/${t.id} in the project.`;
  if (t.state === 'running') return `Task ${t.id} is still running (${who}). Call delegate_result with this id to wait for it.`;
  if (t.state === 'web' && t.worker === 'connector') return `Queued ${t.id} for Gemini web. Pickup requires a running connector and a Gemini schedule. Continue independent work, then call delegate_result with this id. Do not submit the same task again.`;
  if (t.state === 'web') return `Task ${t.id} waits for the user. In the QuotaBridge panel they copy it into Gemini, and the answer comes back when they copy it there. Ask them to tell you when it is done, then call delegate_result with this id.`;
  const parts = [t.worker === 'web' ? `Task ${t.id}: answered in a web chat.` : `Task ${t.id}: ${t.state}. Worker: ${who}, ${t.seconds} s.`];
  if (t.result) parts.push(t.result.trim());
  parts.push(...core.describeChecks(t));
  if (t.error) parts.push(`Note: ${t.error}`);
  if (t.files) parts.push(`Files now changed in Git (review with "git diff"):\n${t.files}`);
  return parts.join('\n\n');
}

const taskAnswer = (folder, t) => ({
  content: [{ type: 'text', text: describeTask(t) }],
  structuredContent: { folder, task: t },
  ...(['failed', 'stopped', 'unreadable'].includes(t.state) ? { isError: true } : {})
});

// --- Overview ----------------------------------------------------------------

function stopWatch() { watch?.stop(); watch = null; }

/** The one task whose answer is waited for. It may belong to another project than the one shown. */
function watching() {
  try { if (watch && core.readTask(watch.dir, watch.id).state !== 'web') stopWatch(); } catch { stopWatch(); } // answered or deleted elsewhere
  return watch && { id: watch.id, folder: watch.dir, title: watch.title, token: watch.token, until: watch.until };
}

/** Starts waiting for this task. There is one clipboard, so the task that waited before stops waiting. */
function startWatch(dir, id) {
  const before = watching();
  const same = before && before.id === id && before.folder === dir;
  stopWatch();
  const mine = watch = { id, dir, title: core.readTask(dir, id).task, token: ++lastToken, until: new Date(Date.now() + webchat.WAIT_MS).toISOString(), stop() {} };
  mine.stop = webchat.watchForAnswer(id, (answer) => {
    if (watch === mine) watch = null;
    try { if (answer && core.readTask(dir, id).state === 'web') core.saveAnswer(dir, id, answer); } catch {} // the user can still paste it
  });
  return same ? null : before;
}

let overview = null; // { asked, promise, done }
/** The answer carries the time it was read. Requests that come while it is being read share one answer. */
function getOverview(refresh) {
  const age = overview ? Date.now() - overview.asked : Infinity;
  if (overview && (!overview.done || age < (refresh ? 3000 : 60000))) return overview.promise;
  const mine = overview = { asked: Date.now(), done: false };
  mine.promise = core.getOverview().then((o) => { mine.done = true; return { ...o, at: new Date().toISOString() }; }, (e) => { if (overview === mine) overview = null; throw e; });
  return mine.promise;
}

const histories = new Map(); // folder -> what is known about its tasks
function historyOf(dir) {
  if (!histories.has(dir)) histories.set(dir, openHistory({ ids: () => core.taskIds(dir), read: id => core.readTask(dir, id) }));
  return histories.get(dir);
}

/** Looking at a project is not choosing it: only `choose`, a click in the panel, opens one for tasks. */
async function folderState(folder, { fromPanel = false, choose = false, ...view } = {}) {
  const recent = core.recentProjects();
  let current = folder || roots[0] || '';
  let problem = '';
  let seen = { tasks: [], also: [], more: 0, matching: 0, counts: {}, unread: 0 };
  let unfinished = [];
  if (current) {
    try {
      if (fromPanel && choose) chosen.add(projectFolder(current));
      current = openFolder(current);
      const history = historyOf(current);
      await history.refresh();
      seen = history.overview(view);
      seen.tasks = seen.tasks.map(t => ({ ...t, canCancel: children.has(t.id), stopping: !!children.get(t.id)?.stopping }));
      unfinished = core.unfinishedDeletions(current);
    } catch (e) { problem = e.message; current = ''; }
  }
  const autoMode = current ? auto.mode(current) : 'manual';
  return { folder: current, problem, folders: [...new Set([...roots, ...(fromPanel ? [...chosen, ...recent] : [])])], ...seen, unfinished, watching: fromPanel ? watching() : null,
    autoMode, autoKinds: KINDS.filter(k => auto.routes(autoMode, k)), pinnedWorker: auto.cliWorker(autoMode),
    pinnedKinds: KINDS.filter(k => auto.pinned(autoMode, k)) };
}

// --- Tools -------------------------------------------------------------------

const ids = description => ({ type: 'array', items: { type: 'string' }, description });
const folderInput = { type: 'string', description: 'Full path of the project folder. Can be left out when one folder is open.' };
const waitInput = { type: 'number', minimum: 0, maximum: MAX_WAIT_S, description: 'How long to wait for the answer (default 45).' };
const taskInput = {
  type: 'object',
  properties: {
    folder: folderInput,
    task: { type: 'string', description: 'A complete brief: goal, exact files, limits, and answer format. The worker does not see this conversation.' },
    worker: { type: 'string', enum: ['auto', ...WORKER_NAMES], description: 'Leave out to let QuotaBridge choose any plan except the Gemini models. "auto" may also choose those.' },
    wait_seconds: waitInput
  },
  required: ['task'],
  additionalProperties: false
};
const kindInput = (kinds, text) => ({ type: 'string', enum: kinds, description: `The kind of task decides which plan and model do it. ${text}` });
const withKind = (kind) => ({ ...taskInput, properties: { ...taskInput.properties, kind } });
const appOnly = { ui: { visibility: ['app'] } };

/** Only files inside the project: a chat must not be able to send any other file to a worker. */
function logFile(dir, input) {
  let file;
  try { file = fs.realpathSync.native(path.resolve(dir, String(input || ''))); } catch { throw new InputError(`Log not found: ${input}`); }
  const rel = path.relative(dir, file);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new InputError('The log must be a file inside the project folder');
  if (!fs.statSync(file).isFile()) throw new InputError(`Not a file: ${input}`);
  return file;
}

const delegate = (write, make, kind) => async (args) => {
  const { dir, id, queued } = startTask(kind ? { ...args, kind } : args, write, make && (folder => make(folder, args)));
  return taskAnswer(dir, await waitForTask(dir, id, queued ? 0 : args.wait_seconds ?? 45));
};

/** Prepares a task for a person to copy. Nothing is sent from here. */
async function prepareWebTask({ folder, task, files, source = 'task', log, kind }) {
  if (process.env.QUOTABRIDGE_DELEGATED) throw new InputError('This is already a delegated task. Do it directly');
  const dir = openFolder(folder);
  let input;
  if (source === 'review') input = reviewTask(dir, String(task || ''));
  else if (source === 'log') input = { ...logTask(logFile(dir, log), String(task || '')), files: [] };
  else {
    checkTask(task);
    if (!Array.isArray(files) || !files.length || !files.every(f => typeof f === 'string' && f.trim())) throw new InputError('"files" needs at least one file or folder');
    input = { text: task, files };
  }
  const made = core.preparePaste(dir, input, formOf({ source, kind: source === 'task' ? kind : source, text: task, log, files, worker: 'web' }));
  const t = core.readTask(dir, made.id, true);
  return {
    content: [{ type: 'text', text: `Prepared ${made.files.length} files, about ${made.tokens} tokens. ${describeTask(t)}` }],
    structuredContent: { folder: dir, task: t }
  };
}

const TOOLS = [
  {
    name: 'delegate_policy',
    title: 'Check project delegation settings',
    description: 'Check this project before large searches, reviews or analysis. Returns its CLI or Gemini web route and stack hints. Does not change settings.',
    inputSchema: { type: 'object', properties: { folder: folderInput }, additionalProperties: false },
    annotations: { readOnlyHint: true },
    async run({ folder }) {
      const dir = openFolder(folder);
      const mode = auto.mode(dir);
      const context = auto.profile(dir);
      const worker = auto.cliWorker(mode);
      const route = worker ? 'Use only the selected CLI (' + worker + ') for substantial analysis. Leave worker unset. Web pickup is paused.' :
        mode === 'manual' ? 'Only delegate on request.' : 'Queue substantial analysis for Gemini web. Check delegate_result later.';
      return { content: [{ type: 'text', text: `Mode: ${mode}. ${context}. ${route}` }],
        structuredContent: { mode, context, worker, prompt: auto.prompt } };
    }
  },
  {
    name: 'panel_auto',
    description: 'For the panel: choose a CLI or Gemini web delegation for this project.',
    inputSchema: { type: 'object', properties: { folder: folderInput, key: { type: 'string' }, mode: { type: 'string', enum: auto.modes } }, required: ['key', 'folder', 'mode'], additionalProperties: false },
    _meta: appOnly,
    async run({ folder, key, mode }) {
      if (key !== PANEL_KEY) throw new InputError('Change auto delegation in the panel.');
      auto.configure(openFolder(folder), mode);
      return { content: [{ type: 'text', text: mode }], structuredContent: { mode } };
    }
  },
  {
    name: 'quotabridge_panel',
    title: 'Open QuotaBridge',
    description: 'Opens the QuotaBridge panel and returns the remaining quota and recent delegated tasks.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
    _meta: {
      ui: { resourceUri: PANEL_URI },
      'com.google.antigravity/ui': { entrypoints: [{ type: 'aux_pane', title: 'QuotaBridge' }, { type: 'global', title: 'QuotaBridge' }] }
    },
    async run() {
      const quota = await getOverview();
      const state = await folderState();
      const recent = state.tasks.slice(0, 5).map(t => `${t.id} ${t.state} ${t.worker}: ${t.task}`);
      return { content: [{ type: 'text', text: `${core.describeOverview(quota)}\n\nRecent tasks in ${state.folder || 'no folder'}:\n${recent.join('\n') || 'none'}` }] };
    }
  },
  {
    name: 'delegate_task',
    title: 'Delegate a read-only task',
    description: 'Delegate a read-only search, review or analysis. Follow delegate_policy for a pinned CLI or a scheduled Gemini web task. A named worker always selects its CLI.',
    inputSchema: { ...taskInput, properties: { ...taskInput.properties,
      kind: kindInput(['search', 'review', 'think'], 'Search, review (default), or think through a plan.'),
      size: { type: 'string', enum: ['small', 'large'], description: 'Small tasks stay off the Gemini queue. Large analysis can use Balanced mode.' } } },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    run: delegate(false)
  },
  {
    name: 'delegate_edit',
    title: 'Delegate a task that edits files',
    description: 'Hands a task to another AI plan on this computer and ALLOWS IT TO CHANGE FILES in the project. Use only when the user asked for changes.',
    inputSchema: withKind(kindInput(['edit', 'design'], '"edit": code (default). "design": how a page or interface looks.')),
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    run: delegate(true)
  },
  {
    name: 'delegate_review',
    title: 'Let another plan review your changes',
    description: 'Another AI plan on this computer reviews the uncommitted Git changes of the project, read-only, and returns the problems it found.',
    inputSchema: {
      type: 'object',
      properties: { folder: folderInput, focus: { type: 'string', description: 'Optional: what to look at especially' }, worker: taskInput.properties.worker, wait_seconds: waitInput },
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    run: delegate(false, (dir, { focus }) => reviewTask(dir, String(focus || '')), 'review')
  },
  {
    name: 'delegate_log',
    title: 'Let another plan explain a log',
    description: 'Another AI plan on this computer reads a long log file inside the project and returns the first real error, its cause, and the fix.',
    inputSchema: {
      type: 'object',
      properties: { folder: folderInput, log: { type: 'string', description: 'Path of the log file, inside the project folder' }, question: { type: 'string', description: 'Optional question about the log' }, worker: taskInput.properties.worker, wait_seconds: waitInput },
      required: ['log'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    run: delegate(false, (dir, { log, question }) => logTask(logFile(dir, log), String(question || '')), 'log')
  },
  {
    name: 'delegate_web',
    title: 'Prepare a task for Gemini web',
    description: 'Puts a read-only task and the files it needs into one text that the USER copies into gemini.google.com, which has its own limits. Nothing is sent automatically. Opens the panel with the copy button and the field for the answer.',
    inputSchema: {
      type: 'object',
      properties: {
        folder: folderInput,
        task: { type: 'string', description: 'A complete brief. Gemini web sees only this text and the files.' },
        files: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'Files or folders inside the project to include, at most 1 MB of text together. Images, PDFs, and Office files that are named one by one are attached by the user. Files with credentials are left out.' }
      },
      required: ['task', 'files'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    _meta: { ui: { resourceUri: PANEL_URI } },
    run: ({ folder, task, files }) => prepareWebTask({ folder, task, files })
  },
  {
    name: 'delegate_result',
    title: 'Get a delegated answer',
    description: 'Waits for a delegated task and returns its answer.',
    inputSchema: {
      type: 'object',
      properties: { folder: folderInput, id: { type: 'string', description: 'Task id, such as 20260131120000-1a2b' }, wait_seconds: waitInput },
      required: ['id'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: true },
    async run(args) {
      const dir = openFolder(args.folder);
      const { rel } = core.taskAt(dir, args.id);
      if (!fs.existsSync(path.join(dir, rel))) throw new InputError(`No task ${args.id} in ${dir}`);
      return taskAnswer(dir, await waitForTask(dir, args.id, args.wait_seconds ?? 45));
    }
  },
  {
    name: 'panel_state',
    description: 'For the QuotaBridge panel: folders and tasks, without quota.',
    inputSchema: { type: 'object', properties: { folder: folderInput, key: { type: 'string' }, choose: { type: 'boolean' }, keep: ids('Tasks to include in any case'), follow: ids('Tasks whose state to tell even if they are not included'),
      group: { type: 'string', enum: ['', 'running', 'waiting', 'completed', 'failed', 'other'] }, limit: { type: 'number' },
      search: { type: 'object', properties: { text: { type: 'string' }, workers: ids('Plans whose name fits the text'), states: ids('States whose name fits the text') } } }, additionalProperties: false },
    annotations: { readOnlyHint: true },
    _meta: appOnly,
    async run({ folder, key, choose, keep, follow, group, search, limit }) {
      const list = x => (Array.isArray(x) ? x : []);
      const view = { keep: list(keep), follow: list(follow), group, search, limit: Math.min(Math.max(30, Number(limit) || 0), 10000) };
      return { content: [{ type: 'text', text: 'Panel state' }], structuredContent: await folderState(folder, { fromPanel: key === PANEL_KEY, choose: choose === true, ...view }) };
    }
  },
  {
    name: 'panel_quota',
    description: 'For the QuotaBridge panel: installed apps and remaining quota.',
    inputSchema: { type: 'object', properties: { refresh: { type: 'boolean' } }, additionalProperties: false },
    annotations: { readOnlyHint: true },
    _meta: appOnly,
    async run({ refresh }) { return { content: [{ type: 'text', text: 'Quota' }], structuredContent: await getOverview(refresh === true) }; }
  },
  {
    name: 'panel_web',
    description: 'For the QuotaBridge panel: prepares any task for Gemini web.',
    inputSchema: {
      type: 'object',
      properties: { folder: folderInput, source: { type: 'string', enum: ['task', 'review', 'log'] }, task: { type: 'string' }, files: { type: 'array', items: { type: 'string' } }, log: { type: 'string' }, kind: { type: 'string' } },
      additionalProperties: false
    },
    _meta: appOnly,
    run: prepareWebTask
  },
  {
    name: 'panel_form',
    description: 'For the QuotaBridge panel: what was filled in for a task, to fill it in again. Starts nothing.',
    inputSchema: { type: 'object', properties: { folder: folderInput, id: { type: 'string' } }, required: ['id'], additionalProperties: false },
    annotations: { readOnlyHint: true },
    _meta: appOnly,
    async run({ folder, id }) { return { content: [{ type: 'text', text: 'Form' }], structuredContent: core.readForm(openFolder(folder), id) }; }
  },
  {
    name: 'panel_web_text',
    description: 'For the QuotaBridge panel: the text to copy into Gemini web.',
    inputSchema: { type: 'object', properties: { folder: folderInput, id: { type: 'string' } }, required: ['id'], additionalProperties: false },
    annotations: { readOnlyHint: true },
    _meta: appOnly,
    async run({ folder, id }) {
      const dir = openFolder(folder);
      const file = path.join(dir, core.taskAt(dir, id).rel, 'for-web-chat.md');
      if (!fs.existsSync(file)) throw new InputError(`Task ${id} was not prepared for pasting`);
      return { content: [{ type: 'text', text: 'Text to copy' }], structuredContent: { text: fs.readFileSync(file, 'utf8'), file, uploads: core.uploadsOf(dir, id).names, app: !!webchat.geminiApp() } };
    }
  },
  {
    name: 'panel_web_open',
    description: 'For the QuotaBridge panel: opens the Gemini app, the folder with files to attach, or the folder of the task. With "wait": true it waits for the answer the user copies; otherwise a waiting under way is left alone.',
    inputSchema: { type: 'object', properties: { folder: folderInput, id: { type: 'string' }, open: { type: 'string', enum: ['app', 'files', 'task', 'nothing'] }, wait: { type: 'boolean' } }, required: ['id'], additionalProperties: false },
    _meta: appOnly,
    async run({ folder, id, open, wait }) {
      const dir = openFolder(folder);
      if (core.readTask(dir, id).state !== 'web') throw new InputError(`Task ${id} does not wait for an answer`);
      // Waiting starts before anything opens: opening takes time, and a newer click must not be undone by an older one.
      const replaced = wait === true ? startWatch(dir, id) : null;
      const target = { files: () => core.uploadsOf(dir, id).folder, task: () => path.join(dir, core.taskAt(dir, id).rel), app: () => webchat.geminiApp() }[open]?.();
      const opened = target === undefined || (!!target && await webchat.openOnDesktop(target));
      return { content: [{ type: 'text', text: opened ? 'Opened' : 'Could not open it' }], structuredContent: { opened, replaced, watching: watching() } };
    }
  },
  {
    name: 'panel_web_stop',
    description: 'For the QuotaBridge panel: stops waiting for a copied answer, whichever project it is for. With "token", only that waiting.',
    inputSchema: { type: 'object', properties: { token: { type: 'number' } }, additionalProperties: false },
    _meta: appOnly,
    async run({ token }) {
      if (token === undefined || watch?.token === token) stopWatch();
      return { content: [{ type: 'text', text: 'Stopped waiting' }], structuredContent: { watching: watching() } };
    }
  },
  {
    name: 'panel_web_answer',
    description: 'For the QuotaBridge panel: saves the answer the user pasted.',
    inputSchema: { type: 'object', properties: { folder: folderInput, id: { type: 'string' }, answer: { type: 'string' } }, required: ['id', 'answer'], additionalProperties: false },
    _meta: appOnly,
    async run({ folder, id, answer }) {
      const dir = openFolder(folder);
      core.saveAnswer(dir, id, String(answer));
      if (watch?.id === id && watch.dir === dir) stopWatch();
      return taskAnswer(dir, core.readTask(dir, id, true));
    }
  },
  {
    name: 'panel_finished',
    description: 'For the QuotaBridge panel: the ids of all finished tasks, also those too old for the list.',
    inputSchema: { type: 'object', properties: { folder: folderInput }, additionalProperties: false },
    annotations: { readOnlyHint: true },
    _meta: appOnly,
    async run({ folder }) {
      const history = historyOf(openFolder(folder));
      await history.refresh(Infinity);
      const all = history.all();
      return {
        content: [{ type: 'text', text: 'Finished tasks' }],
        structuredContent: { ids: all.filter(isFinished).map(t => t.id), active: all.filter(isActive).length, unreadable: all.filter(t => t.state === 'unreadable').length }
      };
    }
  },
  {
    name: 'panel_delete',
    description: 'For the QuotaBridge panel: deletes exactly the tasks the user confirmed, with their answers.',
    inputSchema: { type: 'object', properties: { folder: folderInput, key: { type: 'string' }, ids: { type: 'array', items: { type: 'string' }, minItems: 1 }, waiting: { type: 'boolean', description: 'Also a task that waits for a pasted answer' }, finish: { type: 'boolean', description: 'Finish earlier deletions of these tasks' } }, required: ['folder', 'key', 'ids'], additionalProperties: false },
    _meta: appOnly,
    async run({ folder, key, ids, waiting, finish }) {
      if (key !== PANEL_KEY) throw new InputError('Only the QuotaBridge panel can delete tasks. Close it and open it again');
      const dir = openFolder(folder);
      core.needIds(ids); // all of them, before the first one is deleted
      const res = {};
      // A few at a time, so the panel stays usable while thousands are deleted.
      for (let i = 0; i < ids.length; i += 10) {
        const some = ids.slice(i, i + 10);
        const part = finish ? core.finishDeletions(dir, some) : core.deleteTasks(dir, some, { waiting: waiting === true });
        for (const [name, list] of Object.entries(part)) res[name] = [...(res[name] || []), ...list];
        await new Promise(resolve => setImmediate(resolve));
      }
      watching(); // a deleted task waits for nothing
      return { content: [{ type: 'text', text: `Deleted ${res.deleted.length}` }], structuredContent: res };
    }
  },
  {
    name: 'panel_cancel',
    description: 'For the QuotaBridge panel: stops a task that the panel or chat started.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
    _meta: appOnly,
    async run({ id }) { await cancelTask(id); return { content: [{ type: 'text', text: `Stopped task ${id}` }] }; }
  }
];

// --- Protocol ----------------------------------------------------------------

const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
const rpcError = (code, message) => Object.assign(new Error(message), { code });

async function handle(method, params) {
  switch (method) {
    case 'initialize':
      return {
        protocolVersion: PROTOCOLS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOLS[0],
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: 'quotabridge', title: 'QuotaBridge', version: VERSION }
      };
    case 'ping': return {};
    case 'tools/list': return { tools: TOOLS.map(({ run, ...tool }) => tool) };
    case 'resources/list': return { resources: [{ uri: PANEL_URI, name: 'QuotaBridge panel', mimeType: PANEL_MIME }] };
    case 'resources/templates/list': return { resourceTemplates: [] };
    case 'resources/read': {
      if (params.uri !== PANEL_URI) throw rpcError(-32002, 'Resource not found');
      const text = fs.readFileSync(path.join(__dirname, 'panel.html'), 'utf8').replace('{{PANEL_KEY}}', PANEL_KEY);
      return { contents: [{ uri: PANEL_URI, mimeType: PANEL_MIME, text, _meta: { ui: { prefersBorder: false } } }] };
    }
    case 'tools/call': {
      const tool = TOOLS.find(t => t.name === params.name);
      if (!tool) throw rpcError(-32602, `Unknown tool: ${params.name}`);
      try {
        await rootsKnown;
        return await tool.run(params.arguments || {});
      } catch (e) {
        return { content: [{ type: 'text', text: e.message }], isError: true };
      }
    }
    default: throw rpcError(-32601, `Method not found: ${method}`);
  }
}

let clientHasRoots = false;
let gotRoots = () => {};
let rootsKnown = Promise.resolve(); // the first task may come before Antigravity has named the open folders

async function receive(msg) {
  if (msg.method === undefined) {
    if (msg.id === 'roots' && Array.isArray(msg.result?.roots)) {
      roots = msg.result.roots.flatMap(r => { try { return [projectFolder(fileURLToPath(r.uri))]; } catch { return []; } });
    }
    if (msg.id === 'roots') gotRoots();
    return;
  }
  if (msg.id === undefined) {
    const changed = msg.method === 'notifications/initialized' || msg.method === 'notifications/roots/list_changed';
    if (changed && clientHasRoots) send({ id: 'roots', method: 'roots/list' });
    return;
  }
  if (msg.method === 'initialize') {
    clientHasRoots = !!msg.params?.capabilities?.roots;
    if (clientHasRoots) rootsKnown = new Promise((resolve) => { gotRoots = resolve; setTimeout(resolve, 3000).unref(); });
  }
  try {
    send({ id: msg.id, result: await handle(msg.method, msg.params || {}) });
  } catch (e) {
    send({ id: msg.id, error: { code: Number.isInteger(e.code) ? e.code : -32603, message: e.message } });
  }
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  for (let i; (i = buffer.indexOf('\n')) >= 0;) {
    const line = buffer.slice(0, i).trim();
    buffer = buffer.slice(i + 1);
    if (!line) continue;
    let msg = null;
    try { msg = JSON.parse(line); } catch { send({ id: null, error: { code: -32700, message: 'Parse error' } }); }
    if (msg && typeof msg === 'object') receive(msg);
  }
});
// Running tasks finish on their own; their answers stay in .delegate/.
process.stdin.on('end', () => process.exit(0));
