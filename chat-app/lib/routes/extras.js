'use strict';

// Conversation tools that sit beside the main chat stream:
//   GET  /api/search?q=            full-text search over titles and messages
//   GET  /api/chats/:id/export     Markdown or JSON download
//   POST /api/chats/:id/duplicate  copy a chat (and its attachment files)
//   POST /api/compare              one prompt, 2–4 models, multiplexed SSE (nothing saved)
//   POST /api/compare/keep         turn one compare column into a normal chat
//
// handleJson() returns { status, json } | { status, headers, body } | null.
// handleCompare() writes the SSE response itself.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { streamCompletion } = require('../openrouter');
const { sse, splitLines, sendError, readJsonBody } = require('./http');

const ID = '[0-9a-f-]{36}';
const MAX_RESULTS = 50;

// ---------------------------------------------------------------- search

function snippetAround(text, at, len) {
  const start = Math.max(0, at - 60);
  const end = Math.min(text.length, at + len + 60);
  return (start > 0 ? '…' : '') + text.slice(start, end).replace(/\s+/g, ' ').trim() + (end < text.length ? '…' : '');
}

function search(store, q, projectId) {
  const needle = q.toLowerCase();
  const results = [];
  const chats = store.listChats()
    .filter((c) => !projectId || c.projectId === projectId)
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  for (const chat of chats) {
    const base = { chatId: chat.id, title: chat.title, projectId: chat.projectId || null };
    const t = (chat.title || '').toLowerCase().indexOf(needle);
    if (t !== -1) {
      results.push({ ...base, messageId: null, role: 'title', snippet: chat.title, at: chat.updatedAt });
    }
    for (const m of chat.messages || []) {
      if (typeof m.content !== 'string') continue;
      const i = m.content.toLowerCase().indexOf(needle);
      if (i === -1) continue;
      results.push({ ...base, messageId: m.id, role: m.role, snippet: snippetAround(m.content, i, q.length), at: m.createdAt });
      if (results.length >= MAX_RESULTS) return results;
    }
    if (results.length >= MAX_RESULTS) break;
  }
  return results.slice(0, MAX_RESULTS);
}

// ---------------------------------------------------------------- export

function safeFilename(title) {
  return (String(title || 'chat').replace(/[^\w .-]+/g, ' ').replace(/\s+/g, ' ').trim() || 'chat').slice(0, 80);
}

function toMarkdown(chat, project) {
  const out = [`# ${chat.title || 'Chat'}`, ''];
  if (project) out.push(`Project: ${project.name}  `);
  if (chat.model) out.push(`Model: ${chat.model}  `);
  out.push(`Exported: ${new Date().toISOString()}`, '');
  for (const m of chat.messages || []) {
    out.push(m.role === 'user' ? '## You' : `## Assistant${m.model ? ` (${m.model})` : ''}`, '');
    for (const a of m.attachments || []) out.push(`> Attachment: ${a.name} (${a.kind}, ${a.bytes} bytes)`);
    if ((m.attachments || []).length) out.push('');
    for (const tc of m.toolCalls || []) {
      out.push(`- Tool: \`${tc.name}\`${tc.denied ? ' (declined)' : tc.ok === false ? ' (failed)' : ''}`);
    }
    if ((m.toolCalls || []).length) out.push('');
    out.push(m.content || '', '');
    for (const c of m.citations || []) out.push(`- Source: ${c.title ? `${c.title} — ` : ''}${c.url}`);
    if ((m.citations || []).length) out.push('');
  }
  return out.join('\n');
}

function exportChat(store, id, format) {
  const chat = store.getChat(id);
  if (!chat) return { status: 404, json: { error: 'chat not found' } };
  const name = safeFilename(chat.title);
  if (format === 'json') {
    return {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${name}.json"`,
      },
      body: JSON.stringify(chat, null, 2),
    };
  }
  if (format !== 'md') return { status: 400, json: { error: 'format must be md or json' } };
  const project = chat.projectId ? store.getProject(chat.projectId) : null;
  return {
    status: 200,
    headers: {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Content-Disposition': `attachment; filename="${name}.md"`,
    },
    body: toMarkdown(chat, project),
  };
}

// ---------------------------------------------------------------- duplicate

function duplicateChat(store, id) {
  const chat = store.getChat(id);
  if (!chat) return { status: 404, json: { error: 'chat not found' } };
  const now = new Date().toISOString();
  const copy = {
    ...chat,
    id: crypto.randomUUID(),
    title: `${chat.title} (copy)`.slice(0, 120),
    createdAt: now,
    updatedAt: now,
    messages: (chat.messages || []).map((m) => ({ ...m, id: crypto.randomUUID() })),
  };
  delete copy.starred;
  delete copy.archived;
  // Attachment bytes live in a per-chat folder; the copy needs its own.
  const from = path.join(store.dataDir, 'attachments', chat.id);
  if (fs.existsSync(from)) {
    fs.cpSync(from, path.join(store.dataDir, 'attachments', copy.id), { recursive: true });
  }
  store.saveChat(copy);
  const { messages, ...summary } = copy;
  return { status: 201, json: { chat: { ...summary, messageCount: messages.length } } };
}

