'use strict';

// Models route (JSON).

const { fetchModels } = require('../openrouter');

async function getModels(store, opts, forceRefresh) {
  const models = await fetchModels({
    openrouterBase: opts.openrouterBase,
    dataDir: store.dataDir,
    forceRefresh,
  });
  return { models };
}

module.exports = { getModels };