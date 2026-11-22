'use strict';

// E1 integration glue (backend): one ledger per server, budget checks, model
// pricing estimates for non-OpenRouter connectors, and a rate-limited ledger
// recorder that never throws. Kept separate from lib/usage.js (which is the
// pure ledger, already tested) and from the route modules so the chat route
// does not have to know about HTTP.
//
// Node 24 built-ins only.

const fs = require('node:fs');
const path = require('node:path');

const { createUsageLedger } = require('./usage');

const BACKFILL_MS = 1000; // fire-and-forget delay so listen() is never blocked
const RATE_LIMIT_MS = 150; // max 1 ledger write / 150 ms per chat request

// ---------------------------------------------------------------------------
// ledger

function createMonitor(dataDir, opts = {}) {
  const ledger = createUsageLedger(dataDir);
  const projectFile = path.join(dataDir, 'projects.json');

  // Backfill exactly once (marker file), on a timer so listen() stays fast.
  let backfillTimer = null;
  const startBackfill = () => {
    if (backfillTimer) return;
    backfillTimer = setTimeout(() => {
      backfillTimer = null;
      try {
        const store = (opts && opts.store) || null;
        const chats = store && typeof store.listChats === 'function' ? store.listChats() : null;
        ledger.backfillOnce(chats ? () => chats : null);
      } catch {
        // best effort — never throws, never fails the server
      }
    }, BACKFILL_MS).unref();
  };
  startBackfill();

  // Read the projects list defensively (used for project budget resolution).
  const readProjects = () => {
    try {
      const list = JSON.parse(fs.readFileSync(projectFile, 'utf8'));
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  };

  let lastRecordAt = 0;
  const record = (ev) => {
    const now = Date.now();
    if (now - lastRecordAt < RATE_LIMIT_MS) return; // burst guard; never throws
    lastRecordAt = now;
    try {
      const project = ev.projectId && typeof ev.projectId === 'string'
        ? readProjects().find((p) => p && p.id === ev.projectId) || null
        : null;
      const budget = ev.budget || {};
      const block = ledger.checkBudget({
        settings: ev.settings || null,
        project,
        modelEntry: ev.modelEntry || null,
        now,
      });
      if (block && budget.enforce !== false) return { blocked: block };
      ledger.record(ev);
      return null;
    } catch {
      return null; // a ledger failure never fails the chat
    }
  };

  return {
    ledger,
    record,
  };
}

// ---------------------------------------------------------------------------
// pricing estimates

// Per-million token prices from the model list; falls back to the module-level
// copy used by the models list cache so an unknown connector model still gets
// an estimate.
let PRICE_INDEX = {}; // model id -> { prompt, completion } (per million USD)

function setPriceIndex(index) {
  if (index && typeof index === 'object') PRICE_INDEX = index;
}

function priceFor(modelId) {
  if (!modelId) return null;
  const id = String(modelId);
  const direct = PRICE_INDEX[id];
  if (direct && (direct.prompt != null || direct.completion != null)) return direct;
  // 'conn:uid:model' → try the bare upstream id in the index
  const m = /^conn:[^:]+:(.+)$/.exec(id);
  if (m && PRICE_INDEX[m[1]]) return PRICE_INDEX[m[1]];
  return null;
}

function estimateCost({ model, promptTokens, completionTokens, reasoningTokens }) {
  const p = priceFor(model);
  const prompt = Number.isFinite(Number(promptTokens)) ? Number(promptTokens) : 0;
  const completion = Number.isFinite(Number(completionTokens)) ? Number(completionTokens) : 0;
  const reasoning = Number.isFinite(Number(reasoningTokens)) ? Number(reasoningTokens) : 0;
  if (!p) return 0; // (runtime) no prices known → 0 / 'estimated'
  const perM = 1e6;
  const usd =
    (prompt * (p.prompt || 0)) / perM +
    ((completion + reasoning) * (p.completion || 0)) / perM;
  return Math.round(usd * 1e6) / 1e6;
}

module.exports = {
  createMonitor,
  setPriceIndex,
  estimateCost,
  priceFor,
  BACKFILL_MS,
};