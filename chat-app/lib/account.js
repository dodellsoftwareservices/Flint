'use strict';

// E1: /api/account — OpenRouter account info, fetched live with the key and
// cached 60 s keyed by a hash of the key. Never stores or logs the key itself.

const crypto = require('node:crypto');

const CACHE_MS = 60 * 1000;
const TIMEOUT_MS = 8000;

const cache = new Map(); // keyHash -> { at, value }

function hashKey(key) {
  return crypto.createHash('sha256').update(String(key)).digest('hex');
}

// Low-level JSON GET with an 8 s timeout against a mock-friendly fetch.
async function rawGet(base, pathname, apiKey, fetchImpl, timeoutMs) {
  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function') {
    throw Object.assign(new Error('no fetch implementation'), { kind: 'net' });
  }
  // Plain concatenation: new URL('/key', 'https://host/api/v1') would drop '/api/v1'.
  const url = String(base).replace(/\/+$/, '') + pathname;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await doFetch(url, {
      method: 'GET',
      signal: controller.signal,
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    });
    let data;
    try {
      data = await resp.json();
    } catch {
      data = null;
    }
    return { status: resp.status, data };
  } catch (err) {
    const aborted = err && (err.name === 'AbortError' || err.code === 'ECONNABORTED');
    const msg = aborted
      ? `Could not reach OpenRouter: timed out after ${Math.round(timeoutMs / 1000)}s`
      : `Could not reach OpenRouter: ${(err && err.message) || String(err)}`;
    throw Object.assign(new Error(msg), { kind: aborted ? 'timeout' : 'net' });
  } finally {
    clearTimeout(timer);
  }
}

// Map the /key response, tolerating missing fields.
function mapKeyResponse(data) {
  const d = data && typeof data === 'object' && data.data;
  if (!d || typeof d !== 'object') return null;
  return {
    ok: true,
    label: d.label != null ? d.label : null,
    isFreeTier: d.is_free_tier != null ? d.is_free_tier : null,
    limit: d.limit != null ? d.limit : null,
    limitRemaining: d.limit_remaining != null ? d.limit_remaining : null,
    usage: d.usage != null ? d.usage : null,
    usageDaily: d.usage_daily != null ? d.usage_daily : null,
    usageWeekly: d.usage_weekly != null ? d.usage_weekly : null,
    usageMonthly: d.usage_monthly != null ? d.usage_monthly : null,
  };
}

async function getAccount({ openrouterBase, apiKey, fetchImpl }) {
  if (!apiKey) {
    return { ok: false, error: 'No API key set', credits: null, rateLimit: null };
  }

  const key = String(apiKey);
  const h = hashKey(key);
  const cached = cache.get(h);
  if (cached && Date.now() - cached.at < CACHE_MS) return { ...cached.value, cached: true };

  const base = openrouterBase || 'https://openrouter.ai/api/v1';
  const fetchedAt = new Date().toISOString();

  let mapped = null;
  let error = null;

  // /key
  try {
    const r = await rawGet(base, '/key', key, fetchImpl, TIMEOUT_MS);
    if (r.status === 401) {
      error = 'OpenRouter returned 401';
    } else if (r.status >= 500) {
      return { ok: false, error: 'Could not reach OpenRouter: server error', credits: null, rateLimit: null, fetchedAt };
    } else {
      mapped = mapKeyResponse(r.data);
      if (!mapped) {
        error = 'Could not reach OpenRouter: bad response';
      }
    }
  } catch (err) {
    error = (err && err.message) || 'Could not reach OpenRouter';
  }

  // /credits — null if it fails or is forbidden (401/403).
  let credits = null;
  try {
    const r = await rawGet(base, '/credits', key, fetchImpl, TIMEOUT_MS);
    if (r.status === 200) {
      const d = r.data && typeof r.data === 'object' ? (r.data.data || r.data) : null;
      if (d && typeof d === 'object') {
        const total = d.total_credits != null ? Number(d.total_credits) : null;
        const used = d.total_usage != null ? Number(d.total_usage) : null;
        credits = {
          total,
          used,
          remaining: (total != null && used != null) ? total - used : null,
        };
      }
    }
  } catch {
    credits = null;
  }

  const out = {
    ok: error == null && !!mapped,
    label: mapped ? mapped.label : null,
    isFreeTier: mapped ? mapped.isFreeTier : null,
    limit: mapped ? mapped.limit : null,
    limitRemaining: mapped ? mapped.limitRemaining : null,
    usage: mapped ? mapped.usage : null,
    usageDaily: mapped ? mapped.usageDaily : null,
    usageWeekly: mapped ? mapped.usageWeekly : null,
    usageMonthly: mapped ? mapped.usageMonthly : null,
    credits,
    rateLimit: null,
    fetchedAt,
  };
  if (error) out.error = error;

  const value = { ...out };
  cache.set(h, { at: Date.now(), value });
  return { ...out, cached: false };
}

function clearAccountCache() {
  cache.clear();
}

module.exports = { getAccount, clearAccountCache, hashKey, CACHE_MS, TIMEOUT_MS };