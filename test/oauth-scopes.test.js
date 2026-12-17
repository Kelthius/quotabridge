'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitForServer(baseUrl) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${baseUrl}/.well-known/oauth-authorization-server`);
      if (r.ok) return;
    } catch {}
    await new Promise(r => setTimeout(r, 80));
  }
  throw new Error('Timed out waiting for QuotaBridge server to start');
}

function pkcePair() {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

async function obtainScopedTokens(baseUrl, adminSecret, requestedScope) {
  const regRes = await fetch(`${baseUrl}/oauth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: `Test Client (${requestedScope || 'omitted'})`,
      redirect_uris: ['https://client.example.com/callback'],
      token_endpoint_auth_method: 'none',
      ...(requestedScope !== undefined ? { scope: requestedScope } : {})
    })
  });
  assert.equal(regRes.status, 201);
  const client = await regRes.json();

  const { verifier, challenge } = pkcePair();
  const authUrl = new URL(`${baseUrl}/oauth/authorize`);
  authUrl.searchParams.set('client_id', client.client_id);
  authUrl.searchParams.set('redirect_uri', 'https://client.example.com/callback');
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('code_challenge', challenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('state', 'xyz');
  if (requestedScope !== undefined) authUrl.searchParams.set('scope', requestedScope);

  const authRes = await fetch(authUrl);
  assert.equal(authRes.status, 200);
  const authHtml = await authRes.text();
  const m = authHtml.match(/name="req_id" value="([^"]+)"/);
  assert.ok(m, 'authorize HTML should include req_id');
  const reqId = m[1];

  // Verify dashboard API exposes requested scope before approving
  const dashRes = await fetch(`${baseUrl}/api/dashboard`, {
    headers: { 'X-Quotabridge-Admin': adminSecret }
  });
  const dash = await dashRes.json();
  const pending = dash.pendingOAuthRequests.find(p => p.reqId === reqId);
  assert.ok(pending);
  assert.equal(pending.scope, requestedScope || 'mcp');

  const decRes = await fetch(`${baseUrl}/api/oauth/decide`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Quotabridge-Admin': adminSecret },
    body: JSON.stringify({ reqId, decision: 'approve' })
  });
  assert.equal(decRes.status, 200);

  const compRes = await fetch(`${baseUrl}/oauth/authorize/complete?req_id=${encodeURIComponent(reqId)}`, {
    redirect: 'manual'
  });
  assert.equal(compRes.status, 302);
  const loc = new URL(compRes.headers.get('location'));
  const code = loc.searchParams.get('code');
  assert.ok(code);

  const tokForm = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: client.client_id,
    redirect_uri: 'https://client.example.com/callback',
    code,
    code_verifier: verifier
  });
  const tokRes = await fetch(`${baseUrl}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: tokForm.toString()
  });
  assert.equal(tokRes.status, 200);
  return { client, token: await tokRes.json() };
}

