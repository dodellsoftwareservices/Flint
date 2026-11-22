'use strict';

// Shared test helpers for the standalone connector tests. Standalone copy (the
// shared test/helpers.js is being edited by another engineer). Node built-ins only.

const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${server.address().port}`);
    });
  });
}

function close(server) {
  return new Promise((resolve) => {
    if (!server) return resolve();
    server.close(() => resolve());
    // If something is still open, force-close sockets.
    if (server && typeof server.closeAllConnections === 'function') {
      server.closeAllConnections();
    }
    setTimeout(resolve, 300);
  });
}

function jsonText(items) {
  return items.map((it) => {
    if (it.type === 'text') return it.text;
    if (it.type === 'image') return '[image]';
    return `[resource: ${it.uri || it.resource || ''}]`;
  }).join('');
}

// A single JSON-RPC message written as one SSE event (`data:` line).
function sseMsg(obj) {
  return `event: message\ndata: ${JSON.stringify(obj)}\n\n`;
}

// ---- Mock MCP HTTP server ------------------------------------------------
// Modes: 'json' (Content-Type: application/json) or 'sse'.
// Optional bearer token; optional session id (set once, sessionIdRequired).
// Tools: echo (annotations.readOnlyHint true), fail (result.isError true).
function createMcpServer({ mode = 'json', token = null, sessionId = null, sessionIdRequired = false, tools = null } = {}) {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      // auth check
      if (token) {
        const auth = req.headers['authorization'];
        if (auth !== `Bearer ${token}`) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'unauthorized' }));
          return;
        }
      }
      if (sessionIdRequired) {
        const sid = req.headers['mcp-session-id'];
        if (!sid || sid !== sessionId) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Session not found' } }));
          return;
        }
      }
      let msg;
      try { msg = JSON.parse(body); } catch {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html>not mcp</html>');
        return;
      }
      const method = msg.method;
      let result;
      if (method === 'initialize') {
        result = {
          protocolVersion: '2025-06-18',
          capabilities: {},
          serverInfo: { name: 'mock-mcp', version: '1.0.0' },
        };
      } else if (method === 'notifications/initialized') {
        result = {};
      } else if (method === 'tools/list') {
        result = { tools: tools || [
            { name: 'echo', description: 'Echo the input back', inputSchema: { type: 'object', properties: { text: { type: 'string' } } }, annotations: { readOnlyHint: true } },
            { name: 'fail', description: 'Always fails', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: false } },
          ] };
      } else if (method === 'tools/call') {
        const pname = msg.params && msg.params.name;
        if (pname === 'echo') {
          result = { content: [{ type: 'text', text: `echo:${(msg.params.arguments && msg.params.arguments.text) || ''}` }] };
        } else if (pname === 'fail') {
          res.writeHead(200, { 'Content-Type': mode === 'sse' ? 'text/event-stream' : 'application/json' });
          const out = { jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'boom' }], isError: true } };
          if (mode === 'sse') { res.end(sseMsg(out)); } else { res.end(JSON.stringify(out)); }
          return;
        } else {
          result = { content: [{ type: 'text', text: 'unknown' }] };
        }
      } else {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `unknown method ${method}` } }));
        return;
      }
      const out = { jsonrpc: '2.0', id: msg.id, result };
      const head = { 'Content-Type': mode === 'sse' ? 'text/event-stream' : 'application/json' };
      if (sessionId) head['Mcp-Session-Id'] = sessionId;
      res.writeHead(200, head);
      if (mode === 'sse') res.end(sseMsg(out));
      else res.end(JSON.stringify(out));
    });
  });
  return server;
}

// A server that never answers (for timeout tests).
function createNeverServer() {
  return http.createServer(() => { /* never respond */ });
}

// ---- Mock OpenAI-compatible server -----------------------------------------
function createOpenaiServer({ token = null } = {}) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    let raw = '';
    for await (const chunk of req) raw += chunk;
    let body = null; try { body = JSON.parse(raw); } catch { body = raw; }
    requests.push({ method: req.method, path: url.pathname, headers: req.headers, body, raw });
    if (url.pathname === '/models' || url.pathname === '/v1/models') {
      if (token && req.headers['authorization'] !== `Bearer ${token}`) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'mock-model-a' }, { id: 'mock-model-b' }] }));
      return;
    }
    if (url.pathname === '/chat/completions' || url.pathname === '/v1/chat/completions') {
      if (token) {
        const auth = req.headers['authorization'];
        if (auth !== `Bearer ${token}`) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'bad auth' }));
          return;
        }
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write('data: {"id":"m","choices":[{"index":0,"delta":{"content":"hello from mock openai"}}]}\n\n');
      res.end();
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });
  server.requests = requests;
  return server;
}

// A mock stdio MCP server script. Behavior via env/config passed as node args.
// Writes newline-delimited JSON-RPC on stdout.
function mcpStdioScript() {
  return String.raw`
'use strict';
const behavior = process.env.MCP_BEHAVIOR || 'ok';
if (behavior === 'garbage') {
  console.log('hello I am not json');
  process.exit(0);
}
if (behavior === 'exit-early') {
  console.error('some stderr problem');
  process.exit(3);
}
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    const out = { jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'stdio-mock', version: '2.0.0' } } };
    process.stdout.write(JSON.stringify(out) + '\n');
  } else if (msg.method === 'notifications/initialized') {
    // no reply
  } else if (msg.method === 'tools/list') {
    const out = { jsonrpc: '2.0', id: msg.id, result: { tools: [ { name: 'echo', description: 'echo', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } } ] } };
    process.stdout.write(JSON.stringify(out) + '\n');
  } else if (msg.method === 'tools/call') {
    const out = { jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'stdio-echo' }] } };
    process.stdout.write(JSON.stringify(out) + '\n');
  }
});
`;
}

// Write the mock stdio script to a temp file and return its path.
function writeMcpStdioScript(dir) {
  const p = path.join(dir, 'mock-mcp-server.js');
  fs.writeFileSync(p, mcpStdioScript());
  return p;
}

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'flint-conn-')); }

module.exports = {
  listen, close, jsonText, tmpdir,
  createMcpServer, createNeverServer, createOpenaiServer,
  mcpStdioScript, writeMcpStdioScript,
};