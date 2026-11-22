'use strict';

// Connectors routes (C1/C5): /api/connectors*.
// Exports a bare `handle({ method, pathname, query, body, store, opts,
// connectors, mcp })` returning { status, json } or null when the path is not
// its own. Not registered anywhere — wired into the dispatcher later.

const { createConnectorStore, runCheck, safeList, maskConnector, importMcpJson } = require('../connectors');
const { validateConnectors } = require('./chat');

// Build a store bound to dataDir + mcp manager.
function makeStore(dataDir, mcp) {
  return createConnectorStore(dataDir, { mcp: mcp || null });
}

async function handle({ method, pathname, query, body, store, opts, connectors, mcp }) {
  if (!pathname.startsWith('/api/connectors')) return null;

  const parts = pathname.split('/').filter(Boolean); // ['api','connectors',...]
  // Prefer the injected store; fall back to connectors or a fresh one.
  const cs = store || connectors || makeStore(opts && opts.dataDir, mcp);

  const timeoutMs = () => {
    const v = query ? Number(query.get('timeoutMs')) : NaN;
    return Number.isFinite(v) && v > 0 ? v : 10000;
  };

  // POST /api/connectors/import-mcp-json
  if (parts.length === 3 && parts[1] === 'connectors' && parts[2] === 'import-mcp-json') {
    if (method !== 'POST') return { status: 405, json: { error: 'method not allowed' } };
    const p = body && body.path;
    if (typeof p !== 'string' || !p.trim()) return { status: 400, json: { error: 'path is required' } };
    try {
      const { found } = importMcpJson(p);
      return { json: { found } };
    } catch (err) {
      const status = err.status || 400;
      return { status, json: { error: err.message || 'failed to parse mcp json' } };
    }
  }

  // POST /api/connectors/test-all
  if (parts.length === 3 && parts[2] === 'test-all') {
    if (method !== 'POST') return { status: 405, json: { error: 'method not allowed' } };
    try {
      const { results } = await cs.testAll(timeoutMs());
      return { json: { results } };
    } catch (err) {
      return { status: err.status || 500, json: { error: err.message || 'test failed' } };
    }
  }

  // POST /api/connectors/test  (test before saving)
  if (parts.length === 3 && parts[2] === 'test') {
    if (method !== 'POST') return { status: 405, json: { error: 'method not allowed' } };
    const shape = { ...(body || {}), check: undefined };
    try {
      const { check } = await cs.testOne(shape, timeoutMs());
      return { json: { check } };
    } catch (err) {
      return { status: err.status || 400, json: { error: err.message || 'test failed' } };
    }
  }

  // /api/connectors  (list + create)
  if (parts.length === 2) {
    if (method === 'GET') return { json: { connectors: safeList(cs.all()) } };
    if (method === 'POST') {
      try {
        const rec = cs.createConnector(body || {});
        return { status: 201, json: { connector: maskConnector(rec) } };
      } catch (err) {
        return { status: err.status || 400, json: { error: err.message || 'invalid connector' } };
      }
    }
    return { status: 405, json: { error: 'method not allowed' } };
  }

  // /api/connectors/:id/...
  if (parts.length >= 3) {
    const id = parts[2];

    // GET /api/connectors/:id/tools
    if (parts.length === 4 && parts[3] === 'tools') {
      if (method !== 'GET') return { status: 405, json: { error: 'method not allowed' } };
      const c = cs.get(id);
      if (!c) return { status: 404, json: { error: 'connector not found' } };
      if (c.kind !== 'mcp') return { status: 400, json: { error: 'tools only available for mcp connectors' } };
      if (!mcp) return { status: 500, json: { error: 'mcp manager not available' } };
      try {
        const { tools } = await mcp.listTools(c, { timeoutMs: timeoutMs() });
        return { json: { tools: tools.map((t) => ({ name: t.name, description: t.description || '', inputSchema: t.inputSchema || { type: 'object', properties: {} } })) } };
      } catch (err) {
        return { status: 502, json: { error: err.message || 'failed to list tools' } };
      }
    }

    // POST /api/connectors/:id/test
    if (parts.length === 4 && parts[3] === 'test') {
      if (method !== 'POST') return { status: 405, json: { error: 'method not allowed' } };
      try {
        const { check, connector } = await cs.testConnector(id, timeoutMs());
        return { json: { check, connector } };
      } catch (err) {
        return { status: err.status || 400, json: { error: err.message || 'test failed' } };
      }
    }

    // /api/connectors/:id  (get/put/delete)
    if (parts.length === 3) {
      if (method === 'DELETE') {
        try {
          const out = cs.deleteConnector(id);
          if (mcp && mcp.dispose) mcp.dispose(id);
          return { json: out };
        } catch (err) {
          return { status: err.status || 400, json: { error: err.message || 'delete failed' } };
        }
      }
      if (method === 'PUT') {
        try {
          const rec = cs.updateConnector(id, body || {});
          return { json: { connector: maskConnector(rec) } };
        } catch (err) {
          return { status: err.status || 400, json: { error: err.message || 'invalid update' } };
        }
      }
      if (method === 'GET') {
        const c = cs.get(id);
        if (!c) return { status: 404, json: { error: 'connector not found' } };
        return { json: { connector: maskConnector(c) } };
      }
      return { status: 405, json: { error: 'method not allowed' } };
    }

    return { status: 404, json: { error: 'not found' } };
  }

  return { status: 404, json: { error: 'not found' } };
}

module.exports = { handle, makeStore, validateConnectors };