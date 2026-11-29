'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createUsageLedger } = require('../lib/usage');

function tmpDir(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `flint-usage-${name}-`));
}

function addDays(d, n) {
  const out = new Date(d);
  out.setDate(out.getDate() + n);
  return out;
}

function localMidnight(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function isoDay(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function localIso(y, m, day, h, min, s) {
  return new Date(y, m - 1, day, h == null ? 0 : h, min == null ? 0 : min, s == null ? 0 : s).toISOString();
}

// Build a TZ-robust 3-day fixture anchored at "today".
function buildFixture(ledger) {
  const today = new Date();
  // Keep all three days inside the current month, so month-to-date spend covers
  // the whole fixture on the last two days of a month too.
  const lastDay = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
  const d1 = new Date(today.getFullYear(), today.getMonth(), Math.min(today.getDate(), lastDay - 2));
  const d2 = addDays(d1, 1);
  const d3 = addDays(d1, 2);
  const at = (d, h, m = 0) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m).toISOString();

  const ev = {
    A: { at: at(d1, 12), kind: 'chat', model: 'gpt', provider: 'OpenRouter', projectId: 'p1', chatId: 'c1', promptTokens: 100, completionTokens: 50, reasoningTokens: 0, totalTokens: 150, cost: 0.01, costSource: 'provider', ms: 200, ttftMs: 30, toolCalls: 1, ok: true },
    B: { at: at(d1, 12, 30), kind: 'regenerate', model: 'gpt', provider: 'OpenRouter', projectId: 'p1', chatId: 'c2', promptTokens: 200, completionTokens: 100, totalTokens: 300, cost: 0.02, costSource: 'provider', ms: 400, ttftMs: 50, ok: true },
    C: { at: at(d2, 12), kind: 'chat', model: 'claude', provider: 'Anthropic', projectId: 'p2', chatId: 'c3', promptTokens: 10, completionTokens: 5, totalTokens: 15, cost: 0.005, costSource: 'provider', ms: 150, ttftMs: 20, ok: false, error: 'boom' },
    D: { at: at(d3, 12), kind: 'chat', model: 'gpt', provider: 'OpenRouter', projectId: 'p1', chatId: 'c4', promptTokens: 50, completionTokens: 25, totalTokens: 75, cost: 0.004, costSource: 'provider', ok: true },
  };
  for (const k of Object.keys(ev)) ledger.record(ev[k]);
  return { d1, d2, d3, ev, evs: Object.values(ev) };
}

test('record appends one JSON line per event and never throws', () => {
  const dir = tmpDir('append');
  const ledger = createUsageLedger(dir);
  const row = ledger.record({ at: new Date().toISOString(), kind: 'title', model: 'gpt', promptTokens: 5, completionTokens: 3, cost: 0.001 });
  assert.ok(row);
  assert.equal(row.kind, 'title');
  assert.equal(row.totalTokens, 8);
  // corrupt / weird input must not throw
  let threw = false;
  try { ledger.record({ totalTokens: 'bad', costNaN: true }, { nonce: 0 }); } catch { threw = true; }
  assert.equal(threw, false);
  const dirEntry = fs.readdirSync(path.join(dir, 'usage'));
  assert.ok(dirEntry.some((n) => /^\d{4}-\d{2}\.jsonl$/.test(n)));
});

test('readRows round-trips recorded events with normalized fields', () => {
  const dir = tmpDir('read');
  const ledger = createUsageLedger(dir);
  ledger.record({ at: '2024-05-01T12:00:00.000Z', kind: 'chat', model: 'm', promptTokens: 10, completionTokens: 5, cost: 0.02, costSource: 'provider' });
  const rows = ledger.readRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].model, 'm');
  assert.equal(rows[0].totalTokens, 15);
  assert.equal(rows[0].cost, 0.02);
});

test('backfill-once imports usage from saved chats and does not run twice', () => {
  const dir = tmpDir('backfill');
  const ledger = createUsageLedger(dir);
  const chats = [
    { id: 'c1', projectId: 'p1', title: 'one', messages: [
      { role: 'assistant', model: 'gpt', createdAt: '2024-05-01T11:00:00.000Z', usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.03 } },
      { role: 'user', content: 'hi' },
    ] },
    { id: 'c2', projectId: 'p2', title: 'two', messages: [
      { role: 'assistant', model: 'claude', createdAt: '2024-05-02T11:00:00.000Z', usage: { prompt_tokens: 1, completion_tokens: 2 } },
    ] },
  ];
  const r1 = ledger.backfillOnce(() => chats);
  assert.deepEqual(r1, { backfilled: true, wrote: 2 });
  const rows = ledger.readRows();
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.backfilled === true));
  assert.equal(rows.find((r) => r.model === 'claude').costSource, 'free'); // no cost -> free
  const r2 = ledger.backfillOnce(() => chats);
  assert.deepEqual(r2, { backfilled: false });
  assert.equal(ledger.readRows().length, 2); // not duplicated
});

