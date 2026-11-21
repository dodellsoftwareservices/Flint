'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { startApp, API_KEY } = require('./helpers');

let ctx;

before(async () => {
  ctx = await startApp();
});

after(async () => {
  if (ctx) await ctx.close();
});

test('GET /api/health returns ok', async () => {
  const res = await ctx.api('GET', '/api/health');
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, { ok: true });
});

test('settings never leak the API key', async () => {
  // Set the key via the settings API.
  const put = await ctx.api('PUT', '/api/settings', { apiKey: API_KEY, defaultModel: 'openrouter/auto' });
  assert.equal(put.status, 200);
  assert.equal(put.json.hasKey, true);
  assert.equal(put.json.keySource, 'settings');
  assert.ok(!JSON.stringify(put.json).includes(API_KEY), 'response must not contain the key');

  const get = await ctx.api('GET', '/api/settings');
  assert.equal(get.json.hasKey, true);
  assert.equal(get.json.keySource, 'settings');
  assert.ok(!JSON.stringify(get.json).includes(API_KEY), 'GET must not contain the key');

  // The stored settings file must not be world-readable (mode 0600).
  const settingsFile = path.join(ctx.dataDir, 'settings.json');
  const mode = fs.statSync(settingsFile).mode & 0o777;
  assert.equal(mode, 0o600);

  // Clearing the key with "" works and reports hasKey false.
  const cleared = await ctx.api('PUT', '/api/settings', { apiKey: '' });
  assert.equal(cleared.json.hasKey, false);
  assert.equal(cleared.json.keySource, null);
});

test('settings: keySource reports env and dotenv', async () => {
  // dotenv: write OPENROUTER_API_KEY into <flintRoot>/.env
  const dotenvFile = path.join(ctx.flint.flintRoot, '.env');
  fs.writeFileSync(dotenvFile, 'OPENROUTER_API_KEY=dotenv-key\n');
  const dotenv = await ctx.api('GET', '/api/settings');
  assert.equal(dotenv.json.keySource, 'dotenv');
  assert.equal(dotenv.json.hasKey, true);
  assert.ok(!JSON.stringify(dotenv.json).includes('dotenv-key'));
  fs.unlinkSync(dotenvFile);

  // env: OPENROUTER_API_KEY process env.
  const prev = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = 'env-key';
  try {
    const envRes = await ctx.api('GET', '/api/settings');
    assert.equal(envRes.json.keySource, 'env');
    assert.equal(envRes.json.hasKey, true);
    assert.ok(!JSON.stringify(envRes.json).includes('env-key'));
  } finally {
    if (prev === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = prev;
  }
});

test('settings: defaultModel defaults to openrouter/auto and flintRoot is reported', async () => {
  const res = await ctx.api('GET', '/api/settings');
  assert.equal(res.json.defaultModel, 'openrouter/auto');
  assert.equal(res.json.flintRoot, ctx.flint.flintRoot);
});

test('unknown /api route returns 404 JSON', async () => {
  const res = await ctx.api('GET', '/api/nope');
  assert.equal(res.status, 404);
  assert.ok(res.json && res.json.error);
});

test('errors are always { error: message }', async () => {
  const res = await ctx.api('GET', '/api/projects/not-a-uuid');
  assert.equal(res.status, 404);
  assert.deepEqual(Object.keys(res.json).sort(), ['error']);
});
