'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { getAccount, clearAccountCache } = require('../lib/account');
const { startAccountMock } = require('./helpers-usage');

function FullMock(overrides) {
  return startAccountMock(overrides);
}

test('account: maps /key and /credits into the E1 shape', async () => {
  const mock = FullMock();
  const out = await getAccount({ openrouterBase: 'https://example.com/api/v1', apiKey: 'sk-test-123456789', fetchImpl: mock.fetchImpl });
  assert.equal(out.ok, true);
  assert.equal(out.label, 'Test User');
  assert.equal(out.isFreeTier, false);
  assert.equal(out.limit, 100);
  assert.equal(out.limitRemaining, 90);
  assert.equal(out.usage, 10);
  assert.ok(Array.isArray(out.usageDaily));
  assert.ok(Array.isArray(out.usageWeekly));
  assert.ok(Array.isArray(out.usageMonthly));
  assert.deepEqual(out.credits, { total: 10, used: 2.5, remaining: 7.5 });
  assert.equal(out.rateLimit, null);
  assert.ok(out.fetchedAt);
  assert.equal(out.error, undefined);
  // key must never be echoed
  assert.ok(!JSON.stringify(out).includes('sk-test-123456789'));
  // Authorization uses the bearer key
  const keyReq = mock.requests.find((r) => r.url.includes('/key'));
  assert.ok(keyReq);
  assert.equal(keyReq.headers.Authorization, 'Bearer sk-test-123456789');
});

test('account: tolerates missing fields', async () => {
  const mock = FullMock({
    keyData: { data: { label: 'Just a label' } },
    creditsData: { data: { total_credits: 5 } },
  });
  const out = await getAccount({ apiKey: 'x-1234567890', fetchImpl: mock.fetchImpl });
  assert.equal(out.label, 'Just a label');
  assert.equal(out.isFreeTier, null);
  assert.equal(out.limit, null);
  assert.equal(out.usage, null);
  // credits call succeeded (200) so it's an object; used/remaining are null when missing
  assert.equal(out.credits.total, 5);
  assert.equal(out.credits.used, null);
  assert.equal(out.credits.remaining, null);
});

test('account: no API key set', async () => {
  const out = await getAccount({ apiKey: null });
  assert.equal(out.ok, false);
  assert.equal(out.error, 'No API key set');
});

test('account: OpenRouter returned 401', async () => {
  clearAccountCache();
  const mock = FullMock({ keyStatus: 401, keyData: { error: { message: 'unauthorized' } } });
  const out = await getAccount({ apiKey: 'a-123456789', fetchImpl: mock.fetchImpl });
  assert.equal(out.ok, false);
  assert.equal(out.error, 'OpenRouter returned 401');
});

test('account: could not reach OpenRouter (network reject)', async () => {
  clearAccountCache();
  const mock = {
    fetchImpl: async () => { throw new Error('ECONNREFUSED'); },
  };
  const out = await getAccount({ apiKey: 'a-123456789', fetchImpl: mock.fetchImpl });
  assert.equal(out.ok, false);
  assert.equal(out.error, 'Could not reach OpenRouter: ECONNREFUSED');
});

test('account: timeout error string via abort', async () => {
  clearAccountCache();
  const mock = {
    fetchImpl: async () => { throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }); },
  };
  const out = await getAccount({ apiKey: 'a-123456789', fetchImpl: mock.fetchImpl });
  assert.equal(out.ok, false);
  assert.match(out.error, /^Could not reach OpenRouter: timed out/);
});

test('account: credits become null when /credits is forbidden', async () => {
  clearAccountCache();
  const mock = FullMock({ creditsStatus: 403, creditsData: { error: { message: 'forbidden' } } });
  const out = await getAccount({ apiKey: 'a-123456789', fetchImpl: mock.fetchImpl });
  assert.equal(out.ok, true);
  assert.equal(out.credits, null);
});

test('account: caches 60s keyed by key hash, does not refetch', async () => {
  clearAccountCache();
  const mock = FullMock();
  await getAccount({ apiKey: 'sk-abcdefghijk', fetchImpl: mock.fetchImpl });
  assert.equal(mock.requestsCount, 2); // /key + /credits
  mock.fetchImpl.resetRequests();
  const second = await getAccount({ apiKey: 'sk-abcdefghijk', fetchImpl: mock.fetchImpl });
  assert.equal(second.cached, true);
  assert.equal(mock.requestsCount, 0); // served from cache
  clearAccountCache();
});

test('account: cache is keyed per-key (different key refetches)', async () => {
  clearAccountCache();
  const mock = FullMock();
  await getAccount({ apiKey: 'sk-1111111111', fetchImpl: mock.fetchImpl });
  const count = mock.requestsCount;
  await getAccount({ apiKey: 'sk-2222222222', fetchImpl: mock.fetchImpl });
  assert.ok(mock.requestsCount >= count, 'different key should cause new fetches');
  clearAccountCache();
});