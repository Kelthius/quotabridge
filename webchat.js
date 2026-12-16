'use strict';

/**
 * Makes copying to and from the Gemini app short. It never opens, reads, or fills in the Gemini
 * website. It only waits until you copy an answer there that ends with the number of the task.
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { systemFile } = require('./safe-run');

const WAIT_MS = 15 * 60000;
const TASK_START = 'Do the task below. You only have what is in this message';
const lastLine = id => `QuotaBridge answer ${id}`;
const closing = id => `\n# When you are done\nEnd your answer with this exact line, so it can be recognised:\n${lastLine(id)}\n`;
const endsWithMark = (text, id) => text.replace(/[\s*_`\\]+$/, '').endsWith(lastLine(id));

/** The copied task ends with the same line, so it must not be taken for the answer. */
const isAnswer = (text, id) => endsWithMark(text, id) && !text.trimStart().startsWith(TASK_START);

function cleanAnswer(text, id) {
  if (!endsWithMark(text, id)) return text;
  return text.slice(0, text.lastIndexOf(lastLine(id))).replace(/[\s*_`]+$/, '') + '\n';
}

// Everything except the wanted answer stays inside this small program and is forgotten at once.
const WINDOWS_WATCHER = `
Add-Type -AssemblyName System.Windows.Forms
$mark = 'QuotaBridge answer ' + $env:QUOTABRIDGE_TASK
$end = (Get-Date).AddMilliseconds(${WAIT_MS})
while ((Get-Date) -lt $end) {
  $text = ''
  try { $text = [System.Windows.Forms.Clipboard]::GetText() } catch { }
  if ($text -and ($text -replace '[\\s*_\\\\\\x60]+$', '').EndsWith($mark) -and -not $text.TrimStart().StartsWith('${TASK_START}')) {
    [Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($text)))
    exit
  }
  Start-Sleep -Milliseconds 800
}`;

const READERS = process.platform === 'darwin' ? [['pbpaste', []]] : [['wl-paste', ['--no-newline']], ['xclip', ['-o', '-selection', 'clipboard']]];

function readOutput(cmd, args, options, started) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, ...options });
    started?.(child);
    const chunks = [];
    child.stdout.on('data', d => chunks.push(d));
    child.on('error', () => resolve(null));
    child.on('close', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

/** Calls done(answer) once, with '' if none came. Returns a function that stops the waiting. */
function watchForAnswer(id, done) {
  let stopped = false;
  let current = null;
  const stop = () => { stopped = true; current?.kill(); process.removeListener('exit', stop); };
  process.once('exit', stop);
  const finish = (text) => { if (!stopped) { stop(); done(text || ''); } };
  (async () => {
    if (process.platform === 'win32') {
      const shell = systemFile('System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const out = await readOutput(shell, ['-NoProfile', '-NonInteractive', '-STA', '-Command', WINDOWS_WATCHER], { env: { ...process.env, QUOTABRIDGE_TASK: id } }, (c) => { current = c; });
      const text = Buffer.from(out || '', 'base64').toString('utf8');
      return finish(isAnswer(text, id) ? text : '');
    }
    for (const until = Date.now() + WAIT_MS; !stopped && Date.now() < until;) {
      let text = null;
      for (const [cmd, args] of READERS) { text = await readOutput(cmd, args); if (text) break; }
      if (text && isAnswer(text, id)) return finish(text);
      await new Promise(r => setTimeout(r, 1000));
    }
    finish('');
  })();
  return stop;
}

/** The Gemini app for Windows, if it is installed. */
function geminiApp() {
  if (process.platform !== 'win32') return '';
  const link = path.join('Microsoft', 'Windows', 'Start Menu', 'Programs', 'Gemini.lnk');
  return [process.env.APPDATA, process.env.ProgramData].filter(Boolean).map(d => path.join(d, link)).find(f => fs.existsSync(f)) || '';
}

/** Opens a folder or the Gemini app the way a double click does. Resolves to false when that could not be started. */
function openOnDesktop(target) {
  const cmd = { win32: systemFile('explorer.exe'), darwin: 'open' }[process.platform] || 'xdg-open';
  return new Promise((resolve) => {
    const child = spawn(cmd, [target], { stdio: 'ignore', detached: true });
    child.once('error', () => resolve(false));
    child.once('spawn', () => resolve(true));
    child.unref();
  });
}

module.exports = { WAIT_MS, TASK_START, closing, isAnswer, cleanAnswer, watchForAnswer, geminiApp, openOnDesktop };
