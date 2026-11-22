'use strict';

// Connectors: storage + validation + masking + checks (Round C).
//
// This module owns:
//   - persistence in <dataDir>/connectors.json (0600, atomic writes)
//   - field validation (C1) and secret masking (headers + stdio env)
//   - the three standalone check kinds: http, openai, mcp (C4)
//   - import-mcp-json parsing (C5)
//   - the helpers the chat/tool loop will consume (C2/C6):
//     effectiveConnectors, toolNameFor, buildConnectorTools, needsApproval
//
// The MCP transport itself (streamable HTTP + stdio clients) lives in lib/mcp.js;
// the store takes an optional `mcp` manager so check("mcp") can run against it.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createMcpManager } = require('./mcp');

const FILE_MODE = 0o600;
const MAX_TOOLS = 64;
const TOOL_DESC_CUT = 1000;
const SLUG_MAX = 24;
const TOOL_NAME_MAX = 64;
const HTTP_BODY_PROBE = 64 * 1024; // expectText is matched against first 64 KB
const DEFAULT_TIMEOUT = 10000; // every check: 10 s

const KINDS = ['http', 'openai', 'mcp'];
const POLICIES = ['ask', 'allow-read', 'allow-all'];
const HEADER_RE = /^[A-Za-z0-9-]{1,64}$/;
const FORBIDDEN_HEADERS = new Set(['host', 'content-length', 'connection', 'transfer-encoding']);
const MAX_HEADERS = 20;

function ensureDir(dir) { fs.mkdirSync(dir, { recursive: true }); }

function newId() { return crypto.randomUUID(); }
function iso() { return new Date().toISOString(); }

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJsonAtomic(file, value, mode) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  try { fs.chmodSync(tmp, mode); } catch { /* best effort */ }
  fs.renameSync(tmp, file);
}

// ---------------------------------------------------------------------------
// Masking
// ---------------------------------------------------------------------------

function maskValue(value) {
  // Spec: values shorter than 12 chars are never shown -> '••••' (they're secrets).
  if (typeof value !== 'string' || value.length < 12) return '••••';
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}

function maskMap(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) {
    out[k] = { set: true, preview: maskValue(v) };
  }
  return out;
}

function maskConnector(c) {
  const out = { ...c };
  out.headers = maskMap(c.headers);
  if (c.stdio) out.stdio = { ...c.stdio, env: maskMap(c.stdio.env) };
  return out;
}

// Never return a raw secret to the browser.
function safeList(connectors) { return (connectors || []).map(maskConnector); }

// ---------------------------------------------------------------------------
// Field validation
// ---------------------------------------------------------------------------

class ValidationError extends Error {
  constructor(message) { super(message); this.status = 400; }
}

function assertHttpUrl(url) {
  if (typeof url !== 'string' || !url.trim()) throw new ValidationError('url is required');
  let parsed;
  try { parsed = new URL(url); } catch { throw new ValidationError('url must be a valid URL'); }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ValidationError('url must use http: or https:');
  }
  return parsed.href;
}

function normalizeHeaders(raw, { allowNull }) {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new ValidationError('headers must be an object');
  const keys = Object.keys(raw);
  if (keys.length > MAX_HEADERS) throw new ValidationError(`at most ${MAX_HEADERS} headers`);
  const out = {};
  for (const key of keys) {
    if (!HEADER_RE.test(key)) throw new ValidationError(`invalid header name: ${key}`);
    if (FORBIDDEN_HEADERS.has(key.toLowerCase())) throw new ValidationError(`header not allowed: ${key}`);
    const v = raw[key];
    if (v === undefined) continue;
    if (v === null) {
      if (!allowNull) throw new ValidationError(`header ${key} requires a value`);
      continue; // null on PUT: keep the stored value
    }
    if (typeof v === 'object' && !Array.isArray(v)) continue; // masked preview sent back: keep stored
    if (typeof v === 'string') out[key] = v;
    else throw new ValidationError(`header ${key} must be a string`);
  }
  return out;
}

