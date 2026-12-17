'use strict';

/**
 * Hands one task to another AI subscription on this machine and returns a short answer.
 *
 * It only starts the official command-line apps (Antigravity `agy`, Codex, OpenCode, Claude Code)
 * with the login you already have. It never reads, stores, or forwards their credentials.
 * Two exceptions, only if you set them yourself: OPENCODE_API_KEY is sent to opencode.ai to read
 * what is left of an OpenCode Go plan, and GEMINI_API_KEY is given to OpenCode for the "aistudio"
 * worker after you turned that on with "quotabridge.js setup".
 * Guide: docs/DELEGATION.md
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const { git, killTree, STOP_WAIT_MS } = require('./safe-run');
const { reviewTask, logTask, webPack, listFiles, checkReferences, hasSecretFiles } = require('./tasks');
const { KINDS, ORDER, chooseModel } = require('./routes');
const webchat = require('./webchat');
const auto = require('./auto');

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
  aistudio: { bin: 'opencode', label: 'Google AI Studio: your API key, through OpenCode' },
  ultra: { bin: 'opencode', label: 'Google AI Ultra: extra allowance in OpenCode (trial until 9 January 2027)' },
  claude: { bin: 'claude', label: 'Claude Code: Claude plan' }
};

class UsageError extends Error {}

const HELP = `Usage:
  node quotabridge.js serve [folder]         Connect a web AI to a project folder (serve --help)
  node quotabridge.js setup                  Guided setup: checks your apps, adds Google AI Studio, runs a test
  node quotabridge.js setup --check          Only show what works and what is missing
  node quotabridge.js panel [folder]         Open the panel in your browser: quota, tasks, answers, Gemini web
  node quotabridge.js quota                  Show which subscriptions are ready and what is left
  node quotabridge.js run [options] "task"   Give a task to another subscription
  node quotabridge.js review ["focus"]       Let another subscription review your uncommitted changes
  node quotabridge.js log <file> ["question"]  Let another subscription explain a log file
  node quotabridge.js web "task"             Prepare a task for a web chat connected through QuotaBridge
  node quotabridge.js auto [mode]            manual, cli-gemini, cli-codex, cli-claude, balanced or maximum
  node quotabridge.js queue "task"           Queue a read-only brief for a connected Gemini schedule
  node quotabridge.js web --with <path> "task"
                                             Put the task and files into one text to paste into any web chat
  node quotabridge.js collect <id>           Print the answer of an earlier task (--file - saves one first)
  node quotabridge.js install <claude|antigravity|codex|opencode>
                                             Add the "delegate" skill (Antigravity: a plugin with a panel)

Options for run, review, and log:
  --to <${Object.keys(WORKERS).join('|')}|auto>   Who does it (default: auto)
  --for <${KINDS.join('|')}>
                     Kind of task. auto picks the plan and model by it (default: review, with --write: edit)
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

const MAX_OUTPUT = 32 * 1024 * 1024; // characters of an answer; a worker that writes more is stopped
const MAX_ERRORS = 256 * 1024; // only the end of the error output is ever shown

/**
 * `giveUp` sees each line of output and may return a reason to stop the program. `keep` picks the lines
 * worth keeping: these apps also print everything their model reads, which nobody needs afterwards.
 */
