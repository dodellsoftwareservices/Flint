'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

const { startApp, API_KEY, parseSSE } = require('./helpers');

let ctx;

before(async () => {
  ctx = await startApp();
  // Make sure the mock accepts our key.
  await ctx.api('PUT', '/api/settings', { apiKey: API_KEY });
});

after(async () => {
  if (ctx) await ctx.close();
});

test('chat CRUD + projectId=none filter', async () => {
  // Create a project + one chat inside it.
  const proj = await ctx.api('POST', '/api/projects', { name: 'P' });
  const pid = proj.json.project.id;

  const inProject = await ctx.api('POST', '/api/chats', { projectId: pid, title: 'in project' });
  assert.equal(inProject.status, 201);
  assert.equal(inProject.json.chat.projectId, pid);
  assert.equal(inProject.json.chat.title, 'in project');
  assert.deepEqual(inProject.json.chat.messages, []);

  const standalone = await ctx.api('POST', '/api/chats', { title: 'standalone' });
  assert.equal(standalone.status, 201);
  assert.equal(standalone.json.chat.projectId, null);
  assert.equal(standalone.json.chat.title, 'standalone');

  const defaultTitle = await ctx.api('POST', '/api/chats', {});
  assert.equal(defaultTitle.status, 201);
  assert.equal(defaultTitle.json.chat.title, 'New chat');

  // list all
  const all = await ctx.api('GET', '/api/chats');
  assert.equal(all.status, 200);
  assert.ok(Array.isArray(all.json.chats));
  assert.equal(all.json.chats.length, 3);
  for (const c of all.json.chats) {
    assert.ok(!('messages' in c), 'list must not include messages');
    assert.equal(typeof c.messageCount, 'number');
  }
  // newest updatedAt first
  const times = all.json.chats.map((c) => c.updatedAt);
  assert.deepEqual(times, [...times].sort().reverse());

  // projectId=none filter
  const none = await ctx.api('GET', '/api/chats?projectId=none');
  assert.equal(none.json.chats.length, 2);
  assert.ok(none.json.chats.every((c) => c.projectId === null));

  // projectId filter
  const only = await ctx.api('GET', `/api/chats?projectId=${pid}`);
  assert.equal(only.json.chats.length, 1);
  assert.equal(only.json.chats[0].projectId, pid);

  // get one
  const got = await ctx.api('GET', `/api/chats/${standalone.json.chat.id}`);
  assert.equal(got.status, 200);
  assert.deepEqual(got.json.chat.messages, []);

  // update title/model/projectId
  const updated = await ctx.api('PUT', `/api/chats/${standalone.json.chat.id}`, {
    title: 'renamed',
    model: 'openai/gpt-4o',
    projectId: pid,
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.json.chat.title, 'renamed');
  assert.equal(updated.json.chat.model, 'openai/gpt-4o');
  assert.equal(updated.json.chat.projectId, pid);

  // empty title → 400
  const bad = await ctx.api('PUT', `/api/chats/${standalone.json.chat.id}`, { title: ' ' });
  assert.equal(bad.status, 400);

  // 404s
  const missing = await ctx.api('GET', '/api/chats/not-a-uuid');
  assert.equal(missing.status, 404);

  // delete
  const del = await ctx.api('DELETE', `/api/chats/${defaultTitle.json.chat.id}`);
  assert.equal(del.status, 200);
  assert.deepEqual(del.json, { ok: true });
  const gone = await ctx.api('GET', `/api/chats/${defaultTitle.json.chat.id}`);
  assert.equal(gone.status, 404);
});

test('POST /api/chats/:id/messages streams and persists the assistant message', async () => {
  const chat = await ctx.api('POST', '/api/chats', { title: 'New chat' });
  const cid = chat.json.chat.id;

  const res = await fetch(`http://127.0.0.1:${ctx.port}/api/chats/${cid}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: 'Hello there, model!' }),
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/event-stream/);

  const events = await res.text().then(parseSSE);

  // event order: start, delta x3, reasoning, done
  assert.equal(events[0].event, 'start');
  assert.equal(events[0].data.model, 'openrouter/auto'); // chat.model empty → default
  const userMessage = events[0].data.userMessage;
  assert.equal(userMessage.role, 'user');
  assert.equal(userMessage.content, 'Hello there, model!');

  const deltas = events.filter((e) => e.event === 'delta');
  assert.deepEqual(deltas.map((d) => d.data.text), ['Hello', ' world', '!']);
  const reasoning = events.filter((e) => e.event === 'reasoning');
  assert.equal(reasoning.length, 1);
  assert.equal(reasoning[0].data.text, 'thinking hard');

  assert.equal(events[events.length - 1].event, 'done');
  const done = events[events.length - 1].data;
  const assistant = done.message;
  assert.equal(assistant.role, 'assistant');
  assert.equal(assistant.content, 'Hello world!');
  assert.equal(assistant.model, 'openrouter/auto');
  assert.deepEqual(assistant.usage, {
    prompt_tokens: 12,
    completion_tokens: 9,
    total_tokens: 21,
    cost: 0.00123,
  });
  assert.equal(done.chat.messageCount, 2);
  assert.ok(!('messages' in done.chat));

  // The chat is persisted with the user + assistant messages.
  const got = await ctx.api('GET', `/api/chats/${cid}`);
  assert.equal(got.json.chat.messages.length, 2);
  assert.equal(got.json.chat.messages[0].role, 'user');
  assert.equal(got.json.chat.messages[1].role, 'assistant');
  assert.equal(got.json.chat.messages[1].content, 'Hello world!');
  assert.deepEqual(got.json.chat.messages[1].usage, {
    prompt_tokens: 12,
    completion_tokens: 9,
    total_tokens: 21,
    cost: 0.00123,
  });

  // Title was auto-set from the first message (first 60 chars).
  assert.equal(got.json.chat.title, 'Hello there, model!');
});

test('title auto-set truncates to 60 chars on one line', async () => {
  const chat = await ctx.api('POST', '/api/chats', { title: 'New chat' });
  const cid = chat.json.chat.id;
  const long = `line1\nline2 ${'x'.repeat(100)}`;
  await ctx.api('POST', `/api/chats/${cid}/messages`, { content: long });
  const got = await ctx.api('GET', `/api/chats/${cid}`);
  const title = got.json.chat.title;
  assert.ok(!title.includes('\n'), 'title must be a single line');
  assert.ok(title.length <= 60);
});

test('system message includes project instructions and <file name=...>', async () => {
  const proj = await ctx.api('POST', '/api/projects', {
    name: 'Context',
    instructions: 'Follow the style guide.',
  });
  const pid = proj.json.project.id;
  await ctx.api('POST', `/api/projects/${pid}/files`, {
    name: 'guide.txt',
    content: 'Use tabs.',
  });

  const chat = await ctx.api('POST', '/api/chats', { projectId: pid, title: 'New chat' });
  const cid = chat.json.chat.id;

  const res = await fetch(`http://127.0.0.1:${ctx.port}/api/chats/${cid}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: 'hi' }),
  });
  await res.text();

  const completion = ctx.mock.completions[ctx.mock.completions.length - 1];
  const messages = completion.body.messages;
  const system = messages.find((m) => m.role === 'system');
  assert.ok(system, 'a system message must be present');
  assert.ok(system.content.includes('Follow the style guide.'));
  assert.ok(system.content.includes('<file name="guide.txt">\nUse tabs.\n</file>'));
  assert.equal(messages[messages.length - 1].content, 'hi');

  // Request shape checks.
  assert.equal(completion.body.stream, true);
  assert.deepEqual(completion.body.usage, { include: true });
  assert.equal(completion.headers['content-type'], 'application/json');
  assert.equal(completion.headers['x-title'], 'Flint Chat');
  assert.equal(completion.headers.authorization, `Bearer ${API_KEY}`);
});

