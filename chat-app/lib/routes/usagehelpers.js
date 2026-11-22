'use strict';

// E1 helpers shared by the chat route: resolve a model entry (free flag /
// pricing) from the models-list cache, and map the regenerate flag to the
// ledger kind. Kept separate so lib/routes/chat.js stays readable.

// Resolve a model entry for `model` against the models-list cache
// (dataDir/models-cache.json, written by lib/openrouter.js fetchModels) or an
// optional explicit array. Never throws; returns null when unknown.
function modelEntryOf(model, modelEntries) {
  if (!model) return null;
  const id = String(model);
  const entries = Array.isArray(modelEntries) ? modelEntries : null;
  if (entries) return entries.find((m) => m && m.id === id) || null;
  return null;
}

// The models cache file mirrors OpenRouter's mapping (mapModel in
// lib/openrouter.js), so we can resolve free/price from disk without a
// network call.
function modelEntryFromCache(dataDir, model) {
  if (!model || !dataDir) return null;
  const fs = require('node:fs');
  const path = require('node:path');
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dataDir, 'models-cache.json'), 'utf8'));
    if (parsed && Array.isArray(parsed.models)) {
      return parsed.models.find((m) => m && m.id === String(model)) || null;
    }
  } catch {
    // unreadable or absent
  }
  return null;
}

// ledger kind for a chat stream request.
function kindLabelFor(regenerate) {
  return regenerate === true ? 'regenerate' : 'chat';
}

module.exports = {
  modelEntryOf,
  modelEntryFromCache,
  kindLabelFor,
};