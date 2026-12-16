'use strict';

/**
 * Guided setup: finds your AI apps, offers Google AI Studio, adds the skill to your main app, and
 * runs one real task. It asks before every change and never asks you to type a key or password.
 */

const os = require('os');
const path = require('path');
const readline = require('readline');
const core = require('./delegate');
const { gitFile } = require('./safe-run');

const IS_WIN = process.platform === 'win32';
const APPS = [
  { bin: 'agy', name: 'Antigravity', use: 'your Google plan: Gemini, Claude, and GPT models', get: `in a terminal, run  ${IS_WIN ? 'irm https://antigravity.google/cli/install.ps1 | iex' : 'curl -fsSL https://antigravity.google/cli/install.sh | bash'}\n           (the "agy" command; the desktop app does not replace it. https://antigravity.google/docs/cli)`, login: 'agy' },
  { bin: 'opencode', name: 'OpenCode', use: 'free; needed for Google AI Studio, the AI Ultra extra, and OpenCode Go', get: 'https://opencode.ai/download', login: 'opencode auth login' },
  { bin: 'codex', name: 'Codex', use: 'your ChatGPT plan', get: 'https://learn.chatgpt.com/docs/codex/cli', login: 'codex login' },
  { bin: 'claude', name: 'Claude Code', use: 'your Claude plan', get: 'https://code.claude.com/docs/en/setup', login: 'claude auth login' }
];

const ask = (bin, args, timeoutMs = 45000) => core.runProcess(bin, args, { cwd: os.homedir(), timeoutMs });

/** 'ready', 'signed out', 'old', 'missing', or 'unknown' when the app gave no answer. */
async function appState({ bin: name }) {
  const bin = core.findBin(name);
  if (!bin) return 'missing';
  const res = await ask(bin, { agy: ['usage', '--json'], codex: ['login', 'status'], claude: ['auth', 'status'], opencode: ['--version'] }[name]);
  if (res.timedOut || res.code === -1) return 'unknown';
  if (name === 'agy') return /"groups"/.test(res.stdout) ? 'ready' : 'signed out';
  if (name === 'claude') return /"loggedIn":\s*true/.test(res.stdout) ? 'ready' : 'signed out';
  if (name === 'codex') return res.code === 0 ? 'ready' : 'signed out';
  // Works without a login: AI Studio only needs a key.
  return Number(res.stdout.match(/(\d+)\.\d+/)?.[1]) >= 2 ? 'ready' : 'old';
}

/**
 * Asks for one word from a model that Google does not offer for free. A free key is refused with a
 * limit of 0; a key that gets an answer is being billed (far below one cent for this request).
 */
