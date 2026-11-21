'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { createMcpManager } = require('../lib/mcp');
const { createConnectorStore } = require('../lib/connectors');
const {
  listen, close, createMcpServer, createNeverServer, writeMcpStdioScript, tmpdir,
} = require('./helpers-connectors');

const DATA = [];

test('http: check succeeds and returns tools', async () => {
  const srv = createMcpServer({ mode: 'json' });
  const url = await listen(srv);
  const store = createConnectorStore(tmpdir(), { mcp: null });
  const conn = store.createConnector({ name: 'Json MCP', kind: 'mcp', url });
  const mgr = createMcpManager();
  const check = await mgr.check(conn, { timeoutMs: 5000 });
  assert.equal(check.ok, true);
  assert.match(check.summary, /2 tools/);
  assert.match(check.summary, /mock-mcp 1\.0\.0/);
  assert.equal(check.detail.serverName, 'mock-mcp');
  assert.equal(check.detail.toolCount, 2);
  const listed = await mgr.listTools(conn);
  assert.equal(listed.tools.length, 2);
  const names = listed.tools.map((t) => t.name);
  assert.ok(names.includes('echo'));
  await close(srv);
});

test('http: check + tools/list over SSE, session reuse', async () => {
  const srv = createMcpServer({ mode: 'sse', sessionId: 'sess-abc' });
  const url = await listen(srv);
  const store = createConnectorStore(tmpdir());
  const conn = store.createConnector({ name: 'Sse MCP', kind: 'mcp', url });
  const mgr = createMcpManager();
  const check = await mgr.check(conn, { timeoutMs: 5000 });
  assert.equal(check.ok, true);
  assert.equal(check.detail.sessionId, true);
  const call = await mgr.callTool(conn, 'echo', { text: 'hi' }, { timeoutMs: 5000 });
  assert.equal(call.ok, true);
  assert.match(js(data(call)), /echo:hi/);
  await close(srv);
});

function js(...a) { return a[0]; }
function data(call) { return call.content.map((x) => x.text).join(''); }

test('http: bearer token required (401)', async () => {
  const srv = createMcpServer({ mode: 'json', token: 'sekret', sessionId: 's' });
  const url = await listen(srv);
  const store = createConnectorStore(tmpdir());
  const conn = store.createConnector({ name: 'Auth MCP', kind: 'mcp', url, headers: { Authorization: 'Bearer wrong' } });
  const mgr = createMcpManager();
  const check = await mgr.check(conn, { timeoutMs: 5000 });
  assert.equal(check.ok, false);
  assert.equal(check.status, 401);
  assert.match(check.summary, /HTTP 401/);
  await close(srv);
});

test('http: bearer token success', async () => {
  const srv = createMcpServer({ mode: 'json', token: 'sekret', sessionId: 's' });
  const url = await listen(srv);
  const store = createConnectorStore(tmpdir());
  const conn = store.createConnector({ name: 'Auth OK', kind: 'mcp', url, headers: { Authorization: 'Bearer sekret' } });
  const mgr = createMcpManager();
  const check = await mgr.check(conn, { timeoutMs: 5000 });
  assert.equal(check.ok, true);
  await close(srv);
});

test('http: connection refused', async () => {
  const store = createConnectorStore(tmpdir());
  const conn = store.createConnector({ name: 'Refused', kind: 'mcp', url: 'http://127.0.0.1:1' });
  const mgr = createMcpManager();
  const check = await mgr.check(conn, { timeoutMs: 3000 });
  assert.equal(check.ok, false);
  assert.match(check.summary, /connection refused|Failed/);
});

test('http: non-MCP HTML response', async () => {
  const srv = httpHtml();
  const url = await listen(srv);
  const store = createConnectorStore(tmpdir());
  const conn = store.createConnector({ name: 'Html', kind: 'mcp', url });
  const mgr = createMcpManager();
  const check = await mgr.check(conn, { timeoutMs: 5000 });
  assert.equal(check.ok, false);
  await close(srv);
});

function httpHtml(url) {
  const http = require('node:http');
  return http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<html><body>not mcp</body></html>');
  });
}

test('http: timeout (server never answers)', async () => {
  const srv = createNeverServer();
  const url = await listen(srv);
  const store = createConnectorStore(tmpdir());
  const conn = store.createConnector({ name: 'Never', kind: 'mcp', url });
  const mgr = createMcpManager();
  const check = await mgr.check(conn, { timeoutMs: 300 });
  assert.equal(check.ok, false);
  assert.match(check.summary, /timed out/i);
  await close(srv);
});

