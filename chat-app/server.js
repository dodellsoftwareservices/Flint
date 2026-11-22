'use strict';

// Flint Chat HTTP server: static files + JSON API dispatch.
// Node 24 built-ins only. Exports createServer(opts); runs when main module.
//
// This file is deliberately small: security checks, static files and dispatch.
// The JSON route handlers live in lib/routes/*.js, the attachment logic in
// lib/attachments.js and the upstream message builder in lib/messages.js.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const { Store } = require('./lib/store');
const { getModel } = require('./lib/openrouter');
const {
  readAttachment,
  serveMime,
  sanitiseFilename,
} = require('./lib/attachments');
const { routeApi } = require('./lib/routes');
const extras = require('./lib/routes/extras'); // search, export, duplicate, compare
const usageRoutes = require('./lib/routes/usage'); // E1/E3: /api/usage*, /api/account, /api/data/*
const {
  MAX_ATTACH_BODY,
  sendJson,
  sendError,
  checkSecurity,
} = require('./lib/routes/http');
const chatRoutes = require('./lib/routes/chat');
const { createMcpManager } = require('./lib/mcp');
const { createConnectorStore } = require('./lib/connectors');
const { createMonitor } = require('./lib/monitor'); // E1 metering glue

const CHAT_DIR_NAME = 'FlintChat';

// ---------------------------------------------------------------------------
// options / defaults

function defaultDataDir() {
  return path.join(os.homedir(), 'Library', 'Application Support', CHAT_DIR_NAME);
}

function envOr(name, fallback) {
  const v = process.env[name];
  return v === undefined || v === '' ? fallback : v;
}

function buildOptions(opts = {}) {
  const flintRoot = opts.flintRoot || envOr('FLINT_ROOT', path.resolve(__dirname, '..'));
  return {
    dataDir: opts.dataDir || envOr('FLINT_CHAT_DATA', defaultDataDir()),
    port: opts.port !== undefined ? opts.port : parseInt(envOr('FLINT_CHAT_PORT', '4517'), 10) || 4517,
    flintRoot,
    openrouterBase: opts.openrouterBase || envOr('OPENROUTER_BASE_URL', 'https://openrouter.ai/api/v1'),
    publicDir: opts.publicDir || path.join(__dirname, 'public'),
    approvalTimeoutMs: opts.approvalTimeoutMs !== undefined ? opts.approvalTimeoutMs : 5 * 60 * 1000,
  };
}

// ---------------------------------------------------------------------------
// static files

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function staticRoots(publicDir) {
  return {
    '/': { root: publicDir, index: 'index.html' },
    '/vendor/marked.js': { root: path.join(__dirname, 'node_modules', 'marked', 'lib'), file: 'marked.umd.js' },
    '/vendor/purify.js': { root: path.join(__dirname, 'node_modules', 'dompurify', 'dist'), file: 'purify.min.js' },
    '/vendor/highlight.js': { root: path.join(__dirname, 'node_modules', '@highlightjs', 'cdn-assets'), file: 'highlight.min.js' },
    '/vendor/highlight.css': { root: path.join(__dirname, 'node_modules', '@highlightjs', 'cdn-assets', 'styles'), file: 'github-dark.min.css' },
  };
}

function serveStatic(req, res, publicDir) {
  let urlPath;
  try {
    urlPath = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
  } catch {
    sendError(res, 400, 'bad request');
    return;
  }

  let filePath = null;
  const roots = staticRoots(publicDir);
  if (urlPath === '/' || urlPath === '') {
    filePath = path.join(roots['/'].root, roots['/'].index);
  } else if (roots[urlPath]) {
    const r = roots[urlPath];
    filePath = path.join(r.root, r.file || '');
  } else if (urlPath.startsWith('/vendor/')) {
    sendError(res, 404, 'not found');
    return;
  } else {
    filePath = path.join(publicDir, urlPath.slice(1));
  }

  // Traversal guard: the resolved path must stay inside its root.
  const rootFor = (p) => {
    for (const k of Object.keys(roots)) {
      if (k === '/') continue;
      const r = roots[k];
      const base = path.resolve(r.root);
      if (p === base || p.startsWith(base + path.sep)) return base;
    }
    return path.resolve(publicDir);
  };
  const resolved = path.resolve(filePath);
  const root = rootFor(resolved);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    sendError(res, 403, 'forbidden');
    return;
  }

  fs.stat(resolved, (err, st) => {
    if (err || !st.isFile()) {
      sendError(res, 404, 'not found');
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': st.size,
    });
    fs.createReadStream(resolved).pipe(res);
  });
}

