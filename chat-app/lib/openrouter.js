'use strict';

// Model list + streaming chat completions against OpenRouter.
// Node 24 built-ins only: global fetch, node:fs, node:path.

const fs = require('node:fs');
const path = require('node:path');

const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes

function cacheFileFor(dataDir) {
  return path.join(dataDir, 'models-cache.json');
}

function readCache(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && Array.isArray(parsed.models)) {
      return { models: parsed.models, savedAt: parsed.savedAt || 0 };
    }
  } catch {
    // unreadable or corrupt
  }
  return null;
}

function writeCache(file, models) {
  try {
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ savedAt: Date.now(), models }, null, 2));
    fs.renameSync(tmp, file);
  } catch {
    // best effort; the in-memory cache still works
  }
}

// Model list cache: { ts, models }. Module-level so it survives across requests
// but is per-process (in-memory for 10 minutes as the spec requires).
let memCache = null;

// Maps a raw OpenRouter model entry to the spec shape (SPEC.md + A1).
function mapModel(raw) {
  const pricing = raw.pricing || {};
  const promptRaw = parseFloat(pricing.prompt);
  const completionRaw = parseFloat(pricing.completion);
  const promptPrice = Number.isFinite(promptRaw) ? promptRaw * 1e6 : 0;
  const completionPrice = Number.isFinite(completionRaw) ? completionRaw * 1e6 : 0;
  const arch = raw.architecture || {};
  const inputModalities = Array.isArray(arch.input_modalities)
    ? arch.input_modalities
    : ['text'];
  const outputModalities = Array.isArray(arch.output_modalities)
    ? arch.output_modalities
    : ['text'];
  const supportedParams = Array.isArray(raw.supported_parameters)
    ? raw.supported_parameters
    : [];
  const topProvider = raw.top_provider || {};
  const maxOutput = topProvider.max_completion_tokens != null
    ? topProvider.max_completion_tokens
    : null;
  return {
    id: raw.id || '',
    name: raw.name || raw.id || '',
    description: raw.description || '',
    context_length: raw.context_length != null ? raw.context_length : null,
    promptPrice,
    completionPrice,
    free: promptPrice === 0 && completionPrice === 0,
    modalities: inputModalities,
    inputModalities,
    outputModalities,
    supportsImages: inputModalities.includes('image'),
    supportsFiles: inputModalities.includes('file'),
    supportsAudio: inputModalities.includes('audio'),
    supportsTools: supportedParams.includes('tools'),
    supportsReasoning: supportedParams.includes('reasoning'),
    maxOutput,
    created: raw.created != null ? raw.created : null,
  };
}

/**
 * Fetch the model list. On success updates the in-memory cache (10 min TTL) and
 * writes the disk cache. On failure (or stale in-memory cache) falls back to the
 * disk cache, then to a stale in-memory cache, then throws.
 */
async function fetchModels({ openrouterBase, dataDir, forceRefresh = false }) {
  const now = Date.now();
  const disk = readCache(cacheFileFor(dataDir));
  const diskFresh = disk && now - disk.savedAt < CACHE_TTL_MS;

  let fresh = null;
  let freshFromNetwork = false;
  if (!memCache || now - memCache.ts >= CACHE_TTL_MS || forceRefresh) {
    try {
      const res = await fetch(`${openrouterBase}/models`);
      if (!res.ok) throw new Error(`models fetch failed: HTTP ${res.status}`);
      const body = await res.json();
      if (body && Array.isArray(body.data)) {
        // A1: models that cannot output text are dropped from the list.
        fresh = body.data
          .filter((m) => {
            const out = (m.architecture && m.architecture.output_modalities) || ['text'];
            return Array.isArray(out) ? out.includes('text') : true;
          })
          .map(mapModel)
          .sort((a, b) => a.name.localeCompare(b.name));
        memCache = { ts: now, models: fresh };
        writeCache(cacheFileFor(dataDir), fresh);
        freshFromNetwork = true;
      } else {
        throw new Error('models response had no data array');
      }
    } catch (err) {
      fresh = null;
    }
  }

  if (fresh && freshFromNetwork) return fresh;
  if (fresh && memCache && now - memCache.ts < CACHE_TTL_MS) return fresh;

  // Fallbacks: fresh disk cache, then any in-memory cache, then any disk cache.
  if (diskFresh && disk) return disk.models;
  if (memCache && Array.isArray(memCache.models)) return memCache.models;
  if (disk && Array.isArray(disk.models)) return disk.models;
  throw new Error('model list unavailable');
}

/**
 * POST <openrouterBase>/chat/completions with the given body and bearer key.
 * Returns the raw fetch Response (the caller streams the body as SSE).
 */
function streamCompletion({ openrouterBase, apiKey, body, signal }) {
  return fetch(`${openrouterBase}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'X-Title': 'Flint Chat',
    },
    body: JSON.stringify(body),
    signal,
  });
}

/**
 * A1: single-model lookup, mapped like the list and using the same cache
 * (in-memory + models-cache.json under dataDir). Never throws: returns the
 * mapped entry or null. An unknown model (e.g. the list is unavailable) yields
 * null so callers can fall back to allowing the request.
 */
async function getModel(id, { openrouterBase, dataDir }) {
  if (!id) return null;
  try {
    const models = await fetchModels({ openrouterBase, dataDir });
    return models.find((m) => m.id === id) || null;
  } catch {
    return null;
  }
}

module.exports = {
  fetchModels,
  getModel,
  streamCompletion,
  mapModel,
  CACHE_TTL_MS,
};
