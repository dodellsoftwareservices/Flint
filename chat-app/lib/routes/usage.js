'use strict';

// E1/E3 routes: /api/usage/summary, /api/usage/events, /api/usage/export,
// DELETE /api/usage, /api/account, /api/data/*.
// Exports a bare `handle({ method, pathname, query, body, store, opts, ledger,
// apiKey, connectors })` returning { status, json } or { status, headers, body }
// for downloads, or null when the path is not its own. Not registered anywhere —
// wired into the dispatcher later.

const usageLib = require('../usage');
const accountLib = require('../account');
const dataLib = require('../data');

function confirmOk(body) {
  return !!(body && body.confirm === 'DELETE');
}

async function handle({ method, pathname, query, body, store, opts, ledger, apiKey, connectors }) {
  if (pathname === '/api/account') {
    if (method !== 'GET') return { status: 405, json: { error: 'method not allowed' } };
    const account = await accountLib.getAccount({
      openrouterBase: opts && opts.openrouterBase,
      apiKey,
    });
    return { json: account };
  }

  // ---- usage
  if (pathname === '/api/usage/summary') {
    if (method !== 'GET') return { status: 405, json: { error: 'method not allowed' } };
    return usageSummary(ledger, query, store);
  }

  if (pathname === '/api/usage/events') {
    if (method !== 'GET') return { status: 405, json: { error: 'method not allowed' } };
    const limit = Number(query.get('limit'));
    const before = query.get('before') || null;
    const out = ledger.events({ limit: Number.isFinite(limit) ? limit : undefined, before });
    return { json: out };
  }

  if (pathname === '/api/usage/export') {
    if (method !== 'GET') return { status: 405, json: { error: 'method not allowed' } };
    return usageExport(ledger, query);
  }

  if (pathname === '/api/usage') {
    if (method !== 'DELETE') return { status: 405, json: { error: 'method not allowed' } };
    if (!confirmOk(body)) {
      return { status: 400, json: { error: 'confirmation required: send body { confirm: "DELETE" }' } };
    }
    ledger.clear();
    return { json: { ok: true } };
  }

  // ---- data & privacy
  if (pathname === '/api/data/stats') {
    if (method !== 'GET') return { status: 405, json: { error: 'method not allowed' } };
    return { json: dataLib.stats(store.dataDir) };
  }

  if (pathname === '/api/data/export') {
    if (method !== 'GET') return { status: 405, json: { error: 'method not allowed' } };
    const bundle = dataLib.exportBundle({ store, connectors });
    const body = JSON.stringify(bundle, null, 2);
    return {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="flint-chat-export-${todayIso()}.json"`,
      },
      body,
    };
  }

  if (pathname === '/api/data/import') {
    if (method !== 'POST') return { status: 405, json: { error: 'method not allowed' } };
    try {
      const counts = dataLib.importBundle(store, body);
      return { json: { ok: true, counts } };
    } catch (err) {
      return { status: err.status || 400, json: { error: err.message || 'import failed' } };
    }
  }

  if (pathname === '/api/data/chats') {
    if (method !== 'DELETE') return { status: 405, json: { error: 'method not allowed' } };
    if (!confirmOk(body)) {
      return { status: 400, json: { error: 'confirmation required: send body { confirm: "DELETE" }' } };
    }
    const result = dataLib.deleteAllChats(store, 'DELETE');
    return { json: result };
  }

  return null;
}

function usageSummary(ledger, query, store) {
  // default range = last 30 days (local-time)
  let from = query.get('from');
  let to = query.get('to');
  if (!from || !to) {
    const toD = new Date();
    const fromD = new Date(toD);
    fromD.setDate(fromD.getDate() - 29);
    from = !from ? isoDay(fromD) : from;
    to = !to ? isoDay(toD) : to;
  }
  const projectId = query.get('projectId');
  const model = query.get('model');
  const projects = store.listProjects();
  const chats = store.listChats();
  const budget = store.getSettings().budget;
  try {
    const s = ledger.summary({ from, to, projectId, model, projects, chats, budget });
    return { json: s };
  } catch (err) {
    return { status: err.status || 400, json: { error: err.message || 'invalid date range' } };
  }
}

function usageExport(ledger, query) {
  const from = query.get('from');
  const to = query.get('to');
  const format = (query.get('format') || 'csv').toLowerCase();
  let rows;
  try {
    rows = ledger.exportRows({ from, to });
  } catch {
    return { status: 400, json: { error: 'invalid date range' } };
  }
  if (format === 'json') {
    return {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="usage.json"`,
      },
      body: JSON.stringify(rows, null, 2),
    };
  }
  const csv = ledger.toCsv(rows);
  return {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="usage.csv"`,
    },
    body: csv,
  };
}

function isoDay(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function todayIso() {
  return isoDay(new Date());
}

module.exports = { handle, usageSummary, usageExport, isoDay, todayIso };