// stdio env vars are secrets (masked like headers) but their NAMES are env-var
// names, not HTTP header names, so they use a different (more permissive) rule.
const ENV_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
function normalizeEnv(raw) {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new ValidationError('env must be an object');
  const keys = Object.keys(raw);
  if (keys.length > MAX_HEADERS) throw new ValidationError(`at most ${MAX_HEADERS} env vars`);
  const out = {};
  for (const key of keys) {
    if (!ENV_RE.test(key)) throw new ValidationError(`invalid env var name: ${key}`);
    const v = raw[key];
    if (v === undefined) continue;
    if (typeof v === 'object' && !Array.isArray(v)) continue; // masked preview sent back: keep stored
    if (v === null) continue; // keep stored value
    if (typeof v === 'string') out[key] = v;
    else throw new ValidationError(`env var ${key} must be a string or null`);
  }
  return out;
}

function normalizeStdio(stdio) {
  if (stdio === undefined || stdio === null) return null;
  if (typeof stdio !== 'object' || Array.isArray(stdio)) throw new ValidationError('stdio must be an object');
  if (typeof stdio.command !== 'string' || !stdio.command.trim()) throw new ValidationError('stdio.command is required');
  const args = Array.isArray(stdio.args) ? stdio.args.map(String) : [];
  let cwd = null;
  if (stdio.cwd !== undefined && stdio.cwd !== null && stdio.cwd !== '') {
    cwd = path.resolve(String(stdio.cwd));
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
      throw new ValidationError('stdio.cwd is not an existing directory');
    }
  }
  const env = normalizeEnv(stdio.env);
  return { command: stdio.command, args, cwd, env };
}

function normalizeHttp(http) {
  if (http === undefined || http === null) return { method: 'GET', expectStatus: null, expectText: null };
  if (typeof http !== 'object' || Array.isArray(http)) throw new ValidationError('http must be an object');
  const method = (http.method || 'GET').toUpperCase();
  if (!['GET', 'HEAD', 'POST'].includes(method)) throw new ValidationError(`http method not allowed: ${method}`);
  let expectStatus = null;
  if (http.expectStatus !== undefined && http.expectStatus !== null) {
    expectStatus = Number(http.expectStatus);
    if (!Number.isInteger(expectStatus)) throw new ValidationError('http.expectStatus must be an integer');
  }
  let expectText = null;
  if (http.expectText !== undefined && http.expectText !== null) expectText = String(http.expectText);
  return { method, expectStatus, expectText };
}

// Normalise+validate the shared, kind-independent fields. For UPDATE, allow
// partial fields (undefined => keep). Always throws ValidationError on bad input.
function normalizeCommon(body, { kindKnown }) {
  let kind = (body && body.kind) || (kindKnown || null);
  let transport = (body && body.transport) || 'http';
  let url = (body && body.url) || null;
  let enabled = true;
  let toolPolicy = 'ask';
  const headersIn = body ? body.headers : undefined;

  if (url === null) url = body ? null : null;
  if (url !== null && url !== undefined) url = assertHttpUrl(url);

  if (kind !== null) {
    kind = String(kind).toLowerCase();
    if (!KINDS.includes(kind)) throw new ValidationError('kind must be http, openai or mcp');
  }
  if (kind === 'mcp') {
    transport = String(transport).toLowerCase();
    if (transport !== 'http' && transport !== 'stdio') throw new ValidationError('mcp transport must be http or stdio');
  }

  if (body !== undefined && body !== null) {
    if (body.enabled !== undefined && body.enabled !== null) enabled = !!body.enabled;
    if (body.toolPolicy !== undefined && body.toolPolicy !== null) {
      toolPolicy = String(body.toolPolicy);
      if (!POLICIES.includes(toolPolicy)) throw new ValidationError('toolPolicy must be ask, allow-read or allow-all');
    }
  }

  return { kind, transport, url, enabled, toolPolicy, headersIn };
}