test('empty content → 400; missing chat → 404; no key → 400', async () => {
  // 404 first
  const missing = await ctx.api('POST', '/api/chats/00000000-0000-4000-8000-000000000000/messages', {
    content: 'hi',
  });
  assert.equal(missing.status, 404);

  const chat = await ctx.api('POST', '/api/chats', {});
  const cid = chat.json.chat.id;

  // empty content → 400
  const empty = await ctx.api('POST', `/api/chats/${cid}/messages`, { content: '   ' });
  assert.equal(empty.status, 400);

  // no key → 400
  await ctx.api('PUT', '/api/settings', { apiKey: '' });
  const noKey = await ctx.api('POST', `/api/chats/${cid}/messages`, { content: 'hi' });
  assert.equal(noKey.status, 400);
  assert.equal(noKey.json.error, 'No OpenRouter API key set');
  await ctx.api('PUT', '/api/settings', { apiKey: API_KEY });

  // no user message persisted for the failed attempts
  const got = await ctx.api('GET', `/api/chats/${cid}`);
  assert.equal(got.json.chat.messages.length, 0);
});

test('upstream 401 → error event and no assistant message saved', async () => {
  const chat = await ctx.api('POST', '/api/chats', { title: 'New chat' });
  const cid = chat.json.chat.id;

  // Set a bad key so the mock upstream returns 401 JSON { error: { message: 'bad key' } }.
  await ctx.api('PUT', '/api/settings', { apiKey: 'bad' });
  try {
    const res = await fetch(`http://127.0.0.1:${ctx.port}/api/chats/${cid}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'hi', model: 'any/model' }),
    });
    assert.equal(res.status, 200); // 200 SSE even on upstream error
    const events = await res.text().then(parseSSE);
    const errorEvent = events.find((e) => e.event === 'error');
    assert.ok(errorEvent, 'must emit an error event');
    assert.equal(errorEvent.data.message, 'bad key'); // upstream's error.message
  } finally {
    await ctx.api('PUT', '/api/settings', { apiKey: API_KEY });
  }

  const got = await ctx.api('GET', `/api/chats/${cid}`);
  assert.equal(got.json.chat.messages.length, 1, 'only the user message persists');
  assert.equal(got.json.chat.messages[0].role, 'user');
});

test('model from body is stored as chat.model', async () => {
  const chat = await ctx.api('POST', '/api/chats', {});
  const cid = chat.json.chat.id;
  const res = await fetch(`http://127.0.0.1:${ctx.port}/api/chats/${cid}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: 'hi', model: 'openai/gpt-4o' }),
  });
  await res.text();
  const got = await ctx.api('GET', `/api/chats/${cid}`);
  assert.equal(got.json.chat.model, 'openai/gpt-4o');
  const last = ctx.mock.completions[ctx.mock.completions.length - 1];
  assert.equal(last.body.model, 'openai/gpt-4o');
});

