'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { createConnectorStore, createMcpManager, importMcpJson,
        effectiveConnectors, toolNameFor, buildConnectorTools, needsApproval } = require('../lib/connectors');
const routes = require('../lib/routes/connectors');
const {
  listen, close, createMcpServer, createOpenaiServer, createNeverServer, tmpdir,
} = require('./helpers-connectors');

const MOCK_MCP = () => createMcpServer({ mode: 'json', sessionId: 'sess' });

const q = (s) => new URLSearchParams(s);

function makeContext({ store, mcp } = {}) {
  return { method: 'GET', pathname: '', query: null, body: null, store, connectors: null, opts: { dataDir: store.dataDir }, mcp };
}

// Build a full store with an mcp manager wired in.
function makeStore(dataDir, mcp) {
  return createConnectorStore(dataDir, { mcp: mcp || null });
}

// ---------------------------------------------------------------------------
// CRUD + validation + masking
// ---------------------------------------------------------------------------

test('CRUD: create, list masked, get, put, delete', async () => {
  const dir = tmpdir();
  const store = makeStore(dir, null);
  const base = makeContext({ store });
  let r = await routes.handle(Object.assign({}, base, { method: 'POST', pathname: '/api/connectors', body: { name: 'Ollama', kind: 'openai', url: 'http://localhost:11434/v1', headers: { Authorization: 'Bearer abcdefghijklmnop' } } }));
  assert.equal(r.status, 201);
  const id = r.json.connector.id;
  // masked, never raw secret
  assert.deepEqual(r.json.connector.headers.Authorization, { set: true, preview: 'Bear…mnop' });

  let g = await routes.handle(Object.assign({}, base, { pathname: '/api/connectors' }));
  assert.equal(Array.isArray(g.json.connectors), true);
  assert.equal(g.json.connectors.length, 1);

  // GET single
  g = await routes.handle(Object.assign({}, base, { pathname: `/api/connectors/${id}` }));
  assert.equal(g.json.connector.id, id);
  assert.equal(g.json.connector.headers.Authorization.preview, 'Bear…mnop');

  // PUT: null keeps stored value, string replaces
  g = await routes.handle(Object.assign({}, base, { method: 'PUT', pathname: `/api/connectors/${id}`, body: { headers: { Authorization: null, 'X-Extra': 'newval' } } }));
  // response is masked: short values (<12 chars) become '••••'; assert on the stored file
  assert.equal(g.json.connector.headers['X-Extra'].preview, '••••');
  const storedRaw = store.get(id);
  assert.equal(storedRaw.headers.Authorization, 'Bearer abcdefghijklmnop'); // null kept stored
  assert.equal(storedRaw.headers['X-Extra'], 'newval');

  let d = await routes.handle(Object.assign({}, base, { method: 'DELETE', pathname: `/api/connectors/${id}` }));
  assert.equal(d.json.ok, true);
  g = await routes.handle(Object.assign({}, base, { pathname: `/api/connectors/${id}` }));
  assert.equal(g.status, 404);
});

test('file mode 0600 after save', async () => {
  const dir = tmpdir();
  const store = makeStore(dir, null);
  store.createConnector({ name: 'M', kind: 'http', url: 'http://127.0.0.1:1' });
  const f = path.join(dir, 'connectors.json');
  assert.equal(fs.existsSync(f), true);
  const mode = fs.statSync(f).mode & 0o777;
  assert.equal(mode, 0o600);
});

