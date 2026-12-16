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
const { reviewTask, logTask } = require(path.join(APP_DIR, 'tasks.js'));
const { killTreeSoon, STOP_WAIT_MS } = require(path.join(APP_DIR, 'safe-run.js'));
const webchat = require(path.join(APP_DIR, 'webchat.js'));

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
let watch = null; // { id, dir, stop }: waiting for you to copy the answer in Gemini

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
function startTask({ folder, task, worker, kind }, write, make) {
  // A worker that has this plugin as well must not pass its task on.
  if (process.env.QUOTABRIDGE_DELEGATED) throw new InputError('This is already a delegated task. Do it directly');
  const dir = openFolder(folder);
  if (!make) checkTask(task);
  if (kind !== undefined && !KINDS.includes(kind)) throw new InputError(`"kind" must be one of: ${KINDS.join(', ')}`);
  if (worker !== undefined && worker !== 'auto' && !WORKER_NAMES.includes(worker)) {
    throw new InputError(`"worker" must be one of: auto, ${WORKER_NAMES.join(', ')}`);
  }
  const { text, attachment } = make ? make(dir) : { text: task };
  const record = core.createTask(dir, text, { state: 'running', write }, attachment);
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
    if (task.state !== 'running' || Date.now() >= until) return task;
    await new Promise(r => setTimeout(r, 500));
  }
}

function describeTask(t) {
  const who = `${t.worker || 'no worker yet'}${t.model ? ` (${t.model})` : ''}`;
  if (t.state === 'unreadable') return `The record of task ${t.id} cannot be read. Look at the folder .delegate/${t.id} in the project.`;
  if (t.state === 'running') return `Task ${t.id} is still running (${who}). Call delegate_result with this id to wait for it.`;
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
  return watch && { id: watch.id, folder: watch.dir };
}

let overview = null; // { at, promise }
function getOverview(refresh) {
  if (refresh || !overview || Date.now() - overview.at > 60000) overview = { at: Date.now(), promise: core.getOverview() };
  return overview.promise;
}

/** Looking at a project is not choosing it: only `choose`, a click in the panel, opens one for tasks. */
function folderState(folder, { fromPanel = false, choose = false } = {}) {
  const recent = core.recentProjects();
  let current = folder || roots[0] || '';
  let problem = '';
  let tasks = [];
  if (current) {
    try {
      if (fromPanel && choose) chosen.add(projectFolder(current));
      current = openFolder(current);
      tasks = core.listTasks(current).map(t => ({ ...t, canCancel: children.has(t.id), stopping: !!children.get(t.id)?.stopping }));
    } catch (e) { problem = e.message; current = ''; }
  }
  return { folder: current, problem, folders: [...new Set([...roots, ...(fromPanel ? [...chosen, ...recent] : [])])], tasks, watching: fromPanel ? watching() : null };
}

// --- Tools -------------------------------------------------------------------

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
  const { dir, id } = startTask(kind ? { ...args, kind } : args, write, make && (folder => make(folder, args)));
  return taskAnswer(dir, await waitForTask(dir, id, args.wait_seconds ?? 45));
};

/** Prepares a task for a person to copy. Nothing is sent from here. */
async function prepareWebTask({ folder, task, files, source, log }) {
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
  const made = core.preparePaste(dir, input);
  const t = core.readTask(dir, made.id, true);
  return {
    content: [{ type: 'text', text: `Prepared ${made.files.length} files, about ${made.tokens} tokens. ${describeTask(t)}` }],
    structuredContent: { folder: dir, task: t }
  };
}