// ---------------------------------------------------------------- compare

function projectSystem(project) {
  if (!project) return null;
  const parts = [];
  if (project.instructions) parts.push(project.instructions);
  for (const f of project.files || []) {
    if (f.enabled === false || typeof f.content !== 'string') continue;
    parts.push(`<file name="${f.name}">\n${f.content}\n</file>`);
  }
  return parts.length ? parts.join('\n\n') : null;
}

// Stream one model's answer, tagging every event with its model id.
async function streamOne({ model, messages, extra, openrouterBase, apiKey, signal, emit, ledger, kind = 'compare' }) {
  const started = Date.now();
  let text = '';
  let usage = null;
  let error = null;
  emit('start', { model });
  try {
    const res = await streamCompletion({
      openrouterBase,
      apiKey,
      signal,
      body: { model, messages, stream: true, usage: { include: true }, ...extra },
    });
    if (!res.ok || !res.body) {
      let detail = `upstream error (HTTP ${res.status})`;
      try {
        const j = await res.json();
        if (j && j.error && j.error.message) detail = String(j.error.message);
      } catch { /* non-JSON error body */ }
      throw new Error(detail);
    }
    const reader = res.body.getReader();
    let carry = '';
    let done = false;
    while (!done) {
      const chunk = await reader.read();
      if (chunk.done) break;
      const { lines, rest } = splitLines(Buffer.from(chunk.value), carry);
      carry = rest;
      for (const line of lines) {
        const t = line.trim();
        if (!t.startsWith('data:')) continue;
        const data = t.slice(5).trim();
        if (data === '[DONE]') { done = true; break; }
        let parsed;
        try { parsed = JSON.parse(data); } catch { continue; }
        if (parsed.error) throw new Error(parsed.error.message ? String(parsed.error.message) : 'upstream error');
        if (parsed.usage) usage = parsed.usage;
        const delta = (parsed.choices && parsed.choices[0] && parsed.choices[0].delta) || {};
        if (typeof delta.content === 'string' && delta.content) {
          text += delta.content;
          emit('delta', { model, text: delta.content });
        }
        if (typeof delta.reasoning === 'string' && delta.reasoning) emit('reasoning', { model, text: delta.reasoning });
      }
    }
  } catch (err) {
    if (signal.aborted) return;
    error = err.message || 'request failed';
  }
  const ms = Date.now() - started;
  const u = usage || {};
  if (ledger) {
    try {
      ledger.record({
        kind, chatId: null, projectId: null, model, provider: 'OpenRouter',
        promptTokens: u.prompt_tokens ?? null, completionTokens: u.completion_tokens ?? null,
        totalTokens: u.total_tokens ?? null, cost: typeof u.cost === 'number' ? u.cost : null,
        costSource: typeof u.cost === 'number' ? 'provider' : 'estimated',
        ms, toolCalls: 0, ok: !error, error: error || undefined,
      });
    } catch { /* metering never fails a request */ }
  }
  if (error) emit('error', { model, message: error });
  else {
    emit('done', {
      model, text, ms,
      usage: usage ? { prompt_tokens: u.prompt_tokens, completion_tokens: u.completion_tokens, total_tokens: u.total_tokens, cost: u.cost } : null,
    });
  }
}

async function handleCompare(req, res, store, opts, { apiKey, ledger }) {
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    sendError(res, err.status || 400, err.message);
    return;
  }
  const content = typeof body.content === 'string' ? body.content.trim() : '';
  const models = Array.isArray(body.models) ? [...new Set(body.models.filter((m) => typeof m === 'string' && m))] : [];
  if (!content) return sendError(res, 400, 'content is required');
  if (models.length < 2 || models.length > 4) return sendError(res, 400, 'pick 2 to 4 different models');
  if (models.some((m) => m.startsWith('conn:'))) return sendError(res, 400, 'compare supports OpenRouter models only');
  if (!apiKey) return sendError(res, 400, 'No OpenRouter API key set');
  const project = body.projectId ? store.getProject(String(body.projectId)) : null;
  if (body.projectId && !project) return sendError(res, 400, 'unknown project');

  const p = body.params && typeof body.params === 'object' ? body.params : {};
  const extra = {};
  if (typeof p.temperature === 'number' && p.temperature >= 0 && p.temperature <= 2) extra.temperature = p.temperature;
  if (typeof p.top_p === 'number' && p.top_p >= 0 && p.top_p <= 1) extra.top_p = p.top_p;
  if (Number.isInteger(p.max_tokens) && p.max_tokens >= 1 && p.max_tokens <= 200000) extra.max_tokens = p.max_tokens;

  const messages = [];
  const system = [projectSystem(project), typeof p.systemPrompt === 'string' ? p.systemPrompt.trim() : '']
    .filter(Boolean).join('\n\n');
  if (system) messages.push({ role: 'system', content: system });
  messages.push({ role: 'user', content });

  const abort = new AbortController();
  res.on('close', () => { if (!res.writableEnded) abort.abort(); });
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  const emit = (event, data) => { if (!res.writableEnded && !res.destroyed) sse(res, event, data); };

  await Promise.all(models.map((model) => streamOne({
    model, messages, extra, openrouterBase: opts.openrouterBase, apiKey, signal: abort.signal, emit, ledger,
  })));
  emit('all_done', { models });
  if (!res.writableEnded) res.end();
}