async function rpcCall(baseUrl, bearer, method, params = {}, id = 1) {
  const res = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${bearer}`
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params })
  });
  assert.equal(res.status, 200);
  return res.json();
}

async function readFirstSseEndpoint(sseUrl, bearer) {
  const controller = new AbortController();
  const res = await fetch(sseUrl, {
    headers: {
      Authorization: `Bearer ${bearer}`,
      Accept: 'text/event-stream'
    },
    signal: controller.signal
  });
  assert.equal(res.status, 200);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const match = buf.match(/event:\s*endpoint\r?\ndata:\s*([^\r\n]+)/);
    if (match) {
      return { endpoint: match[1].trim(), close: () => controller.abort() };
    }
  }
  controller.abort();
  throw new Error('SSE stream closed before emitting endpoint');
}

test('live server enforces 4-tier OAuth scopes, SSE scope binding, dashboard gating, and rate limits', async (t) => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qb-home-'));
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qb-work-'));
  t.after(() => {
    for (const p of [homeDir, workDir]) {
      try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }); } catch {}
    }
  });

  fs.writeFileSync(path.join(workDir, 'hello.txt'), 'world\n');
  fs.mkdirSync(path.join(workDir, '.git'));
  fs.writeFileSync(path.join(workDir, '.git', 'config'), '[core]\n');

  const port = await getFreePort();
  const masterToken = 'test_master_token_abcdef123456';
  const serverEntry = path.resolve(__dirname, '..', 'server', 'index.js');

  const child = spawn(process.execPath, [serverEntry, workDir, '--port', String(port), '--no-tunnel', '--enable-shell'], {
    env: {
      ...process.env,
      QUOTABRIDGE_HOME: homeDir,
      QUOTABRIDGE_PORT: String(port),
      QUOTABRIDGE_TOKEN: masterToken,
      QUOTABRIDGE_TOKEN_EXPLICIT: '1',
      QUOTABRIDGE_TUNNEL: 'none'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  t.after(() => {
    if (!child.killed) child.kill();
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  await waitForServer(baseUrl);

  // Extract dashboard ADMIN_SECRET & verify static asset routes + tunnel header gate
  const rootRes = await fetch(`${baseUrl}/`);
  assert.equal(rootRes.status, 200);
  const rootHtml = await rootRes.text();
  const adminMatch = rootHtml.match(/<meta name="quotabridge-admin" content="([^"]+)">/);
  assert.ok(adminMatch, 'dashboard HTML must embed admin meta tag');
  const adminSecret = adminMatch[1];

  const cssRes = await fetch(`${baseUrl}/dashboard/style.css`);
  assert.equal(cssRes.status, 200);
  assert.match(cssRes.headers.get('content-type') || '', /text\/css/);

  const jsRes = await fetch(`${baseUrl}/dashboard/app.js`);
  assert.equal(jsRes.status, 200);
  assert.match(jsRes.headers.get('content-type') || '', /javascript/);

  for (const dashPath of ['/', '/dashboard/style.css', '/dashboard/app.js']) {
    const blocked = await fetch(`${baseUrl}${dashPath}`, {
      headers: { 'cf-connecting-ip': '203.0.113.5' }
    });
    assert.equal(blocked.status, 404, `${dashPath} must return 404 over tunnel headers`);
  }

  // Verify discovery metadata lists all 4 scopes consistently
  const expectedScopes = ['mcp', 'mcp:read', 'mcp:write', 'mcp:shell'];
  for (const wk of [
    '/.well-known/oauth-authorization-server',
    '/.well-known/openid-configuration',
    '/.well-known/oauth-protected-resource',
    '/.well-known/oauth-protected-resource/mcp'
  ]) {
    const r = await fetch(`${baseUrl}${wk}`);
    assert.equal(r.status, 200);
    const meta = await r.json();
    assert.deepEqual(meta.scopes_supported, expectedScopes, `${wk} scopes mismatch`);
    if (wk.includes('oauth-protected-resource')) {
      assert.match(String(meta.resource_name || ''), /^QuotaBridge v\d+\.\d+\.\d+/, `${wk} should emit RFC 9728 resource_name with version`);
    }
  }

  // Invalid scope rejected at /oauth/authorize
  const { client: dummyClient } = await obtainScopedTokens(baseUrl, adminSecret, 'mcp:read');
  const badAuth = new URL(`${baseUrl}/oauth/authorize`);
  badAuth.searchParams.set('client_id', dummyClient.client_id);
  badAuth.searchParams.set('redirect_uri', 'https://client.example.com/callback');
  badAuth.searchParams.set('response_type', 'code');
  badAuth.searchParams.set('code_challenge', 'abc123');
  badAuth.searchParams.set('code_challenge_method', 'S256');
  badAuth.searchParams.set('scope', 'mcp:admin');
  const badAuthRes = await fetch(badAuth);
  assert.equal(badAuthRes.status, 400);
  assert.equal((await badAuthRes.json()).error, 'invalid_scope');

  // 1) mcp:read
  const readGrant = await obtainScopedTokens(baseUrl, adminSecret, 'mcp:read');
  assert.equal(readGrant.token.scope, 'mcp:read');
  const readList = await rpcCall(baseUrl, readGrant.token.access_token, 'tools/list');
  const readToolNames = new Set(readList.result.tools.map(x => x.name));
  assert.ok(readToolNames.has('read_file'));
  assert.ok(readToolNames.has('batch'));
  assert.equal(readToolNames.has('write_file'), false);
  assert.equal(readToolNames.has('execute_command'), false);

  // batch with mcp:read succeeds on pure-read sub-calls
  const readBatchOk = await rpcCall(baseUrl, readGrant.token.access_token, 'tools/call', {
    name: 'batch',
    arguments: {
      calls: [
        { tool: 'read_file', arguments: { path: 'hello.txt' } },
        { tool: 'list_directory', arguments: { path: '.' } }
      ]
    }
  });
  assert.equal(readBatchOk.result.isError, false);
  assert.match(readBatchOk.result.content[0].text, /batch: 2\/2 succeeded/);

  // batch with mcp:read fails fast with ScopeError (mcp:write) if any sub-call writes
  const readBatchWriteDeny = await fetch(`${baseUrl}/call`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${readGrant.token.access_token}` },
    body: JSON.stringify({
      name: 'batch',
      arguments: {
        calls: [
          { tool: 'read_file', arguments: { path: 'hello.txt' } },
          { tool: 'write_file', arguments: { path: 'batch_nope.txt', content: 'denied' } }
        ]
      }
    })
  });
  assert.equal(readBatchWriteDeny.status, 403);
  assert.match(readBatchWriteDeny.headers.get('www-authenticate') || '', /insufficient_scope.*scope="mcp:write"/);
  assert.equal(fs.existsSync(path.join(workDir, 'batch_nope.txt')), false);

  const readJobStartDeny = await rpcCall(baseUrl, readGrant.token.access_token, 'tools/call', {
    name: 'background_job',
    arguments: { action: 'start', command: 'echo hi' }
  });
  assert.equal(readJobStartDeny.result.isError, true);
  assert.match(readJobStartDeny.result.content[0].text, /Insufficient OAuth scope/);

  const readJobStopDeny = await rpcCall(baseUrl, readGrant.token.access_token, 'tools/call', {
    name: 'background_job',
    arguments: { action: 'stop', id: 'job#1' }
  });
  assert.equal(readJobStopDeny.result.isError, true);
  assert.match(readJobStopDeny.result.content[0].text, /Insufficient OAuth scope/);

  const readOk = await rpcCall(baseUrl, readGrant.token.access_token, 'tools/call', {
    name: 'read_file',
    arguments: { path: 'hello.txt' }
  });
  assert.equal(readOk.result.isError, false);

  const readWriteDeny = await rpcCall(baseUrl, readGrant.token.access_token, 'tools/call', {
    name: 'write_file',
    arguments: { path: 'nope.txt', content: 'x' }
  });
  assert.equal(readWriteDeny.result.isError, true);
  assert.match(readWriteDeny.result.content[0].text, /Insufficient OAuth scope/);

  const readCallDeny = await fetch(`${baseUrl}/call`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${readGrant.token.access_token}` },
    body: JSON.stringify({ name: 'write_file', arguments: { path: 'nope.txt', content: 'x' } })
  });
  assert.equal(readCallDeny.status, 403);
  assert.match(readCallDeny.headers.get('www-authenticate') || '', /insufficient_scope.*scope="mcp:write"/);

  // SSE session created with mcp:read remains bound to mcp:read
  const legacySse = await readFirstSseEndpoint(`${baseUrl}/sse`, readGrant.token.access_token);
  const legacyPost = await fetch(`${baseUrl}${legacySse.endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: { name: 'write_file', arguments: { path: 'sse_nope.txt', content: 'x' } }
    })
  });
  assert.equal(legacyPost.status, 202);
  legacySse.close();
  assert.equal(fs.existsSync(path.join(workDir, 'sse_nope.txt')), false);

  const streamSse = await readFirstSseEndpoint(`${baseUrl}/mcp`, readGrant.token.access_token);
  const streamPost = await fetch(streamSse.endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'execute_command', arguments: { command: 'echo hi' } }
    })
  });
  assert.equal(streamPost.status, 200);
  const streamJson = await streamPost.json();
  assert.equal(streamJson.result.isError, true);
  assert.match(streamJson.result.content[0].text, /Insufficient OAuth scope/);
  streamSse.close();

  // Refresh escalation from mcp:read rejected
  for (const escScope of ['mcp:write', 'mcp:shell', 'mcp']) {
    const rf = await fetch(`${baseUrl}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: readGrant.client.client_id,
        refresh_token: readGrant.token.refresh_token,
        scope: escScope
      }).toString()
    });
    assert.equal(rf.status, 400);
    assert.equal((await rf.json()).error, 'invalid_scope');
  }

  // 2) mcp:write (read + write, NO shell, .git internals still blocked even with --enable-shell)
  const writeGrant = await obtainScopedTokens(baseUrl, adminSecret, 'mcp:write');
  assert.equal(writeGrant.token.scope, 'mcp:write');
  const writeOk = await rpcCall(baseUrl, writeGrant.token.access_token, 'tools/call', {
    name: 'write_file',
    arguments: { path: 'created.txt', content: 'ok\n' }
  });
  assert.equal(writeOk.result.isError, false);

  const writeShellCall = await fetch(`${baseUrl}/call`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${writeGrant.token.access_token}` },
    body: JSON.stringify({ name: 'execute_command', arguments: { command: 'echo pwn' } })
  });
  assert.equal(writeShellCall.status, 403);
  assert.match(writeShellCall.headers.get('www-authenticate') || '', /scope="mcp:shell"/);

  // batch with mcp:write fails fast before executing write step #1 if step #2 requires mcp:shell
  const writeBatchShellDeny = await fetch(`${baseUrl}/call`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${writeGrant.token.access_token}` },
    body: JSON.stringify({
      name: 'batch',
      arguments: {
        calls: [
          { tool: 'write_file', arguments: { path: 'batch_write_never.txt', content: 'nope' } },
          { tool: 'execute_command', arguments: { command: 'echo nope' } }
        ]
      }
    })
  });
  assert.equal(writeBatchShellDeny.status, 403);
  assert.match(writeBatchShellDeny.headers.get('www-authenticate') || '', /scope="mcp:shell"/);
  assert.equal(fs.existsSync(path.join(workDir, 'batch_write_never.txt')), false);

  const writeGitBlocked = await rpcCall(baseUrl, writeGrant.token.access_token, 'tools/call', {
    name: 'write_file',
    arguments: { path: '.git/config', content: '[core]\n' }
  });
  assert.equal(writeGitBlocked.result.isError, true);
  assert.match(writeGitBlocked.result.content[0].text, /git internals/i);

  // Narrow mcp:write -> mcp:read via refresh succeeds, and prevents write afterward
  const narrowedRes = await fetch(`${baseUrl}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: writeGrant.client.client_id,
      refresh_token: writeGrant.token.refresh_token,
      scope: 'mcp:read'
    }).toString()
  });
  assert.equal(narrowedRes.status, 200);
  const narrowed = await narrowedRes.json();
  assert.equal(narrowed.scope, 'mcp:read');
  const afterNarrowWrite = await rpcCall(baseUrl, narrowed.access_token, 'tools/call', {
    name: 'write_file',
    arguments: { path: 'after_narrow.txt', content: 'no' }
  });
  assert.equal(afterNarrowWrite.result.isError, true);

  // 3) mcp:shell (shell + job tools only; NO file read/write)
  const shellGrant = await obtainScopedTokens(baseUrl, adminSecret, 'mcp:shell');
  assert.equal(shellGrant.token.scope, 'mcp:shell');
  const shellExec = await rpcCall(baseUrl, shellGrant.token.access_token, 'tools/call', {
    name: 'execute_command',
    arguments: { command: 'echo shell_ok' }
  });
  assert.equal(shellExec.result.isError, false);
  assert.match(shellExec.result.content[0].text, /shell_ok/);

  const shellReadDeny = await fetch(`${baseUrl}/call`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${shellGrant.token.access_token}` },
    body: JSON.stringify({ name: 'read_file', arguments: { path: 'hello.txt' } })
  });
  assert.equal(shellReadDeny.status, 403);
  assert.match(shellReadDeny.headers.get('www-authenticate') || '', /scope="mcp:read"/);

  // 4) omitted scope defaults to full mcp
  const fullGrant = await obtainScopedTokens(baseUrl, adminSecret, undefined);
  assert.equal(fullGrant.token.scope, 'mcp');
  const fullExec = await rpcCall(baseUrl, fullGrant.token.access_token, 'tools/call', {
    name: 'execute_command',
    arguments: { command: 'echo full_ok' }
  });
  assert.equal(fullExec.result.isError, false);

  // 5) Rate limiting on /oauth/token failures
  let token429 = null;
  for (let i = 0; i < 20; i++) {
    const r = await fetch(`${baseUrl}/oauth/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Forwarded-For': '198.51.100.10'
      },
      body: 'grant_type=authorization_code&client_id=bad&code=bad&redirect_uri=https://x/cb&code_verifier=v'
    });
    if (r.status === 429) {
      token429 = r;
      break;
    }
  }
  assert.ok(token429, 'expected /oauth/token to return 429 after repeated invalid attempts');
  assert.ok(Number(token429.headers.get('retry-after')) >= 1);

  // 5b) GET /oauth/authorize without client_id must return 400 invalid_client (never 500 ReferenceError)
  const missingClientAuthRes = await fetch(`${baseUrl}/oauth/authorize?response_type=code`, {
    headers: { 'X-Forwarded-For': '198.51.100.33' }
  });
  assert.equal(missingClientAuthRes.status, 400);
  const missingClientAuthJson = await missingClientAuthRes.json();
  assert.equal(missingClientAuthJson.error, 'invalid_client');

  // 6) OAuth discovery probes, authenticated HEAD /mcp, invalid bearer errors, and rate limiting
  for (const method of ['POST', 'GET', 'HEAD']) {
    const probe = await fetch(`${baseUrl}/mcp`, {
      method,
      headers: { 'X-Forwarded-For': '198.51.100.20' }
    });
    assert.equal(probe.status, 401);
    assert.ok(probe.headers.get('www-authenticate'));
  }

  // Authenticated HEAD /mcp returns 200 cleanly
  const authedHead = await fetch(`${baseUrl}/mcp`, {
    method: 'HEAD',
    headers: { Authorization: `Bearer ${fullGrant.token.access_token}` }
  });
  assert.equal(authedHead.status, 200);

  // Discovery probes must NOT pollute transportErrors
  const dashAfterProbes = await (await fetch(`${baseUrl}/api/dashboard`, {
    headers: { 'X-Quotabridge-Admin': adminSecret }
  })).json();
  assert.equal(dashAfterProbes.transportErrors.length, 0);

  // Invalid Bearer token on /mcp MUST record a transportError
  const badBearerRes = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer forged_invalid_token_xyz',
      'X-Forwarded-For': '198.51.100.21'
    }
  });
  assert.equal(badBearerRes.status, 401);
  const dashAfterBadBearer = await (await fetch(`${baseUrl}/api/dashboard`, {
    headers: { 'X-Quotabridge-Admin': adminSecret }
  })).json();
  assert.ok(dashAfterBadBearer.transportErrors.some(e => e.status === 401 && e.path === '/mcp'));

  let mcp429 = null;
  for (let i = 0; i < 25; i++) {
    const r = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer invalid_token',
        'X-Forwarded-For': '198.51.100.20'
      }
    });
    if (r.status === 429) {
      mcp429 = r;
      break;
    }
  }
  assert.ok(mcp429, 'expected /mcp bearer failures to return 429');
  assert.ok(Number(mcp429.headers.get('retry-after')) >= 1);
});