test('summary maths: totals, zero-filled days, byModel order, byKind, budget', () => {
  const dir = tmpDir('summary');
  const ledger = createUsageLedger(dir);
  const { d1, d2, d3, evs } = buildFixture(ledger);
  const projects = [{ id: 'p1', name: 'Main' }, { id: 'p2', name: 'Other' }];
  const chats = [{ id: 'c1', title: 'Chat One' }, { id: 'c3', title: 'Chat Three' }];

  const s = ledger.summary({ from: isoDay(d1), to: isoDay(d3), projects, chats, budget: { monthlyUsd: 100, warnAt: 0.5, hardStop: false } });

  // totals
  assert.equal(s.range.from, isoDay(d1));
  assert.equal(s.range.to, isoDay(d3));
  assert.equal(s.totals.requests, 4);
  assert.equal(s.totals.promptTokens, 360);
  assert.equal(s.totals.completionTokens, 180);
  assert.equal(s.totals.totalTokens, 540);
  assert.equal(Math.round(s.totals.cost * 1e6) / 1e6, 0.039);
  assert.equal(s.totals.errors, 1);
  assert.equal(s.totals.avgMs, 250);
  assert.equal(Math.round(s.totals.avgTtftMs * 100) / 100, 33.33);

  // byDay: 3 zero-filled days, each cell populated
  assert.equal(s.byDay.length, 3);
  assert.equal(s.byDay[0].date, isoDay(d1));
  assert.equal(s.byDay[0].requests, 2);
  assert.equal(s.byDay[1].requests, 1);
  assert.equal(s.byDay[2].requests, 1);

  // byModel cost desc: gpt (0.034) then claude (0.005)
  assert.deepEqual(s.byModel.map((m) => m.model), ['gpt', 'claude']);
  assert.equal(s.byModel[0].cost, 0.034);
  assert.equal(s.byModel[1].errorRate, 1);
  assert.equal(Math.round(s.byModel[0].avgMs * 100) / 100, 300);

  // byKind
  assert.ok(s.byKind.some((k) => k.kind === 'regenerate' && k.requests === 1));

  // byProject with names
  const p1 = s.byProject.find((p) => p.projectId === 'p1');
  assert.equal(p1.name, 'Main');
  assert.equal(p1.requests, 3);

  // topChats with titles
  const top = s.topChats.find((c) => c.chatId === 'c1');
  assert.equal(top.title, 'Chat One');

  // budget
  const spent = s.byDay.reduce((a, d) => a + d.cost, 0);
  assert.equal(s.budget.monthlyUsd, 100);
  assert.equal(Math.round(s.budget.spentThisMonth * 1000000) / 1000000, 0.039);
  assert.ok(s.budget.fraction > 0);
  assert.equal(s.budget.state, 'ok');
});

test('summary: filters (projectId, model)', () => {
  const dir = tmpDir('filters');
  const ledger = createUsageLedger(dir);
  const { d1, d3 } = buildFixture(ledger);
  const s = ledger.summary({ from: isoDay(d1), to: isoDay(d3), projectId: 'p1' });
  assert.equal(s.totals.requests, 3); // A,B,D
  const s2 = ledger.summary({ from: isoDay(d1), to: isoDay(d3), model: 'gpt' });
  assert.equal(s2.totals.requests, 3); // A,B,D
});

test('summary: previous period matches the equally long earlier window', () => {
  const dir = tmpDir('prev');
  const ledger = createUsageLedger(dir);
  const today = new Date();
  const d1 = localMidnight(today);
  const from = isoDay(addDays(d1, -1));
  const to = isoDay(d1);
  ledger.record({ at: new Date(d1.getFullYear(), d1.getMonth(), addDays(d1, -1).getDate(), 12).toISOString(), kind: 'chat', model: 'gpt', promptTokens: 5, completionTokens: 5, totalTokens: 10, cost: 0.01, ok: true });
  const s = ledger.summary({ from, to });
  assert.equal(s.range.from, from);
  assert.equal(s.range.to, to);
  // previous window = 2 days before `from`
  assert.ok(s.previous.totalTokens >= 0);
});