// ---------------------------------------------------------------- transcribe

const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

// POST /api/transcribe { audioBase64, format: "wav"|"mp3", model } → { text }
// Voice input: the browser records, converts to WAV, and an audio-capable model
// writes the transcript. Nothing is stored.
async function handleTranscribe(req, res, store, opts, { apiKey, ledger, getModel }) {
  let body;
  try {
    body = await readJsonBody(req, 40 * 1024 * 1024);
  } catch (err) {
    return sendError(res, err.status || 400, err.message);
  }
  const model = typeof body.model === 'string' ? body.model : '';
  const format = body.format === 'mp3' ? 'mp3' : body.format === 'wav' ? 'wav' : null;
  const data = typeof body.audioBase64 === 'string' ? body.audioBase64 : '';
  if (!model) return sendError(res, 400, 'model is required');
  if (!format) return sendError(res, 400, 'format must be wav or mp3');
  if (!data || !/^[A-Za-z0-9+/]+=*$/.test(data.slice(0, 4096))) return sendError(res, 400, 'audioBase64 is required');
  if (Math.floor(data.length * 3 / 4) > MAX_AUDIO_BYTES) return sendError(res, 413, 'audio is too large (max 25 MB)');
  if (!apiKey) return sendError(res, 400, 'No OpenRouter API key set');
  const info = getModel ? await getModel(model, { openrouterBase: opts.openrouterBase, dataDir: store.dataDir }) : null;
  if (info && !info.supportsAudio) return sendError(res, 400, `${model} cannot read audio`);

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 60 * 1000);
  res.on('close', () => { if (!res.writableEnded) abort.abort(); });
  let text = null;
  let error = null;
  await streamOne({
    model,
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: 'Transcribe this audio verbatim. Output only the transcript.' },
        { type: 'input_audio', input_audio: { data, format } },
      ],
    }],
    extra: {},
    openrouterBase: opts.openrouterBase,
    apiKey,
    signal: abort.signal,
    ledger,
    kind: 'transcribe',
    emit: (event, d) => {
      if (event === 'done') text = d.text;
      if (event === 'error') error = d.message;
    },
  });
  clearTimeout(timer);
  if (res.writableEnded || res.destroyed) return undefined;
  if (text === null) return sendError(res, 502, error || 'Transcription timed out');
  const payload = JSON.stringify({ text: text.trim() });
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(payload) });
  return res.end(payload);
}

function keepCompare(store, body) {
  const content = typeof body.content === 'string' ? body.content.trim() : '';
  const text = typeof body.text === 'string' ? body.text : '';
  const model = typeof body.model === 'string' ? body.model : '';
  if (!content || !text || !model) return { status: 400, json: { error: 'content, model and text are required' } };
  const projectId = body.projectId ? String(body.projectId) : null;
  if (projectId && !store.getProject(projectId)) return { status: 400, json: { error: 'unknown project' } };
  const now = new Date().toISOString();
  const chat = {
    id: crypto.randomUUID(),
    projectId,
    title: content.replace(/\s+/g, ' ').slice(0, 60),
    model,
    messages: [
      { id: crypto.randomUUID(), role: 'user', content, createdAt: now },
      { id: crypto.randomUUID(), role: 'assistant', content: text, model, createdAt: now },
    ],
    createdAt: now,
    updatedAt: now,
  };
  store.saveChat(chat);
  const { messages, ...summary } = chat;
  return { status: 201, json: { chat: { ...summary, messageCount: messages.length } } };
}

// ---------------------------------------------------------------- dispatch

async function handleJson({ method, pathname, query, req, store }) {
  if (pathname === '/api/search') {
    if (method !== 'GET') return { status: 405, json: { error: 'method not allowed' } };
    const q = (query.get('q') || '').trim();
    if (!q) return { status: 400, json: { error: 'q is required' } };
    if (q.length > 200) return { status: 400, json: { error: 'q is too long' } };
    return { status: 200, json: { results: search(store, q, query.get('projectId') || null) } };
  }
  let m = new RegExp(`^/api/chats/(${ID})/export$`).exec(pathname);
  if (m) {
    if (method !== 'GET') return { status: 405, json: { error: 'method not allowed' } };
    return exportChat(store, m[1], query.get('format') || 'md');
  }
  m = new RegExp(`^/api/chats/(${ID})/duplicate$`).exec(pathname);
  if (m) {
    if (method !== 'POST') return { status: 405, json: { error: 'method not allowed' } };
    return duplicateChat(store, m[1]);
  }
  if (pathname === '/api/compare/keep') {
    if (method !== 'POST') return { status: 405, json: { error: 'method not allowed' } };
    return keepCompare(store, await readJsonBody(req));
  }
  return null;
}

module.exports = { handleJson, handleCompare, handleTranscribe, search, toMarkdown };
