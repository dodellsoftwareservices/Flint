'use strict';

// Hardening regression tests: mid-stream client aborts, CORS/origin policy,
// swarm repo validation, settings validation, mid-stream upstream errors and
// empty upstream replies.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { startApp, API_KEY, parseSSE } = require('./helpers');

let ctx;

before(async () => {
  ctx = await startApp();
  await ctx.api('PUT', '/api/settings', { apiKey: API_KEY });
});

after(async () => {
  if (ctx) await ctx.close();
});

// Raw node:http request so the test can destroy the socket mid-stream.
function rawPost(port, path, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path, method: 'POST', headers },
      (res) => resolve({ req, res })
    );
    req.on('error', reject);
    req.write(JSON.stringify(body));
    req.end();
  });
}

// Resolves once the raw response has delivered an SSE 'delta' event with the
// given text. Keeps consuming data so the connection stays healthy.
function waitForDelta(res, text) {
  return new Promise((resolve, reject) => {
    let buf = '';
    const onData = (c) => {
      buf += c;
      let idx;
      while ((idx = buf.indexOf('\n\n')) !== -1) {
        const block = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const data = block.split('\n').find((l) => l.startsWith('data:'));
        if (!data) continue;
        const trimmed = data.slice(5).trim();
        if (trimmed === '[DONE]') continue;
        let parsed;
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          continue;
        }
        const parsedText = parsed && parsed.text;
        const deltaText = parsed && parsed.choices && parsed.choices[0] && parsed.choices[0].delta && parsed.choices[0].delta.content;
        const gotText = parsedText || deltaText;
        if (gotText === text) {
          res.removeListener('data', onData);
          resolve();
          return;
        }
      }
    };
    res.on('data', onData);
    res.once('error', reject);
    res.once('end', () => reject(new Error('response ended before delta arrived')));
  });
}

// Sleep helper.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// 1) Mid-stream abort: the server must save what it already received, mark it
//    stopped, and tear down the upstream connection.
// ---------------------------------------------------------------------------
test('mid-stream abort saves partial content with stopped=true and closes upstream', async () => {
  const beforeCount = ctx.mock.requests.length;

  const chat = await ctx.api('POST', '/api/chats', { title: 'abort test' });
  const cid = chat.json.chat.id;

  const { res } = await rawPost(
    ctx.port,
    `/api/chats/${cid}/messages`,
    { content: 'hi', model: 'slow-model' },
    { 'Content-Type': 'application/json' }
  );
  assert.equal(res.statusCode, 200);

  // Mock sends its 'Hello' chunk immediately; wait for the app to relay it.
  await waitForDelta(res, 'Hello');

  // Kill the client socket; the server must notice and stop the upstream.
  res.socket.destroy();

  // Upstream connection must be torn down by the server (not by us): the
  // mock's response 'close' must fire while it is still mid-stream.
  const deadline = Date.now() + 1500;
  while (ctx.mock.streamAborted === 0 && Date.now() < deadline) {
    await sleep(20);
  }
  assert.ok(ctx.mock.streamAborted > 0,
    'mock /chat/completions response should have been closed by the server mid-stream');

  // The saved assistant message must be exactly what arrived before the abort.
  const got = await ctx.api('GET', `/api/chats/${cid}`);
  assert.equal(got.status, 200);
  const assistant = got.json.chat.messages.filter((m) => m.role === 'assistant');
  assert.equal(assistant.length, 1);
  assert.equal(assistant[0].content, 'Hello');
  assert.equal(assistant[0].stopped, true);

  // One completion request reached the mock, and it asked for the slow model.
  const afterCount = ctx.mock.requests.length;
  assert.equal(afterCount, beforeCount + 1);
  const completion = ctx.mock.completions[ctx.mock.completions.length - 1];
  assert.equal(completion.body.model, 'slow-model');
});

// ---------------------------------------------------------------------------
// 2) + 3) Origin policy: opaque and cross-port origins are rejected.
// ---------------------------------------------------------------------------
test('Origin: null is rejected with 403', async () => {
  const res = await ctx.api('GET', '/api/settings', undefined, { Origin: 'null' });
  assert.equal(res.status, 403);
  assert.equal(res.json.error, 'forbidden');
});