test('validation: bad kind, bad url, bad header name, forbidden header, >20 headers, duplicate name', async () => {
  const dir = tmpdir();
  const store = makeStore(dir, null);
  const ctx = makeContext({ store });
  const post = (body) => routes.handle(Object.assign({}, ctx, { method: 'POST', pathname: '/api/connectors', body }));

  let r = await post({ name: 'A', kind: 'ftp', url: 'http://x' });
  assert.equal(r.status, 400);
  r = await post({ name: 'A', kind: 'http', url: 'ftp://x' });
  assert.equal(r.status, 400);
  r = await post({ name: 'A', kind: 'http', url: 'http://x', headers: { 'Bad Header Name!': 'v' } });
  assert.equal(r.status, 400);
  r = await post({ name: 'A', kind: 'http', url: 'http://x', headers: { Host: 'x' } });
  assert.equal(r.status, 400);
  const hdrs = {}; for (let i = 0; i < 21; i++) hdrs['X-H' + i] = 'v';
  r = await post({ name: 'A', kind: 'http', url: 'http://x', headers: hdrs });
  assert.equal(r.status, 400);
  // duplicate name
  await post({ name: 'Dup', kind: 'http', url: 'http://x' });
  r = await post({ name: 'dup', kind: 'http', url: 'http://x' });
  assert.equal(r.status, 400);
  // name too long
  r = await post({ name: 'n'.repeat(61), kind: 'http', url: 'http://x' });
  assert.equal(r.status, 400);
});

test('tools only for mcp (400 otherwise)', async () => {
  const dir = tmpdir();
  const mcp = createMcpManager();
  const store = makeStore(dir, mcp);
  const c = store.createConnector({ name: 'Http', kind: 'http', url: 'http://127.0.0.1:1' });
  let r = await routes.handle(Object.assign(makeContext({ store, mcp }), { pathname: `/api/connectors/${c.id}/tools` }));
  assert.equal(r.status, 400);
});

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

test('http check success (2xx)', async () => {
  const http = require('node:http');
  const srv = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('hello running'); });
  const url = await listen(srv);
  const dir = tmpdir();
  const store = makeStore(dir, null);
  const c = store.createConnector({ name: 'H', kind: 'http', url });
  let r = await routes.handle(Object.assign(makeContext({ store }), { method: 'POST', pathname: `/api/connectors/${c.id}/test`, query: q('timeoutMs=3000') }));
  assert.equal(r.json.check.ok, true);
  assert.match(r.json.check.summary, /OK · 200/);
  await close(srv);
});

test('http check wrong expected status', async () => {
  const http = require('node:http');
  const srv = http.createServer((req, res) => { res.writeHead(200); res.end('ok'); });
  const url = await listen(srv);
  const store = makeStore(tmpdir(), null);
  const c = store.createConnector({ name: 'H', kind: 'http', url, http: { method: 'GET', expectStatus: 201 } });
  let r = await routes.handle(Object.assign(makeContext({ store }), { method: 'POST', pathname: `/api/connectors/${c.id}/test` }));
  assert.equal(r.json.check.ok, false);
  assert.match(r.json.check.summary, /expected status 201/);
  await close(srv);
});

test('http check expectText miss', async () => {
  const http = require('node:http');
  const srv = http.createServer((req, res) => { res.writeHead(200); res.end('other content'); });
  const url = await listen(srv);
  const store = makeStore(tmpdir(), null);
  const c = store.createConnector({ name: 'H', kind: 'http', url, http: { expectText: 'running' } });
  let r = await routes.handle(Object.assign(makeContext({ store }), { method: 'POST', pathname: `/api/connectors/${c.id}/test` }));
  assert.equal(r.json.check.ok, false);
  assert.match(r.json.check.summary, /expected text/i);
  await close(srv);
});

test('http check connection refused', async () => {
  // reserve then release a port so the connection is genuinely refused
  const net = require('node:net');
  const holder = net.createServer();
  await new Promise((res) => holder.listen(0, '127.0.0.1', res));
  const port = holder.address().port;
  await new Promise((res) => holder.close(res));
  const store = makeStore(tmpdir(), null);
  const c = store.createConnector({ name: 'H', kind: 'http', url: `http://127.0.0.1:${port}` });
  let r = await routes.handle(Object.assign(makeContext({ store }), { method: 'POST', pathname: `/api/connectors/${c.id}/test` }));
  assert.equal(r.json.check.ok, false);
  assert.match(r.json.check.summary, /connection refused/i);
});

