'use strict';

// Search, export, duplicate, star/archive, edit-and-resend, generation
// parameters reaching upstream, and the compare stream.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

const { startApp, API_KEY, MODELS, parseSSE } = require('./helpers');

let ctx;
const plain = MODELS.map((m) => m.id).filter((id) => !/tool|loop|badargs|err|slow|empty|mcp|image-out/.test(id));

before(async () => {
  ctx = await startApp();
  await ctx.api('PUT', '/api/settings', { apiKey: API_KEY });
});
after(async () => { if (ctx) await ctx.close(); });

async function chatWith(content, extra = {}) {
  const c = (await ctx.api('POST', '/api/chats', extra)).json.chat;
  const r = await ctx.api('POST', `/api/chats/${c.id}/messages`, { content });
  assert.equal(r.status, 200);
  return { id: c.id, events: parseSSE(r.text) };
}

test('search finds titles and message text, newest first, and validates q', async () => {
  const a = await chatWith('the zebra crossing question');
  const r = await ctx.api('GET', '/api/search?q=ZEBRA');
  assert.equal(r.status, 200);
  assert.ok(r.json.results.length >= 1);
  const hit = r.json.results.find((x) => x.chatId === a.id && x.role === 'user');
  assert.ok(hit, 'message hit present');
  assert.match(hit.snippet, /zebra crossing/);
  assert.ok(hit.messageId);
  assert.equal((await ctx.api('GET', '/api/search?q=')).status, 400);
  assert.equal((await ctx.api('GET', '/api/search?q=nothing-matches-this-xyzzy')).json.results.length, 0);
});