test('task-only OAuth survives a process restart and stays bound to one project and two tools', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qb-restart-'));
  const work = path.join(root, 'dummy');
  const other = path.join(root, 'other');
  for (const dir of [work, other]) fs.mkdirSync(dir);
  const port = await getFreePort();
  const base = 'http://127.0.0.1:' + port;
  const env = { ...process.env, QUOTABRIDGE_HOME: path.join(root, 'home'), QUOTABRIDGE_PORT: String(port),
    QUOTABRIDGE_TUNNEL: 'none', QUOTABRIDGE_ENABLE_SHELL: '1' };
  const cli = (...args) => execFileSync(process.execPath, [path.resolve(__dirname, '../quotabridge.js'), ...args],
    { cwd: work, encoding: 'utf8', env });
  let child;
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const gone = new Promise(resolve => child.once('exit', resolve));
    child.kill();
    await gone;
  }
  t.after(async () => {
    await stop();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  });
  async function start(dir, restricted = true) {
    await stop();
    child = spawn(process.execPath, [path.resolve(__dirname, '../server/index.js'), dir, '--no-tunnel',
      '--confirm-writes', ...(restricted ? ['--tasks-only'] : [])],
    { env: { ...env, QUOTABRIDGE_PROJECT: dir }, stdio: 'ignore' });
    await waitForServer(base);
  }
  cli('auto', 'balanced');
  await start(work);
  for (const route of ['oauth-authorization-server', 'oauth-protected-resource']) {
    const metadata = await (await fetch(base + '/.well-known/' + route)).json();
    assert.deepEqual(metadata.scopes_supported, ['mcp:tasks']);
  }
  const admin = /quotabridge-admin" content="([^"]+)"/.exec(await (await fetch(base + '/')).text())[1];
  const { token, client } = await obtainScopedTokens(base, admin, 'mcp:tasks');
  let n = 0;
  const call = (method, params) => rpcCall(base, token.access_token, method, params, ++n);
  const tool = (name, args = {}) => call('tools/call', { name, arguments: args });
  for (const name of ['read_file', 'write_file', 'execute_command', 'batch']) {
    const reply = await tool(name);
    assert.ok(reply.error || reply.result.isError);
  }
  assert.ok((await call('resources/list')).error);
  for (const total of [34, 23]) {
    const id = /Queued (\S+)/.exec(cli('queue', 'Return ' + total))[1];
    if (total === 23) await start(work);
    const list = await call('tools/list');
    assert.deepEqual(list.result.tools.map(t => t.name).sort(), ['claim_task', 'submit_result']);
    const claim = JSON.parse((await tool('claim_task')).result.content[0].text);
    assert.equal(claim.task_id, id);
    const content = 'START\nTotal ' + total + '\nEND';
    if (total === 34) {
      cli('auto', 'cli-gemini');
      assert.match((await tool('claim_task')).result.content[0].text, /paused/);
      const paused = await tool('submit_result', { task_id: id, claim_id: claim.claim_id, content });
      assert.equal(paused.result.isError, true);
      cli('auto', 'balanced');
    }
    const reply = await tool('submit_result', { task_id: id, claim_id: claim.claim_id, content });
    assert.ok(!reply.result.isError);
    assert.equal(cli('collect', id).trim(), content);
  }
  const refresh = scope => fetch(base + '/oauth/token', { method: 'POST', body: new URLSearchParams({
    grant_type: 'refresh_token', client_id: client.client_id, refresh_token: token.refresh_token, scope
  }) });
  assert.equal((await refresh('mcp:shell')).status, 400);
  assert.equal((await (await refresh('mcp:tasks')).json()).scope, 'mcp:tasks');
  for (const [dir, limited] of [[other, true], [work, false]]) {
    await start(dir, limited);
    const res = await fetch(base + '/mcp', { headers: { Authorization: 'Bearer ' + token.access_token } });
    assert.equal(res.status, 401);
  }
});