function runProcess(bin, args, { cwd, input = '', timeoutMs, env = {}, giveUp, keep }) {
  return new Promise((resolve) => {
    let cmd;
    try { cmd = commandLine(bin, args); } catch (e) { resolve({ code: -1, timedOut: false, stdout: '', stderr: e.message }); return; }
    const child = spawn(cmd.file, cmd.args, {
      cwd, env: { ...childEnv(), ...env }, windowsHide: true, detached: !IS_WIN, stdio: ['pipe', 'pipe', 'pipe'], ...cmd.opts
    });
    let out = '';
    let err = '';
    let timedOut = false;
    let gaveUp = '';
    let line = '';
    let stuckTimer;
    const stop = () => {
      // Started first, so the time that ending it takes counts as well.
      stuckTimer ||= setTimeout(() => {
        for (const s of [child.stdin, child.stdout, child.stderr]) s.destroy();
        child.unref();
        done(-1, '', child.pid);
      }, STOP_WAIT_MS);
      if (IS_WIN) killTree(child.pid);
      else { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }
    };
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
    const onSignal = () => { stop(); process.exit(130); };
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
    const done = (code, failure, stuck = 0) => {
      clearTimeout(timer);
      clearTimeout(stuckTimer);
      process.removeListener('SIGINT', onSignal);
      process.removeListener('SIGTERM', onSignal);
      resolve({ code, timedOut, gaveUp, stuck, stdout: out, stderr: failure || err });
    };
    for (const s of [child.stdout, child.stderr]) s.setEncoding('utf8'); // also joins a letter that was cut in two
    child.stdout.on('data', (d) => {
      if (gaveUp) return; // keep reading, or the program could not end
      const lines = (line + d).split('\n');
      line = lines.pop();
      if (keep) out += lines.filter(l => keep.test(l)).map(l => `${l}\n`).join('');
      else out += d;
      gaveUp = (giveUp && lines.map(giveUp).find(Boolean)) || '';
      if (!gaveUp && out.length + line.length > MAX_OUTPUT) gaveUp = 'it wrote far more than an answer, so it was stopped';
      if (gaveUp) stop();
    });
    child.stderr.on('data', (d) => {
      err += d;
      if (err.length > 2 * MAX_ERRORS) err = err.slice(-MAX_ERRORS);
    });
    child.on('error', e => done(-1, e.message));
    child.on('close', (code) => {
      if (keep && keep.test(line)) out += line;
      done(code);
    });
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

/** Order for `auto`: the plans that suit this kind of task, and among equals the one with quota to spare. */
const FIXED_SCORE = { codex: 1, ultra: 1.1 }; // the Ultra extra would expire each month
function rankWorkers({ installed, buckets, exclude = [], kind = 'review', now }) {
  return ORDER[kind].flatMap(group => group.flatMap(name => {
    const w = WORKERS[name];
    if (!installed.includes(w.bin) || exclude.includes(name)) return [];
    const state = w.group ? poolState(buckets, w.group, now) : null;
    if (state && state.left < MIN_REMAINING) return [];
    return [{ name, score: state ? state.pace : FIXED_SCORE[name] ?? 0 }];
  }).sort((x, y) => y.score - x.score).map(x => x.name));
}

/** Why there is no percentage to show for this worker. */
function quotaNote(name, w, installed, state) {
  if (!installed) return `Not installed ("${w.bin}" not found)`;
  if (state) return '';
  if (w.bin === 'agy') return 'Quota could not be read. Run "agy" once and sign in';
  if (name !== 'opencode') return 'Installed. Its quota is only shown in the app itself';
  return process.env.OPENCODE_API_KEY ? 'Quota could not be read. Check OPENCODE_API_KEY' : 'Installed. To see what is left, set OPENCODE_API_KEY';
}

// --- Google AI Studio ------------------------------------------------------

const settingsFile = () => path.join(process.env.QUOTABRIDGE_HOME || path.join(os.homedir(), '.quotabridge'), 'settings.json');
const readSettings = () => readJsonFile(settingsFile()) || {};
function saveSettings(patch) {
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true, mode: 0o700 });
  fs.writeFileSync(settingsFile(), JSON.stringify({ ...readSettings(), ...patch }, null, 2) + '\n', { mode: 0o600 });
}

const keyPrint = (key) => crypto.createHash('sha256').update(key).digest('hex').slice(0, 16);

/** A key may cost money, so it is used only after setup checked this very key and you agreed. */
function aiStudioState() {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return { ready: false, note: 'Off. Run "node quotabridge.js setup" to add it' };
  const saved = readSettings().aistudio;
  if (saved?.key !== keyPrint(key)) return { ready: false, note: 'A key is set but not turned on. Run "node quotabridge.js setup"' };
  return { ready: true, note: `${saved.paid ? 'On, with a key that COSTS MONEY per use' : 'On, free tier'}. What is left: aistudio.google.com/rate-limit` };
}

/** The accounts OpenCode is connected to, by name only. It is asked, its login file is never read. */
async function openCodeAccounts() {
  const bin = findBin('opencode');
  if (!bin) return { go: false, ultra: false };
  const { stdout, code } = await runProcess(bin, ['auth', 'list'], { cwd: os.homedir(), timeoutMs: 20000 });
  if (code !== 0) return { go: true, ultra: false }; // unknown: let it try
  return { go: /^OpenCode Go\b/m.test(stdout), ultra: /^Google AI Ultra\b/im.test(stdout) };
}

const ULTRA_TRIAL_END = Date.UTC(2027, 0, 10);
function ultraState(accounts) {
  if (!accounts.ultra) return { ready: false, note: 'Off. Only for AI Ultra members: run "node quotabridge.js setup"' };
  if (!readSettings().ultra) return { ready: false, note: 'Connected but not turned on. Run "node quotabridge.js setup"' };
  return { ready: true, note: `On. What is left: type /usage in OpenCode${Date.now() > ULTRA_TRIAL_END ? '. Google planned this trial until 9 January 2027, so it may have ended' : ''}` };
}

/** Workers that need more than an installed app: are they ready, and what to say about them. */
async function findStates() {
  const accounts = await openCodeAccounts();
  return { aistudio: aiStudioState(), ultra: ultraState(accounts), opencode: { ready: accounts.go, note: 'Not signed in. Only for an OpenCode Go plan: run "opencode auth login"' } };
}
const namesNotReady = (states) => Object.keys(states).filter(name => !states[name].ready);

/** What the quota command and the Antigravity panel show. */
async function getOverview(exclude = hostWorker()) {
  const [buckets, states] = await Promise.all([readQuota(), findStates()]);
  const workers = Object.entries(WORKERS).map(([name, w]) => {
    const special = findBin(w.bin) && states[name];
    const installed = special ? special.ready : !!findBin(w.bin);
    const state = installed && w.group ? poolState(buckets, w.group) : null;
    return {
      name, label: w.label, installed, note: special && (name !== 'opencode' || !special.ready) ? special.note : quotaNote(name, w, installed, state),
      limits: state ? state.buckets.map(x => ({ window: x.window, left: x.remaining_fraction, resets: x.reset_time || null })) : []
    };
  });
  const installed = installedBins();
  exclude = [...exclude, ...namesNotReady(states)];
  const orders = Object.fromEntries(KINDS.map(kind => [kind, rankWorkers({ installed, buckets, exclude, kind })]));
  return { workers, orders };
}

function describeOverview({ workers, orders }) {
  const lines = [];
  for (const w of workers) {
    lines.push(`${w.name.padEnd(11)} ${w.label}`);
    if (w.note) lines.push(`            ${w.note}`);
    for (const l of w.limits) {
      lines.push(`            ${Math.round(l.left * 100)}% of the ${l.window} limit left${l.resets ? `, resets ${new Date(l.resets).toLocaleString()}` : ''}`);
    }
  }
  const list = order => order.join(', then ') || 'nothing (no worker available)';
  lines.push('', `auto for search and log: ${list(orders.search)}`, `auto for everything else: ${list(orders.review)}`);
  return lines.join('\n');
}

const installedBins = () => [...new Set(Object.values(WORKERS).map(w => w.bin))].filter(findBin);
// Called from Claude Code, sending work to Claude Code would save nothing.
const hostWorker = () => (process.env.CLAUDECODE ? ['claude'] : []);

// --- Tasks -----------------------------------------------------------------

const UPLOADS_DIR = 'attach-these';
const ID_RE = /^\d{14}-[0-9a-f]{4}$/;

/** A downloaded project could bring a ".delegate" that leads to other files on this computer. */
function refuseLink(file) {
  let st;
  try { st = fs.lstatSync(file); } catch { return; } // not there yet
  if (st.isSymbolicLink()) throw new Error(`${file} is a link to another place. Delete it first`);
}

/** `attachment` is a file the task needs, such as a diff. The text calls its folder {{TASK_DIR}}. */
function createTask(dir, text, status, attachment) {
  const base = path.join(dir, WORK_DIR);
  refuseLink(base);
  fs.mkdirSync(base, { recursive: true });
  const ignore = path.join(base, '.gitignore');
  try { fs.writeFileSync(ignore, '*\n', { flag: 'wx' }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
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

const TASK_FILES = ['result.md', 'status.json', 'task.md', 'for-web-chat.md', UPLOADS_DIR];

function taskAt(dir, id, files = true) {
  if (!ID_RE.test(id || '')) throw new UsageError('A task id looks like 20260131120000-1a2b');
  const rel = `${WORK_DIR}/${id}`;
  for (const part of [WORK_DIR, rel, ...(files ? TASK_FILES.map(f => `${rel}/${f}`) : [])]) refuseLink(path.join(dir, part));
  return { id, rel, dir, resultFile: path.join(dir, rel, 'result.md') };
}

function readJsonFile(file) {
  try { return parseJson(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/** Every task keeps its progress in status.json, so other programs can follow it. */
function saveStatus(task, patch) {
  const file = path.join(task.dir, task.rel, 'status.json');
  const text = JSON.stringify({ ...readJsonFile(file), ...patch }, null, 2) + '\n';
  // Written beside it and then swapped, so nobody reads half a file and a crash keeps the old one.
  const next = `${file}.${process.pid}`;
  fs.writeFileSync(next, text);
  for (let attempt = 0; ; attempt++) {
    try { fs.renameSync(next, file); return; } catch (e) {
      // Windows refuses the swap while another program reads the file.
      if (attempt >= 20) { fs.rmSync(next, { force: true }); throw e; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
}

/** Only a clear answer counts: 'alive', 'gone', or 'unknown' when the number or the answer makes no sense. */
function processState(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || pid > 0x7fffffff) return 'unknown';
  try { process.kill(pid, 0); return 'alive'; } catch (e) { return { EPERM: 'alive', ESRCH: 'gone' }[e.code] || 'unknown'; }
}

const STATES = ['running', 'web', 'done', 'failed', 'stopped', 'cancelled'];

/** "unreadable": the folder looks like a task, but QuotaBridge cannot tell what is in it. */
function readTask(dir, id, full = false) {
  const task = taskAt(dir, id, false);
  const there = new Set();
  // Asked once for all names, because this runs for thousands of old tasks.
  try { for (const name of fs.readdirSync(path.join(dir, task.rel))) there.add(name); } catch {}
  for (const name of TASK_FILES) if (there.has(name)) refuseLink(path.join(dir, task.rel, name));
  const read = name => { try { return fs.readFileSync(path.join(dir, task.rel, name), 'utf8'); } catch { return ''; } };
  const hasAnswer = () => { try { return fs.statSync(task.resultFile).size > 0; } catch { return false; } };
  const status = readJsonFile(path.join(dir, task.rel, 'status.json')) || {};
  const ours = STATES.includes(status.state) && !isNaN(Date.parse(status.started)) && there.has('task.md');
  let state = ours ? status.state : 'unreadable';
  // Nobody can tell whether it still works: neither finished nor safe to delete.
  if (state === 'running') state = { alive: 'running', gone: 'stopped', unknown: 'unreadable' }[processState(status.pid)];
  if (state === 'web' && hasAnswer()) state = 'done';
  const text = read('task.md');
  return {
    id, state, write: typeof status.write === 'boolean' ? status.write : null, // null: not recorded
    kind: String(status.kind || ''), step: state === 'running' ? String(status.step || '') : '',
    tried: Array.isArray(status.tried) ? status.tried.map(x => ({ worker: String(x?.worker || ''), error: String(x?.error || '') })) : [],
    worker: String(status.worker || ''), model: String(status.model || ''), error: String(status.error || ''), files: String(status.files || ''),
    started: String((ours && status.started) || id.replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d).*/, '$1-$2-$3T$4:$5:$6Z')), seconds: Number(status.seconds) || 0,
    tokens: status.tokens || null, references: status.references || null,
    task: full ? text : text.trim().split('\n')[0].slice(0, 200),
    ...(full ? { result: read('result.md') } : {})
  };
}

/**
 * What was filled in when the task was started, to fill it in again. `source` says how the task was made;
 * it is '' for tasks that were stored before this was recorded, and what is not known stays undefined.
 */
function readForm(dir, id) {
  const { form: saved, kind } = readJsonFile(path.join(dir, taskAt(dir, id).rel, 'status.json')) || {};
  const { task } = readTask(dir, id, true);
  const text = v => (typeof v === 'string' && v.length <= 20000 ? v : undefined);
  if (['task', 'review', 'log'].includes(saved?.source)) {
    const files = Array.isArray(saved.files) ? saved.files.filter(f => text(f)) : undefined;
    const log = text(saved.log);
    return {
      source: saved.source, kind: text(saved.kind) || '', text: saved.source === 'task' ? task.trim() : text(saved.text) || '', log, files, worker: text(saved.worker),
      missing: [...(files || []), ...(log ? [log] : [])].filter((f) => { try { listFiles(dir, [f]); return false; } catch { return true; } })
    };
  }
  // These two begin with words of our own, see tasks.js. They are never passed off as yours.
  const made = /^Review the uncommitted changes in this project\./.test(task) ? 'review' : /^Explain what went wrong in the log /.test(task) ? 'log' : '';
  return { source: '', kind: made || String(kind || ''), text: made ? undefined : task.trim(), missing: [] };
}

/** Newest first. Tasks of the same second are in the order of their random ending, always the same. */
function taskIds(dir) {
  let names = [];
  try { refuseLink(path.join(dir, WORK_DIR)); names = fs.readdirSync(path.join(dir, WORK_DIR)); } catch {}
  return names.filter(n => ID_RE.test(n)).sort().reverse();
}

function listTasks(dir, limit = 30) {
  // One folder that cannot be read, or is a link, must not hide all others.
  return taskIds(dir).slice(0, limit).flatMap((id) => { try { return [readTask(dir, id)]; } catch { return []; } });
}

const needIds = (ids) => {
  if (!Array.isArray(ids) || !ids.length) throw new UsageError('Name the tasks to delete');
  for (const id of ids) if (!ID_RE.test(id)) throw new UsageError('A task id looks like 20260131120000-1a2b');
};
const isThere = (file) => { try { fs.lstatSync(file); return true; } catch { return false; } };
const removeFolder = folder => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3 });

/**
 * Deletes exactly the tasks named. Each is looked at again right before: running and unreadable ones
 * stay, and so do tasks that wait for a pasted answer, unless `waiting` says they are meant.
 * `failed` are untouched. `pending` were moved away, but what is left of them could not be removed.
 */
function deleteTasks(dir, ids, { waiting = false } = {}) {
  needIds(ids);
  const res = { deleted: [], kept: [], failed: [], pending: [], absent: [] };
  for (const id of new Set(ids)) {
    const away = path.join(dir, WORK_DIR, `deleted-${id}`);
    try {
      const from = path.join(dir, taskAt(dir, id).rel);
      if (!isThere(from)) { res.absent.push(id); continue; }
      const { state } = readTask(dir, id);
      if (state === 'running' || state === 'unreadable' || (state === 'web' && !waiting)) { res.kept.push({ id, state }); continue; }
      if (isThere(away)) throw new Error(`${away} is in the way. Finish that deletion first`);
      // Moved first, which works completely or not at all: no task in the list is half deleted.
      fs.renameSync(from, away);
      if (state === 'web') {
        try { fs.unlinkSync(path.join(auto.location(fs.realpathSync.native(dir)), 'pending', id)); } catch { /* already collected */ }
      }
    } catch (e) { res.failed.push({ id, error: e.message }); continue; }
    try { removeFolder(away); res.deleted.push(id); } catch (e) { res.pending.push({ id, error: e.message }); }
  }
  return res;
}

const OWN_FILE = /^(status\.json(\.\d+)?|task\.md|result\.md|for-web-chat\.md|codex\.md|brief\.md|changes\.diff|log\.txt|attach-these)$/;

/** Deletions that did not finish. They stay listed until someone finishes them. */
function unfinishedDeletions(dir) {
  try { return fs.readdirSync(path.join(dir, WORK_DIR)).flatMap(n => (n.startsWith('deleted-') && ID_RE.test(n.slice(8)) ? [n.slice(8)] : [])); } catch { return []; }
}

/** Tries again for exactly the tasks named. A folder with anything that is not ours is left alone. */
function finishDeletions(dir, ids) {
  needIds(ids);
  refuseLink(path.join(dir, WORK_DIR));
  const res = { deleted: [], pending: [], absent: [] };
  for (const id of new Set(ids)) {
    const away = path.join(dir, WORK_DIR, `deleted-${id}`);
    try {
      if (!isThere(away)) { res.absent.push(id); continue; }
      refuseLink(away);
      const strange = fs.readdirSync(away).find(name => !OWN_FILE.test(name));
      if (strange) throw new Error(`It holds "${strange}", which is not from QuotaBridge. Look at it and delete the folder yourself`);
      removeFolder(away);
      res.deleted.push(id);
    } catch (e) { res.pending.push({ id, error: e.message }); }
  }
  return res;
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

async function pickModel(bin, name, kind) {
  const { stdout } = await runProcess(bin, ['models'], { cwd: process.cwd(), timeoutMs: 45000 });
  const ids = stdout.split(/\r?\n/).map(l => l.split(/\s/)[0]).filter(id => /^[\w.-]+$/.test(id));
  const model = chooseModel(name, kind, ids);
  if (!model) throw new Error(`"agy models" lists no model for ${name}`);
  return model;
}

/** Codex keeps the list of models your plan offers. Without it, Codex uses its own default. */
function pickCodexModel(kind) {
  const file = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'models_cache.json');
  const models = readJsonFile(file)?.models;
  if (!Array.isArray(models)) return '';
  return chooseModel('codex', kind, models.filter(m => m?.visibility === 'list' && /^[\w.-]+$/.test(m.slug)).map(m => m.slug));
}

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

/** Version 1 has other permission names and would ignore the rules above, so it never runs, whatever model was asked for. */
async function needOpenCode2(bin) {
  const version = await runProcess(bin, ['--version'], { cwd: os.homedir(), timeoutMs: 30000 });
  if (!(Number(version.stdout.match(/(\d+)\.\d+/)?.[1]) >= 2)) throw new Error('OpenCode 2 or newer is needed. Run "opencode upgrade"');
}

async function pickOpenCodeModel(bin, name, kind) {
  const { stdout } = await runProcess(bin, ['models'], { cwd: os.homedir(), timeoutMs: 45000, env: { ...openCodeEnv(false), ...providerEnv(name) } });
  const provider = PROVIDERS[name];
  // "free" and "contributor" models may use requests for training.
  const ids = stdout.split(/\r?\n/).map(l => l.trim().split('/')).filter(([p, id, more]) => p === provider && more === undefined && /^[\w.-]+$/.test(id) && !/free|contributor/.test(id));
  const model = chooseModel(name, kind, ids.map(([, id]) => id));
  if (!model) throw new Error(name !== 'opencode' ? 'OpenCode lists no fitting Google model' : 'No OpenCode Go models found. Run "opencode auth login" and choose OpenCode Go');
  return `${provider}/${model}`;
}

const PROVIDERS = { opencode: 'opencode-go', aistudio: 'google', ultra: 'google-ai-plan' };
const providerEnv = (name) => (name === 'aistudio' ? { GEMINI_API_KEY: process.env.GEMINI_API_KEY || '' } : {});

/** OpenCode repeats a refused request for hours. Another plan is quicker. */
function tooBusy(line) {
  const event = line.includes('"retry"') && parseJson(line);
  if (!event || event.type !== 'retry' || !(event.attempt >= 3 || event.error?.retryAfterMs > 60000)) return '';
  return String(event.error?.message || 'the provider keeps refusing the request').slice(0, 300);
}

const answerTokens = (text) => Math.ceil(text.length / 4);
const jsonLines = (text) => text.split(/\r?\n/).map(parseJson).filter(Boolean);

/** `used` is what the worker read and wrote; repeated reading from its cache is counted apart. */
const countTokens = (fresh, output, cached) => {
  const used = (fresh || 0) + (output || 0);
  return used > 0 ? { used, cached: cached || 0 } : null;
};

/** Runs one worker. Resolves to { ok, text, error, model }. */
async function runWorker(name, task, { write, model, timeoutMs, kind }) {
  const working = () => saveStatus(task, { model: model || '', step: 'working' });
  const bin = findBin(WORKERS[name].bin);
  if (!bin) return { ok: false, text: '', error: `"${WORKERS[name].bin}" is not installed` };
  const opts = { cwd: task.dir, timeoutMs };
  let res;
  let text = '';
  let failed = '';
  let tokens = null;
  if (WORKERS[name].bin === 'agy') {
    try { model = model || await pickModel(bin, name, kind); } catch (e) { return { ok: false, text: '', error: e.message }; }
    // Long briefs do not fit on a Windows command line, so point at a file instead.
    // Without a person to ask, Antigravity refuses shell commands and can end with no answer.
    let prompt = `The project folder is ${task.dir}. Open files by their full path with your file viewing${write ? ' and editing' : ''} tools. Never use run_command: it is blocked in this run.\n${task.brief}`;
    if (prompt.length > MAX_ARG_CHARS) {
      fs.writeFileSync(path.join(task.dir, task.rel, 'brief.md'), prompt);
      prompt = `Read ${task.rel}/brief.md completely and follow it.`;
    }
    working();
    res = await runProcess(bin, ['--mode', write ? 'accept-edits' : 'plan', '--output-format', 'json', '--model', model, '-p', prompt], opts);
    const json = parseJson(res.stdout);
    text = json?.response || '';
    tokens = countTokens(json?.usage?.input_tokens, json?.usage?.output_tokens, json?.usage?.cache_read_tokens);
    if (!json || json.status !== 'SUCCESS') failed = json?.error?.message || json?.error || json?.status || 'no readable answer';
  } else if (name === 'codex') {
    // Only raised when the model is ours to choose; otherwise your own Codex settings count.
    const deep = !model && kind === 'think';
    model = model || pickCodexModel(kind);
    working();
    res = await runProcess(bin, [
      'exec', '--sandbox', write ? 'workspace-write' : 'read-only', '--skip-git-repo-check', '--color', 'never', '--json',
      ...(model ? ['--model', model] : []), ...(deep ? ['-c', 'model_reasoning_effort=high'] : []), '--output-last-message', `${task.rel}/codex.md`, '-'
    ], { ...opts, input: task.brief, keep: /"(turn\.completed|turn\.failed|error)"/ });
    try { text = fs.readFileSync(path.join(task.dir, task.rel, 'codex.md'), 'utf8'); } catch {}
    const events = jsonLines(res.stdout);
    const u = events.findLast(e => e.type === 'turn.completed')?.usage;
    tokens = countTokens(u?.input_tokens - (u?.cached_input_tokens || 0), u?.output_tokens, u?.cached_input_tokens);
    const problem = events.findLast(e => e.type === 'turn.failed' || e.type === 'error');
    if (res.code !== 0 && problem) failed = String(problem.error?.message || problem.message || 'failed').slice(0, 400);
  } else if (Object.hasOwn(PROVIDERS, name)) {
    const studio = name === 'aistudio' ? aiStudioState() : name === 'ultra' ? ultraState(await openCodeAccounts()) : null;
    if (studio && !studio.ready) return { ok: false, text: '', error: studio.note };
    try { await needOpenCode2(bin); model = !model ? await pickOpenCodeModel(bin, name, kind) : model.startsWith(`${PROVIDERS[name]}/`) ? model : `${PROVIDERS[name]}/${model}`; } catch (e) { return { ok: false, text: '', error: e.message }; }
    working();
    // Started without the shared background service, which would not see these settings.
    res = await runProcess(bin, ['run', '--standalone', '--archived', '--format', 'json', '--agent', 'quotabridge', '--model', model],
      { ...opts, input: task.brief, env: { ...openCodeEnv(write, !hasSecretFiles(task.dir)), ...providerEnv(name) }, giveUp: tooBusy, keep: /"(text|step_finish|error)"/ });
    const events = jsonLines(res.stdout);
    const answers = events.filter(e => e.type === 'text' && e.part?.text);
    text = answers.filter(e => e.part.messageID === answers.at(-1).part.messageID).map(e => e.part.text).join('\n');
    const sum = pick => events.reduce((n, e) => n + (e.type === 'step_finish' && pick(e.part?.tokens || {}) || 0), 0);
    tokens = countTokens(sum(t => t.input + (t.cache?.write || 0)), sum(t => t.output + (t.reasoning || 0)), sum(t => t.cache?.read));
    const problem = events.findLast(e => e.type === 'error');
    if (problem) failed = String(problem.error?.message || 'failed').slice(0, 400);
  } else {
    working();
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
  if (res.timedOut) failed = `no answer within ${Math.round(timeoutMs / 6000) / 10} minutes`;
  else if (res.gaveUp) failed = res.gaveUp;
  else if (!failed && res.code !== 0) failed = `the app stopped with an error, exit code ${res.code}`;
  else if (!failed && !text.trim()) failed = 'the answer was empty';
  if (res.stuck) failed += `, and it could not be stopped. Process ${res.stuck} may still be working`;
  const detail = res.stderr.trim().split(/\r?\n/).slice(-3).join(' ').slice(0, 400);
  return { ok: !failed, text, model, tokens, stuck: res.stuck, error: failed ? `${failed}${detail ? ` (${detail})` : ''}` : '' };
}

/** Content fingerprint of the working tree, so any change a worker makes is noticed. */
function treeState(dir) {
  const status = git(dir, ['status', '--porcelain=v1', '-uall']);
  if (status.status !== 0) return null;
  const untracked = git(dir, ['ls-files', '--others', '--exclude-standard', '-z']).stdout.split('\0').filter(Boolean).map(f => {
    try { const st = fs.statSync(path.join(dir, f)); return `${f}|${st.size}|${st.mtimeMs}`; } catch { return f; }
  });
  return { files: status.stdout.trim(), print: [status.stdout, git(dir, ['diff', 'HEAD']).stdout, ...untracked].join('\n') };
}

const MAX_STAMPS = 50000;

/**
 * Size and time of every file, also without Git and for files Git ignores. Not their content: a worker
 * that puts back both would go unnoticed. Takes about half a second for 10,000 files. Without `text`, `problem` says why.
 */
function fileStamps(dir) {
  const stamps = [];
  const walk = (folder) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      if (entry.name === '.git' || (folder === dir && entry.name === WORK_DIR)) continue;
      const file = path.join(folder, entry.name);
      if (entry.isDirectory()) { stamps.push(file); walk(file); } else {
        const st = fs.lstatSync(file);
        stamps.push(`${file}|${st.size}|${st.mtimeMs}`);
      }
      if (stamps.length > MAX_STAMPS) throw Object.assign(new Error(), { tooMany: true });
    }
  };
  try { walk(dir); } catch (e) { return { problem: e.tooMany ? `This project has more than ${MAX_STAMPS.toLocaleString('en')} files, too many to check for half-finished changes` : 'Not every file could be checked for half-finished changes' }; }
  return { text: stamps.join('\n') };
}

const unsure = (before, after) => before.problem || after.problem || (before.text === after.text ? '' : 'Files changed before it failed');

function releaseLock(dir, pid) {
  const file = path.join(dir, WORK_DIR, 'write.lock');
  try { if (Number(fs.readFileSync(file, 'utf8')) === pid) fs.unlinkSync(file); } catch {}
}

/** A worker that could not be stopped keeps the lock until it ends by itself. */
function keepLock(dir, pid) {
  fs.writeFileSync(path.join(dir, WORK_DIR, 'write.lock'), String(pid));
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
  throw new Error('Another --write task is starting in this project. Try again');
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
  opts.kind ||= write ? 'edit' : 'review';
  const task = opts.id ? taskAt(dir, opts.id) : createTask(dir, text, {}, opts.attachment);
  opts.text = readTask(dir, task.id, true).task;
  saveStatus(task, { state: 'running', pid: process.pid, write, kind: opts.kind });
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
  saveStatus(task, { step: 'choosing' });
  if (write) lockForWriting(dir);
  const before = treeState(dir);
  const stamps = write ? fileStamps(dir) : null;
  if (write && !before) console.error('Warning: this folder is not a Git repository, so changes cannot be listed or undone with Git.');
  const candidates = opts.to !== 'auto' ? [opts.to] : rankWorkers({
    installed: installedBins(), buckets: await readQuota(), exclude: [...opts.not, ...hostWorker(), ...namesNotReady(await findStates())], kind: opts.kind
  });
  if (!candidates.length) throw new Error('No worker is available. Run "node quotabridge.js quota" to see why');

  const errors = [];
  const tried = []; // plans that could not do it, kept also when a later one could
  for (const name of candidates) {
    const started = Date.now();
    console.error(`Task ${task.id}: asking ${name} (${write ? 'may edit files' : 'read-only'})…`);
    saveStatus(task, { worker: name, model: '', step: 'preparing' });
    const res = await runWorker(name, task, opts);
    const after = treeState(dir);
    const changed = !!before && before.print !== after?.print;
    const seconds = Math.round((Date.now() - started) / 1000);
    const summary = { model: res.model || '', seconds, files: changed ? after?.files || '' : '' };
    if (res.ok) {
      const warning = changed && !write ? 'Files changed during a read-only task' : '';
      const checks = {
        tokens: res.tokens && { ...res.tokens, answer: answerTokens(res.text) },
        references: checkReferences(dir, res.text)
      };
      fs.writeFileSync(task.resultFile, res.text);
      saveStatus(task, { state: 'done', ...summary, ...checks, error: warning });
      printResult(task, res.text);
      console.log(`\n--- ${name}${res.model ? ` (${res.model})` : ''}, ${seconds} s, task ${task.id}`);
      for (const line of describeChecks(checks)) console.log(line);
      if (changed) console.log(`${write ? 'Files now changed in Git (review with "git diff")' : `WARNING: ${warning.toLowerCase()}`}:\n${after?.files || ''}`);
      else if (write && before) console.log('Git shows no changed files.');
      return 0;
    }
    console.error(`${name} failed: ${res.error}`);
    errors.push(`${name}: ${res.error}`);
    tried.push({ worker: name, error: res.error });
    // A half-finished edit must be looked at, not continued by a second agent.
    const reason = res.stuck ? 'It may still be working'
      : changed ? 'Files changed before it failed' : write ? unsure(stamps, stamps.problem ? stamps : fileStamps(dir)) : '';
    if (res.stuck && write) keepLock(dir, res.stuck);
    if (reason) errors.push(`${reason}, so no other worker was tried`);
    saveStatus(task, { ...summary, tried, error: errors.join('\n') });
    if (reason) {
      console.error(`${reason}, so no other worker was tried${summary.files ? `:\n${summary.files}` : ''}`);
      break;
    }
  }
  saveStatus(task, { state: 'failed' });
  return 1;
}

// --- Other commands --------------------------------------------------------

function queueTask(dir, text, kind = 'search', form) {
  if (process.env.QUOTABRIDGE_DELEGATED) throw new Error('This is already a delegated task. Do it directly');
  if (!auto.webEnabled(auto.mode(dir))) throw new Error('Gemini pickup is paused for this project. Set up Auto delegation first.');
  if (!['search', 'review', 'log', 'think'].includes(kind)) throw new Error('Only read-only tasks can be queued.');
  if (typeof text !== 'string' || !text.trim() || text.length > 100000) throw new Error('Enter a task of 1 to 100000 characters.');
  const brief = require('./tasks').redact(text.trim());
  const record = createTask(dir, brief, { state: 'web', pid: 0, worker: 'connector', kind, write: false, acceptResult: true, form });
  try { auto.register(dir, record.id, brief); }
  catch (e) { saveStatus(record, { state: 'failed', error: 'Could not register task for pickup' }); throw e; }
  return { ...record, queued: true };
}

function prepareWeb(dir, text) {
  const task = createTask(dir, text, { state: 'web', pid: 0, acceptResult: true });
  console.log(`Task ${task.id} is ready. Paste this into the web chat that is connected to QuotaBridge:

Use the QuotaBridge connector. Read ${task.rel}/task.md and do what it says in this project. Read only the files you need. Call submit_result with task_id "${task.id}" and content containing your full answer. Reply "done" only after it succeeds. If unavailable, show the answer here and explain the error.

When it says done: node quotabridge.js collect ${task.id}`);
}

/** One text with the task and its files, for a web chat that cannot read this computer. */
/** The folder with images, PDFs, and Office files to drag into Gemini, and their names. */
function uploadsOf(dir, id) {
  const folder = path.join(dir, taskAt(dir, id).rel, UPLOADS_DIR);
  try { return { folder, names: fs.readdirSync(folder) }; } catch { return { folder, names: [] }; }
}

function preparePaste(dir, input, form) {
  const pack = webPack(dir, input);
  const task = createTask(dir, input.text.replaceAll('{{TASK_DIR}}/', ''), { state: 'web', pid: 0, write: false, worker: 'web', ...(form ? { form } : {}) });
  const file = path.join(dir, task.rel, 'for-web-chat.md');
  const content = pack.content + webchat.closing(task.id);
  fs.writeFileSync(file, content);
  if (pack.uploads.length) {
    const target = path.join(dir, task.rel, UPLOADS_DIR);
    fs.mkdirSync(target);
    pack.uploads.forEach((f, i) => fs.copyFileSync(path.join(dir, f), path.join(target, pack.uploadNames[i]), fs.constants.COPYFILE_EXCL));
  }
  return { ...task, file, content, files: pack.files, uploads: pack.uploads, tokens: answerTokens(content) };
}

/** Keeps an answer that a person copied from a web chat. */
function saveAnswer(dir, id, text) {
  const task = taskAt(dir, id);
  if (readTask(dir, id).worker !== 'web') throw new Error(`Task ${id} was not prepared for pasting`);
  if (!text.trim()) throw new Error('The answer is empty');
  text = webchat.cleanAnswer(text, id);
  if (!text.trim()) throw new Error('The answer is empty');
  fs.writeFileSync(task.resultFile, text);
  saveStatus(task, { state: 'done', references: checkReferences(dir, text) });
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
    console.log(`Installed version ${pluginVersions().installed} in ${dir}\nRestart Antigravity. In the desktop app, open Plugins > QuotaBridge, or type "/delegate …" in a chat.`);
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
  const dir = pluginDir();
  const source = path.join(__dirname, 'antigravity');
  const manifest = readJsonFile(path.join(source, 'plugin.json'));
  if (fs.existsSync(dir) && readJsonFile(path.join(dir, 'plugin.json'))?.repository !== manifest.repository) {
    throw new Error(`${dir} already exists and is not ours. Nothing was changed`);
  }
  try {
    fs.cpSync(source, dir, { recursive: true });
    for (const name of ['delegate.js', 'auto.js', 'tasks.js', 'routes.js', 'webchat.js', 'safe-run.js', 'history.js', 'quotabridge.js', 'LICENSE']) fs.copyFileSync(path.join(__dirname, name), path.join(dir, name));
    checkPlugin(dir, manifest.version);
  } catch (e) { throw new Error(`The plugin was not installed completely (${e.message}). Close Antigravity and run this again`); }
  return dir;
}

const pluginDir = () => path.join(os.homedir(), '.gemini', 'config', 'plugins', 'quotabridge');
const pluginVersions = () => ({ installed: readJsonFile(path.join(pluginDir(), 'plugin.json'))?.version || '', here: readJsonFile(path.join(__dirname, 'antigravity', 'plugin.json'))?.version || '' });

/** Starts the copy once, the way Antigravity does, so a missing or old file shows now and not later. */
function checkPlugin(dir, version) {
  for (const file of ['panel.html', 'mcp_config.json', 'skills/delegate/SKILL.md']) if (!fs.existsSync(path.join(dir, file))) throw new Error(`${file} is missing`);
  const { stdout, stderr } = spawnSync(process.execPath, [path.join(dir, 'server.js')], { cwd: dir, encoding: 'utf8', timeout: 20000, windowsHide: true, input: '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}\n' });
  const answer = parseJson((stdout || '').split('\n')[0])?.result?.serverInfo?.version;
  if (answer !== version) throw new Error(answer ? `it reports version ${answer} instead of ${version}` : `it does not start: ${(/^\w*Error.*$/m.exec(stderr)?.[0] || stderr || 'no answer').trim().slice(0, 300)}`);
}

function parseArgs(argv) {
  const opts = { to: 'auto', not: [], write: false, dir: process.cwd(), model: '', timeoutMs: 15 * 60000, file: '', kind: '', with: [] };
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
    else if (arg === '--for') opts.kind = value();
    else if (arg === '--with') opts.with.push(value());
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
  if (opts.kind && !KINDS.includes(opts.kind)) throw new UsageError(`--for must be one of: ${KINDS.join(', ')}`);
  if (opts.model && !/^[\w][\w.\-/:]*$/.test(opts.model)) throw new UsageError('Invalid model id');
  if (opts.model && opts.to === 'auto') throw new UsageError('--model needs --to');
  if (!(opts.timeoutMs > 0 && opts.timeoutMs <= 120 * 60000)) throw new UsageError('--timeout must be between 0 and 120 minutes');
  if (!fs.existsSync(opts.dir) || !fs.statSync(opts.dir).isDirectory()) throw new UsageError(`Not a folder: ${opts.dir}`);
  return { opts, words };
}

/** For panel.bat: asks for the project folder. Enter takes the last one. */
async function askForProject() {
  const [last] = recentProjects();
  const rl = require('readline').createInterface({ input: process.stdin, output: process.stdout });
  try {
    rl.setPrompt(`Drag your project folder into this window and press Enter${last ? `\n(only Enter: ${last})` : ''}\n> `);
    rl.prompt();
    for await (const line of rl) {
      // Windows puts quotes around a path with spaces, macOS puts a backslash before each space.
      let folder = line.trim().replace(/^(["'])(.*)\1$/, '$2');
      if (process.platform !== 'win32') folder = folder.replace(/\\(.)/g, '$1');
      folder ||= last || '';
      if (folder && fs.existsSync(folder) && fs.statSync(folder).isDirectory()) {
        rememberProject(path.resolve(folder));
        console.log('\nThe panel opens in your browser. Keep this window open while you use it.');
        return folder;
      }
      console.log(folder ? `Not a folder: ${folder}` : 'Please name a folder.');
      rl.prompt();
    }
    throw new Error('No folder was chosen');
  } finally { rl.close(); }
}

async function main(argv) {
  const [command, ...rest] = argv;
  if (!command || command === 'help' || command === '--help') { console.log(HELP); return 0; }
  if (command === 'panel') {
    const folder = rest.includes('--ask') ? await askForProject() : rest.find(a => !a.startsWith('--'));
    if (rest.some(a => a.startsWith('--') && a !== '--no-open' && a !== '--ask') || (folder && !fs.existsSync(folder))) throw new UsageError('panel takes a project folder and --no-open');
    return (await require('./panel').startPanel({ folder: path.resolve(folder || '.'), open: !rest.includes('--no-open') })).closed;
  }
  if (command === 'setup') return require('./setup').setup(rest);
  const { opts, words } = parseArgs(rest);
  if (command === 'auto' || command === 'queue') {
    if (rest.some((arg, i) => arg.startsWith('--') && arg !== '--dir' && rest[i - 1] !== '--dir')) throw new UsageError('Only --dir is supported here');
    if (command === 'queue') {
      const record = queueTask(opts.dir, words.join(' '));
      console.log(`Queued ${record.id} for Gemini web. Check with node quotabridge.js collect ${record.id}`);
      return 0;
    }
    if (words.length > 1) throw new UsageError('Choose one mode from ' + auto.modes.join(', '));
    if (words.length) auto.configure(opts.dir, words[0]);
    const mode = auto.mode(opts.dir);
    console.log(`Project: ${opts.dir}\nMode: ${mode}\nContext: ${auto.profile(opts.dir)}`);
    if (auto.cliWorker(mode)) {
      console.log('Automatic plugin analysis uses ' + WORKERS[auto.cliWorker(mode)].label + '. Run setup --check to verify sign-in. Gemini web pickup is paused. No tunnel needed.');
      return 0;
    }
    if (mode === 'manual') {
      console.log('Choose an available CLI (' + auto.modes.filter(auto.cliWorker).join(', ') + ') or, if eligible for Gemini custom apps and scheduling, balanced or maximum.');
      return 0;
    }
    console.log('Connect the same project in Gemini. In Scheduled tasks, choose a recurring schedule and paste this prompt:\n\n' + auto.prompt);
    console.log('\nKeep general writes set to ask. Allow only claim_task and submit_result for automatic pickup and return. This command does not open a tunnel or create a schedule.');
    return 0;
  }
  if (command === 'quota') { console.log(describeOverview(await getOverview())); return 0; }
  if (command === 'collect') {
    if (opts.file) saveAnswer(opts.dir, words[0], fs.readFileSync(opts.file === '-' ? 0 : opts.file, 'utf8'));
    collect(opts.dir, words[0]);
    return 0;
  }
  if (command === 'install') { install(words[0]); return 0; }
  if (!['run', 'web', 'review', 'log'].includes(command)) throw new UsageError(`Unknown command "${command}"`);
  // A worker that has the same skill must not pass the task on again.
  if (process.env.QUOTABRIDGE_DELEGATED) throw new Error('This is already a delegated task. Do it directly');
  if (command === 'review' || command === 'log') {
    if (opts.write || opts.file || opts.id) throw new UsageError(`"${command}" does not take --write or --file`);
    if (command === 'log' && !words[0]) throw new UsageError('log needs a file');
    const made = command === 'review' ? reviewTask(opts.dir, words.join(' ')) : logTask(path.resolve(words[0]), words.slice(1).join(' '));
    return runTask({ ...opts, ...made, kind: command });
  }
  opts.text = opts.id ? readTask(opts.dir, opts.id, true).task : opts.file ? fs.readFileSync(opts.file === '-' ? 0 : opts.file, 'utf8') : words.join(' ');
  if (!opts.text.trim()) throw new UsageError('The task is empty');
  if (command === 'web' && opts.with.length) {
    const task = preparePaste(opts.dir, { text: opts.text, files: opts.with });
    console.log(`Task ${task.id} is ready: ${task.files.length} files, about ${task.tokens.toLocaleString('en')} tokens.

1. Open the web chat, for example https://gemini.google.com, and paste or upload this file:
   ${task.file}${task.uploads.length ? `\n   Attach the files in this folder as well:\n   ${uploadsOf(opts.dir, task.id).folder}` : ''}
2. Copy the answer into a text file, then: node quotabridge.js collect ${task.id} --file answer.txt`);
    return 0;
  }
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
  UsageError, WORKERS, start, pluginVersions, ULTRA_TRIAL_END, findBin, runProcess, runTask, install, aiStudioState, openCodeAccounts, ultraState, saveSettings, keyPrint, tooBusy, poolState, goBuckets, rankWorkers, parseArgs, getOverview, describeOverview, describeChecks, openCodeEnv,
  createTask, queueTask, preparePaste, uploadsOf, saveAnswer, readTask, readForm, listTasks, taskIds, needIds, deleteTasks, unfinishedDeletions, finishDeletions, saveStatus, taskAt, recentProjects, releaseLock
};
