'use strict';
// Tests must behave the same whether or not the developer's shell exports a key.
delete process.env.OPENROUTER_API_KEY;

// Shared test helpers: mock OpenRouter server, app server lifecycle, HTTP
// request helper and SSE parsing. Node built-ins only; never the real network.

const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createServer } = require('../server');

const API_KEY = 'test-key-123';

// ---------------------------------------------------------------------------
// mock OpenRouter

const MODELS = [
  {
    id: 'openai/gpt-4o',
    name: 'GPT-4o',
    description: 'Flagship model',
    context_length: 128000,
    pricing: { prompt: '0.0000025', completion: '0.00001' }, // $2.50 / $10 per M
    architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
    supported_parameters: ['tools', 'reasoning'],
    top_provider: { max_completion_tokens: 4096 },
    created: 1715367049,
  },
  {
    id: 'meta-llama/llama-3.1-8b-instruct:free',
    name: 'Llama 3.1 8B (free)',
    description: 'Free model',
    context_length: 131072,
    pricing: { prompt: '0', completion: '0' },
    architecture: { input_modalities: ['text'], output_modalities: ['text'] },
  },
  {
    id: 'google/gemini-2.0-flash-pdf',
    name: 'Gemini 2.0 Flash (PDFs)',
    description: 'Reads PDF files',
    context_length: 1000000,
    pricing: { prompt: '0', completion: '0' },
    architecture: {
      input_modalities: ['text', 'file', 'image'],
      output_modalities: ['text'],
    },
    supported_parameters: ['tools'],
  },
  {
    id: 'x-ai/grok-3-image-only',
    name: 'Grok 3 (image only)',
    description: 'Dropped: cannot output text',
    context_length: 262144,
    pricing: { prompt: '0.000003', completion: '0.000015' },
    architecture: {
      input_modalities: ['text', 'image'],
      output_modalities: ['image'],
    },
  },
  {
    id: 'openrouter/tool-model',
    name: 'Tool Model (mock)',
    description: 'Round B tool-loop mock model',
    context_length: 128000,
    pricing: { prompt: '0', completion: '0' },
    architecture: { input_modalities: ['text'], output_modalities: ['text'] },
    supported_parameters: ['tools'],
  },
  {
    id: 'openrouter/loop-model',
    name: 'Loop Model (mock)',
    description: 'Round B 8-round-cap mock model',
    context_length: 128000,
    pricing: { prompt: '0', completion: '0' },
    architecture: { input_modalities: ['text'], output_modalities: ['text'] },
    supported_parameters: ['tools'],
  },
  {
    id: 'anthropic/claude-3.7-sonnet',
    name: 'Claude 3.7 Sonnet',
    description: 'Advanced model',
    context_length: 200000,
    pricing: { prompt: '0.000003', completion: '0.000015' },
    architecture: {
      input_modalities: ['text', 'image'],
      output_modalities: ['text'],
    },
    top_provider: {},
  },
];

function buildCompletionChunks() {
  return [
    'event: ping\n\n', // event with no data line — ignored
    ': keep-alive comment\n\n', // comment — ignored
    'data: {"id":"c1","choices":[{"index":0,"delta":{"content":"Hello"}}]}\n\n',
    'data: {"id":"c1","choices":[{"index":0,"delta":{"content":" world"}}]}\n\n',
    'data: {"id":"c1","choices":[{"index":0,"delta":{"content":"!"}}]}\n\n',
    'data: {"id":"c1","choices":[{"index":0,"delta":{"reasoning":"thinking hard"}}]}\n\n',
    'data: {"id":"c1","choices":[{"index":0,"delta":{}}],"usage":{"prompt_tokens":12,"completion_tokens":9,"total_tokens":21,"cost":0.00123}}\n\n',
    'data: [DONE]\n\n',
  ];
}