test('callTool: fail tool returns ok:false', async () => {
  const srv = createMcpServer({ mode: 'json' });
  const url = await listen(srv);
  const store = createConnectorStore(tmpdir());
  const conn = store.createConnector({ name: 'Fail', kind: 'mcp', url });
  const mgr = createMcpManager();
  await mgr.check(conn, { timeoutMs: 5000 });
  const call = await mgr.callTool(conn, 'fail', {}, { timeoutMs: 5000 });
  assert.equal(call.ok, false);
  await close(srv);
});

// ---- stdio ----------------------------------------------------------------

function stdioConnector(store, dir, script, env, name) {
  return store.createConnector({
    name: name || 'Stdio',
    kind: 'mcp',
    url: 'http://localhost:0',
    transport: 'stdio',
    stdio: { command: process.execPath, args: [script], cwd: dir, env: env || {} },
  });
}

test('stdio: check + listTools + callTool success', async () => {
  const dir = tmpdir();
  const script = writeMcpStdioScript(dir);
  const store = createConnectorStore(tmpdir());
  const conn = stdioConnector(store, dir, script, { MCP_BEHAVIOR: 'ok' });
  const mgr = createMcpManager();
  const check = await mgr.check(conn, { timeoutMs: 8000 });
  assert.equal(check.ok, true);
  assert.match(check.summary, /1 tools/);
  const listed = await mgr.listTools(conn);
  assert.equal(listed.tools.length, 1);
  const call = await mgr.callTool(conn, 'echo', {}, { timeoutMs: 8000 });
  assert.equal(call.ok, true);
  assert.match(data(call), /stdio-echo/);
  mgr.dispose(conn.id);
  await waitGone(mgr, conn.id);
});

test('stdio: command not found', async () => {
  const dir = tmpdir();
  const store = createConnectorStore(tmpdir());
  const conn = store.createConnector({
    name: 'Missing', kind: 'mcp', url: 'http://x', transport: 'stdio',
    stdio: { command: 'definitely-not-a-real-command-xyz', args: [], cwd: dir },
  });
  const mgr = createMcpManager();
  const check = await mgr.check(conn, { timeoutMs: 2000 });
  assert.equal(check.ok, false);
  assert.match(check.summary, /command not found/i);
});

test('stdio: exits early with stderr tail', async () => {
  const dir = tmpdir();
  const script = writeMcpStdioScript(dir);
  const store = createConnectorStore(tmpdir());
  const conn = stdioConnector(store, dir, script, { MCP_BEHAVIOR: 'exit-early' });
  const mgr = createMcpManager();
  const check = await mgr.check(conn, { timeoutMs: 2000 });
  assert.equal(check.ok, false);
  assert.match(check.summary, /exited|Failed/i);
  assert.match(String(check.detail.stderr || ''), /some stderr problem/);
});

test('stdio: garbage output', async () => {
  const dir = tmpdir();
  const script = writeMcpStdioScript(dir);
  const store = createConnectorStore(tmpdir());
  const conn = stdioConnector(store, dir, script, { MCP_BEHAVIOR: 'garbage' });
  const mgr = createMcpManager();
  const check = await mgr.check(conn, { timeoutMs: 2000 });
  assert.equal(check.ok, false);
  assert.match(check.summary, /Failed/i);
});

test('stdio: timeout', async () => {
  const dir = tmpdir();
  const script = writeMcpStdioScript(dir);
  const store = createConnectorStore(tmpdir());
  const conn = stdioConnector(store, dir, script, { MCP_BEHAVIOR: 'ok' });
  const mgr = createMcpManager();
  const check = await mgr.check(conn, { timeoutMs: 1 });
  assert.equal(check.ok, false);
  mgr.dispose(conn.id);
});

test('stdio: child process gone after dispose and disposeAll', async () => {
  const dir = tmpdir();
  const script = writeMcpStdioScript(dir);
  const store = createConnectorStore(tmpdir());
  const conn = stdioConnector(store, dir, script, { MCP_BEHAVIOR: 'ok' });
  const mgr = createMcpManager();
  await mgr.check(conn, { timeoutMs: 8000 });
  await mgr.listTools(conn);
  assert.equal(mgr.pendingChildCount, 1);
  mgr.dispose(conn.id);
  await sleep(300);
  assert.equal(mgr.pendingChildCount, 0);

  const conn2 = stdioConnector(store, dir, script, {}, 'Stdio-2');
  await mgr.check(conn2, { timeoutMs: 8000 });
  assert.equal(mgr.pendingChildCount, 1);
  mgr.disposeAll();
  await sleep(300);
  assert.equal(mgr.pendingChildCount, 0);
});

function waitGone(mgr, id) {
  return new Promise((resolve) => {
    const start = Date.now();
    (function poll() {
      if (mgr.pendingChildCount === 0) return resolve();
      if (Date.now() - start > 3000) return resolve();
      setTimeout(poll, 40);
    })();
  });
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// keep DATA referenced to avoid lint-style unused (and run all tests)
void DATA;