test('Origin on a different port of the same host is rejected with 403', async () => {
  const res = await ctx.api('GET', '/api/settings', undefined, {
    Origin: 'http://127.0.0.1:1',
  });
  assert.equal(res.status, 403);
  assert.equal(res.json.error, 'forbidden');
});

// ---------------------------------------------------------------------------
// 4) Sec-Fetch-Site: cross-site is rejected, same-origin is allowed.
// ---------------------------------------------------------------------------
test('Sec-Fetch-Site: cross-site rejected; same-origin allowed', async () => {
  const cross = await ctx.api('GET', '/api/settings', undefined, {
    'Sec-Fetch-Site': 'cross-site',
  });
  assert.equal(cross.status, 403);
  assert.equal(cross.json.error, 'forbidden');

  const same = await ctx.api('GET', '/api/settings', undefined, {
    'Sec-Fetch-Site': 'same-origin',
  });
  assert.equal(same.status, 200);
});

// ---------------------------------------------------------------------------
// 5) Swarm endpoints reject repos that are not in the config.
// ---------------------------------------------------------------------------
test('swarm endpoints reject an unknown repo with 400/unknown repo', async () => {
  for (const ep of ['status', 'landed', 'parked', 'activity']) {
    const res = await ctx.api('GET', `/api/swarm/${ep}?repo=${encodeURIComponent('/not/a/known/repo')}`);
    assert.equal(res.status, 400, `${ep} should be 400`);
    assert.equal(res.json.error, 'unknown repo', `${ep} error`);
  }
});

// ---------------------------------------------------------------------------
// 6) PUT /api/settings flintRoot validation.
// ---------------------------------------------------------------------------
test('PUT /api/settings flintRoot: invalid path 400, empty string 200', async () => {
  const bad = await ctx.api('PUT', '/api/settings', { flintRoot: '/definitely/not/here' });
  assert.equal(bad.status, 400);

  const ok = await ctx.api('PUT', '/api/settings', { flintRoot: '' });
  assert.equal(ok.status, 200);
});

// ---------------------------------------------------------------------------
// 7) Mid-stream upstream error: 'error' + 'done' SSE events, partial content
//    saved with the upstream error message.
// ---------------------------------------------------------------------------
test('mid-stream upstream error emits error+done and saves partial content with error', async () => {
  const chat = await ctx.api('POST', '/api/chats', { title: 'err test' });
  const cid = chat.json.chat.id;

  const res = await fetch(`http://127.0.0.1:${ctx.port}/api/chats/${cid}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: 'hi', model: 'err-model' }),
  });
  assert.equal(res.status, 200);
  const events = await res.text().then(parseSSE);

  const errorEvent = events.find((e) => e.event === 'error');
  assert.ok(errorEvent, 'must emit an error event');
  assert.equal(errorEvent.data.message, 'boom');

  const doneEvent = events.find((e) => e.event === 'done');
  assert.ok(doneEvent, 'must emit a done event');
  assert.equal(doneEvent.data.message.content, 'Par');
  assert.equal(doneEvent.data.message.error, 'boom');

  // The partial assistant message is persisted with the error attached.
  const got = await ctx.api('GET', `/api/chats/${cid}`);
  const assistant = got.json.chat.messages.filter((m) => m.role === 'assistant');
  assert.equal(assistant.length, 1);
  assert.equal(assistant[0].content, 'Par');
  assert.equal(assistant[0].error, 'boom');
});

// ---------------------------------------------------------------------------
// 8) Empty upstream reply: an error event, and no assistant message saved.
// ---------------------------------------------------------------------------
test('empty upstream reply emits error and saves no assistant message', async () => {
  const chat = await ctx.api('POST', '/api/chats', { title: 'empty test' });
  const cid = chat.json.chat.id;

  const res = await fetch(`http://127.0.0.1:${ctx.port}/api/chats/${cid}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: 'hi', model: 'empty-model' }),
  });
  assert.equal(res.status, 200);
  const events = await res.text().then(parseSSE);

  const errorEvent = events.find((e) => e.event === 'error');
  assert.ok(errorEvent, 'must emit an error event');

  const got = await ctx.api('GET', `/api/chats/${cid}`);
  const assistant = got.json.chat.messages.filter((m) => m.role === 'assistant');
  assert.equal(assistant.length, 0);
});