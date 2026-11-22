'use strict';

// MCP client (Round C): two transports.
//   - Streamable HTTP: POST JSON-RPC; accepts `application/json` OR
//     `text/event-stream` responses; reuses Mcp-Session-Id; sends
//     MCP-Protocol-Version. initialize -> notifications/initialized -> tools/list.
//   - stdio: newline-delimited JSON-RPC over a child process (spawn, shell:false),
//     PATH extended with /opt/homebrew/bin:/usr/local/bin:~/.local/bin, lazy start,
//     10-minute idle kill, kill on dispose.
//
// One process per connector; JSON-RPC calls are multiplexed by id. Never spawns
// anything except a saved (or being-tested) connector.

const { spawn } = require('node:child_process');

const PROTOCOL_VERSION = '2025-06-18';
const CLIENT_PROTOCOL_VERSION = PROTOCOL_VERSION;
const STDIO_TIMEOUT = 30000;
const IDLE_MS = 10 * 60 * 1000;
const EXTRA_PATH = '/opt/homebrew/bin:/usr/local/bin:';
const STDERR_TAIL = 4000;
const DEFAULT_TIMEOUT = 10000;
const SESSION_EXPIRED = ['Session not found', 'session expired', '("Session not found")'];

// Split an SSE stream into `data:` line payloads. Carry keeps partial lines.
function sseDecoder() {
  let carry = '';
  return {
    write(buf) {
      carry += buf.toString('utf8');
      const events = [];
      for (;;) {
        const idx = carry.indexOf('\n\n');
        if (idx === -1) break;
        const block = carry.slice(0, idx);
        carry = carry.slice(idx + 2);
        let data = '';
        for (const line of block.split('\n')) {
          if (line.startsWith('data:')) data += (line[5] === ' ' ? line.slice(6) : line.slice(5));
          else if (line.startsWith('data')) data += line.slice(4);
        }
        if (data.trim()) events.push(data);
      }
      return events;
    },
    flush() { return []; },
  };
}

class StdioSession {
  constructor(connector) {
    this.connector = connector;
    this.proc = null;
    this.stderrTail = '';
    this.pending = new Map();
    this.nextId = 1;
    this.initialized = false;
    this.ending = false;
  }

  _env() {
    const base = { ...process.env };
    const cwdHome = process.env.HOME || process.env.USERPROFILE || '';
    const pathVal = EXTRA_PATH + cwdHome + '/.local/bin' + (base.PATH ? ':' + base.PATH : '');
    base.PATH = pathVal;
    if (this.connector.stdio && this.connector.stdio.env) {
      for (const [k, v] of Object.entries(this.connector.stdio.env)) base[k] = v;
    }
    return base;
  }

  _args() {
    const s = this.connector.stdio || {};
    return Array.isArray(s.args) ? s.args : [];
  }