// A mock OpenRouter that serves /models and /chat/completions.
// Returns { server, baseUrl, requests, completions, close }.
function startMockOpenRouter() {
  const requests = [];
  const completions = [];
  // Number of /chat/completions responses closed by the peer before the mock
  // finished writing them (i.e. the server tore down the upstream connection).
  let streamAbortedCount = 0;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const record = {
      method: req.method,
      path: url.pathname,
      headers: req.headers,
      body: null,
      bodyRaw: '',
    };
    let raw = '';
    for await (const chunk of req) raw += chunk;
    record.bodyRaw = raw;
    try {
      record.body = JSON.parse(raw);
    } catch {
      record.body = raw;
    }
    requests.push(record);

    // Account endpoints (synthetic numbers) so the account card has data.
    if (req.method === 'GET' && url.pathname === '/key') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: { label: 'sk-or-v1-demo…e2e', is_free_tier: false, limit: 50, limit_remaining: 37.42, usage: 12.58, usage_daily: 0.41, usage_weekly: 2.96, usage_monthly: 9.13, rate_limit: { requests: 200, interval: '10s' } } }));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/credits') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: { total_credits: 60, total_usage: 12.58 } }));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/models') {
      const body = JSON.stringify({ data: MODELS });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(body);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/chat/completions') {
      const auth = req.headers.authorization || '';
      const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
      if (token === 'bad') {
        const body = JSON.stringify({ error: { message: 'bad key' } });
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(body);
        return;
      }
      if (token !== API_KEY) {
        const body = JSON.stringify({ error: { message: 'unauthorized' } });
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(body);
        return;
      }
      completions.push(record);
      const model = record.body && record.body.model;
      const chunks = buildCompletionChunks();
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
      });

      // Record a 'close' on the response before it finished writing, i.e. the
      // server aborted the upstream connection mid-stream.
      res.on('close', () => {
        if (!res.writableEnded) streamAbortedCount++;
      });

      // 'slow-model': send 'Hello' then stall until the server (or test)
      // aborts the connection, so tests can exercise mid-stream aborts.
      if (model === 'slow-model') {
        res.write('data: {"id":"c1","choices":[{"index":0,"delta":{"content":"Hello"}}]}\n\n');
        await new Promise((r) => {
          res.on('close', r);
          // If the server never aborts, this mock would hang forever — wait
          // at most 10s so a misbehaving server fails the test loudly.
          setTimeout(r, 10000).unref();
        });
        return;
      }

      // Round B (B5/B7) tool-loop mocks.
      // 'tool-model': first streams a FRAGMENTED read_skill_file tool call
      // (name/arguments split across deltas), ends finish_reason:"tool_calls";
      // when it sees a role:"tool" message it streams plain text.
      if (model === 'tool-model' || model === 'openrouter/tool-model') {
        const hasTool = (record.body.messages || []).some((m) => m.role === 'tool');
        if (!hasTool) {
          const chunks = [
            ['data: {"id":"c2","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"read_skill_file","arguments":"{\\"skill\\":\\""}}]}}]}\n\n'],
            ['data: {"id":"c2","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"test-skill\\",\\"pat"}}]}}]}\n\n'],
            ['data: {"id":"c2","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"h\\":\\"refs/data.md\\"}"}}]}}]}\n\n'],
            ['data: {"id":"c2","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n'],
            ['data: {"id":"c2","choices":[{"index":0,"delta":{}}],"usage":{"prompt_tokens":20,"completion_tokens":5,"total_tokens":25,"cost":0.0002}}\n\n'],
            ['data: [DONE]\n\n'],
          ];
          for (const [c] of chunks) {
            res.write(c);
            await new Promise((r) => setTimeout(r, 2));
          }
          res.end();
          return;
        }
        res.write('data: {"id":"c2","choices":[{"index":0,"delta":{"content":"Final answer after tool"}}]}\n\n');
        res.write('data: {"id":"c2","choices":[{"index":0,"delta":{}}],"usage":{"prompt_tokens":30,"completion_tokens":10,"total_tokens":40,"cost":0.0005}}\n\n');
        res.write('data: [DONE]\n\n');
        await new Promise((r) => setTimeout(r, 2));
        res.end();
        return;
      }

      // 'loop-model': always calls a tool (for the 8-round cap test).
      if (model === 'loop-model' || model === 'openrouter/loop-model') {
                const toolCallArgs = JSON.stringify({ skill: 'x', path: 'y' }).replace(/"/g, '\\"');
        res.write('data: {"id":"c3","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_l","function":{"name":"read_skill_file","arguments":"' + toolCallArgs + '"}}]}}]}\n\n');
        res.write('data: {"id":"c3","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n');
        res.write('data: {"id":"c3","choices":[{"index":0,"delta":{}}],"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12,"cost":0.0001}}\n\n');
        res.write('data: [DONE]\n\n');
        await new Promise((r) => setTimeout(r, 2));
        res.end();
        return;
      }

      // 'badargs-model': a tool call whose arguments are NOT valid JSON (B5
      // invalid-arguments handling: the loop continues with an error result).
      if (model === 'badargs-model') {
        res.write('data: {"id":"c4","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_b","function":{"name":"read_skill_file","arguments":"{not json"}}]}}]}\n\n');
        res.write('data: {"id":"c4","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n');
        res.write('data: [DONE]\n\n');
        await new Promise((r) => setTimeout(r, 2));
        res.end();
        return;
      }

      if (model === 'err-model') {
        res.write('data: {"id":"c1","choices":[{"index":0,"delta":{"content":"Par"}}]}\n\n');
        await new Promise((r) => setTimeout(r, 1));
        res.write('data: {"error":{"message":"boom"}}\n\n');
        await new Promise((r) => setTimeout(r, 1));
        res.end();
        return;
      }
      // 'mcp-echo-model' (Round C): calls the FIRST tool whose name ends with
      // '__echo' (a connector tool if one is attached, else the skill
      // read_skill_file fallback), then streams plain text on the next round.
      if (model === 'mcp-echo-model') {
        const hasTool = (record.body.messages || []).some((m) => m.role === 'tool');
        const toolDefs = (record.body.tools || []);
        const echoTool = toolDefs.find((t) => t.function && t.function.name.endsWith('__echo')) || toolDefs[0];
        const tname = echoTool ? echoTool.function.name : 'mcp__none__echo';
        const targs = JSON.stringify({ text: 'hi' });
        const tc = 'data: {"id":"c1","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_e","function":{"name":"' + tname + '","arguments":"' + targs.replace(/"/g, '\\"') + '"}}]}}]}\n\n';
        const done1 = 'data: {"id":"c1","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n';
        if (!hasTool) {
          res.write(tc);
          res.write(done1);
          res.end();
          return;
        }
        res.write('data: {"id":"c1","choices":[{"index":0,"delta":{"content":"Connector echo done"}}]}\n\n');
        res.end();
        return;
      }

      if (model === 'empty-model') {
        res.write('data: [DONE]\n\n');
        await new Promise((r) => setTimeout(r, 1));
        res.end();
        return;
      }

      for (const chunk of chunks) {
        res.write(chunk);
        await new Promise((r) => setTimeout(r, 1));
      }
      res.end();
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      // Index of the first /chat/completions request seen so far. Tests that
      // need "the Nth completion" can snapshot before and filter after.
      const completionStart = () => completions.length;
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${port}`,
        requests,
        completions,
        completionStart,
        // Erases recorded requests/completions (helper for ordering tests).
        reset() {
          requests.length = 0;
          completions.length = 0;
          streamAbortedCount = 0;
        },
        get streamAborted() {
          return streamAbortedCount;
        },
        close() {
          return new Promise((res) => server.close(() => res()));
        },
      });
    });
  });
}

// ---------------------------------------------------------------------------
// temp dirs + app server

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// Sets up a temp flintRoot with a swarm config and a stub bridge script that
// echoes the received arguments back as JSON (so /api/swarm/* is testable
// without the real Python env).
function makeFlintRoot(prefix = 'flint-chat-test-') {
  const flintRoot = makeTempDir(prefix);
  const swarmDir = path.join(flintRoot, 'swarm');
  const configsDir = path.join(swarmDir, 'configs');
  fs.mkdirSync(configsDir, { recursive: true });
  fs.mkdirSync(path.join(flintRoot, '.venv', 'bin'), { recursive: true });

  const repoPath = '/tmp/flint-chat-test-repo';
  fs.writeFileSync(
    path.join(configsDir, 'acme.json'),
    JSON.stringify({ repo: repoPath, test_cmd: 'npm test' }, null, 2)
  );

  // The app calls: python bridge.py <command> [args...]. This stub echoes back
  // a JSON object with the command, args, cwd and env so tests can assert on
  // what the server actually invoked.
  const stub = `#!/usr/bin/env node
const payload = {
  command: process.argv[3] || null,
  args: process.argv.slice(4),
  cwd: process.cwd(),
  env: { ...process.env },
};
delete payload.env.OPENROUTER_API_KEY;
delete payload.env.FLINT_CHAT_API_KEY;
process.stdout.write(JSON.stringify(payload) + '\\n');
`;
  fs.writeFileSync(path.join(flintRoot, '.venv', 'bin', 'python'), stub, { mode: 0o755 });
  fs.writeFileSync(path.join(swarmDir, 'bridge.py'), '#!/usr/bin/env node\nconsole.log("{}");\n');

  return { flintRoot, repoPath };
}

// Starts the app server with isolated dataDir/flintRoot and the mock OpenRouter.
async function startApp(opts = {}) {
  const mock = await startMockOpenRouter();
  const flint = makeFlintRoot();
  const dataDir = opts.dataDir || makeTempDir('flint-chat-data-');

  const app = createServer({
    dataDir,
    flintRoot: opts.flintRoot !== undefined ? opts.flintRoot : flint.flintRoot,
    openrouterBase: mock.baseUrl,
    publicDir: opts.publicDir,
    port: 0,
    ...(opts.approvalTimeoutMs !== undefined ? { approvalTimeoutMs: opts.approvalTimeoutMs } : {}),
  });

  const { port } = await app.listen();

  const api = async (method, urlPath, body, headers = {}) => {
    const h = { ...headers };
    if (body !== undefined) {
      h['Content-Type'] = 'application/json';
    }
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // non-JSON (SSE, static)
    }
    return { status: res.status, headers: res.headers, text, json };
  };

  return {
    api,
    mock,
    flint,
    dataDir,
    port,
    app,
    async close() {
      await app.close();
      await mock.close();
    },
  };
}

// ---------------------------------------------------------------------------
// SSE parsing

// Parses a text/event-stream body into [{ event, data }] where data is parsed
// JSON when possible.
function parseSSE(text) {
  const events = [];
  const blocks = text.split('\n\n');
  for (const block of blocks) {
    let event = null;
    let data = null;
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data = line.slice(5).trim();
      // ignore comments and other fields
    }
    if (data !== null || event !== null) {
      let parsed = data;
      try {
        parsed = JSON.parse(data);
      } catch {
        // keep raw
      }
      events.push({ event, data: parsed });
    }
  }
  return events;
}

// Reads the SSE events from a streaming response body.
async function readSSE(res) {
  const text = await res.text();
  return parseSSE(text);
}

module.exports = {
  API_KEY,
  MODELS,
  startMockOpenRouter,
  startApp,
  makeTempDir,
  makeFlintRoot,
  parseSSE,
  readSSE,
};