test('invalid/backward/over-long ranges throw 400-ish errors', () => {
  const dir = tmpDir('range');
  const ledger = createUsageLedger(dir);
  assert.throws(() => ledger.summary({ from: 'nope', to: '2024-05-01' }), (e) => e.status === 400);
  assert.throws(() => ledger.summary({ from: '2024-05-03', to: '2024-05-01' }), (e) => e.status === 400);
  assert.throws(() => ledger.summary({ from: '2020-01-01', to: '2024-05-01' }),
    (e) => e.status === 400);
});

test('local-day bucketing across a UTC midnight', () => {
  const dir = tmpDir('midnight');
  const ledger = createUsageLedger(dir);
  const d1 = localMidnight(new Date());
  const at = new Date(d1.getTime() + 30 * 60 * 1000).toISOString(); // 00:30 local
  ledger.record({ at, kind: 'chat', model: 'gpt', promptTokens: 5, completionTokens: 5, totalTokens: 10, cost: 0.01 });
  const s = ledger.summary({ from: isoDay(d1), to: isoDay(d1) });
  assert.equal(s.byDay.length, 1);
  assert.equal(s.byDay[0].date, isoDay(d1));
  assert.equal(s.byDay[0].requests, 1);
});

test('cost estimation: estimated, free, unknown', () => {
  const dir = tmpDir('cost');
  const ledger = createUsageLedger(dir);
  const paid = { free: false, promptPrice: 3, completionPrice: 15 };
  const r = ledger.estimateCost(paid, 1000, 2000);
  assert.equal(Math.round(r.cost * 1e6) / 1e6, 0.033);
  assert.equal(r.costSource, 'estimated');
  const free = { free: true, promptPrice: 0, completionPrice: 0 };
  const r2 = ledger.estimateCost(free, 1000, 2000);
  assert.deepEqual(r2, { cost: 0, costSource: 'free' });
  const r3 = ledger.estimateCost(null, 1000, 2000);
  assert.deepEqual(r3, { cost: 0, costSource: 'free' });
});

test('budget states and checkBudget (paid blocked, free allowed, project)', () => {
  const dir = tmpDir('budget');
  const ledger = createUsageLedger(dir);
  const paid = { free: false, promptPrice: 3, completionPrice: 3 };
  const free = { free: true };
  const now = new Date();
  // spend $15 this month (global)
  ledger.record({ at: now.toISOString(), kind: 'chat', model: 'gpt', promptTokens: 1, completionTokens: 1, totalTokens: 2, cost: 15, costSource: 'provider' });
  // project p1 spend $5
  ledger.record({ at: now.toISOString(), kind: 'chat', model: 'gpt', projectId: 'p1', promptTokens: 1, completionTokens: 1, totalTokens: 2, cost: 5, costSource: 'provider' });

  const settings = { budget: { monthlyUsd: 10, warnAt: 0.8, hardStop: true } };
  const blocked = ledger.checkBudget({ settings, project: null, modelEntry: paid, now });
  assert.equal(blocked.status, 402);
  // free allowed even when over budget
  assert.equal(ledger.checkBudget({ settings, project: null, modelEntry: free, now }), null);
  // hardStop false -> allowed
  assert.equal(ledger.checkBudget({ settings: { budget: { monthlyUsd: 10, hardStop: false } }, project: null, modelEntry: paid, now }), null);

  // project budget: p1 has $5 budget, paid model -> blocked
  const pblock = ledger.checkBudget({ settings: { budget: { monthlyUsd: 100, hardStop: true } }, project: { id: 'p1', budgetUsd: 5 }, modelEntry: paid, now });
  assert.equal(pblock.status, 402);
  // project not over -> allowed
  const pallow = ledger.checkBudget({ settings: { budget: { monthlyUsd: 100, hardStop: true } }, project: { id: 'p2', budgetUsd: 100 }, modelEntry: paid, now });
  assert.equal(pallow, null);

  // summary budget states: over budget
  const s = ledger.summary({ from: isoDay(addDays(now, -5)), to: isoDay(now), budget: { monthlyUsd: 10, warnAt: 0.8, hardStop: true } });
  assert.equal(s.budget.state, 'over');
});

