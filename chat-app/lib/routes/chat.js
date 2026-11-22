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
const connLib = require('../connectors');
const { createMcpManager } = require('../mcp');
const { connModelFor, streamConnCompletion } = require('./modelshelpers');
const monitorLib = require('../monitor'); // E1: ledger recording + budget checks
const { modelEntryOf, kindLabelFor, modelEntryFromCache } = require('./usagehelpers');
const projectLib = require('./projects'); // D2 validateParams (avoid a static circular destructure)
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

// C2: validate a connectors array — every id must resolve against the shared
// connector store (disabled/deleted ones still validate; they are just skipped
// later when the effective union is computed).
function validateConnectors(connectors, value) {
  const list = Array.isArray(value) ? value : [];
  const out = [];
  for (const id of list) {
    if (typeof id !== 'string' || !id) {
      const err = new Error('connectors must be an array of connector ids');
      err.status = 400;
      throw err;
    }
    if (!connectors || !connectors.get(id)) {
      const err = new Error(`unknown connector: ${id}`);
      err.status = 400;
      throw err;
    }
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

// ---------------------------------------------------------------------------
// route entry: POST /api/chats/:id/messages and /regenerate

// Entry: POST /api/chats/:id/messages and /regenerate.
// `ledger` (usage monitor) and `modelEntries` (models list for free/price
// resolution) are passed through the server — the budget check and the
// ledger write must never fail the chat.
async function handleStream(req, res, store, opts, chatId, { regenerate = false, editMessageId = null } = {}, ctx = {}) {
  // Editing a user message = truncate the chat there, replace its text, answer again.
  if (editMessageId) regenerate = true;
  const { openrouterBase } = opts;
  const flintRoot = effectiveFlintRoot(store, opts);
  const { connectors = null, mcp = null, ledger = null, modelEntries = null, budget = null } = ctx || {};
  const mcpManager = mcp || createMcpManager();
  const approvalTimeoutMs = opts.approvalTimeoutMs != null ? opts.approvalTimeoutMs : 5 * 60 * 1000;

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

  // Key check — the OpenRouter key is only needed for non-connector models
  // (C2: chatting with a connector model goes to the connector's own URL with
  // its own headers, so no OpenRouter key is required).
  const settings = store.getSettings();
  const connModel = connModelFor(connectors, bodyModel);
  const apiKey = resolveApiKey(settings, flintRoot);

  // Model resolution: the resolved model comes from bodyModel || chat.model ||
  // project.model || settings.defaultModel. The key is only required for
  // non-connector models (C2: connector models carry their own headers).
  const project = chat.projectId ? store.getProject(chat.projectId) : null;
  const model = bodyModel || chat.model || (project && project.model) || settings.defaultModel || DEFAULT_MODEL;
  if (bodyModel) chat.model = bodyModel;
  if (!apiKey && !connModel && !isConnectorId(model)) {
    sendError(res, 400, 'No OpenRouter API key set');
    return;
  }

  // E1: who is answering and what it costs — used for the budget hard stop
  // (before any paid upstream call) and for the ledger row after the stream.
  const modelEntry = modelEntryOf(model, modelEntries);
  const isConnectorModel = !!connModel;
  const provider = isConnectorModel ? (connModel.connector && connModel.connector.name) || 'connector' : 'OpenRouter';
  const free = isConnectorModel || !!(modelEntry && modelEntry.free === true);
  if (ledger && !free) {
    try {
      const block = ledger.checkBudget({
        settings,
        project,
        modelEntry,
        now: new Date(),
        budget, // optional precomputed budget override (monitor), else ledger default
      });
      if (block) {
        sendJson(res, block.status || 402, { error: block.error });
        return;
      }
    } catch {
      // a budget-check failure must never fail the chat
    }
  }

  // E1: if the model resolves to a free model via the models cache at stream
  // time (unknown to the in-memory list), re-check the free flag from disk.
  if (!free && !modelEntry && !isConnectorModel) {
    const cached = modelEntryFromCache(store.dataDir, model);
    if (cached && cached.free === true) {
      // free — ledger row will still record with cost 0 / 'free'
      void cached;
    }
  }

  // A2: capability check against the model that will answer (A1). Only when
  // there are attachments (now or in the chat history) or skills (tools are
  // only sent to models with supportsTools) do we need the model's capability
  // flags; if the model is unknown to the list (e.g. list unavailable) allow.
  const hasAttachments =
    attachmentCount(body) > 0 ||
    chat.messages.some((m) => Array.isArray(m.attachments) && m.attachments.length > 0);

  // B3: effective skills (project ∪ chat, de-duplicated; unresolved ids → missing).
  const effective = skillsLib.effectiveSkillsFor(store, chat, project);

  // C2: effective connectors (project ∪ chat; disabled/deleted skipped).
  const effectiveConnectors = connectors
    ? connLib.effectiveConnectors(project, chat, connectors.all ? connectors.all() : [])
    : [];

  let modelInfo = null;
  if (hasAttachments || effective.skills.length || connModel) {
    if (connModel) {
      modelInfo = {
        supportsImages: false,
        supportsFiles: false,
        supportsTools: false,
        supportsAudio: false,
        supportsReasoning: false,
      };
    } else {
      modelInfo = await getModel(model, { openrouterBase, dataDir: store.dataDir });
    }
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

  if (editMessageId) {
    const idx = chat.messages.findIndex((m) => m.id === editMessageId);
    if (idx === -1 || chat.messages[idx].role !== 'user') {
      sendError(res, 404, 'message not found');
      return;
    }
    if (!content.trim() && !(chat.messages[idx].attachments || []).length) {
      sendError(res, 400, 'content is required');
      return;
    }
    deleteAttachmentsForMessages(store.dataDir, chatId, chat.messages.slice(idx + 1));
    chat.messages = chat.messages.slice(0, idx + 1);
    chat.messages[idx] = { ...chat.messages[idx], content, editedAt: new Date().toISOString() };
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

  // C2: connector tools next to the skill tools. Built eagerly (before the
  // stream starts) so a dead connector can never block the chat: list errors
  // are reported in the `start` event's connectorErrors and the chat proceeds
  // with whatever tools listed successfully.
  let connectorTools = null;
  if (effectiveConnectors.length && supportsTools) {
    try {
      connectorTools = await connLib.buildConnectorTools(effectiveConnectors, mcpManager);
    } catch (err) {
      connectorTools = { tools: [], errors: [{ id: null, name: null, error: (err && err.message) || String(err) }], dropped: 0, byName: {} };
    }
  }
  const connErrors = (connectorTools && connectorTools.errors) || [];
  const connDropped = (connectorTools && connectorTools.dropped) || 0;

  const allTools = [];
  if (skillTools) allTools.push(...skillTools.tools);
  if (connectorTools) allTools.push(...connectorTools.tools);
  const allToolsArr = allTools.slice(0, 64);
  const droppedBefore = Math.max(0, allTools.length - allToolsArr.length);
  const droppedTools = connDropped + droppedBefore;

  // Combined execute: skills first (never ask), then connector tools (with
  // C6 approval gating).
  const localApprovals = new Map(); // callId -> rec (this stream only)
  const startApproval = async (meta) => {
    const callId = crypto.randomUUID();
    return new Promise((resolve) => {
      const rec = { resolve, name: meta.name, connector: meta.connector, tool: meta.tool, arguments: meta.arguments };
      const entry = registerApproval(approvalRegistry, callId, rec, approvalTimeoutMs);
      localApprovals.set(callId, entry);
      emit('tool_approval', {
        id: callId,
        name: meta.name,
        connector: meta.connector,
        tool: meta.tool,
        arguments: meta.arguments,
        readOnly: !!meta.readOnly,
      });
    });
  };

  const executeTool = async (name, args, _toolCtx) => {
    // Skill tools first (B4): they are read-only and never ask.
    if (skillTools && skillTools.execute && skillTools.tools.some((t) => t.function.name === name)) {
      return skillTools.execute(name, args, _toolCtx);
    }
    const meta = connectorTools && connectorTools.byName[name];
    if (!meta) return { ok: false, content: JSON.stringify({ error: `unknown tool: ${name}` }) };
    const { connector, toolName } = meta;
    const toolMeta = ((connectorTools.toolMetaMap || {})[name]) || {};
    const policy = (connector.toolPolicy || 'ask');
    // C6: per-chat "always allow this tool" decisions skip the gate.
    const allowedTools = Array.isArray(chat.allowedTools) ? chat.allowedTools : [];
    const needsGate = !allowedTools.includes(name) &&
      (policy === 'ask' || (policy === 'allow-read' && toolMeta.readOnlyHint !== true));
    if (needsGate) {
      const decision = await startApproval({
        name, connector: connector.name, tool: toolName,
        arguments: args, readOnly: toolMeta.readOnlyHint === true,
      });
      if (!decision.allow) {
        // C6: denied calls are returned to the model as this JSON result and
        // saved with ok:false, denied:true.
        return { ok: false, denied: true, content: '{"error":"The user declined this tool call."}' };
      }
    }
    let result;
    try {
      result = await mcpManager.callTool(connector, toolName, args, { timeoutMs: 60000 });
    } catch (err) {
      return { ok: false, content: JSON.stringify({ error: (err && err.message) || String(err || 'tool failed') }) };
    }
    const text = (result.content || []).map((it) => (it && it.text != null ? it.text : JSON.stringify(it))).join('');
    return { ok: result.ok !== false, content: text };
  };

  // Build the upstream messages; enrich the system message with the skills
  // block + hint (B4). buildUpstream takes the effective skills.
  const upstream = buildUpstream(store.dataDir, chat, modelInfo, project, effective.skills, { hasTools: supportsTools });

  // Generation controls: chat overrides project overrides settings defaults.
  const params = {
    ...((settings && settings.defaultParams) || {}),
    ...((project && project.params) || {}),
    ...(chat.params || {}),
  };
  const extraBody = {};
  for (const k of ['temperature', 'top_p', 'max_tokens', 'seed']) {
    if (typeof params[k] === 'number' && Number.isFinite(params[k])) extraBody[k] = params[k];
  }
  if (params.reasoning && params.reasoning !== 'off' && !connModel) {
    const info = modelInfo || await getModel(model, { openrouterBase, dataDir: store.dataDir });
    if (info && info.supportsReasoning) extraBody.reasoning = { effort: params.reasoning };
  }
  if (params.webSearch === true && !connModel) extraBody.plugins = [{ id: 'web' }];
  const extraSystem = [];
  const profile = (settings && settings.profile) || {};
  const about = [profile.name && `Name: ${profile.name}`, profile.about, profile.responseStyle && `Preferred response style: ${profile.responseStyle}`]
    .filter(Boolean).join('\n');
  if (about) extraSystem.push(`About the user:\n${about}`);
  if (typeof params.systemPrompt === 'string' && params.systemPrompt.trim()) extraSystem.push(params.systemPrompt.trim());
  if (extraSystem.length) {
    if (upstream.length && upstream[0].role === 'system' && typeof upstream[0].content === 'string') {
      upstream[0] = { role: 'system', content: `${upstream[0].content}\n\n${extraSystem.join('\n\n')}` };
    } else {
      upstream.unshift({ role: 'system', content: extraSystem.join('\n\n') });
    }
  }
  let reasoningSaved = '';
  let citationsSaved = [];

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
    // C6: stream closed while an approval is pending counts as deny.
    for (const [callId, rec] of localApprovals) {
      if (rec.timeout) clearTimeout(rec.timeout);
      approvalRegistry.delete(callId);
      rec.resolve({ allow: false, deny: true });
    }
    localApprovals.clear();
    onClientGone();
  });

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  const startData = { userMessage, model };
  if (effective.missing.length) startData.missingSkills = effective.missing;
  if (connErrors.length) startData.connectorErrors = connErrors;
  if (droppedTools > 0) startData.droppedTools = droppedTools;
  sse(res, 'start', startData);

  // Drain any close that happened while we were building the upstream (e.g.
  // the client saw the start/delta events and disconnected).
  if (clientGone || res.writableEnded || res.destroyed) { onClientGone(); return; }

  let assistantText = '';
  let usage = null;
  let errorMessage = null;
  let toolCalls = [];
  let finished = false;
  // E1: time to the first streamed content delta (any content chunk rounds).
  const startedAt = Date.now();
  let firstTokenAt = null;
  const noteFirstToken = () => {
    if (firstTokenAt == null) firstTokenAt = Date.now();
  };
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
      if (reasoningSaved) msg.reasoning = reasoningSaved;
      if (citationsSaved.length) msg.citations = citationsSaved;
      if (errorMessage) msg.error = errorMessage;
      else if (clientGone || abortedFlag) msg.stopped = true;
      if (latest) {
        latest.messages.push(msg);
        latest.updatedAt = msg.createdAt;
        store.saveChat(latest);
        Object.assign(chat, latest);
      }
    }
    // E1: one ledger row per model call. A ledger failure must never fail the
    // chat, so this is wrapped and never awaited.
    if (ledger) {
      try {
        const wallMs = Date.now() - startedAt;
        const ok = !errorMessage && !!assistantText;
        const ttft = firstTokenAt != null ? Math.max(0, firstTokenAt - startedAt) : null;
        const u = usage || {};
        const promptTokens = u.prompt_tokens != null ? u.prompt_tokens : null;
        const completionTokens = u.completion_tokens != null ? u.completion_tokens : null;
        const totalTokens = u.total_tokens != null ? u.total_tokens : (promptTokens != null || completionTokens != null
          ? (promptTokens || 0) + (completionTokens || 0)
          : null);
        const hasUpstreamCost = typeof u.cost === 'number' && Number.isFinite(u.cost);
        let cost = hasUpstreamCost ? u.cost : null;
        let costSource = free ? 'free' : (isConnectorModel ? 'estimated' : null);
        if (hasUpstreamCost) costSource = 'provider';
        else if (costSource == null) {
          // OpenRouter model with no upstream cost → estimate from prices.
          cost = monitorLib.estimateCost({ model, promptTokens, completionTokens, reasoningTokens: 0 });
          costSource = 'estimated';
        }
        const row = ledger.record({
          kind: kindLabelFor(regenerate),
          chatId: chat.id,
          projectId: chat.projectId != null ? chat.projectId : null,
          model,
          provider,
          promptTokens,
          completionTokens,
          reasoningTokens: 0,
          totalTokens,
          cost,
          costSource,
          ms: wallMs,
          ttftMs: ttft,
          toolCalls: toolCalls.length,
          ok,
          error: errorMessage || undefined,
        });
        if (errorMessage && row) {
          // include the error text in the persisted ledger row
          row.error = typeof errorMessage === 'string' ? errorMessage : undefined;
        }
      } catch {
        // ledger write failures never fail the chat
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
  // The tool loop emits (event, data); note the first content delta for TTFT
  // and pass every event through unchanged.
  const emitContent = (event, data) => {
    if (event === 'delta' && data && data.text != null) noteFirstToken();
    emit(event, data);
  };
  const runLoop = runToolLoop({
    model: connModel ? connModel.modelId : model,
    messages: upstream,
    tools: allToolsArr,
    executeTool,
    signal: abort.signal,
    emit: emitContent,
    openrouterBase,
    apiKey,
    extraBody,
    _conn: connModel ? connModel.connector : null,
    _streamConn: connModel ? streamConnCompletion : null,
    _streamOpenRouter: connModel ? null : undefined,
  });
  runLoop.then((result) => {
    if (result) {
      assistantText = result.content || '';
      usage = result.usage ? mapUsage(result.usage) : null;
      toolCalls = Array.isArray(result.toolCalls) ? result.toolCalls : [];
      reasoningSaved = result.reasoning || '';
      citationsSaved = Array.isArray(result.citations) ? result.citations : [];
      // C2: connector tool call records carry { connector, tool: originalName }.
      const byName = (connectorTools && connectorTools.byName) || {};
      toolCalls = toolCalls.map((tc) => {
        const meta = byName[tc.name];
        if (!meta) return tc;
        return Object.assign({}, tc, { connector: meta.connector.name, tool: meta.toolName });
      });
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
    else if (connModel) errorMessage = `Connection to ${connModel.connector.name} was lost.`;
    else errorMessage = 'Connection to OpenRouter was lost.';
    finish();
  });
}

// ---------------------------------------------------------------------------
// helpers for the stream route

function attachmentCount(body) {
  return Array.isArray(body.attachments) ? body.attachments.length : 0;
}

// A model id of the form conn:<connectorId>:<modelId> resolves through the
// connector store (no OpenRouter key needed).
function isConnectorId(model) {
  return typeof model === 'string' && model.startsWith('conn:');
}

// ---------------------------------------------------------------------------
// JSON CRUD

function listChats(store, projectIdParam, { archived = false } = {}) {
  let chats = store.listChats().filter((c) => !!c.archived === !!archived);
  if (projectIdParam === 'none') {
    chats = chats.filter((c) => c.projectId === null || c.projectId === undefined);
  } else if (projectIdParam) {
    chats = chats.filter((c) => c.projectId === projectIdParam);
  }
  chats.sort((a, b) => (!!b.starred - !!a.starred) || (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  return { chats: chats.map(chatSummary) };
}

function createChat(store, body, connectors) {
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
  // C2: per-chat connectors at creation; unknown ids → 400.
  if (body.connectors !== undefined) {
    try {
      chat.connectors = validateConnectors(connectors, body.connectors);
      if (!chat.connectors.length) delete chat.connectors;
    } catch (err) {
      return { status: err.status || 400, json: { error: err.message || 'invalid connectors' } };
    }
  }
  store.saveChat(chat);
  return { status: 201, json: { chat } };
}

function getChat(store, id) {
  const c = store.getChat(id);
  if (!c) return { status: 404, json: { error: 'chat not found' } };
  return { json: { chat: c } };
}

function updateChat(store, id, body, connectors) {
  const c = store.getChat(id);
  if (!c) return { status: 404, json: { error: 'chat not found' } };
  if (body.title !== undefined) {
    if (typeof body.title !== 'string' || !body.title.trim()) {
      return { status: 400, json: { error: 'title is required' } };
    }
    c.title = body.title.trim();
  }
  if (body.model !== undefined) c.model = String(body.model);
  for (const flag of ['starred', 'archived']) {
    if (body[flag] !== undefined) {
      if (typeof body[flag] !== 'boolean') return { status: 400, json: { error: `${flag} must be true or false` } };
      if (body[flag]) c[flag] = true; else delete c[flag];
    }
  }
  if (body.projectId !== undefined) {
    const pid = body.projectId === null ? null : String(body.projectId);
    if (pid !== null && !store.getProject(pid)) {
      return { status: 400, json: { error: 'unknown project' } };
    }
    c.projectId = pid;
  }
  // D2: Chat.params — same validation as settings defaultParams.
  if (body.params !== undefined) {
    const params = projectLib.validateParams(store, body.params);
    if (!params.ok) return { status: 400, json: { error: params.error } };
    if (Object.keys(params.value).length) c.params = params.value;
    else delete c.params;
  }
  if (body.skills !== undefined) {
    c.skills = validateSkills(store, body.skills);
    if (!c.skills.length) delete c.skills;
  }
  // C2: per-chat connectors; unknown ids → 400.
  if (body.connectors !== undefined) {
    try {
      c.connectors = validateConnectors(connectors, body.connectors);
      if (!c.connectors.length) delete c.connectors;
    } catch (err) {
      return { status: err.status || 400, json: { error: err.message || 'invalid connectors' } };
    }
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

// ---------------------------------------------------------------------------
// C6: tool approvals

// Pending approvals are kept per server instance (shared across requests): the
// SSE stream registers them, and POST /api/chats/:id/tool-approvals/:callId
// resolves them. Key: callId -> { resolve, timeout, name, connector, tool }
const approvalRegistry = new Map();

// Register a pending approval; returns a record with resolve/deny + timeout.
function registerApproval(registry, callId, rec, timeoutMs) {
  const rec2 = { resolve: rec.resolve, name: rec.name };
  rec2.timeout = setTimeout(() => {
    if (registry.delete(callId)) rec.resolve({ allow: false, deny: true });
  }, timeoutMs);
  rec2.timeout.unref();
  registry.set(callId, rec2);
  return rec2;
}

// POST /api/chats/:id/tool-approvals/:callId — the browser's answer to a
// pending `tool_approval` SSE event.
async function handleApproval(req, res, store, opts, chatId, callId) {
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    sendError(res, err.status || 400, err.message || 'bad request');
    return;
  }
  const decision = body && body.decision;
  if (!['allow', 'deny', 'always'].includes(decision)) {
    sendError(res, 400, 'decision must be allow, deny or always');
    return;
  }
  const rec = approvalRegistry.get(callId);
  if (!rec) {
    sendError(res, 404, 'no pending approval with that id');
    return;
  }
  if (decision === 'always') {
    // remember the full tool name in chat.allowedTools
    const chat = store.getChat(chatId);
    if (!chat) {
      sendError(res, 404, 'chat not found');
      return;
    }
    const list = Array.isArray(chat.allowedTools) ? chat.allowedTools : [];
    if (!list.includes(rec.name)) list.push(rec.name);
    chat.allowedTools = list;
    store.saveChat(chat);
  }
  approvalRegistry.delete(callId);
  if (rec.timeout) clearTimeout(rec.timeout);
  rec.resolve({ allow: decision !== 'deny', deny: decision === 'deny' });
  sendJson(res, 200, { ok: true });
}

module.exports = {
  handleStream,
  handleApproval,
  listChats,
  createChat,
  getChat,
  updateChat,
  deleteChat,
  deleteChatMessage,
  validateSkills,
  validateConnectors,
  resolveApiKey,
  approvalRegistry,
  registerApproval,
};