const TOOLS = [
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
      const state = folderState();
      const recent = state.tasks.slice(0, 5).map(t => `${t.id} ${t.state} ${t.worker}: ${t.task}`);
      return { content: [{ type: 'text', text: `${core.describeOverview(quota)}\n\nRecent tasks in ${state.folder || 'no folder'}:\n${recent.join('\n') || 'none'}` }] };
    }
  },
  {
    name: 'delegate_task',
    title: 'Delegate a read-only task',
    description: 'Hands a read-only task (search, summary, review) to another AI plan on this computer and returns its answer. The worker is not allowed to change files.',
    inputSchema: withKind(kindInput(['search', 'review', 'think'], '"search": find, list, or summarize (quick model). "review": look for bugs (strong model, default). "think": hard analysis or a plan (strongest model).')),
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
    inputSchema: { type: 'object', properties: { folder: folderInput, key: { type: 'string' }, choose: { type: 'boolean' } }, additionalProperties: false },
    annotations: { readOnlyHint: true },
    _meta: appOnly,
    async run({ folder, key, choose }) { return { content: [{ type: 'text', text: 'Panel state' }], structuredContent: folderState(folder, { fromPanel: key === PANEL_KEY, choose: choose === true }) }; }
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
      properties: { folder: folderInput, source: { type: 'string', enum: ['task', 'review', 'log'] }, task: { type: 'string' }, files: { type: 'array', items: { type: 'string' } }, log: { type: 'string' } },
      additionalProperties: false
    },
    _meta: appOnly,
    run: prepareWebTask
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
    description: 'For the QuotaBridge panel: opens the Gemini app or the folder with files to attach, and waits for the answer the user copies.',
    inputSchema: { type: 'object', properties: { folder: folderInput, id: { type: 'string' }, open: { type: 'string', enum: ['app', 'files', 'nothing'] }, wait: { type: 'boolean' } }, required: ['id'], additionalProperties: false },
    _meta: appOnly,
    async run({ folder, id, open, wait }) {
      const dir = openFolder(folder);
      if (core.readTask(dir, id).state !== 'web') throw new InputError(`Task ${id} does not wait for an answer`);
      if (open === 'files') webchat.openOnDesktop(core.uploadsOf(dir, id).folder);
      if (open === 'app' && webchat.geminiApp()) webchat.openOnDesktop(webchat.geminiApp());
      if (wait !== undefined) {
        stopWatch();
        if (wait) watch = { id, dir, stop: webchat.watchForAnswer(id, (answer) => {
          watch = null;
          try { if (answer && core.readTask(dir, id).state === 'web') core.saveAnswer(dir, id, answer); } catch {} // the user can still paste it
        }) };
      }
      return { content: [{ type: 'text', text: 'Opened' }], structuredContent: { watching: !!watch } };
    }
  },
  {
    name: 'panel_web_stop',
    description: 'For the QuotaBridge panel: stops waiting for a copied answer, whichever project it is for.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    _meta: appOnly,
    async run() { stopWatch(); return { content: [{ type: 'text', text: 'Stopped waiting' }] }; }
  },
  {
    name: 'panel_web_answer',
    description: 'For the QuotaBridge panel: saves the answer the user pasted.',
    inputSchema: { type: 'object', properties: { folder: folderInput, id: { type: 'string' }, answer: { type: 'string' } }, required: ['id', 'answer'], additionalProperties: false },
    _meta: appOnly,
    async run({ folder, id, answer }) {
      const dir = openFolder(folder);
      if (watch?.id === id) stopWatch();
      core.saveAnswer(dir, id, String(answer));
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
      const all = core.listTasks(openFolder(folder), Infinity);
      const count = (...states) => all.filter(t => states.includes(t.state)).length;
      return {
        content: [{ type: 'text', text: 'Finished tasks' }],
        structuredContent: { ids: all.filter(t => !['running', 'web', 'unreadable'].includes(t.state)).map(t => t.id), active: count('running', 'web'), unreadable: count('unreadable') }
      };
    }
  },
  {
    name: 'panel_delete',
    description: 'For the QuotaBridge panel: deletes exactly the tasks the user confirmed, with their answers.',
    inputSchema: { type: 'object', properties: { folder: folderInput, key: { type: 'string' }, ids: { type: 'array', items: { type: 'string' }, minItems: 1 } }, required: ['folder', 'key', 'ids'], additionalProperties: false },
    _meta: appOnly,
    async run({ folder, key, ids }) {
      if (key !== PANEL_KEY) throw new InputError('Only the QuotaBridge panel can delete tasks. Close it and open it again');
      const dir = openFolder(folder);
      const res = core.deleteTasks(dir, ids);
      if (watch && res.deleted.includes(watch.id)) stopWatch();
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