test('regenerate drops the trailing assistant message and answers again', async () => {
  const chat = await ctx.api('POST', '/api/chats', { title: 'New chat' });
  const cid = chat.json.chat.id;

  // First message.
  await ctx.api('POST', `/api/chats/${cid}/messages`, { content: 'first question' });
  let got = await ctx.api('GET', `/api/chats/${cid}`);
  assert.equal(got.json.chat.messages.length, 2);
  const firstAssistant = got.json.chat.messages[1];

  // Regenerate.
  const res = await fetch(`http://127.0.0.1:${ctx.port}/api/chats/${cid}/regenerate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(res.status, 200);
  const events = await res.text().then(parseSSE);
  assert.equal(events[0].event, 'start');
  assert.equal(events[0].data.userMessage.content, 'first question'); // answers last user message
  assert.equal(events[events.length - 1].event, 'done');

  got = await ctx.api('GET', `/api/chats/${cid}`);
  assert.equal(got.json.chat.messages.length, 2, 'old assistant replaced');
  assert.equal(got.json.chat.messages[1].role, 'assistant');
  assert.notEqual(got.json.chat.messages[1].id, firstAssistant.id);
});

test('delete message removes it and everything after it', async () => {
  const chat = await ctx.api('POST', '/api/chats', {});
  const cid = chat.json.chat.id;
  await ctx.api('POST', `/api/chats/${cid}/messages`, { content: 'q1' });
  await ctx.api('POST', `/api/chats/${cid}/messages`, { content: 'q2' });
  let got = await ctx.api('GET', `/api/chats/${cid}`);
  assert.equal(got.json.chat.messages.length, 4);

  const secondUser = got.json.chat.messages[2];
  const del = await ctx.api('DELETE', `/api/chats/${cid}/messages/${secondUser.id}`);
  assert.equal(del.status, 200);
  assert.equal(del.json.chat.messages.length, 2);
  assert.equal(del.json.chat.messages[1].content, 'Hello world!');

  const missing = await ctx.api('DELETE', `/api/chats/${cid}/messages/00000000-0000-4000-8000-000000000000`);
  assert.equal(missing.status, 404);
});
