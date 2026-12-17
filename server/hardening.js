'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { sha256hex, tightenWin32Acl } = require('./security');
const { parseScopes } = require('./oauth');

// ---------------------------------------------------------------------------
// 1. Short-lived, scoped ephemeral tokens (stored hashed in memory only)
// ---------------------------------------------------------------------------
function createEphemeralTokenStore({ maxTokens = 50, onChange = null } = {}) {
  const tokens = new Map(); // sha256(token) -> record

  function notify() {
    if (typeof onChange === 'function') {
      try { onChange(); } catch {}
    }
  }

  function prune(now = Date.now()) {
    let removed = 0;
    for (const [hash, rec] of tokens.entries()) {
      if (!rec || rec.expiresAt <= now) {
        tokens.delete(hash);
        removed++;
      }
    }
    if (removed > 0) notify();
    return removed;
  }

  function create({ label = '', scope = 'mcp:read', ttlMinutes = 60 } = {}) {
    prune();
    if (tokens.size >= maxTokens) {
      throw new Error(`Maximum active ephemeral tokens (${maxTokens}) reached; revoke an existing token first.`);
    }
    const scopeParsed = parseScopes(scope);
    if (!scopeParsed.ok) {
      throw new Error(`Invalid scope "${scope}". Supported: mcp, mcp:read, mcp:write, mcp:shell`);
    }
    const ttl = Number(ttlMinutes);
    if (!Number.isFinite(ttl) || ttl < 1 || ttl > 1440) {
      throw new Error('ttlMinutes must be a number between 1 and 1440 (24 hours)');
    }
    const cleanLabel = String(label || '').trim().slice(0, 60) || `Scoped (${scopeParsed.scope})`;
    const now = Date.now();
    const rawToken = 'qb_et_' + crypto.randomBytes(24).toString('hex');
    const hash = sha256hex(rawToken);
    const id = 'et_' + crypto.randomBytes(6).toString('hex');
    const rec = {
      id,
      hash,
      label: cleanLabel,
      scope: scopeParsed.scope,
      scopes: scopeParsed.scopes,
      createdAt: now,
      expiresAt: now + Math.round(ttl * 60000),
      lastUsedAt: null,
      useCount: 0
    };
    tokens.set(hash, rec);
    notify();
    return {
      token: rawToken,
      meta: {
        id: rec.id,
        label: rec.label,
        scope: rec.scope,
        createdAt: new Date(rec.createdAt).toISOString(),
        expiresAt: new Date(rec.expiresAt).toISOString(),
        ttlMinutes: Math.round(ttl)
      }
    };
  }

  function verify(rawToken) {
    if (!rawToken || typeof rawToken !== 'string' || !rawToken.startsWith('qb_et_')) return null;
    const hash = sha256hex(rawToken);
    const rec = tokens.get(hash);
    if (!rec) return null;
    const now = Date.now();
    if (rec.expiresAt <= now) {
      tokens.delete(hash);
      notify();
      return null;
    }
    rec.lastUsedAt = now;
    rec.useCount++;
    return {
      ok: true,
      kind: 'ephemeral',
      clientId: rec.id,
      label: rec.label,
      scope: rec.scope,
      scopes: rec.scopes,
      expiresAt: rec.expiresAt
    };
  }

  function list() {
    prune();
    const now = Date.now();
    return [...tokens.values()]
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(r => ({
        id: r.id,
        label: r.label,
        scope: r.scope,
        createdAt: new Date(r.createdAt).toISOString(),
        expiresAt: new Date(r.expiresAt).toISOString(),
        remainingSec: Math.max(0, Math.ceil((r.expiresAt - now) / 1000)),
        lastUsedAt: r.lastUsedAt ? new Date(r.lastUsedAt).toISOString() : null,
        useCount: r.useCount
      }));
  }

  function revoke(id) {
    if (!id || typeof id !== 'string') return false;
    for (const [hash, rec] of tokens.entries()) {
      if (rec.id === id) {
        tokens.delete(hash);
        notify();
        return true;
      }
    }
    return false;
  }

  function revokeAll() {
    const count = tokens.size;
    if (count > 0) {
      tokens.clear();
      notify();
    }
    return count;
  }

  return { create, verify, list, revoke, revokeAll, prune };
}