// ---------------------------------------------------------------------------
// attachment download (A2): GET /api/chats/:id/attachments/:attachmentId
// Raw bytes with the stored mime as Content-Type, inline Content-Disposition
// (sanitised filename), X-Content-Type-Options: nosniff. Any mime outside the
// allow-list (in lib/attachments.js) is served as application/octet-stream —
// never text/html or image/svg+xml.

function handleAttachmentDownload(res, store, chatId) {
  const pattern = /^\/api\/chats\/([0-9a-f-]{36})\/attachments\/([0-9a-f-]{36})$/;
  return (req, urlPath) => {
    const m = pattern.exec(urlPath);
    if (!m) return undefined; // let routeApi 404 it
    if (req.method !== 'GET') {
      sendError(res, 405, 'method not allowed');
      return true;
    }
    if (m[1] !== chatId) {
      // routeApi would 404 on a different chat id pattern, but the regex
      // catches all; delegate non-matching ids to the normal router.
      return undefined;
    }
    const chat = store.getChat(m[1]);
    if (!chat) {
      sendError(res, 404, 'chat not found');
      return true;
    }
    const attachmentId = m[2];
    // The attachment must be referenced by one of the chat's messages.
    const referenced = chat.messages.some((msg) =>
      Array.isArray(msg.attachments) && msg.attachments.some((a) => a && a.dataFile === attachmentId)
    );
    if (!referenced) {
      sendError(res, 404, 'attachment not found');
      return true;
    }
    const found = readAttachment(store.dataDir, m[1], attachmentId);
    if (!found) {
      sendError(res, 404, 'attachment not found');
      return true;
    }
    // Look up the stored mime from the message metadata.
    let mime = 'application/octet-stream';
    let name = 'attachment';
    for (const msg of chat.messages) {
      for (const a of msg.attachments || []) {
        if (a && a.dataFile === attachmentId) {
          if (a.mime) mime = a.mime;
          if (a.name) name = a.name;
        }
      }
    }
    const safe = serveMime(mime);
    res.writeHead(200, {
      'Content-Type': safe,
      'Content-Disposition': `inline; filename="${sanitiseFilename(name)}"`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Length': found.bytes.length,
    });
    res.end(found.bytes);
    return true;
  };
}

// ---------------------------------------------------------------------------
// routing

function resolveApiKeyFromStore(store, opts) {
  const settings = store.getSettings();
  if (settings.apiKey) return settings.apiKey;
  if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY;
  const flintRoot = settings.flintRoot || opts.flintRoot;
  try {
    const raw = fs.readFileSync(path.join(flintRoot, '.env'), 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const m = /^\s*OPENROUTER_API_KEY\s*=\s*(.*?)\s*$/.exec(line);
      if (m && m[1] && !m[1].startsWith('#')) {
        let v = m[1].trim();
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
          v = v.slice(1, -1);
        }
        return v;
      }
    }
  } catch {
    // no .env
  }
  return null;
}

