'use strict';

// Shared helpers for openai-kind connector models (C2): lookup of a chat model
// id `conn:<connectorId>:<modelId>` against the shared connector store, and the
// streaming chat-completions call to <resolvedBase>/chat/completions with the
// connector's headers instead of OpenRouter.

const MODELS_CACHE_MS = 60000;
const CONN_FETCH_TIMEOUT = 4000;

function splitConnModelId(model) {
  const m = /^conn:([^:]+):(.+)$/.exec(String(model || ''));
  if (!m) return null;
  return { connectorId: m[1], modelId: m[2] };
}

function findConnModel(connectors, model) {
  const parts = splitConnModelId(model);
  if (!parts || !connectors) return null;
  const c = connectors.get(parts.connectorId);
  if (!c || c.kind !== 'openai' || c.enabled === false) return null;
  return { connector: c, modelId: parts.modelId };
}

async function fetchConnModels(connector) {
  const base = String(connector.url || '').replace(/\/+$/, '');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), CONN_FETCH_TIMEOUT);
  try {
    const res = await fetch(`${base}/models`, {
      headers: { ...(connector.headers || {}) },
      signal: ctrl.signal,
    });
    if (!res.ok) {
      if (res.status === 404 && !base.endsWith('/v1')) {
        const res2 = await fetch(`${base}/v1/models`, {
          headers: { ...(connector.headers || {}) },
          signal: ctrl.signal,
        });
        if (!res2.ok) throw new Error(`HTTP ${res2.status}`);
        return res2.json();
      }
      throw new Error(`HTTP ${res.status}`);
    }
    return res.json();
  } finally {
    clearTimeout(timer);
  }
}

// C2: POST <resolvedBase>/chat/completions with the connector's headers.
// Same streaming parser as OpenRouter; no usage:{include:true}, no X-Title,
// no OpenRouter API key.
function streamConnCompletion({ connector, modelId, body, signal }) {
  const base = String(connector.url || '').replace(/\/+$/, '');
  return fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: {
      ...(connector.headers || {}),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ ...body, model: modelId }),
    signal,
  });
}

// Resolve a chat model id against the connector store: returns
// { connector, modelId } or null.
function connModelFor(connectors, model) {
  return findConnModel(connectors, model);
}

module.exports = {
  splitConnModelId,
  findConnModel,
  connModelFor,
  fetchConnModels,
  streamConnCompletion,
  MODELS_CACHE_MS,
  CONN_FETCH_TIMEOUT,
};
