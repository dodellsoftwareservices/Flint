'use strict';

// Models route (JSON). GET /api/models — OpenRouter models plus, per C2, the
// models of every enabled `openai`-kind connector (fetched with a 4 s timeout,
// cached 60 s, failing connectors listed in `connectorErrors`).

const { fetchModels } = require('../openrouter');
const { fetchConnModels, MODELS_CACHE_MS } = require('./modelshelpers');

const memCache = new Map(); // connectorId -> { at, models: [connModel] }

// C2: { id: 'conn:<connectorId>:<modelId>', name, provider: '<connector name>',
// free: true, promptPrice: 0, completionPrice: 0, inputModalities:['text'],
// supportsTools: false, ... }
function mapConnModel(connector, raw) {
  if (!raw || typeof raw !== 'object' || !raw.id) return null;
  const id = String(raw.id);
  return {
    id: `conn:${connector.id}:${id}`,
    name: raw.name || id,
    description: raw.description || '',
    provider: connector.name,
    free: true,
    promptPrice: 0,
    completionPrice: 0,
    context_length: raw.context_length != null ? raw.context_length : null,
    modalities: ['text'],
    inputModalities: ['text'],
    outputModalities: ['text'],
    supportsImages: false,
    supportsFiles: false,
    supportsAudio: false,
    supportsTools: false,
    supportsReasoning: false,
    maxOutput: null,
    created: null,
  };
}

async function connectorModelsFor(connector) {
  const cached = memCache.get(connector.id);
  if (cached && Date.now() - cached.at < MODELS_CACHE_MS) return cached.models;
  const body = await fetchConnModels(connector);
  const data = (body && Array.isArray(body.data)) ? body.data : (Array.isArray(body) ? body : []);
  const models = data.map((m) => mapConnModel(connector, m)).filter(Boolean);
  memCache.set(connector.id, { at: Date.now(), models });
  return models;
}

async function getModels(store, opts, forceRefresh, ctx = {}) {
  const { connectors } = ctx || {};
  const models = await fetchModels({ openrouterBase: opts.openrouterBase, dataDir: store.dataDir, forceRefresh });

  const connOut = [];
  const connectorErrors = [];
  if (connectors) {
    const openaiConnectors = (connectors.all ? connectors.all() : []).filter(
      (c) => c.kind === 'openai' && c.enabled !== false
    );
    await Promise.all(openaiConnectors.map(async (c) => {
      try {
        const ms = await connectorModelsFor(c);
        connOut.push(...ms);
      } catch (err) {
        connectorErrors.push({ id: c.id, name: c.name, error: (err && err.message) || String(err) });
      }
    }));
  }

  // OpenRouter models gain provider "OpenRouter" (C2) — only when there are
  // connector models to group by provider, matching the frontend grouping rule.
  const withProvider = connOut.length
    ? models.map((m) => (m.provider ? m : { ...m, provider: 'OpenRouter' }))
    : models;

  const resp = { models: withProvider.concat(connOut) };
  if (connectorErrors.length) resp.connectorErrors = connectorErrors;
  return resp;
}

// Clear the connector-models in-memory cache (used in tests).
function clearConnModelCache() {
  memCache.clear();
}

module.exports = { getModels, mapConnModel, connectorModelsFor, clearConnModelCache, CONN_MODELS_CACHE_MS: MODELS_CACHE_MS };