function createServer(opts = {}) {
  const o = buildOptions(opts);
  const store = new Store(o.dataDir);

  // One shared MCP manager + connector store per server instance (C2/C5).
  const mcp = createMcpManager();
  const connectors = createConnectorStore(o.dataDir, { mcp });

  // E1: one usage ledger per server; backfill runs once, off the listen path.
  const usage = createMonitor(o.dataDir, { store });

  const server = http.createServer(async (req, res) => {
    // Security checks (Host / Origin / Sec-Fetch-Site).
    const rejected = checkSecurity(req);
    if (rejected) {
      sendError(res, rejected.status, rejected.json.error);
      return;
    }

    const url = new URL(req.url, 'http://127.0.0.1');
    const pathname = url.pathname;
    const method = req.method;

    // ---- streaming endpoints (must stay async, don't await body twice)
    const streamCtx = { mcp, connectors, ledger: usage, modelEntries: null };
    if (method === 'POST' && /^\/api\/chats\/[0-9a-f-]{36}\/messages$/.test(pathname)) {
      await chatRoutes.handleStream(req, res, store, o, pathname.split('/')[3], {}, streamCtx);
      return;
    }
    const editMatch = /^\/api\/chats\/([0-9a-f-]{36})\/messages\/([0-9a-f-]{36})\/edit$/.exec(pathname);
    if (method === 'POST' && editMatch) {
      await chatRoutes.handleStream(req, res, store, o, editMatch[1], { editMessageId: editMatch[2] }, streamCtx);
      return;
    }
    if (method === 'POST' && pathname === '/api/transcribe') {
      await extras.handleTranscribe(req, res, store, o, { apiKey: resolveApiKeyFromStore(store, o), ledger: usage.ledger, getModel });
      return;
    }
    if (method === 'POST' && pathname === '/api/compare') {
      await extras.handleCompare(req, res, store, o, { apiKey: resolveApiKeyFromStore(store, o), ledger: usage.ledger });
      return;
    }
    if (method === 'POST' && /^\/api\/chats\/[0-9a-f-]{36}\/regenerate$/.test(pathname)) {
      await chatRoutes.handleStream(req, res, store, o, pathname.split('/')[3], { regenerate: true }, streamCtx);
      return;
    }
    // POST /api/chats/:id/tool-approvals/:callId
    if (method === 'POST' && /^\/api\/chats\/[0-9a-f-]{36}\/tool-approvals\/[0-9a-f-]{36}$/.test(pathname)) {
      await chatRoutes.handleApproval(req, res, store, o, pathname.split('/')[3], pathname.split('/')[5]);
      return;
    }

    // ---- attachment downloads (A2)
    const attachPattern = /^\/api\/chats\/([0-9a-f-]{36})\/attachments\/([0-9a-f-]{36})$/;
    const attachMatch = attachPattern.exec(pathname);
    if (attachMatch) {
      const chatId = attachMatch[1];
      const handled = handleAttachmentDownload(res, store, chatId)(req, pathname);
      if (handled) return;
    }

    if (!pathname.startsWith('/api/')) {
      if (method === 'GET') {
        serveStatic(req, res, o.publicDir);
      } else {
        sendError(res, 405, 'method not allowed');
      }
      return;
    }

    // ---- JSON API
    try {
      // Search, export, duplicate, compare/keep.
      const extra = await extras.handleJson({ method, pathname, query: url.searchParams, req, store });
      if (extra) {
        if (extra.headers) {
          res.writeHead(extra.status || 200, extra.headers);
          res.end(extra.body);
        } else {
          sendJson(res, extra.status || 200, extra.json);
        }
        return;
      }

      // E1/E3: usage + account + data endpoints (downloads return
      // { status, headers, body }).
if (/^\/api\/(usage|account|data)(\/|$)/.test(pathname)) {
      const usageOut = await usageRoutes.handle({
          method,
          pathname,
          query: url.searchParams,
          body: method === 'POST' || method === 'PUT' || method === 'DELETE'
            ? await readJsonBody(req)
            : null,
          store,
          opts: o,
          ledger: usage.ledger,
          apiKey: resolveApiKeyFromStore(store, o),
          connectors,
        });
        if (usageOut) {
          if (usageOut.body !== undefined && usageOut.headers) {
            res.writeHead(usageOut.status || 200, usageOut.headers);
            res.end(usageOut.body);
          } else if (usageOut.status !== undefined) {
            sendJson(res, usageOut.status, usageOut.json);
          } else {
            sendJson(res, 200, usageOut.json);
          }
          return;
        }
      }

      const route = await routeApi({ method, pathname, query: url.searchParams, req, res, store, o, connectors, mcp });
      if (route) {
        if (route.status !== undefined) {
          sendJson(res, route.status, route.json);
        } else {
          sendJson(res, 200, route.json);
        }
        return;
      }

    } catch (err) {
      if (res.headersSent) {
        res.end();
        return;
      }
      sendError(res, err.status || 500, err.message || 'internal error');
    }
  });

  const srv = {
    server,
    // Exposed for tests: number of live stdio MCP children.
    get pendingChildCount() {
      return mcp.pendingChildCount || 0;
    },
    listen() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(o.port, '127.0.0.1', () => {
          server.removeListener('error', reject);
          resolve({ port: server.address().port });
        });
      });
    },
    close() {
      return new Promise((resolve, reject) => {
        // C5: closing the server must also kill every stdio MCP child.
        mcp.disposeAll();
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };

  // C5: kill stdio children if the process exits without close().
  const onExit = () => mcp.disposeAll();
  process.on('exit', onExit);

  return srv;
}

if (require.main === module) {
  const app = createServer();
  app.listen().then(({ port }) => {
    console.log(`Flint Chat server listening on http://127.0.0.1:${port}`);
  }).catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}

module.exports = { createServer };