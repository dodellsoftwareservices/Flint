'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

const { startApp, MODELS } = require('./helpers');
const { getModel, mapModel } = require('../lib/openrouter');

let ctx;

before(async () => {
  ctx = await startApp();
});

after(async () => {
  if (ctx) await ctx.close();
});

test('GET /api/models maps entries, computes prices/free and sorts by name', async () => {
  const res = await ctx.api('GET', '/api/models');
  assert.equal(res.status, 200);
  const { models } = res.json;
  assert.ok(Array.isArray(models));
  // 7 upstream entries, 1 dropped (image-only output modalities) → 6
  assert.equal(models.length, 6);

  const byName = [...models].sort((a, b) => a.name.localeCompare(b.name));
  assert.deepEqual(models, byName, 'models must be sorted by name');

  const gpt = models.find((m) => m.id === 'openai/gpt-4o');
  assert.equal(gpt.name, 'GPT-4o');
  assert.equal(gpt.description, 'Flagship model');
  assert.equal(gpt.context_length, 128000);
  assert.equal(gpt.promptPrice, 2.5); // 0.0000025 * 1e6
  assert.equal(gpt.completionPrice, 10); // 0.00001 * 1e6
  assert.equal(gpt.free, false);
  assert.deepEqual(gpt.modalities, ['text', 'image']);

  const llama = models.find((m) => m.id.includes('llama'));
  assert.equal(llama.promptPrice, 0);
  assert.equal(llama.completionPrice, 0);
  assert.equal(llama.free, true);
  assert.deepEqual(llama.modalities, ['text']);
});

test('A1: /api/models entries carry capability flags + maxOutput/created', async () => {
  const res = await ctx.api('GET', '/api/models');
  assert.equal(res.status, 200);
  const { models } = res.json;

  const gpt = models.find((m) => m.id === 'openai/gpt-4o');
  assert.deepEqual(gpt.inputModalities, ['text', 'image']);
  assert.deepEqual(gpt.outputModalities, ['text']);
  assert.equal(gpt.supportsImages, true);
  assert.equal(gpt.supportsFiles, false);
  assert.equal(gpt.supportsAudio, false);
  assert.equal(gpt.supportsTools, true);
  assert.equal(gpt.supportsReasoning, true);
  assert.equal(gpt.maxOutput, 4096);
  assert.equal(gpt.created, 1715367049);
  // modalities remains an alias of inputModalities
  assert.deepEqual(gpt.modalities, gpt.inputModalities);

  const llama = models.find((m) => m.id.includes('llama'));
  assert.equal(llama.supportsImages, false);
  assert.equal(llama.supportsFiles, false);
  assert.equal(llama.supportsTools, false);
  assert.equal(llama.supportsReasoning, false);
  assert.equal(llama.maxOutput, null);
  assert.equal(llama.created, null);

  const gemini = models.find((m) => m.id === 'google/gemini-2.0-flash-pdf');
  assert.equal(gemini.supportsFiles, true);
  assert.equal(gemini.supportsImages, true);
  assert.equal(gemini.supportsTools, true);
  assert.equal(gemini.supportsReasoning, false);

  const claude = models.find((m) => m.id === 'anthropic/claude-3.7-sonnet');
  assert.equal(claude.maxOutput, null); // top_provider {} → null
});

test('A1: models whose outputModalities lacks text are dropped', async () => {
  const res = await ctx.api('GET', '/api/models');
  assert.equal(res.status, 200);
  const ids = res.json.models.map((m) => m.id);
  assert.ok(!ids.includes('x-ai/grok-3-image-only'));
  assert.ok(ids.includes('openai/gpt-4o'));
});

test('A1: lib/openrouter mapModel defaults when fields are missing', () => {
  const m = mapModel({ id: 'bare/model', pricing: {} });
  assert.deepEqual(m.inputModalities, ['text']);
  assert.deepEqual(m.outputModalities, ['text']);
  assert.deepEqual(m.modalities, ['text']);
  assert.equal(m.supportsImages, false);
  assert.equal(m.supportsFiles, false);
  assert.equal(m.supportsTools, false);
  assert.equal(m.supportsReasoning, false);
  assert.equal(m.maxOutput, null);
  assert.equal(m.created, null);
  assert.equal(m.free, true);
  assert.equal(m.promptPrice, 0);
});

test('A1: lib/openrouter getModel returns mapped entry or null (cached)', async () => {
  const found = await getModel('openai/gpt-4o', { openrouterBase: ctx.mock.baseUrl, dataDir: ctx.dataDir });
  assert.ok(found);
  assert.equal(found.id, 'openai/gpt-4o');
  assert.equal(found.supportsImages, true);
  assert.equal(found.maxOutput, 4096);

  const missing = await getModel('nope/does-not-exist', { openrouterBase: ctx.mock.baseUrl, dataDir: ctx.dataDir });
  assert.equal(missing, null);

  // unknown id or empty → null, never throws
  assert.equal(await getModel('', { openrouterBase: ctx.mock.baseUrl, dataDir: ctx.dataDir }), null);
  // The in-memory cache serves the list even if the upstream is now down —
  // never throws, and a known id still resolves.
  const down = await getModel('openai/gpt-4o', { openrouterBase: 'http://127.0.0.1:1', dataDir: ctx.dataDir });
  assert.ok(down && down.id === 'openai/gpt-4o', 'cache-hit survives an unreachable upstream');
  const downUnknown = await getModel('ghost/model', { openrouterBase: 'http://127.0.0.1:1', dataDir: ctx.dataDir });
  assert.equal(downUnknown, null);
});

test('GET /api/models?refresh=1 refetches from upstream', async () => {
  const beforeCount = ctx.mock.requests.filter((r) => r.path === '/models').length;
  const res = await ctx.api('GET', '/api/models?refresh=1');
  assert.equal(res.status, 200);
  const afterCount = ctx.mock.requests.filter((r) => r.path === '/models').length;
  assert.ok(afterCount > beforeCount, 'refresh must hit the upstream again');
  assert.equal(res.json.models.length, 6);
});

test('model list falls back to the on-disk cache when upstream fails', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  // Seed a disk cache, then start a second app whose mock refuses /models.
  const dataDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'flint-models-cache-'));
  fs.writeFileSync(
    path.join(dataDir, 'models-cache.json'),
    JSON.stringify({
      savedAt: Date.now(),
      models: [{ id: 'cached/model', name: 'Cached', promptPrice: 0, completionPrice: 0, free: true }],
    })
  );
  const { startMockOpenRouter } = require('./helpers');
  const { createServer } = require('../server');
  const mock = await startMockOpenRouter();
  mock.server.close(); // upstream now refuses connections
  const app = createServer({
    dataDir,
    flintRoot: ctx.flint.flintRoot,
    openrouterBase: mock.baseUrl,
    port: 0,
  });
  const { port } = await app.listen();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/models?refresh=1`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.models[0].id, 'cached/model');
  } finally {
    await app.close();
  }
});