// ---------------------------------------------------------------------------
// 2. Optional redacted persistent JSONL audit log (bounded + 0600/ACL)
// ---------------------------------------------------------------------------
function createAuditLogger({ quotaBridgeHome, isEnabled, redact, maxBytes = 5 * 1024 * 1024, onWarn = null } = {}) {
  const logPath = path.join(quotaBridgeHome, 'audit.jsonl');
  const backupPath = path.join(quotaBridgeHome, 'audit.jsonl.1');
  let aclApplied = false;

  function ensurePermissions() {
    try {
      if (process.platform !== 'win32') {
        fs.chmodSync(logPath, 0o600);
      } else if (!aclApplied) {
        tightenWin32Acl(quotaBridgeHome, { isDir: true });
        tightenWin32Acl(logPath, { isDir: false, onWarn });
        aclApplied = true;
      }
    } catch {}
  }

  function rotateIfNeeded() {
    try {
      const st = fs.statSync(logPath);
      if (st.size >= maxBytes) {
        try { fs.unlinkSync(backupPath); } catch {}
        fs.renameSync(logPath, backupPath);
        aclApplied = false;
      }
    } catch {}
  }

  function write(entry) {
    if (typeof isEnabled === 'function' && !isEnabled()) return false;
    try {
      fs.mkdirSync(quotaBridgeHome, { recursive: true, mode: 0o700 });
      rotateIfNeeded();
      const safeRedact = typeof redact === 'function' ? redact : (s) => String(s ?? '');
      const record = {
        ts: entry.ts || new Date().toISOString(),
        callId: entry.callId ?? null,
        tool: String(entry.tool || ''),
        ok: !!entry.ok,
        ms: Number(entry.ms) || 0,
        source: String(entry.source || 'MCP'),
        authKind: String(entry.authKind || ''),
        scope: String(entry.scope || ''),
        clientId: String(entry.clientId || ''),
        summary: safeRedact(String(entry.summary || '')).slice(0, 400),
        ...(entry.error ? { error: safeRedact(String(entry.error)).slice(0, 400) } : {})
      };
      const line = JSON.stringify(record) + '\n';
      const fd = fs.openSync(logPath, 'a', 0o600);
      try {
        fs.writeSync(fd, line, null, 'utf8');
      } finally {
        fs.closeSync(fd);
      }
      ensurePermissions();
      return true;
    } catch (err) {
      if (typeof onWarn === 'function') onWarn(`Audit log write failed: ${err.message}`);
      return false;
    }
  }

  return { logPath, write };
}

// ---------------------------------------------------------------------------
// 3. Interactive per-call approval gate (prompt-injection defense)
// ---------------------------------------------------------------------------
const ALWAYS_CONFIRM_TOOLS = new Set([
  'write_file', 'write_files', 'edit_file', 'edit_files',
  'delete_file', 'move_file', 'create_directory',
  'execute_command', 'background_job', 'run_preset', 'set_project',
  'execute', 'fetch_url'
]);

function requiresApprovalForCall(toolName, toolArgs, toolMeta = null, lookupMeta = null) {
  const name = String(toolName || '');
  if (ALWAYS_CONFIRM_TOOLS.has(name)) return true;
  // A web task explicitly opts into one create-only answer. It still requires write scope.
  if (['submit_result', 'claim_task'].includes(name) && toolMeta?.name === name && toolMeta.write === true) return false;
  if (toolMeta && (toolMeta.write || toolMeta.shell || toolMeta.preset || toolMeta.profileExec)) return true;
  if (name === 'batch' && toolArgs && Array.isArray(toolArgs.calls)) {
    // Resolve each sub-call's metadata so profile-exec tools (cargo_*, dotnet_*,
    // npm scripts, ...) nested inside a batch cannot skip the approval gate.
    return toolArgs.calls.some(c => c && requiresApprovalForCall(
      c.tool,
      c.arguments,
      typeof lookupMeta === 'function' ? lookupMeta(c.tool) : null,
      lookupMeta
    ));
  }
  return false;
}

// Files that can start a program, or give orders to another AI, are never a routine edit.
const POWERFUL_FILE = /(^|\/)(\.[^/]*|package\.json|(gnu)?makefile|dockerfile|(agents|claude|gemini)\.md|[^/]*\.(bat|cmd|ps1|psm1|sh|vbs|exe|com|dll|msi|scr|lnk|reg))(\/|$)/i;

/**
 * May this call skip the question once the user trusts the AI for this project? Only writing and
 * editing normal files. `realPath` returns the true path inside the project, or throws.
 */