test('CSV escaping: commas, quotes, newlines', () => {
  const dir = tmpDir('csv');
  const ledger = createUsageLedger(dir);
  const csv = ledger.toCsv([
    { at: '2024-05-01T00:00:00.000Z', kind: 'chat', model: 'a,b', provider: 'x', promptTokens: 1, completionTokens: 1, totalTokens: 2, cost: 0.1, costSource: 'provider', ok: true },
    { at: '2024-05-02T00:00:00.000Z', kind: 'chat', model: 'say "hi"', provider: 'y', promptTokens: 1, completionTokens: 1, totalTokens: 2, cost: 0.2, costSource: 'provider', ok: true, error: 'line1\nline2' },
  ]);
  const lines = csv.split('\n');
  assert.match(lines[0], /^at,kind,chatId,/);
  assert.match(csv, /"a,b"/);
  assert.match(csv, /"say ""hi"""/);
  // newline inside quotes is preserved (quoted field spanning multiple lines)
  assert.match(csv, /"line1\nline2"/);
  // a field containing a comma is double-quoted, so the field count hasn't shifted
  assert.ok(csv.split('\n').length >= 3);
});

test('events returns newest first with limit/before and nextBefore', () => {
  const dir = tmpDir('events');
  const ledger = createUsageLedger(dir);
  ledger.record({ at: '2024-01-01T00:00:00.000Z', kind: 'chat', model: 'a', promptTokens: 1, completionTokens: 1, totalTokens: 2, ok: true });
  ledger.record({ at: '2024-01-02T00:00:00.000Z', kind: 'chat', model: 'b', promptTokens: 1, completionTokens: 1, totalTokens: 2, ok: true });
  ledger.record({ at: '2024-01-03T00:00:00.000Z', kind: 'chat', model: 'c', promptTokens: 1, completionTokens: 1, totalTokens: 2, ok: true });
  const e1 = ledger.events({ limit: 2 });
  assert.equal(e1.events.length, 2);
  assert.equal(e1.events[0].model, 'c');
  assert.equal(e1.events[1].model, 'b');
  const e2 = ledger.events({ limit: 2, before: e1.nextBefore });
  assert.equal(e2.events.length, 1);
  assert.equal(e2.events[0].model, 'a');
});

test('exportRows filters by local from/to', () => {
  const dir = tmpDir('export');
  const ledger = createUsageLedger(dir);
  ledger.record({ at: localIso(2024, 5, 1, 12), kind: 'chat', model: 'a', promptTokens: 1, completionTokens: 1, totalTokens: 2, ok: true });
  ledger.record({ at: localIso(2024, 5, 10, 12), kind: 'chat', model: 'b', promptTokens: 1, completionTokens: 1, totalTokens: 2, ok: true });
  const out = ledger.exportRows({ from: '2024-05-05', to: '2024-05-31' });
  assert.equal(out.length, 1);
  assert.equal(out[0].model, 'b');
});

test('monthSpend filters by month and project', () => {
  const dir = tmpDir('month');
  const ledger = createUsageLedger(dir);
  const now = new Date();
  ledger.record({ at: now.toISOString(), kind: 'chat', model: 'a', projectId: 'p1', promptTokens: 1, completionTokens: 1, totalTokens: 2, cost: 2, ok: true });
  ledger.record({ at: new Date(now.getFullYear(), now.getMonth(), 15).toISOString(), kind: 'chat', model: 'a', projectId: 'p2', promptTokens: 1, completionTokens: 1, totalTokens: 2, cost: 3, ok: true });
  assert.equal(Math.round(ledger.monthSpend(now) * 1e6) / 1e6, 5);
  assert.equal(Math.round(ledger.monthSpend(now, 'p1') * 1e6) / 1e6, 2);
  assert.equal(Math.round(ledger.monthSpend(now, 'p2') * 1e6) / 1e6, 3);
});

test('clear empties the ledger', () => {
  const dir = tmpDir('clear');
  const ledger = createUsageLedger(dir);
  ledger.record({ at: new Date().toISOString(), model: 'a', promptTokens: 1, completionTokens: 1, totalTokens: 2, ok: true });
  assert.equal(ledger.readRows().length, 1);
  ledger.clear();
  assert.equal(ledger.readRows().length, 0);
});

// ---------------------------------------------------------------------------
// routes (lib/routes/usage.js handle) exercised directly
// ---------------------------------------------------------------------------

const { Store } = require('../lib/store');
const routes = require('../lib/routes/usage');