// https://fetch disallows certain header names; we forward user headers as-is,
// dropping nothing. Build a plain object.
function headersToFetch(headers) { return { ...(headers || {}) }; }

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

function fetchReason(err) {
  if (err && err.name === 'AbortError') return 'timed out';
  const cause = err && err.cause;
  const code = cause && cause.code;
  if (code === 'ECONNREFUSED') {
    const host = cause.address || '';
    const port = cause.port;
    if (host || port) return `connection refused (${host}${port ? ':' + port : ''})`;
    return 'connection refused';
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'DNS failure';
  if (code === 'ECONNRESET' || code === 'EPIPE') return 'connection reset';
  // Node 24's fetch reports some refused/short-lived ports as "bad port" —
  // treat that (and any bare net connect failure) as a refused connection.
  if (/bad port|ECONNREFUSED/i.test(String(code || '') + ' ' + String((cause && cause.message) || ''))) {
    return 'connection refused';
  }
  if ((code && String(code).startsWith('ERR_SSL')) || (cause && cause.library)) return 'TLS error';
  if (err && /fetch failed/i.test(String(err.message))) return 'network error';
  return (err && err.message) || 'network error';
}

function httpFailureText(status, expectStatus, expectText, bodyText) {
  if (expectStatus !== null && status !== expectStatus) return `expected status ${expectStatus} but got ${status}`;
  if (expectText !== null && !bodyText.includes(expectText)) return 'expected text not found in response';
  return `HTTP ${status}`;
}

async function checkHttp(cfg, timeoutMs) {
  const method = ((cfg.http && cfg.http.method) || 'GET').toUpperCase();
  const expectStatus = cfg.http && cfg.http.expectStatus != null ? cfg.http.expectStatus : null;
  const expectText = cfg.http && cfg.http.expectText != null ? cfg.http.expectText : null;
  const headers = headersToFetch(cfg.headers);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const start = Date.now();
  let url = cfg.url;
  let redirectedTo = null;
  let redirects = 0;
  let finalStatus = null;
  let contentType = '';
  let bytesRead = 0;
  let bodyText = '';
  try {
    for (;;) {
      const opts = { method, headers, redirect: 'manual', signal: ctrl.signal };
      if (method !== 'GET' && method !== 'HEAD') opts.body = expectText || '';
      const res = await fetch(url, opts);
      const loc = res.headers.get('location');
      if (loc && [301, 302, 303, 307, 308].includes(res.status)) {
        if (redirects >= 3) {
          finalStatus = res.status; contentType = res.headers.get('content-type') || '';
          break;
        }
        const next = new URL(loc, url);
        if (next.protocol !== 'http:' && next.protocol !== 'https:') {
          finalStatus = res.status; contentType = res.headers.get('content-type') || '';
          break;
        }
        redirectedTo = next.toString();
        url = next.toString();
        redirects++;
        continue;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      finalStatus = res.status;
      contentType = res.headers.get('content-type') || '';
      bytesRead = buf.byteLength;
      bodyText = buf.subarray(0, HTTP_BODY_PROBE).toString('utf8');
      break;
    }
  } catch (err) {
    clearTimeout(timer);
    const ms = Date.now() - start;
    const reason = fetchReason(err);
    return {
      ok: false, at: iso(), ms, status: null,
      summary: `Failed · ${reason}`, detail: {}, error: reason,
    };
  }
  clearTimeout(timer);
  const ms = Date.now() - start;
  let ok = expectStatus !== null ? finalStatus === expectStatus : finalStatus >= 200 && finalStatus < 300;
  if (expectText !== null && !bodyText.includes(expectText)) ok = false;
  const detail = { status: finalStatus, contentType, bytesRead, redirectedTo };
  if (ok) return { ok: true, at: iso(), ms, status: finalStatus, summary: `OK · ${finalStatus} · ${ms} ms`, detail, error: null };
  const reason = httpFailureText(finalStatus, expectStatus, expectText, bodyText);
  return { ok: false, at: iso(), ms, status: finalStatus, summary: `Failed · ${reason}`, detail, error: reason };
}

async function checkOpenai(cfg, timeoutMs) {
  const base = String(cfg.url).replace(/\/+$/, '');
  const headers = headersToFetch(cfg.headers);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const start = Date.now();
  try {
    let first = await fetch(`${base}/models`, { headers, signal: ctrl.signal });
    let resolvedBase = base;
    let res = first;
    if (first.status === 404 && !base.endsWith('/v1')) {
      res = await fetch(`${base}/v1/models`, { headers, signal: ctrl.signal });
      resolvedBase = `${base}/v1`;
    }
    const ms = Date.now() - start;
    const status = res.status;
    if (status === 401 || status === 403) {
      return {
        ok: false, at: iso(), ms, status,
        summary: `Failed · Authentication failed (HTTP ${status})`,
        detail: { resolvedBase }, error: `Authentication failed (HTTP ${status})`,
      };
    }
    let parsed = null;
    try { parsed = JSON.parse(await res.text()); } catch { /* not json */ }
    const isList = Array.isArray(parsed) || (parsed && Array.isArray(parsed.data));
    const raw = Array.isArray(parsed) ? parsed : (parsed ? parsed.data : []);
    const ids = raw.map((m) => (m && (m.id || m.model || m.name))).filter(Boolean);
    const ok = status >= 200 && status < 300 && isList;
    if (ok) {
      return {
        ok: true, at: iso(), ms, status,
        summary: `OK · ${ms} ms · ${ids.length} models`,
        detail: { modelCount: ids.length, models: ids.slice(0, 50), resolvedBase }, error: null,
      };
    }
    const errMsg = parsed && parsed.error && parsed.error.message ? `HTTP ${status}: ${parsed.error.message}` : `HTTP ${status}`;
    return {
      ok: false, at: iso(), ms, status,
      summary: `Failed · ${httpErrShort(status)}`, detail: { resolvedBase }, error: errMsg,
    };
  } catch (err) {
    clearTimeout(timer);
    const ms = Date.now() - start;
    const reason = fetchReason(err);
    return { ok: false, at: iso(), ms, status: null, summary: `Failed · ${reason}`, detail: {}, error: reason };
  } finally {
    clearTimeout(timer);
  }
}

function httpErrShort(status) { return `HTTP ${status}`; }

// Run a check of any kind. MCP delegates to the supplied manager.
async function runCheck(cfg, { mcp, timeoutMs = DEFAULT_TIMEOUT } = {}) {
  if (cfg.kind === 'http') return checkHttp(cfg, timeoutMs);
  if (cfg.kind === 'openai') return checkOpenai(cfg, timeoutMs);
  if (cfg.kind === 'mcp' && mcp) return mcp.check(cfg, { timeoutMs });
  return { ok: false, at: iso(), ms: 0, status: null, summary: 'Failed · unknown kind', detail: {}, error: 'unknown kind' };
}

// ---------------------------------------------------------------------------
// import-mcp-json (C5): parse a Claude-desktop / .mcp.json file.
// ---------------------------------------------------------------------------

function importMcpJson(filePath) {
  let text;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch {
    const e = new Error(`cannot read mcp json: ${filePath}`);
    e.status = 400;
    throw e;
  }
  let parsed;
  try { parsed = JSON.parse(text); } catch {
    const e = new Error('invalid JSON in mcp json file');
    e.status = 400;
    throw e;
  }
  const servers = parsed && parsed.mcpServers;
  if (typeof servers !== 'object' || !servers) {
    const e = new Error('no mcpServers map found');
    e.status = 400;
    throw e;
  }
  const dir = path.dirname(path.resolve(filePath));
  const found = [];
  for (const [name, entry] of Object.entries(servers)) {
    if (!entry || typeof entry !== 'object') continue;
    if (typeof entry.url === 'string') {
      found.push({ name, transport: 'http', url: entry.url });
    } else if (typeof entry.command === 'string') {
      found.push({
        name,
        transport: 'stdio',
        command: entry.command,
        args: Array.isArray(entry.args) ? entry.args.map(String) : [],
        cwd: typeof entry.cwd === 'string' ? path.resolve(entry.cwd) : dir,
      });
    }
  }
  return { found };
}

// ---------------------------------------------------------------------------
// Helpers for the chat / tool loop
// ---------------------------------------------------------------------------

// Approximate Cyrillic so "Мой" becomes "moi" (C6 wants mcp__my_local_server__echo).
const CYRILLIC = { а:'a',б:'b',в:'v',г:'g',д:'d',е:'e',ё:'e',ж:'zh',з:'z',и:'i',й:'y',к:'k',л:'l',м:'m',н:'n',о:'o',п:'p',р:'r',с:'s',т:'t',у:'u',ф:'f',х:'h',ц:'ts',ч:'ch',ш:'sh',щ:'sch',ъ:'',ы:'y',ь:'',э:'e',ю:'yu',я:'ya' };

function slugConnectorName(name) {
  const s = String(name || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'conn';
  return s.slice(0, SLUG_MAX);
}

// mcp__<slug>__<toolName>, cut to 64 chars.
function toolNameFor(connector, toolName) {
  const base = `mcp__${slugConnectorName(connector && connector.name)}__${toolName}`;
  return base.slice(0, TOOL_NAME_MAX);
}

// Union of project + chat connector ids; enabled & non-deleted only.
function effectiveConnectors(project, chat, all) {
  const ids = new Set();
  for (const arr of [project && project.connectors, chat && chat.connectors]) {
    if (Array.isArray(arr)) for (const id of arr) ids.add(id);
  }
  return (all || []).filter((c) => ids.has(c.id) && c.enabled !== false);
}

// Build OpenAI-style tool definitions from the effective connectors' MCP tools.
async function buildConnectorTools(connectors, mcpManager) {
  const tools = [];
  const errors = [];
  const byName = {};
  const toolMetaMap = {};
  let dropped = 0;
  const usedNames = new Set();
  for (const c of connectors || []) {
    if (!c || c.kind !== 'mcp') continue;
    let listed;
    try {
      listed = await mcpManager.listTools(c);
    } catch (err) {
      errors.push({ id: c.id, name: c.name, error: (err && err.message) || String(err) });
      continue;
    }
    const serverTools = (listed && listed.tools) || [];
    for (const t of serverTools) {
      if (tools.length >= MAX_TOOLS) { dropped++; continue; }
      let baseName = toolNameFor(c, t.name);
      let name = baseName;
      let i = 2;
      while (usedNames.has(name)) {
        name = `${baseName.slice(0, TOOL_NAME_MAX - 4)}__${i}`;
        i++;
      }
      usedNames.add(name);
      const description = String(t.description || '').slice(0, TOOL_DESC_CUT);
      const parameters = t.inputSchema && typeof t.inputSchema === 'object'
        ? t.inputSchema
        : { type: 'object', properties: {} };
      tools.push({ type: 'function', function: { name, description, parameters } });
      byName[name] = { connector: c, toolName: t.name };
      // C6: keep the MCP annotations (readOnlyHint) for the approval gate.
      const ann = (t.annotations && typeof t.annotations === 'object') ? t.annotations : {};
      toolMetaMap[name] = { readOnlyHint: ann.readOnlyHint === true };
    }
  }
  return { tools, errors, dropped, byName, toolMetaMap };
}

// C6: decide whether a tool call from this connector needs user approval.
function needsApproval(connector, toolMeta, chat) {
  const allowed = Array.isArray(chat && chat.allowedTools) ? chat.allowedTools : [];
  const fullName = toolMeta && toolMeta.name;
  if (fullName && allowed.includes(fullName)) return false;
  const policy = (connector && connector.toolPolicy) || 'ask';
  if (policy === 'allow-all') return false;
  if (policy === 'allow-read' && toolMeta && toolMeta.readOnlyHint === true) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

class ConnectorStore {
  constructor(dataDir, opts = {}) {
    this.dataDir = dataDir;
    this.opts = opts;
    this.mcp = opts.mcp || null;
    this.file = path.join(dataDir, 'connectors.json');
    ensureDir(dataDir);
    this.connectors = readJson(this.file, []);
    if (!Array.isArray(this.connectors)) this.connectors = [];
  }

  save() {
    writeJsonAtomic(this.file, this.connectors, FILE_MODE);
  }

  all() { return this.connectors; }

  get(id) {
    return this.connectors.find((c) => c.id === id) || null;
  }

  list() { return safeList(this.connectors); }

  createConnector(body) {
    const name = requireName(body);
    this.assertNameUnique(name, null);
    const common = normalizeCommon(body, { kindKnown: null });
    if (!common.kind) throw new ValidationError('kind is required');
    const headers = normalizeHeaders(common.headersIn, { allowNull: false });
    const rec = {
      id: newId(),
      name,
      kind: common.kind,
      url: common.url,
      enabled: common.enabled,
      headers,
      toolPolicy: common.toolPolicy,
      createdAt: iso(),
      updatedAt: iso(),
      lastCheck: null,
    };
    if (common.kind === 'http') rec.http = normalizeHttp(body && body.http);
    if (common.kind === 'mcp') {
      rec.transport = common.transport;
      if (common.transport === 'stdio') {
        rec.stdio = normalizeStdio(body && body.stdio);
        if (!rec.stdio) throw new ValidationError('stdio config is required for stdio mcp connectors');
      }
    }
    this.connectors.push(rec);
    this.save();
    return rec;
  }

  updateConnector(id, body) {
    const idx = this.connectors.findIndex((c) => c.id === id);
    if (idx === -1) { const e = new Error('connector not found'); e.status = 404; throw e; }
    const cur = this.connectors[idx];
    const name = body && body.name !== undefined && body.name !== null
      ? (requireName(body) || cur.name) : cur.name;
    this.assertNameUnique(name, id);
    const common = normalizeCommon(body, { kindKnown: cur.kind });
    const next = { ...cur };
    if (body && body.name !== undefined && body.name !== null) next.name = name;
    if (common.kind) next.kind = common.kind;
    if (common.url) next.url = common.url;
    if (body && body.enabled !== undefined) next.enabled = common.enabled;
    if (body && body.toolPolicy !== undefined) next.toolPolicy = common.toolPolicy;
    // headers: null keeps stored value, a string replaces, missing deletes.
    if (body && body.headers !== undefined) {
      next.headers = applyHeadersUpdate(cur.headers || {}, body.headers);
    }
    if (next.kind === 'http') {
      if (body && body.http !== undefined) next.http = normalizeHttp(body.http);
    }
    if (next.kind === 'mcp') {
      if (body && body.transport !== undefined) next.transport = common.transport;
      if (body && body.stdio !== undefined) next.stdio = normalizeStdio(body.stdio);
    }
    next.updatedAt = iso();
    this.connectors[idx] = next;
    this.save();
    return next;
  }

  deleteConnector(id) {
    const idx = this.connectors.findIndex((c) => c.id === id);
    if (idx === -1) { const e = new Error('connector not found'); e.status = 404; throw e; }
    this.connectors.splice(idx, 1);
    this.save();
    return { ok: true };
  }

  async testConnector(id, timeoutMs) {
    const c = this.get(id);
    if (!c) { const e = new Error('connector not found'); e.status = 404; throw e; }
    const check = await runCheck(c, { mcp: this.mcp, timeoutMs });
    c.lastCheck = { ...check };
    c.updatedAt = iso();
    this.save();
    return { check, connector: maskConnector(c) };
  }

  async testOne(shape, timeoutMs) {
    if (!shape || typeof shape !== 'object') throw new ValidationError('body required');
    const kind = String(shape.kind || '').toLowerCase();
    if (!KINDS.includes(kind)) throw new ValidationError('kind must be http, openai or mcp');
    // A local (stdio) MCP server is a command, not a URL.
    const isStdio = kind === 'mcp' && String(shape.transport || '').toLowerCase() === 'stdio';
    const url = isStdio ? '' : assertHttpUrl(shape.url);
    const headers = normalizeHeaders(shape.headers, { allowNull: false });
    const cfg = { kind, url, headers };
    if (kind === 'http') cfg.http = normalizeHttp(shape.http);
    if (kind === 'mcp') {
      cfg.transport = 'http';
      if (shape.transport) {
        const t = String(shape.transport).toLowerCase();
        if (t === 'stdio') {
          cfg.transport = 'stdio';
          cfg.stdio = normalizeStdio(shape.stdio || {});
          if (!cfg.stdio) throw new ValidationError('stdio config required');
        } else if (t !== 'http') throw new ValidationError('mcp transport must be http or stdio');
      }
    }
    const check = await runCheck(cfg, { mcp: this.mcp, timeoutMs });
    return { check };
  }

  async testAll(timeoutMs) {
    const enabled = this.connectors.filter((c) => c.enabled !== false);
    const results = await Promise.all(enabled.map(async (c) => {
      const check = await runCheck(c, { mcp: this.mcp, timeoutMs });
      c.lastCheck = { ...check };
      c.updatedAt = iso();
      return { id: c.id, check };
    }));
    this.save();
    return { results };
  }

  assertNameUnique(name, excludeId) {
    const needle = name.toLowerCase();
    if (this.connectors.some((c) => c.id !== excludeId && c.name.toLowerCase() === needle)) {
      throw new ValidationError('name already in use');
    }
  }
}

function requireName(body) {
  const name = body && body.name;
  if (typeof name !== 'string' || !name.trim()) throw new ValidationError('name (1-60 chars) is required');
  const n = name.trim();
  if (n.length > 60) throw new ValidationError('name must be 60 chars or fewer');
  return n;
}

// Plain string replaces; null keeps stored; missing key deletes.
function applyHeadersUpdate(stored, incoming) {
  const result = { ...(stored || {}) };
  const keys = Object.keys(incoming);
  if (keys.length > MAX_HEADERS) throw new ValidationError(`at most ${MAX_HEADERS} headers`);
  for (const key of keys) {
    const v = incoming[key];
    if (v === undefined) continue;
    if (!HEADER_RE.test(key)) throw new ValidationError(`invalid header name: ${key}`);
    if (FORBIDDEN_HEADERS.has(key.toLowerCase())) throw new ValidationError(`header not allowed: ${key}`);
    if (v === null) continue; // keep stored
    if (typeof v === 'string') result[key] = v;
    else if (typeof v === 'object' && !Array.isArray(v)) continue; // masked preview: keep
    else throw new ValidationError(`header ${key} must be a string or null`);
  }
  return result;
}

function createConnectorStore(dataDir, opts = {}) {
  return new ConnectorStore(dataDir, opts);
}

module.exports = {
  createConnectorStore,
  ConnectorStore,
  runCheck,
  checkHttp,
  checkOpenai,
  importMcpJson,
  maskConnector,
  safeList,
  maskValue,
  createMcpManager,
  // chat integration helpers
  effectiveConnectors,
  toolNameFor,
  buildConnectorTools,
  needsApproval,
  // tokens for tests
  FILE_MODE,
  ValidationError,
};