test('openai check success', async () => {
  const srv = createOpenaiServer();
  const url = await listen(srv);
  const store = makeStore(tmpdir(), null);
  const c = store.createConnector({ name: 'O', kind: 'openai', url });
  let r = await routes.handle(Object.assign(makeContext({ store }), { method: 'POST', pathname: `/api/connectors/${c.id}/test` }));
  assert.equal(r.json.check.ok, true);
  assert.match(r.json.check.summary, /2 models/);
  assert.equal(r.json.check.detail.modelCount, 2);
  await close(srv);
});

test('openai check 401 -> Authentication failed', async () => {
  const srv = createOpenaiServer({ token: 'sekret' });
  const url = await listen(srv);
  const store = makeStore(tmpdir(), null);
  const c = store.createConnector({ name: 'O', kind: 'openai', url });
  let r = await routes.handle(Object.assign(makeContext({ store }), { method: 'POST', pathname: `/api/connectors/${c.id}/test` }));
  assert.equal(r.json.check.ok, false);
  assert.match(r.json.check.summary, /Authentication failed \(HTTP 401\)/);
  await close(srv);
});

test('openai check timeout (never answers)', async () => {
  const srv = createNeverServer();
  const url = await listen(srv);
  const store = makeStore(tmpdir(), null);
  const c = store.createConnector({ name: 'O', kind: 'openai', url });
  let r = await routes.handle(Object.assign(makeContext({ store }), { method: 'POST', pathname: `/api/connectors/${c.id}/test`, query: q('timeoutMs=300') }));
  assert.equal(r.json.check.ok, false);
  assert.match(r.json.check.summary, /timed out/i);
  await close(srv);
});

test('mcp check success via route + tools endpoint', async () => {
  const srv = MOCK_MCP();
  const url = await listen(srv);
  const mcp = createMcpManager();
  const store = makeStore(tmpdir(), mcp);
  const c = store.createConnector({ name: 'Mh', kind: 'mcp', url });
  let r = await routes.handle(Object.assign(makeContext({ store, mcp }), { method: 'POST', pathname: `/api/connectors/${c.id}/test` }));
  assert.equal(r.json.check.ok, true);
  assert.equal(r.json.check.detail.sessionId, true);
  let tr = await routes.handle(Object.assign(makeContext({ store, mcp }), { pathname: `/api/connectors/${c.id}/tools` }));
  assert.equal(tr.json.tools.length, 2);
  const names = tr.json.tools.map((t) => t.name);
  assert.ok(names.includes('echo'));
  await close(srv);
});

// test-all: parallel, enabled only
test('test-all runs enabled connectors in parallel', async () => {
  const http = require('node:http');
  const srv = http.createServer((req, res) => { res.writeHead(200); res.end('ok'); });
  const url = await listen(srv);
  const mcp = createMcpManager();
  const store = makeStore(tmpdir(), mcp);
  store.createConnector({ name: 'T1', kind: 'http', url });
  store.createConnector({ name: 'T2', kind: 'http', url });
  store.createConnector({ name: 'T3', kind: 'http', url, enabled: false });
  let r = await routes.handle(Object.assign(makeContext({ store, mcp }), { method: 'POST', pathname: '/api/connectors/test-all' }));
  assert.equal(r.json.results.length, 2);
  for (const res of r.json.results) assert.equal(res.check.ok, true);
  await close(srv);
});

// test before saving (POST /api/connectors/test)
test('test-before-save (ad-hoc)', async () => {
  const srv = MOCK_MCP();
  const url = await listen(srv);
  const mcp = createMcpManager();
  const store = makeStore(tmpdir(), mcp);
  let r = await routes.handle(Object.assign(makeContext({ store, mcp }), { method: 'POST', pathname: '/api/connectors/test', body: { kind: 'mcp', url } }));
  assert.equal(r.json.check.ok, true);
  await close(srv);
});

// ---------------------------------------------------------------------------
// import-mcp-json
// ---------------------------------------------------------------------------