  start() {
    if (this.proc) return this.proc;
    const s = this.connector.stdio || {};
    this.proc = spawn(s.command, this._args(), {
      cwd: s.cwd || undefined,
      env: this._env(),
      shell: false,
    });
    this.stderrTail = '';
    this.proc.stderr.on('data', (d) => {
      this.stderrTail = (this.stderrTail + d.toString('utf8')).slice(-STDERR_TAIL);
    });
    this.proc.on('error', (err) => {
      if (this.ending) return;
      for (const p of this.pending.values()) {
        const msg = err && err.code === 'ENOENT'
          ? Object.assign(new Error(`command not found: ${(this.connector.stdio || {}).command}`), { kind: 'spawn' })
          : Object.assign(new Error('failed to start MCP server'), { kind: 'spawn' });
        p.reject(msg);
      }
      this.pending.clear();
      this.proc = null;
      this.initialized = false;
    });
    this.proc.on('exit', () => {
      if (this.ending) return;
      for (const p of this.pending.values()) {
        p.reject(Object.assign(new Error('MCP server exited before answering'), { kind: 'mcp-exit' }));
      }
      this.pending.clear();
      this.proc = null;
      this.initialized = false;
    });
    let buf = '';
    this.proc.stdout.on('data', (d) => {
      buf += d.toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        const pending = this.pending.get(msg.id);
        if (pending) {
          this.pending.delete(msg.id);
          if (msg.error) pending.reject(buildMcpError(msg.error));
          else pending.resolve({ result: msg.result, raw: msg });
        }
      }
    });
    this.proc.stdout.on('error', () => {});
    return this.proc;
  }

  async request(method, params, timeoutMs) {
    if (!this.proc) this.start();
    if (!this.proc || !this.proc.pid) {
      throw Object.assign(new Error(`command not found: ${(this.connector.stdio || {}).command}`), { kind: 'spawn' });
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(Object.assign(new Error(`timed out (${method})`), { kind: 'timeout' }));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      let payload;
      try { payload = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); }
      catch (e) { clearTimeout(timer); this.pending.delete(id); reject(e); return; }
      this.proc.stdin.write(payload, (err) => {
        if (err) {
          const p = this.pending.get(id);
          if (p) { this.pending.delete(id); p.reject(err); }
        }
      });
    });
  }

  async ensureInitialized(timeoutMs) {
    if (this.initialized) return;
    const init = await this.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'flint-chat', version: '0.1.0' },
    }, timeoutMs);
    // notifications/initialized is a notification: no reply is expected, so
    // write it without registering a pending id (otherwise we'd time out).
    try {
      this.proc.stdin.write(Buffer.from(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n'));
    } catch { /* ignore */ }
    this.initialized = true;
    this.serverMeta = (init.result && init.result.serverInfo) || {};
    this.protocolVersion = (init.result && init.result.protocolVersion) || PROTOCOL_VERSION;
  }

  terminate() {
    this.ending = true;
    const proc = this.proc;
    if (!proc) return;
    this.proc = null;
    try {
      if (proc.stdin && !proc.stdin.destroyed) proc.stdin.end();
    } catch { /* ignore */ }
    let killed = false;
    const hard = setTimeout(() => {
      if (!killed) { try { proc.kill('SIGKILL'); } catch { /* ignore */ } killed = true; }
    }, 2000);
    hard.unref();
    proc.kill('SIGTERM');
    const poll = setInterval(() => {
      if (proc.exitCode !== null) { clearInterval(poll); clearTimeout(hard); }
    }, 40);
    poll.unref();
    setTimeout(() => { try { proc.kill(); } catch { /* ignore */ } }, 50).unref();
  }
}

function buildMcpError(e) {
  const message = `JSON-RPC error ${e.code}: ${e.message || 'unknown'}`;
  return Object.assign(new Error(message), { kind: 'jsonrpc', code: e.code });
}

// --- Streamable HTTP transport ----------------------------------------------

async function httpRequest(url, payload, { headers, sessionId, protocolVersion, timeoutMs }) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const hdrs = {
    'Content-Type': 'application/json',
    'Accept': 'application/json, text/event-stream',
    ...(headers || {}),
  };
  if (sessionId) hdrs['Mcp-Session-Id'] = sessionId;
  if (protocolVersion) hdrs['MCP-Protocol-Version'] = protocolVersion;
  // Node's undici keeps the client socket open even after AbortController.abort()
  // when the server never responds; destroy any lingering connection so the
  // process can exit (tests + cleanup).
  const ac = ctrl;
  const destroyOnAbort = () => {
    try { ctrl.abort(); } catch { /* ignore */ }
  };
  try {
    const res = await fetch(url, { method: 'POST', headers: hdrs, body: JSON.stringify(payload), signal: ctrl.signal, redirect: 'follow' });
    if (!res.ok) {
      return { ok: false, status: res.status };
    }
    const ctype = res.headers.get('content-type') || '';
    const newSession = res.headers.get('mcp-session-id');
    let message = null;
    if (ctype.includes('text/event-stream')) {
      const decoder = sseDecoder();
      const reader = res.body.getReader();
      let done = false;
      while (!done) {
        const { value, done: d } = await reader.read();
        if (d) { done = true; break; }
        const events = decoder.write(Buffer.from(value));
        for (const ev of events) {
          try {
            const parsed = JSON.parse(ev);
            if (!message && parsed.jsonrpc === '2.0' && parsed.id === payload.id) message = parsed;
          } catch { /* ignore */ }
        }
      }
    } else {
      try { message = JSON.parse(await res.text()); } catch { message = null; }
    }
    return { ok: true, status: res.status, message, sessionId: newSession };
  } catch (err) {
    if (err && err.name === 'AbortError') return { ok: false, status: null, error: 'timeout' };
    return { ok: false, status: null, error: classifyNet(err) };
  } finally {
    clearTimeout(timer);
    // let the next tick close any lingering socket
    setTimeout(() => { try { ac.abort(); } catch { /* ignore */ } }, 0).unref();
    destroyOnAbort();
  }
}