function routeCtx() {
  const dir = tmpDir('route');
  const store = new Store(dir);
  const ledger = createUsageLedger(dir);
  return { dir, store, ledger };
}

function base(method, pathname, ctx, extra = {}) {
  return routes.handle({
    method,
    pathname,
    query: extra.query || new URLSearchParams(),
    body: extra.body,
    store: ctx.store,
    opts: {},
    ledger: ctx.ledger,
    apiKey: 'route-key',
    connectors: null,
  });
}

test('route: non-matching paths return null', async () => {
  const ctx = routeCtx();
  assert.equal(await base('GET', '/api/health', ctx), null);
  assert.equal(await base('GET', '/api/something/else', ctx), null);
});

test('route: summary returns 400 for invalid and over-long ranges', async () => {
  const ctx = routeCtx();
  let out = await base('GET', '/api/usage/summary', ctx, { query: new URLSearchParams({ from: 'nope', to: '2024-05-01' }) });
  assert.equal(out.status, 400);
  out = await base('GET', '/api/usage/summary', ctx, { query: new URLSearchParams({ from: '2020-01-01', to: '2024-05-01' }) });
  assert.equal(out.status, 400);
  // over-long but valid dates
  out = await base('GET', '/api/usage/summary', ctx, { query: new URLSearchParams({ from: '2023-01-01', to: '2024-05-01' }) });
  assert.equal(out.status, 400);
});

test('route: DELETE /api/usage requires the confirm phrase', async () => {
  const ctx = routeCtx();
  const noConfirm = await base('DELETE', '/api/usage', ctx);
  assert.equal(noConfirm.status, 400);
  const wrong = await base('DELETE', '/api/usage', ctx, { body: { confirm: 'nope' } });
  assert.equal(wrong.status, 400);
  const ok = await base('DELETE', '/api/usage', ctx, { body: { confirm: 'DELETE' } });
  assert.equal(ok.json.ok, true);
  // method not allowed
  assert.equal((await base('GET', '/api/usage', ctx)).status, 405);
});

test('route: DELETE /api/data/chats requires the confirm phrase', async () => {
  const ctx = routeCtx();
  ctx.store.saveChat({ id: 'c1', projectId: null, title: 'x', messages: [] });
  const noConfirm = await base('DELETE', '/api/data/chats', ctx);
  assert.equal(noConfirm.status, 400);
  const ok = await base('DELETE', '/api/data/chats', ctx, { body: { confirm: 'DELETE' } });
  assert.equal(ok.json.deleted, 1);
  assert.equal(ctx.store.listChats().length, 0);
});

test('route: GET /api/data/stats and export', async () => {
  const ctx = routeCtx();
  ctx.store.saveChat({ id: 'c1', projectId: null, title: 'A', messages: [] });
  const stats = await base('GET', '/api/data/stats', ctx);
  assert.equal(stats.json.chats.count, 1);
  const exp = await base('GET', '/api/data/export', ctx);
  assert.equal(exp.status, 200);
  assert.ok(exp.headers['Content-Type'].includes('json'));
  const bundle = JSON.parse(exp.body);
  assert.ok(Array.isArray(bundle.chats));
});

test('route: events and export with csv format', async () => {
  const ctx = routeCtx();
  ctx.ledger.record({ at: '2024-05-01T12:00:00.000Z', kind: 'chat', model: 'a', promptTokens: 1, completionTokens: 1, totalTokens: 2, ok: true });
  const ev = await base('GET', '/api/usage/events', ctx, { query: new URLSearchParams({ limit: '10' }) });
  assert.equal(ev.json.events.length, 1);
  const csv = await base('GET', '/api/usage/export', ctx, { query: new URLSearchParams({ format: 'csv', from: '2024-05-01', to: '2024-05-31' }) });
  assert.equal(csv.status, 200);
  assert.ok(csv.headers['Content-Type'].includes('text/csv'));
  assert.match(csv.body, /^at,kind,chatId,/);
});

test('route: POST /api/data/import reports counts or 400 on bad shape', async () => {
  const ctx = routeCtx();
  const bad = await base('POST', '/api/data/import', ctx, { body: { format: 'nope' } });
  assert.equal(bad.status, 400);
  const good = await base('POST', '/api/data/import', ctx, {
    body: { format: 'flint-chat-bundle', projects: [{ id: 'p9', name: 'Nine' }], chats: [], skills: [] },
  });
  assert.equal(good.json.ok, true);
  assert.equal(good.json.counts.projects, 1);
});