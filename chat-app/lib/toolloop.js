'use strict';

// Generic tool loop (Round B5) — knows nothing about skills or any specific
// tool provider. Round C registers connector tools through the same interface.
//
//   runToolLoop({ model, messages, tools, executeTool, signal, emit, openrouterBase, apiKey })
//
// The caller supplies:
//   - model:        upstream model id
//   - messages:     initial messages array (system + history + the new user msg)
//   - tools:        OpenAI-style tool definitions ([{ type:'function', function:{...} }])
//   - executeTool:  async (name, args, ctx) => ({ ok, content }) — resolves one call
//   - signal:       AbortSignal; abort stops the loop between and during rounds
//   - emit:         (event, data) => void — SSE events the caller relays to the client
//   - openrouterBase/apiKey: upstream connection details
//
// Behaviour (B5):
//   - Calls upstream with stream:true and tools; accumulates streamed
//     delta.tool_calls fragments keyed by index (id, function.name,
//     function.arguments pieces are concatenated).
//   - When a turn finishes with tool calls (finish_reason 'tool_calls' or any
//     accumulated calls), appends the assistant message
//     { role:'assistant', content: text||null, tool_calls:[...] }, executes each
//     call sequentially, appends { role:'tool', tool_call_id, content } (content
//     cut to 30 000 chars), and calls upstream again. At most 8 rounds; on the
//     9th call upstream once more with tool_choice:'none'.
//   - Bad JSON arguments -> tool result { error: 'invalid arguments: ...' } (loop
//     continues). A tool that throws -> { error: message }.
//   - Emits 'tool_call' { id, name, arguments } before executing and
//     'tool_result' { id, name, ok, summary (first 300 chars), ms } after.
//     'delta' text from every round is concatenated into one assistant message.
//   - usage is summed across rounds (tokens and cost).
//
// Returns { content, usage, toolCalls, errorMessage } — the caller persists the
// assistant message (and archives nothing for the tool messages, per B5).

const { streamCompletion } = require('./openrouter');

const TOOL_RESULT_CAP = 30000;
const MAX_ROUNDS = 8;
const SUMMARY_CAP = 300;
function sumUsage(list) {
  const out = {};
  for (const u of list) {
    if (!u) continue;
    for (const key of ['prompt_tokens', 'completion_tokens', 'total_tokens', 'cost']) {
      if (u[key] != null) {
        out[key] = (out[key] || 0) + u[key];
      }
    }
  }
  return Object.keys(out).length ? out : null;
}

function cut(s, n) {
  const t = String(s == null ? '' : s);
  return t.length > n ? t.slice(0, n) : t;
}

function summaryOf(content) {
  const t = String(content == null ? '' : content);
  const oneLine = t.replace(/\s+/g, ' ').trim();
  return cut(oneLine, SUMMARY_CAP);
}

// Parses JSON arguments leniently: returns { ok, value } where value is the
// parsed object or a string.
function parseArgs(raw) {
  if (raw == null) return { ok: true, value: {} };
  if (typeof raw === 'object') return { ok: true, value: raw };
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false, value: raw };
  }
}

function readUpstream(response, { signal, onEvent }) {
  if (!response || !response.ok || !response.body) {
    return Promise.reject(new Error(`upstream error (HTTP ${response && response.status})`));
  }
  const reader = response.body.getReader();

  // Abort must actively cancel the upstream body — relying on fetch's signal
  // to tear down the socket is not enough in some Node fetch versions — so the
  // mock's mid-stream 'close' fires and the loop can stop promptly.
  const onAbort = () => {
    reader.cancel().catch(() => {});
  };
  if (signal) {
    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  }

  const decoder = new TextDecoder();
  let buffer = '';

  const step = () =>
    reader.read().then(({ done, value }) => {
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith(':')) continue;
        if (!trimmed.startsWith('data:')) continue;
        const data = trimmed.slice(5).trim();
        if (data === '[DONE]') return;
        let parsed;
        try {
          parsed = JSON.parse(data);
        } catch {
          continue;
        }
        onEvent(parsed);
        if (process.env.RU_PROBE) console.error("RU EVENT:", JSON.stringify(parsed.choices && parsed.choices[0] && parsed.choices[0].delta));
      }
      return step();
    });

  return step().catch((err) => {
    if (signal && signal.aborted) return; // swallow reader errors after abort
    throw err;
  });
}

