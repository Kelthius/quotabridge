'use strict';

/**
 * The QuotaBridge panel in a normal browser, for everyone who does not use the Antigravity desktop
 * app. It plays the part of that app: it shows the panel in a sandboxed frame and passes its tool
 * calls to antigravity/server.js. Only this computer can reach it.
 */

const fs = require('fs');
const os = require('os');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { systemFile } = require('./safe-run');
const { pathToFileURL } = require('url');

const MAX_BODY = 2 * 1024 * 1024;
const PANEL_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:";

/** Starts the plugin's server and talks to it over standard input and output. */
function connectPlugin(folder) {
  const child = spawn(process.execPath, [path.join(__dirname, 'antigravity', 'server.js')], { cwd: __dirname, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  const waiting = new Map();
  let nextId = 1;
  let buffer = '';
  const write = msg => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    buffer += d;
    for (let i; (i = buffer.indexOf('\n')) >= 0;) {
      const msg = JSON.parse(buffer.slice(0, i));
      buffer = buffer.slice(i + 1);
      if (msg.method === 'roots/list') write({ id: msg.id, result: { roots: folder ? [{ uri: pathToFileURL(folder).href }] : [] } });
      else { waiting.get(msg.id)?.(msg); waiting.delete(msg.id); }
    }
  });
  const request = (method, params = {}) => new Promise((resolve) => { waiting.set(nextId, resolve); write({ id: nextId++, method, params }); });
  return { child, request, notify: method => write({ method }) };
}

const hostPage = (key, panel) => `<!doctype html><html lang="en"><meta charset="utf-8"><title>QuotaBridge</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>html,body{margin:0;height:100%;background:#0d0c0a}iframe{border:0;display:block;width:100%;height:100%}</style>
<iframe id="panel" title="QuotaBridge panel" sandbox="allow-scripts allow-forms" allow="clipboard-write"></iframe>
<script>
const frame = document.getElementById('panel');
const light = matchMedia('(prefers-color-scheme: light)');
const send = msg => frame.contentWindow.postMessage({ jsonrpc: '2.0', ...msg }, '*');
light.onchange = () => send({ method: 'ui/notifications/host-context-changed', params: { theme: light.matches ? 'light' : 'dark' } });
addEventListener('message', async ({ source, data: m }) => {
  if (source !== frame.contentWindow || !m || m.id === undefined) return;
  if (m.method === 'ui/initialize') return send({ id: m.id, result: { protocolVersion: '2026-01-26', hostCapabilities: {}, hostInfo: { name: 'browser', version: '1' }, hostContext: { theme: light.matches ? 'light' : 'dark' } } });
  if (m.method === 'ui/open-link') { if (m.params.url === 'https://gemini.google.com/app') window.open(m.params.url, '_blank', 'noopener'); return send({ id: m.id, result: {} }); }
  if (m.method !== 'tools/call') return send({ id: m.id, error: { code: -32601, message: 'Method not found' } });
  try {
    const res = await fetch('/call', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Quotabridge-Panel': '${key}' }, body: JSON.stringify(m.params) });
    send({ id: m.id, ...(await res.json()) });
  } catch { send({ id: m.id, error: { code: -32000, message: 'QuotaBridge was closed. Start it again in the terminal' } }); }
});
frame.srcdoc = ${JSON.stringify(panel).replace(/</g, '\\u003c')};
</script></html>`;

function openBrowser(url) {
  // On Linux and Mac, other users can see the arguments of a program, so the secret goes into a private file.
  if (process.platform !== 'win32') {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'quotabridge-')), 'open.html');
    fs.writeFileSync(file, `<meta http-equiv="refresh" content="0;url=${url}">`, { mode: 0o600 });
    setTimeout(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }), 30000).unref();
    url = file;
  }
  const [cmd, args] = process.platform === 'win32' ? [systemFile('System32', 'rundll32.exe'), ['url.dll,FileProtocolHandler', url]] : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

async function startPanel({ folder = '', port = 9595, open = true }) {
  const plugin = connectPlugin(folder);
  await plugin.request('initialize', { protocolVersion: '2025-11-25', capabilities: { roots: {} } });
  plugin.notify('notifications/initialized');
  const { result } = await plugin.request('resources/read', { uri: 'ui://quotabridge/panel.html' });
  const panel = result.contents[0].text.replace('<head>', `<head><meta http-equiv="Content-Security-Policy" content="${PANEL_CSP}">`);
  const key = crypto.randomBytes(32).toString('hex');
  const entry = crypto.randomBytes(16).toString('hex');

  const server = http.createServer(async (req, res) => {
    const reply = (status, type, body, headers = {}) => {
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', ...headers });
      res.end(body);
    };
    const address = `127.0.0.1:${server.address().port}`;
    // Another website must not reach this through a name that points to this computer.
    if (req.headers.host !== address) return reply(403, 'text/plain', 'Wrong address');
    // The address holds a secret, so other users of this computer cannot open the panel.
    if (req.method === 'GET' && req.url === `/${entry}`) {
      // The frame inherits this policy as well as its own, so inline code there needs the same allowance.
      return reply(200, 'text/html; charset=utf-8', hostPage(key, panel), {
        'Content-Security-Policy': `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; frame-ancestors 'none'`
      });
    }
    if (req.method !== 'POST' || req.url !== '/call') return reply(404, 'text/plain', 'Not found');
    if (req.headers['x-quotabridge-panel'] !== key || req.headers.origin !== `http://${address}`) return reply(403, 'text/plain', 'Not allowed');
    let body = '';
    req.setEncoding('utf8');
    for await (const chunk of req) {
      body += chunk;
      if (body.length > MAX_BODY) return reply(413, 'text/plain', 'Too large');
    }
    let params;
    try { params = JSON.parse(body); } catch { return reply(400, 'text/plain', 'Not JSON'); }
    const { result: answer, error } = await plugin.request('tools/call', params);
    return reply(200, 'application/json', JSON.stringify(error ? { error } : { result: answer }));
  });
  await new Promise((resolve, reject) => {
    server.once('error', (e) => {
      if (e.code !== 'EADDRINUSE') return reject(e);
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    server.listen(port, '127.0.0.1', resolve);
  });
  const url = `http://127.0.0.1:${server.address().port}/${entry}`;
  const closed = new Promise(resolve => plugin.child.once('exit', () => { server.close(); server.closeAllConnections?.(); resolve(0); }));
  console.log(`QuotaBridge panel: ${url}\nOnly you can open it, so do not share this address. Press Ctrl+C to close it.`);
  if (open) openBrowser(url);
  return { url, closed, stop: () => plugin.child.stdin.end() };
}

module.exports = { startPanel };