function isRoutineEdit(toolName, toolArgs, realPath, lookupMeta = null) {
  const a = toolArgs || {};
  if (toolName === 'batch') {
    return Array.isArray(a.calls) && a.calls.length > 0 && a.calls.every(c => c && c.tool !== 'batch' &&
      (isRoutineEdit(c.tool, c.arguments, realPath) || (!!lookupMeta?.(c.tool) && !requiresApprovalForCall(c.tool, c.arguments, lookupMeta(c.tool), lookupMeta))));
  }
  const list = { write_file: [a], edit_file: [a], create_directory: [a], write_files: a.files, edit_files: a.edits }[toolName];
  if (!Array.isArray(list) || !list.length) return false;
  try {
    return list.every(f => {
      if (typeof f.path !== 'string') return false;
      const real = realPath(f.path);
      // Windows reads "run.bat.", "run.bat::$DATA" and "RUN~1.BAT" as other names for the same file.
      if (path.isAbsolute(real) || /[. ](\/|$)|:|~\d/.test(real.replace(/\\/g, '/'))) return false;
      return ![f.path, real].some(x => POWERFUL_FILE.test(x.replace(/\\/g, '/')));
    });
  } catch { return false; }
}

const PREVIEW_CHARS = 600;
const MAX_SECTIONS = 500;
// Control, zero-width, and text-direction characters can make text look different from what runs.
const INVISIBLE_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u061C\u180E\u200B-\u200F\u2028-\u202E\u2060-\u206F\uFEFF\u{E0000}-\u{E007F}]/gu;

/**
 * Flattens tool arguments into named text sections so the approval window can show
 * everything that will run, with real line breaks. Short values come first, so a
 * long file body cannot push the path out of view.
 */
function describeArguments(args, redact) {
  const clean = (text) => (typeof redact === 'function' ? redact(text) : text)
    .replace(INVISIBLE_CHARS, c => `⟨U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}⟩`);
  const sections = [];
  const add = (name, value) => {
    const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
    sections.push({ name: clean(name), text: clean(text ?? String(value)) });
  };
  const walk = (name, value, depth) => {
    const nested = value && typeof value === 'object' && Object.keys(value).length > 0;
    // Very long lists stay complete, but as one block instead of thousands of headings.
    if (!nested || depth >= 6 || sections.length + Object.keys(value).length > MAX_SECTIONS) return add(name, value);
    for (const key of Object.keys(value)) {
      walk(Array.isArray(value) ? `${name}[${key}]` : (name ? `${name}.${key}` : key), value[key], depth + 1);
    }
  };
  walk('', args ?? {}, 0);
  const isShort = s => s.text.length <= 200 && !s.text.includes('\n');
  return {
    sections: [...sections.filter(isShort), ...sections.filter(s => !isShort(s))],
    chars: sections.reduce((n, s) => n + s.text.length, 0)
  };
}