test('import-mcp-json parsing', async () => {
  const dir = tmpdir();
  const mcpFile = path.join(dir, '.mcp.json');
  fs.writeFileSync(mcpFile, JSON.stringify({
    mcpServers: {
      condor: { type: 'stdio', command: 'uv', args: ['run'], cwd: '/abs/dir', env: {} },
      httpOne: { url: 'http://localhost:8000/mcp' },
      invalid: { type: 'weird' },
    },
  }));
  const { found } = importMcpJson(mcpFile);
  assert.equal(found.length, 2);
  const stdio = found.find((f) => f.name === 'condor');
  assert.equal(stdio.transport, 'stdio');
  assert.equal(stdio.command, 'uv');
  assert.deepEqual(stdio.args, ['run']);
  const httpOne = found.find((f) => f.name === 'httpOne');
  assert.equal(httpOne.transport, 'http');
  assert.equal(httpOne.url, 'http://localhost:8000/mcp');
});

test('import-mcp-json route', async () => {
  const dir = tmpdir();
  const mcpFile = path.join(dir, '.mcp.json');
  fs.writeFileSync(mcpFile, JSON.stringify({ mcpServers: { srv: { url: 'http://x' } } }));
  const store = makeStore(tmpdir(), null);
  let r = await routes.handle(Object.assign(makeContext({ store }), { method: 'POST', pathname: '/api/connectors/import-mcp-json', body: { path: mcpFile } }));
  assert.equal(r.json.found.length, 1);
});

// ---------------------------------------------------------------------------
// Chat integration helpers
// ---------------------------------------------------------------------------

test('effectiveConnectors: union of project+chat, skips disabled/deleted', async () => {
  const all = [
    { id: 'a', name: 'A', enabled: true },
    { id: 'b', name: 'B', enabled: true },
    { id: 'c', name: 'C', enabled: false },
    { id: 'd', name: 'D', enabled: true },
  ];
  const project = { connectors: ['a', 'c'] };
  const chat = { connectors: ['a', 'b'] };
  const eff = effectiveConnectors(project, chat, all);
  assert.deepEqual(eff.map((x) => x.id).sort(), ['a', 'b']);
});

test('toolNameFor: mcp__slug__tool, limited', async () => {
  const c = { name: 'My Local Server!' };
  const name = toolNameFor(c, 'echo');
  assert.equal(name.length <= 64, true);
  assert.equal(name, 'mcp__my_local_server__echo');
});

test('buildConnectorTools: returns named tools with descriptions/params + errors + dropped', async () => {
  const srv = MOCK_MCP();
  const url = await listen(srv);
  const mcp = createMcpManager();
  const dir = tmpdir();
  const connectors = [
    { id: 'good', name: 'Good', kind: 'mcp', url },
    { id: 'bad', name: 'Bad', kind: 'mcp', url: 'http://127.0.0.1:1' },
  ];
  const { tools, errors, dropped, byName } = await buildConnectorTools(connectors, mcp);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].id, 'bad');
  assert.ok(tools.length >= 2);
  const echo = tools.find((t) => t.function.name.endsWith('__echo'));
  assert.ok(echo);
  assert.equal(echo.function.description.length <= 1000, true);
  assert.ok(echo.function.parameters.type === 'object');
  const info = byName[echo.function.name];
  assert.equal(info.connector.id, 'good');
  assert.equal(info.toolName, 'echo');
  assert.equal(dropped, 0);
  await close(srv);
});