test('one click can allow normal edits from one AI, and nothing more', async (t) => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qb-home-'));
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qb-work-'));
  const port = await getFreePort();
  const masterToken = 'test_master_token_abcdef123456';
  const child = spawn(process.execPath, [path.resolve(__dirname, '..', 'server', 'index.js'), workDir, '--port', String(port), '--no-tunnel', '--enable-shell', '--confirm-writes'], {
    env: { ...process.env, QUOTABRIDGE_HOME: homeDir, QUOTABRIDGE_PROJECT: workDir, QUOTABRIDGE_PORT: String(port), QUOTABRIDGE_TOKEN: masterToken, QUOTABRIDGE_TOKEN_EXPLICIT: '1', QUOTABRIDGE_TUNNEL: 'none' },
    stdio: 'ignore'
  });
  t.after(async () => {
    const gone = new Promise(resolve => child.once('exit', resolve));
    child.kill();
    await gone;
    for (const p of [homeDir, workDir]) { try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }); } catch {} }
  });
  const base = `http://127.0.0.1:${port}`;
  await waitForServer(base);
  const admin = /quotabridge-admin" content="([^"]+)"/.exec(await (await fetch(`${base}/`)).text())[1];
  const api = async (url, body) => (await fetch(base + url, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', 'X-Quotabridge-Admin': admin }, body: body && JSON.stringify(body) })).json();
  const state = () => api('/api/dashboard');
  const first = (await obtainScopedTokens(base, admin, 'mcp')).token.access_token;
  const second = (await obtainScopedTokens(base, admin, 'mcp')).token.access_token;

  /** Runs a call. When it asks, `answer` decides. Returns the question, or null if there was none. */
  const ask = async (bearer, name, args, answer = { decision: 'deny' }) => {
    let finished = false;
    const call = rpcCall(base, bearer, 'tools/call', { name, arguments: args }).finally(() => { finished = true; });
    for (;;) {
      const [item] = (await state()).pendingToolApprovals;
      if (item) { await api('/api/approvals/decide', { id: item.id, ...answer }); await call; return item; }
      if (finished) { const { result } = await call; assert.ok(!result.isError, JSON.stringify(result)); return null; }
      await new Promise(r => setTimeout(r, 20));
    }
  };
  const write = (p) => ({ path: p, content: 'x\n' });

  // Real CLI handoff through MCP with dashboard confirmation still enabled.
  const cli = (...args) => execFileSync(process.execPath, [path.resolve(__dirname, '../quotabridge.js'), ...args], {
    cwd: workDir, encoding: 'utf8', env: { ...process.env, QUOTABRIDGE_HOME: homeDir }
  });
  const writer = (await obtainScopedTokens(base, admin, 'mcp:write')).token.access_token;
  // Independent polls use distinct IDs. Identical in-flight JSON-RPC retries are coalesced.
  let pollId = 10;
  const pickup = bearer => rpcCall(base, bearer, 'tools/call', { name: 'claim_task', arguments: {} }, ++pollId);
  const send = (bearer, args) => rpcCall(base, bearer, 'tools/call', { name: 'submit_result', arguments: args });
  const text = reply => reply.result.content[0].text;
  assert.match(text(await pickup(first)), /paused/);
  assert.match(cli('auto', 'balanced'), /claim_task/);
  fs.writeFileSync(path.join(workDir, 'Cargo.toml'), '');
  const queued = /Queued (\S+)/.exec(cli('queue', 'Read src and list modules'))[1];
  const noClaim = { task_id: queued, content: 'premature' };
  assert.equal((await send(first, noClaim)).result.isError, true);
  const reader = (await obtainScopedTokens(base, admin, 'mcp:read')).token.access_token;
  const denied = await pickup(reader);
  assert.ok(denied.error || denied.result.isError);
  const pair = await Promise.all([pickup(first), pickup(first)]);
  assert.equal(pair.filter(r => text(r).includes('Queue empty')).length, 1, pair.map(text).join(' / '));
  const task = JSON.parse(text(pair.find(r => text(r).startsWith('{'))));
  assert.equal(task.task_id, queued);
  assert.match(task.context, /Rust/);
  assert.equal(task.task, 'Read src and list modules');
  const claimed = { task_id: queued, claim_id: task.claim_id, content: 'Results for Rust' };
  assert.equal((await send(second, claimed)).result.isError, true);
  assert.equal((await send(first, { ...claimed, claim_id: 'wrong' })).result.isError, true);
  cli('auto', 'manual');
  assert.equal((await send(first, claimed)).result.isError, true);
  cli('auto', 'balanced');
  assert.equal(await ask(first, 'submit_result', claimed), null);
  assert.equal(cli('collect', queued).trim(), claimed.content);
  assert.match(text(await pickup(first)), /empty/);
  for (const label of ['Brook', 'Ridge']) {
    const prompt = cli('web', 'Count the samples for ' + label);
    assert.match(text(await pickup(first)), /empty/);
    assert.match(prompt, /submit_result/);
    const task_id = /Task (\S+) is ready/.exec(prompt)[1];
    const answer = { task_id, content: label + ' has three samples.\n\nEND-TEST' };
    assert.equal(await ask(writer, 'submit_result', answer), null);
    assert.equal(cli('collect', task_id).trim(), answer.content);
    assert.equal((await ask(writer, 'write_file', write('.delegate/' + task_id + '/result.md'))).canTrust, false);
    assert.equal(cli('collect', task_id).trim(), answer.content);
  }
  assert.deepEqual((await state()).trustedEditors, []);

  assert.equal((await ask(masterToken, 'write_file', write('m.txt'))).canTrust, false, 'only a signed-in AI can be trusted');
  assert.equal((await ask(first, 'write_file', write('package.json'), { decision: 'approve', trust: true })).canTrust, false);
  assert.deepEqual((await state()).trustedEditors, [], 'asking for trust on a powerful file gives none');
  assert.equal((await ask(first, 'write_file', write('a.txt'), { decision: 'approve', trust: true })).canTrust, true);
  assert.equal((await state()).trustedEditors.length, 1);

  assert.equal(await ask(first, 'write_file', write('src/b.txt')), null, 'no more questions');
  assert.equal(await ask(first, 'write_files', { files: [write('c.txt'), write('d.txt')] }), null);
  assert.equal(await ask(first, 'batch', { calls: [{ tool: 'read_file', arguments: { path: 'a.txt' } }, { tool: 'write_file', arguments: write('e.txt') }] }), null);
  assert.equal(fs.readFileSync(path.join(workDir, 'src', 'b.txt'), 'utf8'), 'x\n');
  for (const [name, args] of [
    ['delete_file', { path: 'a.txt' }], ['move_file', { from: 'a.txt', to: 'z.txt' }], ['execute_command', { command: 'echo hi' }],
    ['write_file', write('package.json')], ['write_file', write('.github/workflows/x.yml')], ['write_file', write('src\\..\\.vscode\\tasks.json')], ['write_file', write('sub/run.BAT')], ['write_file', write('package.json.')], ['write_file', write('run.bat::$DATA')],
    ['write_file', write('AGENTS.md')], ['write_files', { files: [write('ok.txt'), write('x.ps1')] }],
    ['batch', { calls: [{ tool: 'write_file', arguments: write('f.txt') }, { tool: 'delete_file', arguments: { path: 'a.txt' } }] }]
  ]) assert.ok(await ask(first, name, args), `${name} ${JSON.stringify(args)} still asks`);
  assert.ok(await ask(second, 'write_file', write('g.txt')), 'another AI still asks');

  await api('/api/approvals/ask-again', {});
  assert.ok(await ask(first, 'write_file', write('h.txt')), 'asks again after it was taken back');
});