function classifyNet(err) {
  if (err && err.name === 'AbortError') return 'timed out';
  const cause = err && err.cause;
  const code = cause && cause.code;
  if (code === 'ECONNREFUSED') {
    return `connection refused (${(cause.address || '')}${cause.port ? ':' + cause.port : ''})`;
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'DNS failure';
  if ((code && String(code).startsWith('ERR_SSL')) || (cause && cause.library)) return 'TLS error';
  if (code === 'ECONNRESET' || code === 'EPIPE') return 'connection reset';
  // Node 24's fetch reports short-lived/refused ports as "bad port" — treat
  // any bare TCP connect failure as connection refused (C4).
  if (/bad port|connect ECONNREFUSED|ECONNREFUSED/i.test(String(cause && cause.message || '') + ' ' + String(code || ''))) {
    return 'connection refused';
  }
  return (err && err.message) || 'network error';
}

function isSessionExpired(message) {
  if (!message) return false;
  const err = message.error;
  const text = String((err && (err.message || err.error)) || (message.message) || '');
  return SESSION_EXPIRED.some((s) => text.toLowerCase().includes(s.toLowerCase()));
}

// ---------------------------------------------------------------------------

class McpManager {
  constructor() {
    this.sessions = new Map(); // connectorId -> { http session state | StdioSession }
    this.toolCache = new Map(); // connectorId -> { at, tools }
    this.idleTimers = new Map();
    this.toolCacheMsRef = { value: 60000 };
  }

  setToolsCacheMs(ms) { this.toolCacheMsRef.value = ms; }

  _httpState(connector) {
    let s = this.sessions.get(connector.id);
    if (!s) {
      s = { sessionId: null, protocolVersion: PROTOCOL_VERSION };
      this.sessions.set(connector.id, s);
    }
    return s;
  }

  _stdio(connector) {
    let s = this.sessions.get(connector.id);
    if (!s || (s && !s.proc)) {
      s = new StdioSession(connector);
      this.sessions.set(connector.id, s);
    }
    return s;
  }

  _sessionFor(connector) {
    const transport = (connector.transport || 'http');
    return transport === 'stdio' ? this._stdio(connector) : (connector.kind === 'mcp' ? this._httpState(connector) : this._httpState(connector));
  }

  _bumpIdle(connector) {
    const t = this.idleTimers.get(connector.id);
    if (t) clearTimeout(t);
    const timer = setTimeout(() => {
      this._dispose(connector.id);
      this.idleTimers.delete(connector.id);
    }, IDLE_MS);
    timer.unref();
    this.idleTimers.set(connector.id, timer);
  }

  _dispose(connectorId) {
    const s = this.sessions.get(connectorId);
    if (s && s.terminate) { try { s.terminate(); } catch { /* ignore */ } }
    this.sessions.delete(connectorId);
    this.toolCache.delete(connectorId);
    const t = this.idleTimers.get(connectorId);
    if (t) { clearTimeout(t); this.idleTimers.delete(connectorId); }
  }

  async _rpc(connector, method, params, timeoutMs) {
    const transport = connector.transport || 'http';
    if (transport === 'stdio') {
      const s = this._stdio(connector);
      this._bumpIdle(connector);
      await s.ensureInitialized(timeoutMs);
      const res = await s.request(method, params, timeoutMs);
      if (!res.result && !res.raw && !res.result) return null;
      return res.result;
    }
    const state = this._httpState(connector);
    this._bumpIdle(connector);
    const headers = { ...(connector.headers || {}) };
    if (state._seq === undefined) state._seq = 1;
    const payload = {
      jsonrpc: '2.0',
      id: state._seq++,
      method,
      params,
    };
    let resp = await httpRequest(connector.url, payload, {
      headers, sessionId: state.sessionId, protocolVersion: state.protocolVersion, timeoutMs,
    });
    if (!resp.ok) {
      if (resp.status === 404 && isSessionExpired(resp.message)) {
        state.sessionId = null;
        resp = await httpRequest(connector.url, payload, {
          headers, sessionId: null, protocolVersion: state.protocolVersion, timeoutMs,
        });
      }
      if (!resp.ok) {
        if (resp.status) {
          throw Object.assign(new Error(`HTTP ${resp.status}`), { kind: 'http', status: resp.status });
        }
        throw Object.assign(new Error(resp.error || 'network error'), { kind: 'net' });
      }
    }
    if (resp.sessionId) state.sessionId = resp.sessionId;
    const msg = resp.message;
    if (!msg || msg.error) {
      if (msg && msg.error) throw buildMcpError(msg.error);
      throw Object.assign(new Error('responded, but not with MCP (got text/html)' ), { kind: 'not-mcp' });
    }
    return msg.result;
  }

  // The 4-step check: initialize -> initialized -> tools/list.
  async check(connector, { timeoutMs = DEFAULT_TIMEOUT } = {}) {
    if ((connector.transport || 'http') === 'stdio') return this._checkStdio(connector, timeoutMs);
    return this._checkHttp(connector, timeoutMs);
  }

  async _checkHttp(connector, timeoutMs) {
    const start = Date.now();
    const state = this._httpState(connector);
    const headers = { ...(connector.headers || {}) };
    const clientInfo = { name: 'flint-chat', version: '0.1.0' };
    try {
      let initResp = await httpRequest(connector.url, {
        jsonrpc: '2.0', id: 1, method: 'initialize',
        params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo },
      }, { headers, sessionId: state.sessionId, protocolVersion: state.protocolVersion, timeoutMs });
      if (initResp.ok && initResp.sessionId) {
        state.sessionId = initResp.sessionId;
        state.protocolVersion = PROTOCOL_VERSION;
      }
      if (!initResp.ok) {
        throw netOrHttpError(initResp);
      }
      let initMsg = initResp.message;
      if (initMsg && isSessionExpired(initMsg) && state.sessionId) {
        state.sessionId = null;
        initResp = await httpRequest(connector.url, {
          jsonrpc: '2.0', id: 1, method: 'initialize',
          params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo },
        }, { headers, sessionId: null, protocolVersion: state.protocolVersion, timeoutMs });
        initMsg = initResp ? initResp.message : null;
      }
      if (!initMsg || initMsg.error) {
        throw Object.assign(new Error('responded, but not with MCP'), { kind: 'not-mcp' });
      }
      const serverInfo = (initMsg.result && initMsg.result.serverInfo) || {};
      const negotiated = (initMsg.result && initMsg.result.protocolVersion) || PROTOCOL_VERSION;
      state.protocolVersion = negotiated;
      await httpRequest(connector.url, {
        jsonrpc: '2.0', method: 'notifications/initialized', params: {},
      }, { headers, sessionId: state.sessionId, protocolVersion: state.protocolVersion, timeoutMs });
      const listResp = await httpRequest(connector.url, {
        jsonrpc: '2.0', id: 2, method: 'tools/list', params: {},
      }, { headers, sessionId: state.sessionId, protocolVersion: state.protocolVersion, timeoutMs });
      if (!listResp.ok) throw netOrHttpError(listResp);
      const listMsg = listResp.message;
      if (!listMsg || listMsg.error) {
        throw Object.assign(new Error('failed to list tools'), { kind: 'list' });
      }
      const tools = (listMsg.result && listMsg.result.tools) || [];
      const ms = Date.now() - start;
      this.cacheTools(connector, tools);
      return {
        ok: true, at: iso(), ms, status: null,
        summary: `OK · ${ms} ms · ${tools.length} tools · ${serverInfo.name || ''} ${serverInfo.version || ''}`.trim(),
        detail: {
          serverName: serverInfo.name || null,
          serverVersion: serverInfo.version || null,
          protocolVersion: negotiated,
          toolCount: tools.length,
          tools: tools.map((t) => t.name).slice(0, 100),
          sessionId: !!state.sessionId,
        },
        error: null,
      };
    } catch (err) {
      const ms = Date.now() - start;
      return failure(err, ms);
    }
  }

  async _checkStdio(connector, timeoutMs) {
    const start = Date.now();
    const s = this._stdio(connector);
    try {
      await s.ensureInitialized(timeoutMs);
      const { result } = await s.request('tools/list', {}, timeoutMs);
      const tools = (result && result.tools) || [];
      const ms = Date.now() - start;
      this.cacheTools(connector, tools);
      return {
        ok: true, at: iso(), ms, status: null,
        summary: `OK · ${ms} ms · ${tools.length} tools`,
        detail: {
          serverName: null, serverVersion: null, protocolVersion: s.protocolVersion,
          toolCount: tools.length, tools: tools.map((t) => t.name).slice(0, 100),
          sessionId: false, stderr: null,
        },
        error: null,
      };
    } catch (err) {
      const ms = Date.now() - start;
      return { ok: false, at: iso(), ms, status: null, summary: failureSummary(err, s.stderrTail), detail: { stderr: s.stderrTail || null }, error: (err && err.message) || 'failed' };
    }
  }

  // listTools: cached 60 s (HTTP) / direct (stdio, cache too).
  async listTools(connector, { timeoutMs = DEFAULT_TIMEOUT } = {}) {
    const cached = this.toolCache.get(connector.id);
    if (cached && Date.now() - cached.at < this.toolCacheMsRef.value) return { tools: cached.tools };
    const result = await this._rpc(connector, 'tools/list', {}, timeoutMs);
    const tools = (result && result.tools) || [];
    this.cacheTools(connector, tools);
    return { tools };
  }

  async callTool(connector, name, args, { timeoutMs = 60000 } = {}) {
    const result = await this._rpc(connector, 'tools/call', { name, arguments: args }, timeoutMs);
    if (!result) return { ok: false, content: [{ type: 'text', text: JSON.stringify({ error: 'empty result' }) }] };
    const isError = result.isError === true;
    const content = (result.content || []).map((item) => {
      if (item.type === 'text') return { type: 'text', text: String(item.text) };
      if (item.type === 'image') return { type: 'text', text: '[image]' };
      return { type: 'text', text: `[resource: ${item.uri || item.resource || ''}]` };
    }).filter(Boolean);
    return { ok: !isError, content };
  }

  cacheTools(connector, tools) {
    this.toolCache.set(connector.id, { at: Date.now(), tools });
  }

  dispose(connectorId) { this._dispose(connectorId); }

  disposeAll() {
    for (const id of Array.from(this.sessions.keys())) this._dispose(id);
    this.toolCache.clear();
  }

  get pendingChildCount() {
    let n = 0;
    for (const s of this.sessions.values()) if (s && s.proc && s.proc.pid) n++;
    return n;
  }
}