test('needsApproval: C6 policy logic', async () => {
  const ask = { toolPolicy: 'ask' };
  const allowRead = { toolPolicy: 'allow-read' };
  const allowAll = { toolPolicy: 'allow-all' };
  const chat = {};
  const ro = { name: 'mcp__x__read', readOnlyHint: true };
  const rw = { name: 'mcp__x__write', readOnlyHint: false };
  assert.equal(needsApproval(ask, ro, chat), true);
  assert.equal(needsApproval(ask, rw, chat), true);
  assert.equal(needsApproval(allowRead, ro, chat), false);
  assert.equal(needsApproval(allowRead, rw, chat), true);
  assert.equal(needsApproval(allowAll, rw, chat), false);
  // always-allowed override
  const chatAllowed = { allowedTools: ['mcp__x__write'] };
  assert.equal(needsApproval(ask, rw, chatAllowed), false);
  // default 'ask' when policy missing
  const noPolicy = {};
  assert.equal(needsApproval(noPolicy, rw, chat), true);
});

// ---------------------------------------------------------------------------
// Additional C4/C6 coverage (no chat loop needed)
// ---------------------------------------------------------------------------

test('stdio env values are masked like headers (C5)', async () => {
  const store = makeStore(tmpdir(), null);
  const rec = store.createConnector({
    name: 'E', kind: 'mcp', url: 'http://x', transport: 'stdio',
    stdio: { command: 'node', args: [], cwd: tmpdir(), env: { SECRET: 'super-secret-value-123', OPEN: 'x' } },
  });
  const masked = store.list().find((x) => x.id === rec.id);
  assert.equal(masked.stdio.env.SECRET.preview, 'supe…-123');
  // short env secrets are fully hidden like header secrets
  assert.equal(masked.stdio.env.OPEN.preview, '••••');
  // stored copy keeps the raw secret
  assert.equal(store.get(rec.id).stdio.env.SECRET, 'super-secret-value-123');
});

test('openai: /v1 retry on 404 + 403 auth error', async () => {
  const http = require('node:http');
  const srv = http.createServer((req, res) => {
    if (req.url === '/models') { res.writeHead(404); res.end('nope'); return; }
    if (req.url === '/v1/models' && req.headers['authorization'] !== 'Bearer sekret') {
      res.writeHead(403); res.end(JSON.stringify({ error: 'forbidden' })); return;
    }
    if (req.url === '/v1/models') { res.writeHead(200); res.end(JSON.stringify({ data: [{ id: 'm1' }] })); return; }
    res.writeHead(404); res.end('nope');
  });
  const url = await listen(srv);
  const store = makeStore(tmpdir(), null);
  const c1 = store.createConnector({ name: 'Retry', kind: 'openai', url, headers: { Authorization: 'Bearer sekret' } });
  let r = await routes.handle(Object.assign(makeContext({ store }), { method: 'POST', pathname: `/api/connectors/${c1.id}/test` }));
  assert.equal(r.json.check.ok, true);
  assert.equal(r.json.check.detail.resolvedBase, `${url}/v1`);
  const c2 = store.createConnector({ name: 'Auth', kind: 'openai', url, headers: { Authorization: 'Bearer bad' } });
  r = await routes.handle(Object.assign(makeContext({ store }), { method: 'POST', pathname: `/api/connectors/${c2.id}/test` }));
  assert.equal(r.json.check.ok, false);
  assert.match(r.json.check.summary, /Authentication failed \(HTTP 403\)/);
  await close(srv);
});

test('http: redirects followed (up to 3) and reported', async () => {
  const http = require('node:http');
  const srv = http.createServer((req, res) => {
    if (req.url === '/start') { res.writeHead(302, { Location: '/mid' }); res.end(); return; }
    if (req.url === '/mid') { res.writeHead(302, { Location: '/end' }); res.end(); return; }
    res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('final here');
  });
  const url = await listen(srv);
  const store = makeStore(tmpdir(), null);
  const c = store.createConnector({ name: 'R', kind: 'http', url: `${url}/start`, http: { expectText: 'final' } });
  let r = await routes.handle(Object.assign(makeContext({ store }), { method: 'POST', pathname: `/api/connectors/${c.id}/test` }));
  assert.equal(r.json.check.ok, true);
  assert.equal(r.json.check.detail.status, 200);
  assert.equal(r.json.check.detail.redirectedTo, `${url}/end`);
  await close(srv);
});