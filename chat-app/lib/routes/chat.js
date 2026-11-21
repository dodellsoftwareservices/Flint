'use strict';

// Chat routes: CRUD + message streaming (with attachments, Round A, and the
// skill tool loop, Round B). server.js dispatches to these; streaming
// endpoints are handled here because they must stay async and never await the
// body twice.

const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');

const { Store } = require('../store');
const { getModel, streamCompletion } = require('../openrouter');
const {
  planAttachments,
  persistAttachments,
  deleteAttachmentsForMessages,
} = require('../attachments');
const { buildSystemMessage, buildUpstream } = require('../messages');
const skillsLib = require('../skills');
const { runToolLoop } = require('../toolloop');
const {
  MAX_ATTACH_BODY,
  sendJson,
  sendError,
  readJsonBody,
  sse,
  splitLines,
} = require('./http');

const DEFAULT_MODEL = 'openrouter/auto';

// ---------------------------------------------------------------------------
// helpers

function mapUsage(u) {
  return {
    prompt_tokens: u.prompt_tokens != null ? u.prompt_tokens : undefined,
    completion_tokens: u.completion_tokens != null ? u.completion_tokens : undefined,
    total_tokens: u.total_tokens != null ? u.total_tokens : undefined,
    cost: u.cost != null ? u.cost : undefined,
  };
}

function chatSummary(c) {
  const { messages, ...rest } = c;
  return { ...rest, messageCount: messages.length };
}

function resolveApiKey(settings, flintRoot) {
  if (settings.apiKey) return settings.apiKey;
  if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY;
  return readDotenvKey(flintRoot) || null;
}

function readDotenvKey(flintRoot) {
  try {
    const raw = fs.readFileSync(path.join(flintRoot, '.env'), 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const m = /^\s*OPENROUTER_API_KEY\s*=\s*(.*?)\s*$/.exec(line);
      if (m && m[1] && !m[1].startsWith('#')) {
        let v = m[1].trim();
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
          v = v.slice(1, -1);
        }
        return v;
      }
    }
  } catch {
    // no .env
  }
  return null;
}

function effectiveFlintRoot(store, opts) {
  const stored = store.getSettings().flintRoot;
  return stored ? stored : opts.flintRoot;
}

