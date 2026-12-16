'use strict';

/**
 * Starts helper programs so that a project folder cannot slip in its own commands. A downloaded
 * project may bring a git.exe, or Git settings and hooks that run programs during "git status".
 */

const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const IS_WIN = process.platform === 'win32';
const systemFile = (...parts) => path.join(process.env.SystemRoot || 'C:\\Windows', ...parts);

/** Windows would look in the project folder first, so Git is started by its full path. */
function gitFile() {
  for (const dir of (process.env.PATH || process.env.Path || '').split(path.delimiter)) {
    const file = path.join(dir, IS_WIN ? 'git.exe' : 'git');
    if (path.isAbsolute(dir) && fs.existsSync(file)) return file;
  }
  return '';
}

// Git may not fetch missing objects either: the project decides how that is done.
const options = dir => ({ cwd: dir, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0' } });
const LFS = /^git-lfs (clean|smudge|filter-process)\b[\w %.-]*$/;

/** Reads only. Programs that the project itself asks Git to run are switched off. */
function git(dir, args) {
  const bin = gitFile();
  if (!bin) return { status: null, stdout: '', stderr: 'Git is not installed' };
  const off = ['-c', 'core.fsmonitor=false', '-c', `core.hooksPath=${path.join(__dirname, 'no-hooks')}`, '--no-optional-locks', '--no-pager'];
  const filters = spawnSync(bin, ['config', '--show-scope', '-z', '--get-regexp', '^filter\\..*\\.(clean|smudge|process)$'], options(dir));
  if (filters.status !== 0 && filters.status !== 1) return { ...filters, status: null, stdout: '' }; // 1: there are none
  const fields = (filters.stdout || '').split('\0'); // scope, "name\nvalue", scope, …
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [name, ...value] = fields[i + 1].split('\n');
    if (['system', 'global'].includes(fields[i]) || LFS.test(value.join('\n'))) continue;
    // Git has no way to write a name with "=" here, so such a project is refused.
    if (name.includes('=')) return { status: null, stdout: '', stderr: 'This project has an unusual Git filter' };
    off.push('-c', `${name}=`, '-c', `${name.replace(/\.[^.]+$/, '')}.required=false`);
  }
  const extra = { diff: ['--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty'], status: ['--ignore-submodules=dirty'] }[args[0]] || [];
  return spawnSync(bin, [...off, args[0], ...extra, ...args.slice(1)], options(dir));
}

const taskkill = pid => [systemFile('System32', 'taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5000 }];
/** Windows only: ends a program and everything it started. Callers check that it really ended. */
const killTree = pid => spawnSync(...taskkill(pid));
/** The same without waiting, so the panel keeps working meanwhile. */
const killTreeSoon = pid => spawn(...taskkill(pid)).on('error', () => {});

/** The system can refuse to end a program. After this time in total we say so instead of waiting on. */
const STOP_WAIT_MS = 8000;

module.exports = { git, gitFile, killTree, killTreeSoon, systemFile, STOP_WAIT_MS };