/**
 * Runs the loop. Never throws for tool errors or bad JSON — those become tool
 * results. Can only reject on upstream connection failures or abort.
 */
async function runToolLoop({ model, messages, tools, executeTool, signal, emit, openrouterBase, apiKey, extraBody, _conn, _streamConn, _streamOpenRouter }) {
  const log = (event, data) => {
    if (typeof emit === 'function') emit(event, data);
  };

  // When the caller supplies a connector streaming function (C2), use it
  // instead of OpenRouter: no usage:{include:true}, no X-Title, no OR key.
  const isConn = typeof _streamConn === 'function' && _conn;
  const callStream = isConn
    ? (body, sig) => _streamConn({ connector: _conn, modelId: model, body, signal: sig })
    : (body, sig) => streamCompletion({ openrouterBase, apiKey, body, signal: sig });

  const upstreamMessages = messages.map((m) => ({ role: m.role, content: m.content }));

  let assistantText = '';
  let reasoningText = '';
  const citations = [];
  const usageRounds = [];
  const toolCallsAll = [];
  let errorMessage = null;
  let finished = false;
  let rounds = 0;

  const abort = () => {
    if (signal && signal.aborted) {
      finished = true;
      return true;
    }
    return false;
  };

  const callUpstream = async (msgs, opts = {}) => {
    if (abort()) return null;
    const body = {
      model,
      messages: msgs,
      stream: true,
      ...(isConn ? {} : { usage: { include: true } }),
      ...(tools && tools.length ? { tools } : {}),
      // Generation controls (temperature, max_tokens, reasoning, plugins …).
      ...(extraBody || {}),
      ...opts,
    };
    let res;
    try {
      res = await callStream(body, signal);
    } catch (err) {
      if (signal && signal.aborted) return null;
      throw err;
    }
    if (signal && signal.aborted) return null;
    if (!res.ok || !res.body) {
      let detail = `upstream error (HTTP ${res.status})`;
      try {
        const j = await res.json();
        if (j && j.error && j.error.message) detail = String(j.error.message);
      } catch {
        // fall through
      }
      const err = new Error(detail);
      err.upstreamDetail = detail;
      throw err;
    }

    const calls = []; // accumulated tool calls for this turn, by index
    let text = '';
    let finishReason = null;
    let usage = null;

    await readUpstream(res, {
      signal,
      onEvent: (parsed) => {
        if (signal && signal.aborted) return; // no more events after abort
        if (parsed && parsed.error && parsed.error.message) {
          errorMessage = String(parsed.error.message);
          finished = true;
          return;
        }
        if (parsed.usage) usage = parsed.usage;
        const choice = parsed.choices && parsed.choices[0];
        if (!choice) return;
        if (choice.finish_reason) finishReason = choice.finish_reason;
        const delta = choice.delta || {};
        if (typeof delta.content === 'string' && delta.content) {
          text += delta.content;
          log('delta', { text: delta.content });
        }
        if (typeof delta.reasoning === 'string' && delta.reasoning) {
          if (reasoningText.length < 100000) reasoningText += delta.reasoning;
          log('reasoning', { text: delta.reasoning });
        }
        // Web-search results arrive as url_citation annotations.
        for (const a of delta.annotations || (choice.message && choice.message.annotations) || []) {
          const c = a && a.type === 'url_citation' ? (a.url_citation || a) : null;
          if (c && typeof c.url === 'string' && /^https?:\/\//.test(c.url) && !citations.some((x) => x.url === c.url)) {
            citations.push({ url: c.url, title: typeof c.title === 'string' ? c.title.slice(0, 200) : '' });
          }
        }
        for (const tc of delta.tool_calls || []) {
          const idx = tc.index != null ? tc.index : 0;
          if (!calls[idx]) {
            calls[idx] = { id: null, name: '', arguments: '' };
          }
          if (tc.id) calls[idx].id = tc.id;
          if (tc.function) {
            if (tc.function.name) calls[idx].name += tc.function.name;
            if (tc.function.arguments) calls[idx].arguments += tc.function.arguments;
          }
        }
      },
    });

    // The reader may have produced chunk N (with the H chunk) while the abort
    // raced in; whether the socket close has landed by now is not guaranteed —
    // but we must still stop the loop (abort won below).
    if (usage) usageRounds.push(usage);
    return { text, calls, finishReason, errorMessage };
  };

  let current = upstreamMessages;
  let roundText = '';
  let roundCalls = [];
  let lastErrorFromUpstream = false;

  for (rounds = 0; rounds <= MAX_ROUNDS; rounds++) {
    if (abort()) break;
    const isLast = rounds === MAX_ROUNDS; // 9th call (after 8 executed rounds)
    const turn = await callUpstream(current, isLast ? { tool_choice: 'none' } : {});

    if (!turn) break; // aborted or finished
    assistantText += turn.text;
    // Abort may have landed while the turn was streaming: stop the loop now
    // (partial text is already accumulated) instead of executing more tools.
    if (signal && signal.aborted) break;
    if (turn.errorMessage || finished) {
      if (turn.errorMessage) errorMessage = turn.errorMessage;
      break;
    }
    for (const c of turn.calls) {
      if (c && (c.id || c.name)) roundCalls.push({ ...c });
    }

    const hasCalls = isLast ? false : turn.calls.some((c) => c && (c.id || c.name));
    if (!hasCalls) {
      // normal finish: plain assistant text
      errorMessage = null;
      break;
    }

    // ---- execute the turn's tool calls sequentially
    const assistantMsg = {
      role: 'assistant',
      content: turn.text || null,
      tool_calls: turn.calls
        .filter((c) => c && (c.id || c.name))
        .map((c) => ({
          id: c.id,
          type: 'function',
          function: { name: c.name, arguments: c.arguments },
        })),
    };
    current = current.concat([assistantMsg]);

    for (const c of turn.calls) {
      if (!c || (!c.id && !c.name)) continue;
      if (abort()) break;
      const { id, name, arguments: rawArgs } = c;
      const parsed = parseArgs(rawArgs);
      const argsForEvent = parsed.ok ? parsed.value : rawArgs;
      log('tool_call', { id, name, arguments: argsForEvent });

      const started = Date.now();
      let result;
      let ok = true;
      let denied = false;
      let extra = null;
      if (!parsed.ok) {
        result = { error: `invalid arguments: ${cut(String(rawArgs), 200)}` };
        ok = false;
      } else {
        try {
          result = await executeTool(name, parsed.value, {});
        } catch (err) {
          result = { error: String(err && err.message || err || 'tool failed') };
          ok = false;
        }
      }
      if (result && typeof result === 'object' && 'ok' in result) {
        ok = result.ok !== false;
        if (result.denied === true) denied = true;
        if (result.extra) extra = result.extra;
        result = result.content;
      } else if (result && typeof result === 'object' && 'error' in result) {
        ok = false;
        result = result.error;
      }
      const ms = Date.now() - started;
      const content = cut(typeof result === 'string' ? result : JSON.stringify(result), TOOL_RESULT_CAP);
      const summary = summaryOf(content);
      const toolCallRecord = {
        id,
        name,
        arguments: argsForEvent,
        ok,
        summary,
        ms,
      };
      if (denied) toolCallRecord.denied = true;
      if (extra) toolCallRecord.extra = extra;
      toolCallsAll.push(toolCallRecord);
      log('tool_result', { id, name, ok, summary, ms });
      current.push({ role: 'tool', tool_call_id: id, content });
    }
    if (abort()) break;
  }

  // If we exit the loop with calls pending (e.g. the 9th round produced calls
  // that were not executed), nothing more to do: text is what we have.
  return {
    content: assistantText,
    usage: sumUsage(usageRounds),
    toolCalls: toolCallsAll,
    reasoning: reasoningText.slice(0, 100000),
    citations,
    errorMessage,
    rounds,
  };
}

module.exports = { runToolLoop, sumUsage, parseArgs, cut, summaryOf, TOOL_RESULT_CAP, MAX_ROUNDS };