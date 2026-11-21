'use strict';

// Round A2: attachments on messages.
// Covers every rule in the spec:
//   - kind derived server-side (never trusted from the client)
//   - magic-number checks for images/PDF, UTF-8 no-NUL for text
//   - 10 attachments max, 10 MB max, 1 MB text, 60 MB body limit
//   - empty content allowed when there is >= 1 attachment
//   - capability gating: MODEL cannot read images / cannot read PDF files
//   - unknown model falls back to allow
//   - bytes on disk (dataDir/attachments/<chatId>/<id>), metadata on message
//   - GET attachment download (mime, Content-Disposition, nosniff, allow-list)
//   - deleting messages deletes attachment files; deleting chat deletes dir
//   - upstream content arrays + history replay omission for incapable models
//   - 'start' SSE userMessage carries attachments (metadata only)

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { startApp, API_KEY, parseSSE } = require('./helpers');

let ctx;

before(async () => {
  ctx = await startApp();
  await ctx.api('PUT', '/api/settings', { apiKey: API_KEY });
});

after(async () => {
  if (ctx) await ctx.close();
});

function b64(buf) {
  return Buffer.from(buf).toString('base64');
}

// Minimal but real magic-byte payloads.
const PNG =
  Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fakepngdata')]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('jpegdata')]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')]);
const GIF = Buffer.concat([Buffer.from('GIF89a'), Buffer.from('gifdata')]);
const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n%%EOF');

const attrsDir = (chatId) => path.join(ctx.dataDir, 'attachments', chatId);

