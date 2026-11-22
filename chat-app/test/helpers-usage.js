'use strict';

// Tiny mock for /api/account's two upstream calls (GET <base>/key and
// GET <base>/credits). Returns a `fetchImpl` that the account module can use,
// plus a `requests` log and helpers to change behaviour between calls.

function makeResponse(status, data) {
  return {
    status,
    async json() {
      return data;
    },
  };
}

// opts:
//   keyStatus  (default 200), keyData  (default a full /key body)
//   creditsStatus (default 200), creditsData (default a full /credits body)
// Returns { fetchImpl, requests, setKey, setCredits }.
function startAccountMock(opts = {}) {
  let keyStatus = opts.keyStatus != null ? opts.keyStatus : 200;
  let keyData = opts.keyData != null ? opts.keyData : {
    data: {
      label: 'Test User',
      is_free_tier: false,
      limit: 100,
      limit_remaining: 90,
      usage: 10,
      usage_daily: [ { date: '2024-01-01', total_tokens: 10, total_cost: 0.1 } ],
      usage_weekly: [ { date: '2024-01-01', total_tokens: 70, total_cost: 0.7 } ],
      usage_monthly: [ { date: '2024-01-01', total_tokens: 300, total_cost: 3 } ],
    },
  };
  let creditsStatus = opts.creditsStatus != null ? opts.creditsStatus : 200;
  let creditsData = opts.creditsData != null ? opts.creditsData : {
    data: { total_credits: 10, total_usage: 2.5 },
  };

  const requests = [];

  const fetchImpl = async (url, init = {}) => {
    const href = String(url);
    requests.push({ url: href, headers: init.headers || {} });
    if (href.includes('/key')) {
      return makeResponse(keyStatus, keyData);
    }
    if (href.includes('/credits')) {
      return makeResponse(creditsStatus, creditsData);
    }
    return makeResponse(404, { error: { message: 'not found' } });
  };

  fetchImpl.resetRequests = () => { requests.length = 0; };

  return {
    fetchImpl,
    requests,
    get requestsCount() { return requests.length; },
    setKey(status, data) { keyStatus = status; if (data !== undefined) keyData = data; },
    setCredits(status, data) { creditsStatus = status; if (data !== undefined) creditsData = data; },
  };
}

module.exports = { startAccountMock };