async function checkGeminiKey(key) {
  const call = async (pathname, body) => {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/${pathname}`, {
      method: body ? 'POST' : 'GET', headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(60000)
    });
    return { status: res.status, message: String((await res.json().catch(() => ({}))).error?.message || '') };
  };
  try {
    const list = await call('models?pageSize=1');
    if (list.status !== 200) return { state: 'invalid', message: list.message || `error ${list.status}` };
    const paidOnly = await call('models/gemini-4-neon:generateContent', { contents: [{ parts: [{ text: 'Hi' }] }], generationConfig: { maxOutputTokens: 1 } });
    if (paidOnly.status === 200) return { state: 'paid' };
    if (paidOnly.status === 429 && /free_tier[^\n]*limit: 0\b/.test(paidOnly.message)) return { state: 'free' };
    return { state: 'unknown', message: paidOnly.message.split('\n')[0] || `error ${paidOnly.status}` };
  } catch (e) { return { state: 'unknown', message: e.message }; }
}

const say = (...lines) => console.log(lines.join('\n'));
const step = (n, title) => say('', `${n}. ${title}`, '-'.repeat(title.length + 3));

async function showApps() {
  const states = await Promise.all(APPS.map(appState));
  APPS.forEach((app, i) => {
    const label = { ready: '[ok]      ', 'signed out': '[sign in] ', missing: '[optional]', old: '[update]  ', unknown: '[unclear] ' }[states[i]];
    say(`${label} ${app.name.padEnd(12)} ${app.use}`);
    if (states[i] === 'missing') say(`           Not installed. Get it: ${app.get}`);
    if (states[i] === 'signed out') say(`           Open a terminal, run "${app.login}", and sign in${app.bin === 'agy' ? '. Already signed in? Then check your internet connection' : ''}`);
    if (states[i] === 'old') say('           Installed, but QuotaBridge needs version 2 or newer. Run "opencode upgrade"');
    if (states[i] === 'unknown') say(`           Installed, but it did not answer. Run "${app.bin}" in a terminal and see what it says`);
  });
  if (!gitFile()) say('[missing]  Git          needed to list and undo changes. Get it: https://git-scm.com');
  return Object.fromEntries(APPS.map((app, i) => [app.bin, states[i]]));
}

function showKeyHelp() {
  say('No key found. To add one (free, about 2 minutes):',
    '  1. Open https://aistudio.google.com/apikey and create a key in a project WITHOUT billing.',
    '  2. Save it on this computer yourself. This window never asks for it.');
  if (IS_WIN) say('     In a new PowerShell window:', "       [Environment]::SetEnvironmentVariable('GEMINI_API_KEY', (Read-Host 'Key'), 'User')");
  else say('     Add this line to ~/.zshrc or ~/.bashrc:', '       export GEMINI_API_KEY=your-key');
  say('  3. Open a new terminal and run this setup again.');
}

async function setUpStudio(yes) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) { showKeyHelp(); return; }
  if (core.aiStudioState().ready) { say(`[ok]      ${core.aiStudioState().note}`); return; }
  say('Found GEMINI_API_KEY. Checking with Google whether it is free…');
  const { state, message } = await checkGeminiKey(key);
  if (state === 'invalid') { say(`[problem] Google refused the key: ${message}`); return; }
  if (state === 'unknown') { say(`[problem] Could not tell whether this key costs money, so it stays off: ${message}`, '          Try again later.'); return; }
  say(state === 'free' ? '[ok]      Free tier: Google refuses requests above the limit and charges nothing.'
    : '[careful] This key belongs to a project WITH BILLING. Every task would cost money.',
  '',
  'Good to know:',
  '- It is used for searches and logs only. The free models are too weak for reviews and edits.',
  '- On the free tier, Google may use what you send to improve its products, and people may read it.',
  '  In the EEA, Switzerland, and the UK, its stricter rules for paid use apply instead.',
  '- So do not use it for confidential projects.', '');
  if (!await yes('Use Google AI Studio for searches and logs?', state === 'free')) return;
  core.saveSettings({ aistudio: { key: core.keyPrint(key), paid: state === 'paid' } });
  say('[ok]      Turned on. Only a fingerprint of the key was saved, not the key.');
}

/** The extra allowance for AI Ultra members. You sign in to OpenCode yourself, in another window. */
async function setUpUltra(yes, question) {
  if (Date.now() > core.ULTRA_TRIAL_END) say('Google planned this trial until 9 January 2027. It may have ended.');
  if (!await yes('Do you pay for Google AI Ultra yourself? (AI Pro and family members cannot use this)', false)) return;
  let state = core.ultraState(await core.openCodeAccounts());
  while (!state.ready && !(await core.openCodeAccounts()).ultra) {
    say('', 'In a new terminal, run:  opencode auth login google-ai-plan', 'Sign in with the Google account that has Ultra. The page must name OpenCode.');
    if ((await question('Press Enter when it is done, or type "skip": ')).toLowerCase() === 'skip') return;
  }
  state = core.ultraState(await core.openCodeAccounts());
  if (state.ready) { say(`[ok]      ${state.note}`); return; }
  say('', 'Good to know:',
    '- It is a separate monthly allowance. It does not touch your Gemini app or Antigravity limits.',
    '- Google may use what you send to improve its products, and people may read it. No confidential projects.',
    '- Google allows it in OpenCode itself. QuotaBridge starts the real OpenCode, but Google does not say',
    '  whether another program may start it. The worst it mentions is losing this extra for good.',
    '- Google asks you to sign in again every 7 days.', '');
  if (!await yes('Let QuotaBridge use it through OpenCode?', false)) return;
  core.saveSettings({ ultra: true });
  say('[ok]      Turned on.');
}

async function setup(args) {
  if (args.some(a => a !== '--check')) throw new core.UsageError('setup only knows --check');
  const check = args.includes('--check') || !process.stdin.isTTY && !process.env.QUOTABRIDGE_SETUP_PIPE;
  say('QuotaBridge setup', check ? 'Only checking. Nothing is changed.' : 'Press Enter to accept the choice in capitals. Nothing changes without your yes.');

  if (check) {
    say('');
    const states = await showApps();
    const missing = states.opencode !== 'ready' && 'needs OpenCode 2 or newer';
    say('', `Google AI Studio: ${missing || core.aiStudioState().note}`, `AI Ultra extra:   ${missing || core.ultraState(await core.openCodeAccounts()).note}`);
    const { installed, here } = core.pluginVersions();
    say('', `Antigravity plugin: ${!installed ? 'not installed. To add it, run "node quotabridge.js install antigravity"' : installed === here ? `${installed}, up to date` : `${installed}, but this folder has ${here}. Run "node quotabridge.js install antigravity" and restart Antigravity`}`);
    if (!process.stdin.isTTY && !args.includes('--check')) say('', 'For the guided version, run this in a terminal window.');
    return Object.values(states).includes('ready') ? 0 : 1;
  }

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  let closed = false;
  rl.once('close', () => { closed = true; });
  const lines = rl[Symbol.asyncIterator]();
  const question = async (text) => {
    if (closed) process.stdout.write(text);
    else { rl.setPrompt(text); rl.prompt(); }
    const { value, done } = await lines.next();
    if (done) throw new Error('Setup was closed. Run it again at any time');
    return value.trim();
  };
  const yes = async (text, byDefault = true) => {
    const a = (await question(`${text} ${byDefault ? '[Y/n]' : '[y/N]'} `)).toLowerCase();
    return a ? a.startsWith('y') : byDefault;
  };

  try {
    step(1, 'Your AI apps');
    let states = await showApps();
    say('', 'One app is enough. With a Google plan, that is Antigravity.');
    while (states.agy !== 'ready' || Object.values(states).includes('signed out')) {
      const answer = await question('\nInstall or sign in to what you want, then type "r" to check again. Enter continues: ');
      if (answer.toLowerCase() !== 'r') break;
      states = await showApps();
    }
    if (!Object.values(states).includes('ready')) { say('', 'At least one app must be ready. Install one, then run this again.'); return 1; }

    step(2, 'More from Google (optional)');
    if (states.opencode === 'ready') {
      say('Google AI Studio: free models for searches and logs');
      await setUpStudio(yes);
      say('', 'Google AI Ultra: an extra monthly allowance');
      await setUpUltra(yes, question);
    } else say('Skipped: the free Google AI Studio models and the AI Ultra extra need OpenCode, which is free.', 'You can add them later: https://opencode.ai/download, then run this setup again.');

    step(3, 'Add "/delegate" to the app you work in');
    const choices = [['agy', 'antigravity'], ['claude', 'claude'], ['codex', 'codex'], ['opencode', 'opencode']].filter(([bin]) => states[bin] === 'ready').map(([, app]) => app);
    const picked = (await question(`Which app? ${choices.join(', ')}, or none [${choices[0]}] `)).toLowerCase() || choices[0];
    if (choices.includes(picked)) {
      try { core.install(picked); } catch (e) { say(`[problem] ${e.message}`); }
    } else say('Nothing was added.');

    step(4, 'Try it');
    if (await yes('Run one small read-only task now? It uses a little quota.')) {
      const code = await core.runTask({ dir: __dirname, text: 'In package.json, what are the name and the minimum Node.js version of this project? One line, cite path:line.', write: false, kind: 'search', to: 'auto', not: [], model: '', timeoutMs: 3 * 60000 });
      say('', code === 0 ? '[ok]      It works.' : '[problem] No plan could do the task. The lines above say why.');
    }

    const script = path.join(__dirname, 'quotabridge.js');
    say('', 'Done. Next:', ...(choices.includes(picked) ? [`- Restart ${picked === 'antigravity' ? 'Antigravity' : 'the app'}, then type: /delegate find every place that reads the config file`] : []),
      '- See your quota, and use your Gemini web quota too. Open the panel:', process.platform === 'win32' ? '  double-click panel.bat in the QuotaBridge folder' : `  node "${script}" panel "path to your project"`);
    return 0;
  } finally { rl.close(); }
}

module.exports = { setup, checkGeminiKey };