async function attachPost(chatId, body) {
  const res = await fetch(`http://127.0.0.1:${ctx.port}/api/chats/${chatId}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // SSE body
  }
  return { status: res.status, text, json };
}

// ---------------------------------------------------------------------------
// A2: validation rules

test('A2: image attachments are identified by magic bytes and stored on disk', async () => {
  const chat = await ctx.api('POST', '/api/chats', {});
  const cid = chat.json.chat.id;

  const res = await attachPost(cid, {
    content: 'look at this',
    model: 'openai/gpt-4o', // supportsImages
    attachments: [{ name: 'pic.png', mime: 'image/png', dataBase64: b64(PNG) }],
  });
  assert.equal(res.status, 200);
  const events = parseSSE(res.text);

  const start = events.find((e) => e.event === 'start');
  const um = start.data.userMessage;
  assert.equal(um.content, 'look at this');
  assert.ok(Array.isArray(um.attachments), 'start userMessage must carry attachments');
  assert.equal(um.attachments.length, 1);
  const att = um.attachments[0];
  assert.equal(att.kind, 'image');
  assert.equal(att.name, 'pic.png');
  assert.equal(att.mime, 'image/png');
  assert.equal(att.bytes, PNG.length);
  assert.equal(typeof att.id, 'string');
  assert.equal(att.dataFile, att.id, 'dataFile is the file basename');

  // Metadata only: no base64/bytes payload in the message JSON.
  const got = await ctx.api('GET', `/api/chats/${cid}`);
  const stored = got.json.chat.messages[0];
  assert.ok(!('dataBase64' in stored), 'no base64 in chat JSON');
  assert.ok(!('base64' in stored));
  assert.equal(stored.attachments.length, 1);
  assert.equal(stored.attachments[0].dataFile, att.dataFile);

  // Bytes really live on disk: dataDir/attachments/<chatId>/<id>.
  const file = path.join(attrsDir(cid), att.dataFile);
  assert.ok(fs.existsSync(file), 'attachment bytes must be on disk');
  assert.deepEqual(fs.readFileSync(file), PNG);

  // The upstream body must contain the image as an image_url content part.
  const completion = ctx.mock.completions[ctx.mock.completions.length - 1];
  const usermsg = completion.body.messages.find((m) => m.role === 'user');
  assert.ok(Array.isArray(usermsg.content), 'attached user message must be a content array');
  assert.equal(usermsg.content[0].type, 'text');
  assert.equal(usermsg.content[0].text, 'look at this');
  const img = usermsg.content.find((p) => p.type === 'image_url');
  assert.ok(img, 'must include an image_url part');
  assert.equal(img.image_url.url, `data:image/png;base64,${b64(PNG)}`);
});

test('A2: JPEG/WebP/GIF accepted with matching magic; invalid bytes → 400 Unsupported file type', async () => {
  const chat = await ctx.api('POST', '/api/chats', {});
  const cid = chat.json.chat.id;

  for (const [mime, bytes] of [
    ['image/jpeg', JPEG],
    ['image/webp', WEBP],
    ['image/gif', GIF],
  ]) {
    const res = await attachPost(cid, {
      content: 'x',
      model: 'openai/gpt-4o',
      attachments: [{ name: `a.${mime.split('/')[1]}`, mime, dataBase64: b64(bytes) }],
    });
    assert.equal(res.status, 200, `${mime} should be accepted`);
    void res.text;
  }

  // Declared image/png but the bytes are binary garbage (invalid UTF-8, so it
  // can't even be a text attachment) → 400 "Unsupported file type", nothing
  // persisted. (Per spec, a mismatched-magic payload that IS valid UTF-8
  // becomes a text attachment instead of failing.)
  const before = fs.existsSync(attrsDir(cid)) ? fs.readdirSync(attrsDir(cid)).length : 0;
  const bad = await attachPost(cid, {
    content: 'x',
    model: 'openai/gpt-4o',
    attachments: [{
      name: 'fake.png',
      mime: 'image/png',
      dataBase64: b64(Buffer.from([0xff, 0xfe, 0x00, 0x80, 0x81, 0x82])), // invalid UTF-8
    }],
  });
  assert.equal(bad.status, 400);
  assert.equal(bad.json.error, 'Unsupported file type: fake.png');
  const after = fs.existsSync(attrsDir(cid)) ? fs.readdirSync(attrsDir(cid)).length : 0;
  assert.equal(after, before, 'nothing may be persisted on a rejected attachment');
  const got = await ctx.api('GET', `/api/chats/${cid}`);
  // 3 accepted messages × (user + assistant) = 6
  assert.equal(got.json.chat.messages.length, 6, 'only the 3 accepted messages persisted');
});

test('A2: mismatched-magic image/pdf payloads that are valid UTF-8 become text attachments', async () => {
  const chat = await ctx.api('POST', '/api/chats', {});
  const cid = chat.json.chat.id;

  // Declared image/png but text bytes → server derives kind=text per spec.
  const res = await attachPost(cid, {
    content: 'x',
    model: 'meta-llama/llama-3.1-8b-instruct:free',
    attachments: [{ name: 'notreally.png', mime: 'image/png', dataBase64: b64(Buffer.from('hello, not a png')) }],
  });
  assert.equal(res.status, 200);
  void res.text;
  const got = await ctx.api('GET', `/api/chats/${cid}`);
  const userMsg = got.json.chat.messages[0];
  assert.equal(userMsg.attachments[0].kind, 'text');
  assert.equal(userMsg.attachments[0].name, 'notreally.png');
  assert.equal(userMsg.attachments[0].mime, 'image/png'); // stored mime is what the client sent
});

test('A2: PDF requires %PDF- magic; kind=pdf; upstream file part', async () => {
  const chat = await ctx.api('POST', '/api/chats', {});
  const cid = chat.json.chat.id;

  const res = await attachPost(cid, {
    content: 'read this pdf',
    model: 'google/gemini-2.0-flash-pdf', // supportsFiles
    attachments: [{ name: 'doc.pdf', mime: 'application/pdf', dataBase64: b64(PDF) }],
  });
  assert.equal(res.status, 200);
  const events = parseSSE(res.text);
  const att = events.find((e) => e.event === 'start').data.userMessage.attachments[0];
  assert.equal(att.kind, 'pdf');
  assert.equal(att.mime, 'application/pdf');

  const completion = ctx.mock.completions[ctx.mock.completions.length - 1];
  const usermsg = completion.body.messages.find((m) => m.role === 'user');
  const filePart = usermsg.content.find((p) => p.type === 'file');
  assert.ok(filePart, 'must include a file part');
  assert.equal(filePart.file.filename, 'doc.pdf');
  assert.equal(filePart.file.file_data, `data:application/pdf;base64,${b64(PDF)}`);

  // Declared application/pdf but bytes start with something else and aren't
  // valid UTF-8 either (so they can't fall through to kind=text) → 400.
  const bad = await attachPost(cid, {
    content: 'x',
    model: 'google/gemini-2.0-flash-pdf',
    attachments: [{
      name: 'fake.pdf',
      mime: 'application/pdf',
      dataBase64: b64(Buffer.from([0xff, 0xfe, 0x80, 0x81, 0x00, 0x01, 0x02, 0x03])), // garbage
    }],
  });
  assert.equal(bad.status, 400);
  assert.equal(bad.json.error, 'Unsupported file type: fake.pdf');
});

test('A2: text attachments (UTF-8, no NUL, <= 1 MB) become <attachment> blocks', async () => {
  const chat = await ctx.api('POST', '/api/chats', {});
  const cid = chat.json.chat.id;

  const res = await attachPost(cid, {
    content: 'summary',
    model: 'meta-llama/llama-3.1-8b-instruct:free',
    attachments: [{ name: 'notes.txt', mime: 'text/plain', dataBase64: b64(Buffer.from('hello world')) }],
  });
  assert.equal(res.status, 200);
  void res.text;

  const completion = ctx.mock.completions[ctx.mock.completions.length - 1];
  const usermsg = completion.body.messages.find((m) => m.role === 'user');
  assert.equal(usermsg.content[0].type, 'text');
  assert.equal(
    usermsg.content[0].text,
    'summary\n\n<attachment name="notes.txt">\nhello world\n</attachment>'
  );
  assert.equal(usermsg.content.length, 1, 'text attachment produces no extra part');

  // NUL byte → 400 (not valid text)
  const nul = await attachPost(cid, {
    content: 'x',
    model: 'meta-llama/llama-3.1-8b-instruct:free',
    attachments: [{ name: 'nul.txt', mime: 'text/plain', dataBase64: b64(Buffer.from([0x68, 0x00, 0x69])) }],
  });
  assert.equal(nul.status, 400);
  assert.equal(nul.json.error, 'Unsupported file type: nul.txt');
});

test('A2: text attachment > 1 MB → 400 Unsupported file type', async () => {
  const chat = await ctx.api('POST', '/api/chats', {});
  const cid = chat.json.chat.id;
  const big = Buffer.alloc(1024 * 1024 + 1, 0x61); // 'a' * (1MB+1)
  const res = await attachPost(cid, {
    content: 'x',
    model: 'meta-llama/llama-3.1-8b-instruct:free',
    attachments: [{ name: 'huge.txt', mime: 'text/plain', dataBase64: b64(big) }],
  });
  assert.equal(res.status, 400);
  assert.equal(res.json.error, 'Unsupported file type: huge.txt');
  const got = await ctx.api('GET', `/api/chats/${cid}`);
  assert.equal(got.json.chat.messages.length, 0, 'nothing persisted');
});

test('A2: at most 10 attachments per message → 400 and nothing persisted', async () => {
  const chat = await ctx.api('POST', '/api/chats', {});
  const cid = chat.json.chat.id;
  const attachments = Array.from({ length: 11 }, (_, i) => ({
    name: `f${i}.png`, mime: 'image/png', dataBase64: b64(PNG),
  }));
  const res = await attachPost(cid, { content: 'x', model: 'openai/gpt-4o', attachments });
  assert.equal(res.status, 400);
  assert.equal(res.json.error, 'Too many attachments (max 10)');
  const got = await ctx.api('GET', `/api/chats/${cid}`);
  assert.equal(got.json.chat.messages.length, 0);
});

test('A2: attachment > 10 MB decoded → 400 and nothing persisted (still not 413)', async () => {
  const chat = await ctx.api('POST', '/api/chats', {});
  const cid = chat.json.chat.id;
  const big = Buffer.concat([PNG, Buffer.alloc(10 * 1024 * 1024, 0x61)]);
  const res = await attachPost(cid, {
    content: 'x',
    model: 'openai/gpt-4o',
    attachments: [{ name: 'big.png', mime: 'image/png', dataBase64: b64(big) }],
  });
  assert.equal(res.status, 400);
  assert.equal(res.json.error, 'Attachment too large (max 10 MB): big.png');
  const got = await ctx.api('GET', `/api/chats/${cid}`);
  assert.equal(got.json.chat.messages.length, 0);
});

test('A2: empty content allowed when there is at least one attachment', async () => {
  const chat = await ctx.api('POST', '/api/chats', {});
  const cid = chat.json.chat.id;

  const ok = await attachPost(cid, {
    content: '',
    model: 'openai/gpt-4o',
    attachments: [{ name: 'p.png', mime: 'image/png', dataBase64: b64(PNG) }],
  });
  assert.equal(ok.status, 200);
  const events = parseSSE(ok.text);
  assert.equal(events.find((e) => e.event === 'start').data.userMessage.content, '');

  // without attachments, empty content is still rejected
  const noAttach = await attachPost(cid, { content: '  ', model: 'openai/gpt-4o' });
  assert.equal(noAttach.status, 400);
  assert.equal(noAttach.json.error, 'content is required');
});

test('A2: capability gating — image requires supportsImages', async () => {
  const chat = await ctx.api('POST', '/api/chats', {});
  const cid = chat.json.chat.id;

  const res = await attachPost(cid, {
    content: 'x',
    model: 'meta-llama/llama-3.1-8b-instruct:free', // text-only
    attachments: [{ name: 'p.png', mime: 'image/png', dataBase64: b64(PNG) }],
  });
  assert.equal(res.status, 400);
  assert.equal(res.json.error, 'meta-llama/llama-3.1-8b-instruct:free cannot read images');
  const got = await ctx.api('GET', `/api/chats/${cid}`);
  assert.equal(got.json.chat.messages.length, 0, 'nothing persisted');
});

test('A2: capability gating — pdf requires supportsFiles', async () => {
  const chat = await ctx.api('POST', '/api/chats', {});
  const cid = chat.json.chat.id;

  const res = await attachPost(cid, {
    content: 'x',
    model: 'openai/gpt-4o', // vision but no files
    attachments: [{ name: 'd.pdf', mime: 'application/pdf', dataBase64: b64(PDF) }],
  });
  assert.equal(res.status, 400);
  assert.equal(res.json.error, 'openai/gpt-4o cannot read PDF files');
  const got = await ctx.api('GET', `/api/chats/${cid}`);
  assert.equal(got.json.chat.messages.length, 0);
});

test('A2: unknown model id falls back to allow', async () => {
  const chat = await ctx.api('POST', '/api/chats', {});
  const cid = chat.json.chat.id;

  const res = await attachPost(cid, {
    content: 'x',
    model: 'brand-new/experimental',
    attachments: [{ name: 'p.png', mime: 'image/png', dataBase64: b64(PNG) }],
  });
  assert.equal(res.status, 200);
  void res.text;
  const got = await ctx.api('GET', `/api/chats/${cid}`);
  assert.equal(got.json.chat.messages.length, 2, 'user + assistant persisted');
});

// ---------------------------------------------------------------------------
// A2: message body limit raised to 60 MB for the messages route

test('A2: messages route accepts bodies > 5 MB (limit raised to 60 MB)', async () => {
  const chat = await ctx.api('POST', '/api/chats', {});
  const cid = chat.json.chat.id;
  // A valid PNG whose base64 payload pushes the JSON body past 5 MB, while the
  // decoded bytes stay under the 10 MB per-attachment cap.
  const bigBytes = Buffer.concat([PNG, Buffer.alloc(4.5 * 1024 * 1024, 0x61)]);
  const res = await attachPost(cid, {
    content: 'x',
    model: 'openai/gpt-4o',
    attachments: [{ name: 'big.png', mime: 'image/png', dataBase64: b64(bigBytes) }],
  });
  assert.equal(res.status, 200); // NOT 413 — the messages route allows 60 MB
  void res.text;
  const got = await ctx.api('GET', `/api/chats/${cid}`);
  assert.equal(got.json.chat.messages.length, 2);
});

test('A2: other routes keep the 5 MB body limit', async () => {
  const res = await ctx.api('POST', '/api/projects', {
    name: 'big',
    instructions: 'x'.repeat(5 * 1024 * 1024 + 10),
  });
  assert.equal(res.status, 413);
});

// ---------------------------------------------------------------------------
// A2: attachment download endpoint

test('A2: GET attachment serves raw bytes with stored mime + inline filename + nosniff', async () => {
  const chat = await ctx.api('POST', '/api/chats', {});
  const cid = chat.json.chat.id;
  const res = await attachPost(cid, {
    content: 'here is an image',
    model: 'openai/gpt-4o',
    attachments: [{ name: 'pic.png', mime: 'image/png', dataBase64: b64(PNG) }],
  });
  void res.text;
  const got = await ctx.api('GET', `/api/chats/${cid}`);
  const att = got.json.chat.messages[0].attachments[0];

  const dl = await fetch(`http://127.0.0.1:${ctx.port}/api/chats/${cid}/attachments/${att.dataFile}`);
  assert.equal(dl.status, 200);
  assert.equal(dl.headers.get('content-type'), 'image/png');
  assert.equal(dl.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(dl.headers.get('content-disposition'), 'inline; filename="pic.png"');
  assert.deepEqual(Buffer.from(await dl.arrayBuffer()), PNG);
});

test('A2: unsafe mimes are served as application/octet-stream (never text/html or svg)', async () => {
  const chat = await ctx.api('POST', '/api/chats', {});
  const cid = chat.json.chat.id;
  // A .html file gets kind=text (valid UTF-8, no NUL) — but must never be
  // served with text/html content type.
  const res = await attachPost(cid, {
    content: 'x',
    model: 'meta-llama/llama-3.1-8b-instruct:free',
    attachments: [{ name: 'page.html', mime: 'text/html', dataBase64: b64(Buffer.from('<script>alert(1)</script>')) }],
  });
  assert.equal(res.status, 200);
  void res.text;
  const got = await ctx.api('GET', `/api/chats/${cid}`);
  const att = got.json.chat.messages[0].attachments[0];
  assert.equal(att.mime, 'text/html');

  const dl = await fetch(`http://127.0.0.1:${ctx.port}/api/chats/${cid}/attachments/${att.dataFile}`);
  assert.equal(dl.status, 200);
  assert.equal(dl.headers.get('content-type'), 'application/octet-stream');
});

test('A2: attachment download 404s for unknown/missing ids and wrong chat', async () => {
  const chat = await ctx.api('POST', '/api/chats', {});
  const cid = chat.json.chat.id;
  const other = await ctx.api('POST', '/api/chats', {});
  const oid = other.json.chat.id;

  const res = await attachPost(cid, {
    content: 'x',
    model: 'openai/gpt-4o',
    attachments: [{ name: 'p.png', mime: 'image/png', dataBase64: b64(PNG) }],
  });
  void res.text;
  const got = await ctx.api('GET', `/api/chats/${cid}`);
  const att = got.json.chat.messages[0].attachments[0];

  const bogus = await fetch(`http://127.0.0.1:${ctx.port}/api/chats/${cid}/attachments/00000000-0000-4000-8000-000000000000`);
  assert.equal(bogus.status, 404);

  const wrongChat = await fetch(`http://127.0.0.1:${ctx.port}/api/chats/${oid}/attachments/${att.dataFile}`);
  assert.equal(wrongChat.status, 404, 'attachment of another chat must 404');

  const nonGet = await fetch(`http://127.0.0.1:${ctx.port}/api/chats/${cid}/attachments/${att.dataFile}`, { method: 'DELETE' });
  assert.equal(nonGet.status, 405);
});

test('A2: filename sanitised in Content-Disposition', async () => {
  const chat = await ctx.api('POST', '/api/chats', {});
  const cid = chat.json.chat.id;
  const res = await attachPost(cid, {
    content: 'x',
    model: 'openai/gpt-4o',
    attachments: [{ name: 'we"ird\\name.png', mime: 'image/png', dataBase64: b64(PNG) }],
  });
  assert.equal(res.status, 200);
  void res.text;
  const got = await ctx.api('GET', `/api/chats/${cid}`);
  const att = got.json.chat.messages[0].attachments[0];
  const dl = await fetch(`http://127.0.0.1:${ctx.port}/api/chats/${cid}/attachments/${att.dataFile}`);
  const disposition = dl.headers.get('content-disposition');
  // Quotes/backslashes are stripped from the filename, then it's wrapped in
  // the RFC framing quotes.
  assert.equal(disposition, 'inline; filename="weird_name.png"');
});

// ---------------------------------------------------------------------------
// A2: deletion cleanup

test('A2: deleting messages deletes their attachment files', async () => {
  const chat = await ctx.api('POST', '/api/chats', {});
  const cid = chat.json.chat.id;
  const res = await attachPost(cid, {
    content: 'x',
    model: 'openai/gpt-4o',
    attachments: [{ name: 'p.png', mime: 'image/png', dataBase64: b64(PNG) }],
  });
  void res.text;
  const got = await ctx.api('GET', `/api/chats/${cid}`);
  const userMsg = got.json.chat.messages[0];
  const dataFile = userMsg.attachments[0].dataFile;
  const file = path.join(attrsDir(cid), dataFile);
  assert.ok(fs.existsSync(file));

  const del = await ctx.api('DELETE', `/api/chats/${cid}/messages/${userMsg.id}`);
  assert.equal(del.status, 200);
  assert.ok(!fs.existsSync(file), 'attachment file must be removed with the message');
});

test('A2: deleting a chat deletes its attachment directory', async () => {
  const chat = await ctx.api('POST', '/api/chats', {});
  const cid = chat.json.chat.id;
  const res = await attachPost(cid, {
    content: 'x',
    model: 'openai/gpt-4o',
    attachments: [{ name: 'p.png', mime: 'image/png', dataBase64: b64(PNG) }],
  });
  void res.text;
  assert.ok(fs.existsSync(attrsDir(cid)));
  await ctx.api('DELETE', `/api/chats/${cid}`);
  assert.ok(!fs.existsSync(attrsDir(cid)), 'chat delete must remove attachments dir');
});

// ---------------------------------------------------------------------------
// A2: history replay with an incapable model (user switched models mid-chat)

test('A2: replaying image history to a text-only model omits with [image omitted: ...]', async () => {
  const chat = await ctx.api('POST', '/api/chats', { title: 'New chat' });
  const cid = chat.json.chat.id;

  // First, a vision-model turn WITH an image.
  const res = await attachPost(cid, {
    content: 'what is this',
    model: 'openai/gpt-4o',
    attachments: [{ name: 'cat.png', mime: 'image/png', dataBase64: b64(PNG) }],
  });
  void res.text;

  // Then a turn on the text-only model: history replay must omit the image.
  const res2 = await attachPost(cid, { content: 'reply again', model: 'meta-llama/llama-3.1-8b-instruct:free' });
  assert.equal(res2.status, 200);
  void res2.text;

  const completion = ctx.mock.completions[ctx.mock.completions.length - 1];
  const messages = completion.body.messages;
  const first = messages.find((m) => m.role === 'user' && m.content !== 'reply again');
  assert.ok(Array.isArray(first.content), 'history attachment message must remain a content array');
  const omitted = first.content.find(
    (p) => p.type === 'text' && p.text.includes('cat.png') && p.text.includes('cannot read images')
  );
  assert.ok(omitted, 'image part must be replaced by an [image omitted ...] text part');
  assert.equal(omitted.text, '[image omitted: cat.png — this model cannot read images]');
  assert.ok(!first.content.some((p) => p.type === 'image_url'), 'no image_url part may remain');
});

test('A2: replaying pdf history to a non-files model omits with [PDF omitted: ...]', async () => {
  const chat = await ctx.api('POST', '/api/chats', { title: 'New chat' });
  const cid = chat.json.chat.id;

  const res = await attachPost(cid, {
    content: 'read this',
    model: 'google/gemini-2.0-flash-pdf',
    attachments: [{ name: 'doc.pdf', mime: 'application/pdf', dataBase64: b64(PDF) }],
  });
  void res.text;

  const res2 = await attachPost(cid, { content: 'again', model: 'openai/gpt-4o' });
  assert.equal(res2.status, 200);
  void res2.text;

  const completion = ctx.mock.completions[ctx.mock.completions.length - 1];
  const first = completion.body.messages.find((m) => m.role === 'user' && m.content !== 'again');
  const omitted = first.content.find((p) => p.type === 'text' && p.text.includes('doc.pdf'));
  assert.ok(omitted);
  assert.equal(omitted.text, '[PDF omitted: doc.pdf — this model cannot read PDF files]');
  assert.ok(!first.content.some((p) => p.type === 'file'));
});

test('A2: messages without attachments stay plain strings upstream', async () => {
  const chat = await ctx.api('POST', '/api/chats', {});
  const cid = chat.json.chat.id;
  const res = await attachPost(cid, { content: 'plain hello', model: 'meta-llama/llama-3.1-8b-instruct:free' });
  void res.text;
  const completion = ctx.mock.completions[ctx.mock.completions.length - 1];
  const last = completion.body.messages[completion.body.messages.length - 1];
  assert.equal(typeof last.content, 'string');
  assert.equal(last.content, 'plain hello');
  const got = await ctx.api('GET', `/api/chats/${cid}`);
  assert.ok(!('attachments' in got.json.chat.messages[0]), 'attachments omitted when empty');
});