// Web AIs stop waiting after about a minute. Answering earlier means that a late click can never
// change a file after the AI has already reported a failure or tried again.
function createApprovalGate({ timeoutMs = 50000, maxPending = 20, onChange = null, redact = null } = {}) {
  const pending = new Map(); // id -> { record, resolve, timer, cleanupSignal }

  function notify() {
    if (typeof onChange === 'function') {
      try { onChange(); } catch {}
    }
  }

  function formatPreview(args) {
    let raw = '';
    try { raw = JSON.stringify(args ?? {}); } catch { raw = String(args ?? ''); }
    const clean = typeof redact === 'function' ? redact(raw) : raw;
    return clean.length > PREVIEW_CHARS
      ? `${clean.slice(0, PREVIEW_CHARS)}\n[… ${clean.length - PREVIEW_CHARS} more characters not shown]`
      : clean;
  }

  function requestApproval({ tool, args, summary = '', source = 'MCP', authCtx = null, signal = null, trustKey = '', clientName = '' } = {}) {
    if (pending.size >= maxPending) {
      return Promise.resolve({ approved: false, reason: 'Too many pending tool approvals waiting in dashboard' });
    }
    const id = 'apr_' + crypto.randomBytes(8).toString('hex');
    const now = Date.now();
    const expiresAt = now + timeoutMs;

    return new Promise((resolve) => {
      let settled = false;
      const finish = (outcome) => {
        if (settled) return;
        settled = true;
        const entry = pending.get(id);
        if (entry) {
          clearTimeout(entry.timer);
          if (entry.cleanupSignal) entry.cleanupSignal();
          pending.delete(id);
        }
        notify();
        resolve(outcome);
      };

      const timer = setTimeout(() => {
        finish({ approved: false, reason: 'Approval timed out: the user did not answer in the QuotaBridge dashboard, so nothing was done. Ask them to open it and tell you when they are ready, then call this tool again' });
      }, timeoutMs);
      // Deliberately ref'd: the approval timeout may be the only handle
      // keeping the awaited requestApproval() Promise (and its MCP request)
      // alive while the human decides. Unref-ing it lets Node 18/20/22 drain
      // the event loop and cancel the in-flight tool call.

      let cleanupSignal = null;
      if (signal) {
        const onAbort = () => finish({ approved: false, reason: 'Client disconnected while awaiting approval' });
        if (signal.aborted) return finish({ approved: false, reason: 'Client disconnected while awaiting approval' });
        signal.addEventListener('abort', onAbort, { once: true });
        cleanupSignal = () => signal.removeEventListener('abort', onAbort);
      }

      const record = {
        id,
        tool: String(tool || ''),
        summary: String(summary || tool || '').slice(0, 300),
        argsPreview: formatPreview(args),
        source: String(source || 'MCP'),
        scope: authCtx?.scope || 'mcp',
        authKind: authCtx?.kind || 'master',
        trustKey,
        clientName,
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(expiresAt).toISOString(),
        expiresAtMs: expiresAt
      };
      pending.set(id, { record, args, finish, timer, cleanupSignal });
      notify();
    });
  }

  function decide(id, decision) {
    const entry = pending.get(String(id || ''));
    if (!entry) return { ok: false, status: 404, error: 'Approval request not found or already resolved' };
    if (decision !== 'approve' && decision !== 'deny') {
      return { ok: false, status: 400, error: 'decision must be "approve" or "deny"' };
    }
    const approved = decision === 'approve';
    const rec = entry.record;
    entry.finish({ approved, reason: approved ? '' : 'Denied by user in QuotaBridge dashboard' });
    return { ok: true, status: 200, decision, record: rec };
  }

  function listPending() {
    const now = Date.now();
    return [...pending.values()].map(e => ({
      id: e.record.id,
      tool: e.record.tool,
      summary: e.record.summary,
      argsPreview: e.record.argsPreview,
      source: e.record.source,
      scope: e.record.scope,
      authKind: e.record.authKind,
      canTrust: !!e.record.trustKey,
      clientName: e.record.clientName,
      createdAt: e.record.createdAt,
      expiresAt: e.record.expiresAt,
      remainingSec: Math.max(0, Math.ceil((e.record.expiresAtMs - now) / 1000))
    }));
  }

  /** Complete, redacted arguments of one pending call; null when it is no longer pending. */
  function getDetails(id) {
    const entry = pending.get(String(id || ''));
    if (!entry) return null;
    return { id: entry.record.id, tool: entry.record.tool, ...describeArguments(entry.args, redact) };
  }

  function denyAll(reason = 'Server restarting or shutting down') {
    for (const entry of [...pending.values()]) {
      entry.finish({ approved: false, reason });
    }
  }

  /** Approves what is already waiting under the same trust. */
  function approveTrusted(trustKey) {
    for (const entry of [...pending.values()]) {
      if (trustKey && entry.record.trustKey === trustKey) entry.finish({ approved: true, reason: '' });
    }
  }

  return { requestApproval, decide, listPending, getDetails, denyAll, approveTrusted };
}

// ---------------------------------------------------------------------------
// 4. Tunnel idle auto-shutdown watchdog
// ---------------------------------------------------------------------------
function createTunnelIdleWatchdog({
  getTunnelMode,
  stopTunnel,
  getIdleMinutes,
  getLastActivityTs,
  onIdleStop = null,
  checkIntervalMs = 30000
} = {}) {
  let timer = null;

  function checkOnce(now = Date.now()) {
    const mins = Number(getIdleMinutes ? getIdleMinutes() : 0);
    if (!Number.isFinite(mins) || mins <= 0) return false;
    const mode = getTunnelMode ? getTunnelMode() : 'none';
    if (!mode || mode === 'none') return false;
    const lastTs = Number(getLastActivityTs ? getLastActivityTs() : now);
    if ((now - lastTs) >= mins * 60000) {
      try { if (typeof stopTunnel === 'function') stopTunnel(); } catch {}
      if (typeof onIdleStop === 'function') {
        try { onIdleStop(mins, mode); } catch {}
      }
      return true;
    }
    return false;
  }

  function start() {
    if (timer) return;
    timer = setInterval(() => checkOnce(), checkIntervalMs);
    if (typeof timer.unref === 'function') timer.unref();
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  return { start, stop, checkOnce };
}

module.exports = {
  createEphemeralTokenStore,
  createAuditLogger,
  ALWAYS_CONFIRM_TOOLS,
  requiresApprovalForCall,
  isRoutineEdit,
  createApprovalGate,
  describeArguments,
  createTunnelIdleWatchdog
};