test('export as Markdown and JSON are downloads', async () => {
  const a = await chatWith('export me please');
  const md = await ctx.api('GET', `/api/chats/${a.id}/export?format=md`);
  assert.equal(md.status, 200);
  assert.match(md.headers.get('content-disposition'), /^attachment; filename=".+\.md"$/);
  assert.match(md.text, /^# export me please/);
  assert.match(md.text, /## You\n\nexport me please/);
  assert.match(md.text, /## Assistant \(/);
  const js = await ctx.api('GET', `/api/chats/${a.id}/export?format=json`);
  assert.equal(js.json.id, a.id);
  assert.equal((await ctx.api('GET', `/api/chats/${a.id}/export?format=pdf`)).status, 400);
});

test('duplicate copies messages under new ids', async () => {
  const a = await chatWith('copy this chat');
  const d = await ctx.api('POST', `/api/chats/${a.id}/duplicate`, {});
  assert.equal(d.status, 201);
  assert.notEqual(d.json.chat.id, a.id);
  const orig = (await ctx.api('GET', `/api/chats/${a.id}`)).json.chat;
  const copy = (await ctx.api('GET', `/api/chats/${d.json.chat.id}`)).json.chat;
  assert.equal(copy.messages.length, orig.messages.length);
  assert.notEqual(copy.messages[0].id, orig.messages[0].id);
  assert.equal(copy.messages[0].content, 'copy this chat');
});

test('starred chats sort first; archived chats are hidden unless asked for', async () => {
  const a = await chatWith('older starred one');
  const b = await chatWith('newer plain one');
  assert.equal((await ctx.api('PUT', `/api/chats/${a.id}`, { starred: true })).status, 200);
  let list = (await ctx.api('GET', '/api/chats')).json.chats;
  assert.equal(list[0].id, a.id);
  assert.equal((await ctx.api('PUT', `/api/chats/${b.id}`, { archived: true })).status, 200);
  list = (await ctx.api('GET', '/api/chats')).json.chats;
  assert.ok(!list.some((c) => c.id === b.id));
  const archived = (await ctx.api('GET', '/api/chats?archived=1')).json.chats;
  assert.deepEqual(archived.map((c) => c.id), [b.id]);
  assert.equal((await ctx.api('PUT', `/api/chats/${a.id}`, { starred: 'yes' })).status, 400);
});

test('editing a user message truncates the chat there and answers again', async () => {
  const a = await chatWith('first question');
  await ctx.api('POST', `/api/chats/${a.id}/messages`, { content: 'second question' });
  let chat = (await ctx.api('GET', `/api/chats/${a.id}`)).json.chat;
  assert.equal(chat.messages.length, 4);
  const firstUser = chat.messages[0];
  const before = ctx.mock.completions.length;
  const r = await ctx.api('POST', `/api/chats/${a.id}/messages/${firstUser.id}/edit`, { content: 'rewritten question' });
  assert.equal(r.status, 200);
  assert.ok(parseSSE(r.text).some((e) => e.event === 'done'));
  chat = (await ctx.api('GET', `/api/chats/${a.id}`)).json.chat;
  assert.deepEqual(chat.messages.map((m) => m.role), ['user', 'assistant']);
  assert.equal(chat.messages[0].content, 'rewritten question');
  assert.equal(chat.messages[0].id, firstUser.id);
  const sent = ctx.mock.completions[before].body.messages.filter((m) => m.role === 'user');
  assert.deepEqual(sent.map((m) => m.content), ['rewritten question']);
  // an assistant message cannot be edited, and empty text is refused
  assert.equal((await ctx.api('POST', `/api/chats/${a.id}/messages/${chat.messages[1].id}/edit`, { content: 'x' })).status, 404);
  assert.equal((await ctx.api('POST', `/api/chats/${a.id}/messages/${firstUser.id}/edit`, { content: '  ' })).status, 400);
});

test('only the parameters that are set reach the model; chat overrides defaults', async () => {
  const c = (await ctx.api('POST', '/api/chats', {})).json.chat;
  let before = ctx.mock.completions.length;
  await ctx.api('POST', `/api/chats/${c.id}/messages`, { content: 'no params' });
  let body = ctx.mock.completions[before].body;
  for (const k of ['temperature', 'top_p', 'max_tokens', 'seed', 'reasoning', 'plugins']) {
    assert.ok(!(k in body), `${k} should not be sent by default`);
  }
  assert.equal((await ctx.api('PUT', '/api/settings', { defaultParams: { temperature: 0.2, max_tokens: 500 } })).status, 200);
  assert.equal((await ctx.api('PUT', `/api/chats/${c.id}`, { params: { temperature: 1.1, systemPrompt: 'Answer like a pirate.' } })).status, 200);
  before = ctx.mock.completions.length;
  await ctx.api('POST', `/api/chats/${c.id}/messages`, { content: 'with params' });
  body = ctx.mock.completions[before].body;
  assert.equal(body.temperature, 1.1);
  assert.equal(body.max_tokens, 500);
  assert.match(body.messages[0].content, /Answer like a pirate\./);
  assert.equal(body.messages[0].role, 'system');
  assert.equal((await ctx.api('PUT', `/api/chats/${c.id}`, { params: { temperature: 9 } })).status, 400);
  await ctx.api('PUT', '/api/settings', { defaultParams: {} });
});

test('compare streams every model, tagged, and saves nothing', async () => {
  assert.ok(plain.length >= 2, 'mock lists at least two plain models');
  const chatsBefore = (await ctx.api('GET', '/api/chats')).json.chats.length;
  const r = await ctx.api('POST', '/api/compare', { content: 'compare this', models: plain.slice(0, 2) });
  assert.equal(r.status, 200);
  const events = parseSSE(r.text);
  for (const m of plain.slice(0, 2)) {
    assert.ok(events.some((e) => e.event === 'start' && e.data.model === m));
    assert.ok(events.some((e) => e.event === 'delta' && e.data.model === m));
    const done = events.find((e) => e.event === 'done' && e.data.model === m);
    assert.ok(done && done.data.text.length > 0);
  }
  assert.equal(events[events.length - 1].event, 'all_done');
  assert.equal((await ctx.api('GET', '/api/chats')).json.chats.length, chatsBefore);
  assert.equal((await ctx.api('POST', '/api/compare', { content: 'x', models: [plain[0]] })).status, 400);
  assert.equal((await ctx.api('POST', '/api/compare', { content: '', models: plain.slice(0, 2) })).status, 400);
});

test('one failing model in a compare does not stop the other', async () => {
  const r = await ctx.api('POST', '/api/compare', { content: 'mixed', models: [plain[0], 'err-model'] });
  const events = parseSSE(r.text);
  assert.ok(events.some((e) => e.event === 'done' && e.data.model === plain[0]));
  assert.ok(events.some((e) => e.event === 'error' && e.data.model === 'err-model'));
});

test('keeping a compare column creates a normal chat', async () => {
  const r = await ctx.api('POST', '/api/compare/keep', { content: 'kept prompt', model: plain[0], text: 'kept answer' });
  assert.equal(r.status, 201);
  const chat = (await ctx.api('GET', `/api/chats/${r.json.chat.id}`)).json.chat;
  assert.deepEqual(chat.messages.map((m) => [m.role, m.content]), [['user', 'kept prompt'], ['assistant', 'kept answer']]);
  assert.equal((await ctx.api('POST', '/api/compare/keep', { content: 'x', model: plain[0] })).status, 400);
});

test('transcribe sends the audio to the model and returns its text; validates input', async () => {
  const audio = Buffer.from('RIFF....WAVEfmt fake').toString('base64');
  const before = ctx.mock.completions.length;
  const ok = await ctx.api('POST', '/api/transcribe', { audioBase64: audio, format: 'wav', model: 'unlisted/audio-model' });
  assert.equal(ok.status, 200);
  assert.equal(typeof ok.json.text, 'string');
  assert.ok(ok.json.text.length > 0);
  const part = ctx.mock.completions[before].body.messages[0].content.find((p) => p.type === 'input_audio');
  assert.deepEqual(part.input_audio, { data: audio, format: 'wav' });
  // a listed model without audio input is refused before anything is sent
  const refused = await ctx.api('POST', '/api/transcribe', { audioBase64: audio, format: 'wav', model: plain[0] });
  assert.equal(refused.status, 400);
  assert.match(refused.json.error, /cannot read audio/);
  assert.equal((await ctx.api('POST', '/api/transcribe', { audioBase64: audio, format: 'ogg', model: 'x/y' })).status, 400);
  assert.equal((await ctx.api('POST', '/api/transcribe', { format: 'wav', model: 'x/y' })).status, 400);
});