function netOrHttpError(resp) {
  if (resp.status) return Object.assign(new Error(`HTTP ${resp.status}`), { kind: 'http', status: resp.status });
  if (resp.error === 'timeout') return Object.assign(new Error('timed out'), { kind: 'timeout' });
  return Object.assign(new Error(resp.error || 'network error'), { kind: 'net' });
}

function failureSummary(err, stderrTail) {
  const kind = err && err.kind;
  if (kind === 'spawn') return `Failed · command not found: ${err.message.replace('command not found: ', '')}`;
  if (kind === 'exit') return 'Failed · MCP server exited before answering';
  if (kind === 'timeout') return 'Failed · timed out waiting for initialize';
  if (kind === 'not-mcp') return 'Failed · not speaking MCP';
  if (kind === 'http') return `Failed · HTTP ${err.status}`;
  if (String(err && err.message).startsWith('command not found')) return `Failed · command not found: ${err.message.slice('command not found: '.length)}`;
  return `Failed · ${(err && err.message) || 'connection error'}`;
}

function failure(err, ms, detail = {}) {
  if (err && err.kind === 'timeout') {
    return { ok: false, at: iso(), ms, status: null, summary: 'Failed · timed out', detail, error: 'timed out' };
  }
  if (err && err.kind === 'http') {
    return { ok: false, at: iso(), ms, status: err.status, summary: `Failed · HTTP ${err.status}`, detail, error: `HTTP ${err.status}` };
  }
  if (err && err.token === 'Bearer') {
    return { ok: false, at: iso(), ms, status: err.status, summary: `Failed · Authentication failed (HTTP ${err.status})`, detail, error: err.message };
  }
  if (err && (err.kind === 'not-mcp' || /not with MCP/.test(String(err.message || '')))) {
    return { ok: false, at: iso(), ms, status: null, summary: 'Failed · responded, but not with MCP', detail, error: 'responded, but not with MCP' };
  }
  const msg = (err && err.message) || 'connection error';
  return { ok: false, at: iso(), ms, status: null, summary: `Failed · ${msg}`, detail, error: msg };
}

function iso() { return new Date().toISOString(); }

function createMcpManager() { return new McpManager(); }

module.exports = { createMcpManager, McpManager };