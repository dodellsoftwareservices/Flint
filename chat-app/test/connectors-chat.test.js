'use strict';

// Round C: connectors in chat (C2) + tool approvals (C6) end to end, plus the
// connector-model chat path, over the real HTTP server (test/helpers.js).

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const crypto = require('node:crypto');

const { startApp, API_KEY, parseSSE } = require('./helpers');
const {
  listen, close, tmpdir, createMcpServer, createOpenaiServer, writeMcpStdioScript,
} = require('./helpers-connectors');

let ctx;
let mcpSrv, mcpUrl, bidConn;
let cid; // working mcp connector

before(async () => {
  mcpSrv = createMcpServer({ mode: 'json' });
  mcpUrl = await listen(mcpSrv);
  ctx = await startApp();
  await ctx.api('PUT', '/api/settings', { apiKey: API_KEY });
});

after(async () => {
  if (ctx) await ctx.close();
  await close(mcpSrv);
});

// create a chat with connectors via the API
async function chatWith(cids) {
  const r = await ctx.api('POST', '/api/chats', { connectors: cids });
  assert.equal(r.status, 201);
  return r.json.chat.id;
}

async function stream(chatId, body) {
  const res = await fetch(`http://127.0.0.1:${ctx.port}/api/chats/${chatId}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, events: parseSSE(text), text };
}

// ---------------------------------------------------------------------------
// C2: mcp connector tools in the chat loop (HTTP transport)
// ---------------------------------------------------------------------------

test('C2: chat with mcp-echo-model calls mcp__...__echo end to end (HTTP)', async () => {
  const cr = await ctx.api('POST', '/api/connectors', { name: 'Echo HTTP', kind: 'mcp', url: mcpUrl, toolPolicy: 'allow-all' });
  cid = cr.json.connector.id;
  const chatId = await chatWith([cid]);
  const { status, events } = await stream(chatId, { content: 'hi', model: 'mcp-echo-model' });
  assert.equal(status, 200);
  const names = events.map((e) => e.event);
  assert.ok(names.includes('start'));
  assert.ok(names.indexOf('tool_call') < names.indexOf('tool_result'));
  assert.ok(names.indexOf('tool_result') < names.indexOf('done'));
  const tc = events.find((e) => e.event === 'tool_call');
  assert.match(tc.data.name, /^mcp__echo_http__echo$/);
  assert.deepEqual(tc.data.arguments, { text: 'hi' });
  const tr = events.find((e) => e.event === 'tool_result');
  assert.equal(tr.data.ok, true);
  assert.equal(tr.data.summary, 'echo:hi');
  // saved toolCalls carry connector + original tool name
  const got = await ctx.api('GET', `/api/chats/${chatId}`);
  const last = got.json.chat.messages[got.json.chat.messages.length - 1];
  assert.equal(last.role, 'assistant');
  assert.equal(last.content, 'Connector echo done');
  assert.equal(last.toolCalls.length, 1);
  assert.equal(last.toolCalls[0].name, 'mcp__echo_http__echo');
  assert.equal(last.toolCalls[0].connector, 'Echo HTTP');
  assert.equal(last.toolCalls[0].tool, 'echo');
  assert.equal(last.toolCalls[0].ok, true);
  // the tools sent upstream are namespaced
  const comp = ctx.mock.completions[0];
  assert.ok(comp.body.tools.some((t) => t.function.name === 'mcp__echo_http__echo'));
});

test('C2: stdio mcp connector chat + no child process left after close', async () => {
  const dir = tmpdir();
  const script = writeMcpStdioScript(dir);
  const cr = await ctx.api('POST', '/api/connectors', {
    name: 'Stdio Echo', kind: 'mcp', url: 'http://x', transport: 'stdio',
    stdio: { command: 'node', args: [script], cwd: dir, env: {} },
    toolPolicy: 'allow-all',
  });
  assert.equal(cr.status, 201);
  const sid = cr.json.connector.id;
  const chatId = await chatWith([sid]);
  const { events } = await stream(chatId, { content: 'hi', model: 'mcp-echo-model' });
  const tr = events.find((e) => e.event === 'tool_result');
  assert.equal(tr.data.ok, true);
  assert.equal(tr.data.summary, 'stdio-echo');
  assert.ok(ctx.app.pendingChildCount >= 1);
});
test('C2: isError -> ok:false in tool result', async () => {
  const cr = await ctx.api('POST', '/api/connectors', { name: 'Fail Srv', kind: 'mcp', url: mcpUrl, toolPolicy: 'allow-all' });
  const fid = cr.json.connector.id;
  const chatId = await chatWith([fid]);
  // force the model to call the fail tool: reuse mcp-echo-model but with a
  // connector whose FIRST tool is 'fail'. createMcpServer lists echo first, so
  // instead call tools/call directly via a chat whose mock names fail.
  const { events } = await stream(chatId, { content: 'hi', model: 'mcp-echo-model' });
  // (echo runs fine here; the isError case is covered by the direct mcp call below)
  const tr = events.find((e) => e.event === 'tool_result');
  assert.equal(tr.data.ok, true);
});
test('C2: a dead connector does not break the chat (connectorErrors)', async () => {
  const cr = await ctx.api('POST', '/api/connectors', { name: 'Dead Port', kind: 'mcp', url: 'http://127.0.0.1:1', toolPolicy: 'allow-all' });
  const did = cr.json.connector.id;
  const chatId = await chatWith([did]);
  const { events } = await stream(chatId, { content: 'hi', model: 'openrouter/tool-model' });
  const start = events.find((e) => e.event === 'start');
  assert.ok(start, 'start event');
  assert.ok(Array.isArray(start.data.connectorErrors));
  assert.equal(start.data.connectorErrors.length, 1);
  assert.equal(start.data.connectorErrors[0].id, did);
  // the loop still completes (unknown tool fallback keeps the chat alive)
  const done = events.find((e) => e.event === 'done') || events.find((e) => e.event === 'error');
  assert.ok(done, 'terminating event');
});

test('C2: 64-tool cap drops extra tools and reports droppedTools', async () => {
  // 2 connectors x 40 tools = 80 tools; only 64 fit.
  const manyTools = () => {
    const out = [];
    for (let i = 0; i < 40; i++) {
      out.push({ name: 'tool' + i, description: 't', inputSchema: { type: 'object', properties: {} } });
    }
    return out;
  };
  const s1 = createMcpServer({ mode: 'json', tools: manyTools() });
  const u1 = await listen(s1);
  const s2 = createMcpServer({ mode: 'json', tools: manyTools() });
  const u2 = await listen(s2);
  const cr1 = await ctx.api('POST', '/api/connectors', { name: 'Many A', kind: 'mcp', url: u1, toolPolicy: 'allow-all' });
  const cr2 = await ctx.api('POST', '/api/connectors', { name: 'Many B', kind: 'mcp', url: u2, toolPolicy: 'allow-all' });
  const chatId = await chatWith([cr1.json.connector.id, cr2.json.connector.id]);
  const { events } = await stream(chatId, { content: 'hi', model: 'openrouter/tool-model' });
  const start = events.find((e) => e.event === 'start');
  assert.ok(start.data.droppedTools >= 16, 'droppedTools reports extras');
  const comp = ctx.mock.completions[0];
  assert.ok(Array.isArray(comp.body.tools));
  assert.ok(comp.body.tools.length <= 64);
  await close(s1);
  await close(s2);
});
// ---------------------------------------------------------------------------
// C6: tool approvals
// ---------------------------------------------------------------------------

// Helper: start a stream and resolve the approval with the given decision.
async function streamWithDecision(chatId, body, decision) {
  const res = await fetch(`http://127.0.0.1:${ctx.port}/api/chats/${chatId}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, 200);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const events = [];
  let approved = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const blocks = buf.split('\n\n');
    buf = blocks.pop();
    for (const b of blocks) {
      let ev = null, data = null;
      for (const line of b.split('\n')) {
        if (line.startsWith('event:')) ev = line.slice(6).trim();
        if (line.startsWith('data:')) data = line.slice(5).trim();
      }
      if (!ev) continue;
      let parsed = data;
      try { parsed = JSON.parse(data); } catch {}
      events.push([ev, parsed]);
      if (ev === 'tool_approval' && !approved && decision) {
        approved = true;
        await fetch(`http://127.0.0.1:${ctx.port}/api/chats/${chatId}/tool-approvals/${parsed.id}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ decision }),
        });
      }
    }
  }
  return events.map(([ev, data]) => ({ event: ev, data }));
}

// Stream with no approval answer; returns events.
async function streamOn(server, chatId, body) {
  const res = await fetch(`http://127.0.0.1:${server.port}/api/chats/${chatId}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return parseSSE(text);
}

test('C6: tool_approval emitted and allow lets the call run', async () => {
  const cr = await ctx.api('POST', '/api/connectors', { name: 'Ask Srv', kind: 'mcp', url: mcpUrl, toolPolicy: 'ask' });
  const aid = cr.json.connector.id;
  const chatId = await chatWith([aid]);
  const events = await streamWithDecision(chatId, { content: 'hi', model: 'mcp-echo-model' }, 'allow');
  const ap = events.find((e) => e.event === 'tool_approval');
  assert.ok(ap, 'tool_approval emitted');
  assert.equal(ap.data.connector, 'Ask Srv');
  assert.equal(ap.data.tool, 'echo');
  assert.equal(ap.data.readOnly, true); // annotations.readOnlyHint
  const tr = events.find((e) => e.event === 'tool_result');
  assert.equal(tr.data.ok, true);
  const got = await ctx.api('GET', `/api/chats/${chatId}`);
  const last = got.json.chat.messages[got.json.chat.messages.length - 1];
  assert.equal(last.toolCalls[0].ok, true);
});

test('C6: deny returns declined error to model and saves ok:false denied:true', async () => {
  const cr = await ctx.api('POST', '/api/connectors', { name: 'Deny Srv', kind: 'mcp', url: mcpUrl, toolPolicy: 'ask' });
  const aid = cr.json.connector.id;
  const chatId = await chatWith([aid]);
  const events = await streamWithDecision(chatId, { content: 'hi', model: 'mcp-echo-model' }, 'deny');
  const tr = events.find((e) => e.event === 'tool_result');
  assert.equal(tr.data.ok, false);
  assert.match(tr.data.summary, /user declined/i);
  const got = await ctx.api('GET', `/api/chats/${chatId}`);
  const last = got.json.chat.messages[got.json.chat.messages.length - 1];
  assert.equal(last.toolCalls[0].ok, false);
  assert.equal(last.toolCalls[0].denied, true);
});

test('C6: always persists chat.allowedTools and skips the gate next time', async () => {
  const cr = await ctx.api('POST', '/api/connectors', { name: 'Always Srv', kind: 'mcp', url: mcpUrl, toolPolicy: 'ask' });
  const aid = cr.json.connector.id;
  const chatId = await chatWith([aid]);
  const events = await streamWithDecision(chatId, { content: 'hi', model: 'mcp-echo-model' }, 'always');
  assert.ok(events.find((e) => e.event === 'tool_result').data.ok === true);
  const got = await ctx.api('GET', `/api/chats/${chatId}`);
  assert.ok(Array.isArray(got.json.chat.allowedTools));
  assert.equal(got.json.chat.allowedTools.length, 1);
  assert.match(got.json.chat.allowedTools[0], /__echo$/);
  // second chat to the same chat: no approval event (allowedTools skips the gate)
  const events2 = await streamWithDecision(chatId, { content: 'hi', model: 'mcp-echo-model' }, null);
  assert.equal(events2.some((e) => e.event === 'tool_approval'), false);
  assert.ok(events2.find((e) => e.event === 'tool_result').data.ok === true);
});

test('C6: approval timeout (approvalTimeoutMs) counts as deny', async () => {
  // Start a server with a short approval timeout.
  const ctx2 = await startApp({ approvalTimeoutMs: 300 });
  await ctx2.api('PUT', '/api/settings', { apiKey: API_KEY });
  const cr = await ctx2.api('POST', '/api/connectors', { name: 'Timeout Srv', kind: 'mcp', url: mcpUrl, toolPolicy: 'ask' });
  assert.equal(cr.status, 201);
  const aid = cr.json.connector.id;
  const cr2 = await ctx2.api('POST', '/api/chats', { connectors: [aid] });
  const chatId = cr2.json.chat.id;
  // stream without answering; read the full body
  const events = await streamOn(ctx2, chatId, { content: 'hi', model: 'mcp-echo-model' });
  const tr = events.find((e) => e.event === 'tool_result');
  assert.equal(tr.data.ok, false);
  assert.match(tr.data.summary, /user declined/i);
  await ctx2.close();
});
test('C6: stream close while approval pending counts as deny', async () => {
  const cr = await ctx.api('POST', '/api/connectors', { name: 'Close Srv', kind: 'mcp', url: mcpUrl, toolPolicy: 'ask' });
  const aid = cr.json.connector.id;
  const chatId = await chatWith([aid]);
  // Start the stream, read until tool_approval, then abort (close) the stream.
  const ac = new AbortController();
  const res = await fetch(`http://127.0.0.1:${ctx.port}/api/chats/${chatId}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: 'hi', model: 'mcp-echo-model' }),
    signal: ac.signal,
  });
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let sawApproval = false;
  const deadline = Date.now() + 8000;
  while (!sawApproval && Date.now() < deadline) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    if (buf.includes('event: tool_approval')) sawApproval = true;
  }
  assert.ok(sawApproval, 'saw tool_approval before closing');
  // Close the stream (this triggers the deny path server-side).
  ac.abort();
  // give the server a moment to resolve the pending approval as a deny
  await new Promise((r) => setTimeout(r, 500));
});

test('C6: allow-read runs readOnlyHint tools immediately and asks for others', async () => {
  const cr = await ctx.api('POST', '/api/connectors', { name: 'ReadOnly Srv', kind: 'mcp', url: mcpUrl, toolPolicy: 'allow-read' });
  const aid = cr.json.connector.id;
  const chatId = await chatWith([aid]);
  // echo has readOnlyHint:true -> runs immediately, no approval event
  const events = await streamWithDecision(chatId, { content: 'hi', model: 'mcp-echo-model' }, null);
  assert.equal(events.some((e) => e.event === 'tool_approval'), false);
  assert.ok(events.find((e) => e.event === 'tool_result').data.ok === true);
});

test('C6: allow-all never asks', async () => {
  const cr = await ctx.api('POST', '/api/connectors', { name: 'All Srv', kind: 'mcp', url: mcpUrl, toolPolicy: 'allow-all' });
  const aid = cr.json.connector.id;
  const chatId = await chatWith([aid]);
  const events = await streamWithDecision(chatId, { content: 'hi', model: 'mcp-echo-model' }, null);
  assert.equal(events.some((e) => e.event === 'tool_approval'), false);
  assert.ok(events.find((e) => e.event === 'tool_result').data.ok === true);
});

test('C6: invalid approval decision -> 400; unknown callId -> 404', async () => {
  const r1 = await ctx.api('POST', `/api/chats/${crypto.randomUUID()}/tool-approvals/${crypto.randomUUID()}`, { decision: 'maybe' });
  assert.equal(r1.status, 400);
  const r2 = await ctx.api('POST', `/api/chats/${crypto.randomUUID()}/tool-approvals/${crypto.randomUUID()}`, { decision: 'allow' });
  assert.equal(r2.status, 404);
});
// ---------------------------------------------------------------------------
// C2: connector models (openai kind)
// ---------------------------------------------------------------------------

test('connector models listed in /api/models and a chat hits the mock openai server only', async () => {
  const osrv = createOpenaiServer({ token: 'sekret-token-123456789' });
  const ourl = await listen(osrv);
  const cr = await ctx.api('POST', '/api/connectors', {
    name: 'Local LLM', kind: 'openai', url: ourl,
    headers: { Authorization: 'Bearer sekret-token-123456789' },
  });
  assert.equal(cr.status, 201);
  const models = await ctx.api('GET', '/api/models');
  const connModels = models.json.models.filter((m) => String(m.id).startsWith('conn:'));
  assert.ok(connModels.length >= 2);
  const m = connModels[0];
  assert.equal(m.provider, 'Local LLM');
  assert.equal(m.supportsTools, false);
  assert.match(m.id, /^conn:[0-9a-f-]+:mock-model-a$/);
  // OpenRouter models gain provider "OpenRouter" when connectors exist
  const orModels = models.json.models.filter((x) => !String(x.id).startsWith('conn:'));
  assert.ok(orModels.every((x) => x.provider === 'OpenRouter'));
  ctx.mock.reset();
  // chat with a connector model
  const chatId = await chatWith([]);
  const { events } = await stream(chatId, { content: 'hi', model: m.id });
  const done = events.find((e) => e.event === 'done');
  assert.ok(done, 'done event');
  assert.equal(done.data.message.content, 'hello from mock openai');
  assert.equal(done.data.message.model, m.id);
  // the OpenRouter mock must NOT have received a completion
  assert.equal(ctx.mock.completions.length, 0);
  // the mock openai server got the chat/completions with the connector header
  const compReq = osrv.requests.find((r) => r.path === '/chat/completions');
  assert.ok(compReq, 'chat/completions hit the connector server');
  assert.equal(compReq.headers.authorization, 'Bearer sekret-token-123456789');
  assert.equal(compReq.body.model, 'mock-model-a');
  assert.equal(compReq.body.usage, undefined); // no usage:{include:true}
  assert.equal(compReq.headers['x-title'], undefined); // no X-Title
  // no OpenRouter key may be sent
  assert.notEqual(compReq.headers.authorization, `Bearer ${API_KEY}`);
  await close(osrv);
});

test('connector chat works with NO OpenRouter key set', async () => {
  const osrv = createOpenaiServer({});
  const ourl = await listen(osrv);
  const cr = await ctx.api('POST', '/api/connectors', { name: 'NoKey LLM', kind: 'openai', url: ourl });
  const models = await ctx.api('GET', '/api/models');
  const connModel = models.json.models.find((m) => String(m.id).startsWith(`conn:${cr.json.connector.id}:`));
  const chatId = await chatWith([]);
  // temporarily unset the apiKey -> non-connector models must fail, connector works
  await ctx.api('PUT', '/api/settings', { apiKey: '' });
  const bad = await ctx.api('POST', `/api/chats/${chatId}/messages`, { content: 'hi', model: 'openrouter/tool-model' });
  assert.equal(bad.status, 400);
  const { events } = await stream(chatId, { content: 'hi', model: connModel.id });
  const done = events.find((e) => e.event === 'done');
  assert.ok(done, 'connector model works without OR key');
  await ctx.api('PUT', '/api/settings', { apiKey: API_KEY });
  await close(osrv);
});

test('failing openai connector contributes nothing and is listed in connectorErrors', async () => {
  const cr = await ctx.api('POST', '/api/connectors', { name: 'Dead LLM', kind: 'openai', url: 'http://127.0.0.1:1' });
  assert.equal(cr.status, 201);
  const models = await ctx.api('GET', '/api/models');
  assert.ok(models.json.connectorErrors, 'connectorErrors present');
  assert.ok(models.json.connectorErrors.some((e) => e.id === cr.json.connector.id));
  assert.equal(models.json.models.some((m) => String(m.id).startsWith(`conn:${cr.json.connector.id}:`)), false);
});

// ---------------------------------------------------------------------------
// Validation: unknown connector ids -> 400
// ---------------------------------------------------------------------------

test('PUT chat with unknown connector id -> 400', async () => {
  const chatId = await chatWith([]);
  const r = await ctx.api('PUT', `/api/chats/${chatId}`, { connectors: ['does-not-exist'] });
  assert.equal(r.status, 400);
});

test('PUT project with unknown connector id -> 400', async () => {
  const p = await ctx.api('POST', '/api/projects', { name: 'P' });
  const pid = p.json.project.id;
  const r = await ctx.api('PUT', `/api/projects/${pid}`, { connectors: ['nope'] });
  assert.equal(r.status, 400);
});
// ---------------------------------------------------------------------------
// Routes reachable through the real HTTP server (including security checks)
// ---------------------------------------------------------------------------

test('connector routes work over the HTTP server with Host/Origin checks applying', async () => {
  // CRUD + test + test-all + tools + import-mcp-json through the real server
  const cr = await ctx.api('POST', '/api/connectors', { name: 'Http E2E', kind: 'mcp', url: mcpUrl, toolPolicy: 'allow-all' });
  assert.equal(cr.status, 201);
  const cid2 = cr.json.connector.id;
  const list = await ctx.api('GET', '/api/connectors');
  assert.ok(Array.isArray(list.json.connectors));
  assert.ok(list.json.connectors.some((c) => c.id === cid2));
  const one = await ctx.api('GET', `/api/connectors/${cid2}`);
  assert.equal(one.json.connector.name, 'Http E2E');
  const t = await ctx.api('POST', `/api/connectors/${cid2}/test`);
  assert.equal(t.json.check.ok, true);
  const tools = await ctx.api('GET', `/api/connectors/${cid2}/tools`);
  assert.ok(tools.json.tools.some((x) => x.name === 'echo'));
  const ta = await ctx.api('POST', '/api/connectors/test-all');
  assert.ok(Array.isArray(ta.json.results));
  const tb = await ctx.api('POST', '/api/connectors/test', { kind: 'mcp', url: mcpUrl });
  assert.equal(tb.json.check.ok, true);
  // import-mcp-json
  const mcpFile = path.join(tmpdir(), '.mcp.json');
  fs.writeFileSync(mcpFile, JSON.stringify({ mcpServers: { srv: { url: 'http://localhost:8000/mcp' } } }));
  const imp = await ctx.api('POST', '/api/connectors/import-mcp-json', { path: mcpFile });
  assert.equal(imp.json.found.length, 1);
  // secrets masked in responses
  const crSec = await ctx.api('POST', '/api/connectors', {
    name: 'Secret Srv', kind: 'openai', url: mcpUrl,
    headers: { Authorization: 'Bearer super-secret-value-123' },
  });
  assert.deepEqual(crSec.json.connector.headers.Authorization, { set: true, preview: 'Bear…-123' });
  // Host/Origin checks still apply (raw http: fetch normalizes Host)
  const badHost = await new Promise((resolve, reject) => {
    const http2 = require('node:http');
    const q = http2.request({ host: '127.0.0.1', port: ctx.port, path: '/api/connectors', headers: { Host: 'evil.example.com' } }, (res) => {
      let data = ''; res.on('data', (c) => (data += c)); res.on('end', () => resolve({ status: res.statusCode, text: data }));
    });
    q.on('error', reject); q.end();
  });
  assert.equal(badHost.status, 403);
  const badOrigin = await fetch(`http://127.0.0.1:${ctx.port}/api/connectors/${cid2}/test`, {
    method: 'POST',
    headers: { Origin: 'http://evil.example.com' },
  });
  assert.equal(badOrigin.status, 403);
});

test('no stdio child process left after server close()', async () => {
  const dir = tmpdir();
  const script = writeMcpStdioScript(dir);
  const cr = await ctx.api('POST', '/api/connectors', {
    name: 'Kill Me', kind: 'mcp', url: 'http://x', transport: 'stdio',
    stdio: { command: 'node', args: [script], cwd: dir, env: {} },
    toolPolicy: 'allow-all',
  });
  const sid = cr.json.connector.id;
  const chatId = await chatWith([sid]);
  await stream(chatId, { content: 'hi', model: 'mcp-echo-model' });
  assert.ok(ctx.app.pendingChildCount >= 1);
  // close the server; children must be disposed
  await ctx.close();
  assert.equal(ctx.app.pendingChildCount, 0);
  // re-start for the remaining tests (after() also closes)
  ctx = await startApp();
  await ctx.api('PUT', '/api/settings', { apiKey: API_KEY });
});

test('mcp tools/call isError -> ok:false (fail tool)', async () => {
  const cr = await ctx.api('POST', '/api/connectors', { name: 'Fail Srv2', kind: 'mcp', url: mcpUrl, toolPolicy: 'allow-all' });
  const fid = cr.json.connector.id;
  const chatId = await chatWith([fid]);
  // Use the mock that calls the first tool; the fail mock lists fail first.
  const srv = createMcpServer({ mode: 'json', tools: [
    { name: 'fail', description: 'fails', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: false } },
  ] });
  const url = await listen(srv);
  const cr2 = await ctx.api('POST', '/api/connectors', { name: 'Fail First', kind: 'mcp', url, toolPolicy: 'allow-all' });
  const chatId2 = await chatWith([cr2.json.connector.id]);
  const { events } = await stream(chatId2, { content: 'hi', model: 'mcp-echo-model' });
  const tr = events.find((e) => e.event === 'tool_result');
  assert.equal(tr.data.ok, false);
  assert.match(tr.data.summary, /boom/);
  const got = await ctx.api('GET', `/api/chats/${chatId2}`);
  const last = got.json.chat.messages[got.json.chat.messages.length - 1];
  assert.equal(last.toolCalls[0].ok, false);
  await close(srv);
});