// Validate a skills array: every entry must be a string that resolves against
// the current skill registry (B3: unknown ids → 400). Returns the validated
// array or throws { status: 400 }.
function validateSkills(store, value) {
  const list = Array.isArray(value) ? value : [];
  const { map } = skillsLib.listSkills(store);
  const out = [];
  for (const id of list) {
    if (typeof id !== 'string' || !id) {
      const err = new Error('skills must be an array of skill ids');
      err.status = 400;
      throw err;
    }
    if (!map[id]) {
      const err = new Error(`unknown skill: ${id}`);
      err.status = 400;
      throw err;
    }
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

// ---------------------------------------------------------------------------
// route entry: POST /api/chats/:id/messages and /regenerate

async function handleStream(req, res, store, opts, chatId, { regenerate = false } = {}) {
  const { openrouterBase } = opts;
  const flintRoot = effectiveFlintRoot(store, opts);

  let body;
  try {
    body = await readJsonBody(req, MAX_ATTACH_BODY);
  } catch (err) {
    sendError(res, err.status || 400, err.message || 'bad request');
    return;
  }
  const content = typeof body.content === 'string' ? body.content : '';
  const bodyModel = typeof body.model === 'string' && body.model ? body.model : null;

  if (!regenerate && !content.trim() && !attachmentCount(body)) {
    sendError(res, 400, 'content is required');
    return;
  }

  const chat = store.getChat(chatId);
  if (!chat) {
    sendError(res, 404, 'chat not found');
    return;
  }

  // Key check must come after chat lookup but before anything is persisted.
  const settings = store.getSettings();
  const apiKey = resolveApiKey(settings, flintRoot);
  if (!apiKey) {
    sendError(res, 400, 'No OpenRouter API key set');
    return;
  }

  // Model resolution.
  const project = chat.projectId ? store.getProject(chat.projectId) : null;
  const model = bodyModel || chat.model || (project && project.model) || settings.defaultModel || DEFAULT_MODEL;
  if (bodyModel) chat.model = bodyModel;

  // A2: capability check against the model that will answer (A1). Only when
  // there are attachments (now or in the chat history) or skills (tools are
  // only sent to models with supportsTools) do we need the model's capability
  // flags; if the model is unknown to the list (e.g. list unavailable) allow.
  const hasAttachments =
    attachmentCount(body) > 0 ||
    chat.messages.some((m) => Array.isArray(m.attachments) && m.attachments.length > 0);

  // B3: effective skills (project ∪ chat, de-duplicated; unresolved ids → missing).
  const effective = skillsLib.effectiveSkillsFor(store, chat, project);

  let modelInfo = null;
  if (hasAttachments || effective.skills.length) {
    modelInfo = await getModel(model, { openrouterBase, dataDir: store.dataDir });
  }
  const supportsTools = !modelInfo || modelInfo.supportsTools !== false;

  // Validate the incoming attachments BEFORE persisting anything, so the
  // capability check can use the SERVER-DERIVED kinds. Any violation here
  // rejects the request with nothing persisted.
  let plannedAttachments = [];
  if (!regenerate) {
    try {
      plannedAttachments = planAttachments(body.attachments);
    } catch (err) {
      sendError(res, err.status || 400, err.message || 'bad attachment');
      return;
    }
  }
  if (modelInfo) {
    if (plannedAttachments.some((p) => p.kind === 'image') && !modelInfo.supportsImages) {
      sendError(res, 400, `${model} cannot read images`);
      return;
    }
    if (plannedAttachments.some((p) => p.kind === 'pdf') && !modelInfo.supportsFiles) {
      sendError(res, 400, `${model} cannot read PDF files`);
      return;
    }
  }

  let userMessage = null;
  if (!regenerate) {
    // A2: persist attachments (bytes to disk, metadata on the message). The
    // batch was already validated; a disk failure mid-write cleans up after
    // itself (persistAttachments), and we reject without saving the message.
    let attachments = [];
    try {
      attachments = persistAttachments(store.dataDir, chatId, plannedAttachments);
    } catch (err) {
      sendError(res, err.status || 400, err.message || 'could not store attachment');
      return;
    }
    userMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content,
      createdAt: new Date().toISOString(),
    };
    if (attachments.length) userMessage.attachments = attachments;
    chat.messages.push(userMessage);
    if (chat.title === 'New chat') {
      const single = (content || '').replace(/\s+/g, ' ').trim();
      chat.title = single.slice(0, 60);
    }
  }

  // Regenerate: drop trailing assistant message (if any), answer the last user
  // message again.
  if (regenerate) {
    while (chat.messages.length && chat.messages[chat.messages.length - 1].role === 'assistant') {
      const removed = chat.messages.pop();
      if (removed && Array.isArray(removed.attachments)) {
        deleteAttachmentsForMessages(store.dataDir, chatId, [removed]);
      }
    }
    const last = chat.messages[chat.messages.length - 1];
    if (!last || last.role !== 'user') {
      sendError(res, 400, 'no user message to regenerate');
      return;
    }
    userMessage = last;
  }

  chat.updatedAt = new Date().toISOString();
  store.saveChat(chat);

  // Upstream messages (messages.js: attachments become content arrays). The
  // system message includes the skills block + tools hint only when there are
  // effective skills; tools are only offered to models that support them.
  const skillTools = effective.skills.length && supportsTools
    ? skillsLib.buildSkillTools(effective.skills, { flintRoot })
    : null;

  // Build the upstream messages; enrich the system message with the skills
  // block + hint (B4). buildUpstream takes the effective skills.
  const upstream = buildUpstream(store.dataDir, chat, modelInfo, project, effective.skills, { hasTools: supportsTools });

  // NOTE: listen on `res`, not `req` — once the request body has been read,
  // req's 'close' has already fired and tells us nothing about the browser.
  const abort = new AbortController();
  let clientGone = false;
  let abortedFlag = false;
  let onClientGone = () => {};
  res.on('close', () => {
    if (res.writableEnded) return;
    clientGone = true;
    abortedFlag = true;
    abort.abort();
    onClientGone();
  });

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  const startData = { userMessage, model };
  if (effective.missing.length) startData.missingSkills = effective.missing;
  sse(res, 'start', startData);

  // Drain any close that happened while we were building the upstream (e.g.
  // the client saw the start/delta events and disconnected).
  if (clientGone || res.writableEnded || res.destroyed) { onClientGone(); return; }

  let assistantText = '';
  let usage = null;
  let errorMessage = null;
  let toolCalls = [];
  let finished = false;
  // Runs exactly once: when the loop ends, errors, or the browser goes away.
  // Whatever text arrived is always saved, even if nobody is listening any more.
  const finish = () => {
    if (finished) return;
    finished = true;
    onClientGone = () => {}; // finished: no re-entry from the close handler
    const latest = store.getChat(chat.id);
    let msg = null;
    if (assistantText) {
      msg = {
        id: crypto.randomUUID(),
        role: 'assistant',
        content: assistantText,
        model,
        createdAt: new Date().toISOString(),
      };
      if (usage) msg.usage = usage;
      if (toolCalls.length) msg.toolCalls = toolCalls;
      if (errorMessage) msg.error = errorMessage;
      else if (clientGone || abortedFlag) msg.stopped = true;
      if (latest) {
        latest.messages.push(msg);
        latest.updatedAt = msg.createdAt;
        store.saveChat(latest);
        Object.assign(chat, latest);
      }
    }
    if (clientGone || res.writableEnded || res.destroyed) return;
    if (errorMessage) sse(res, 'error', { message: errorMessage });
    if (msg) sse(res, 'done', { message: msg, chat: chatSummary(chat) });
    else if (!errorMessage) sse(res, 'error', { message: 'The model returned an empty reply.' });
    res.end();
  };

  onClientGone = () => {
    // Abort the loop; do NOT finish() here — the loop may still be about to
    // deliver the partial text (the reader resolves with the last buffered
    // chunk). Let the loop's completion callback save it exactly once.
    abort.abort();
  };

  const emit = (event, data) => {
    if (clientGone) return;
    try {
      sse(res, event, data);
    } catch {
      // response gone
    }
  };

  // The toolloop can still be awaiting a read when the client disconnects; the
  // close handler below calls finish() directly so the partial text is saved
  // even if the loop never settles. The loop's own completion then no-ops.
  const runLoop = runToolLoop({
    model,
    messages: upstream,
    tools: skillTools ? skillTools.tools : [],
    executeTool: skillTools ? skillTools.execute : null,
    signal: abort.signal,
    emit,
    openrouterBase,
    apiKey,
  });
  runLoop.then((result) => {
    if (result) {
      assistantText = result.content || '';
      usage = result.usage ? mapUsage(result.usage) : null;
      toolCalls = Array.isArray(result.toolCalls) ? result.toolCalls : [];
      errorMessage = result.errorMessage || null;
    }
    // The client may already be gone; the close handler's finish() is a no-op
    // after this point, so saving happens exactly once here.
    finish();
  }).catch((err) => {
    // connection errors are surfaced as errorMessage (upstreamDetail or the
    // generic message) — but only when the client is still here.
    if (clientGone || abortedFlag) return;
    if (err && err.upstreamDetail) errorMessage = err.upstreamDetail;
    else errorMessage = 'Connection to OpenRouter was lost.';
    finish();
  });
}

// ---------------------------------------------------------------------------
// helpers for the stream route

function attachmentCount(body) {
  return Array.isArray(body.attachments) ? body.attachments.length : 0;
}

// ---------------------------------------------------------------------------
// JSON CRUD

function listChats(store, projectIdParam) {
  let chats = store.listChats();
  if (projectIdParam === 'none') {
    chats = chats.filter((c) => c.projectId === null || c.projectId === undefined);
  } else if (projectIdParam) {
    chats = chats.filter((c) => c.projectId === projectIdParam);
  }
  chats.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  return { chats: chats.map(chatSummary) };
}

function createChat(store, body) {
  const projectId = body.projectId === undefined || body.projectId === null
    ? null
    : String(body.projectId);
  if (projectId !== null && !store.getProject(projectId)) {
    return { status: 400, json: { error: 'unknown project' } };
  }
  const now = new Date().toISOString();
  const chat = {
    id: crypto.randomUUID(),
    projectId,
    title: typeof body.title === 'string' && body.title.trim() ? body.title.trim() : 'New chat',
    model: typeof body.model === 'string' ? body.model : '',
    messages: [],
    createdAt: now,
    updatedAt: now,
  };
  store.saveChat(chat);
  return { status: 201, json: { chat } };
}

function getChat(store, id) {
  const c = store.getChat(id);
  if (!c) return { status: 404, json: { error: 'chat not found' } };
  return { json: { chat: c } };
}

function updateChat(store, id, body) {
  const c = store.getChat(id);
  if (!c) return { status: 404, json: { error: 'chat not found' } };
  if (body.title !== undefined) {
    if (typeof body.title !== 'string' || !body.title.trim()) {
      return { status: 400, json: { error: 'title is required' } };
    }
    c.title = body.title.trim();
  }
  if (body.model !== undefined) c.model = String(body.model);
  if (body.projectId !== undefined) {
    const pid = body.projectId === null ? null : String(body.projectId);
    if (pid !== null && !store.getProject(pid)) {
      return { status: 400, json: { error: 'unknown project' } };
    }
    c.projectId = pid;
  }
  if (body.skills !== undefined) {
    c.skills = validateSkills(store, body.skills);
    if (!c.skills.length) delete c.skills;
  }
  c.updatedAt = new Date().toISOString();
  store.saveChat(c);
  return { json: { chat: c } };
}

function deleteChat(store, id) {
  const c = store.getChat(id);
  if (!c) return { status: 404, json: { error: 'chat not found' } };
  store.deleteChat(id); // also removes dataDir/attachments/<chatId>/
  return { json: { ok: true } };
}

function deleteChatMessage(store, dataDir, chatId, messageId) {
  const c = store.getChat(chatId);
  if (!c) return { status: 404, json: { error: 'chat not found' } };
  const idx = c.messages.findIndex((m) => m.id === messageId);
  if (idx === -1) return { status: 404, json: { error: 'message not found' } };
  // A2: deleting messages deletes their attachment files.
  deleteAttachmentsForMessages(dataDir, chatId, c.messages.slice(idx));
  c.messages = c.messages.slice(0, idx);
  c.updatedAt = new Date().toISOString();
  store.saveChat(c);
  return { json: { chat: c } };
}

module.exports = {
  handleStream,
  listChats,
  createChat,
  getChat,
  updateChat,
  deleteChat,
  deleteChatMessage,
  validateSkills,
  resolveApiKey,
};