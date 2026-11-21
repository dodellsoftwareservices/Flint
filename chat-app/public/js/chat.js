/* ============================================================
   Flint Chat — messages, streaming, composer UI (sending/regenerate)
   ============================================================ */
import { api } from './api.js';
import { state, set } from './state.js';
import { $, toast, fmtCost, autoGrow } from './util.js';
import { renderMarkdown } from './markdown.js';
import { updateModelLabel } from './models.js';
import { loadChats, updateHeader, newChat } from './sidebar.js';
import { isToolEvent, onToolCall, onToolResult, appendToolCalls } from './tools.js';
import { onToolApproval } from './approvals.js';
import { appendMessageActions } from './messageActions.js';

/* ============================================================
   MESSAGES
   ============================================================ */
export function renderMessages() {
  const wrap = $('messages');
  wrap.textContent = '';
  const empty = $('empty-state');
  const composer = $('composer-wrap');
  const pane = $('pane-chat');
  const toolsNote = $('no-tools-note');
  // "Empty" means nothing to show yet: no chat open, or an open chat with no messages.
  const msgs = (state.currentChat && state.currentChat.messages) || [];
  const isEmpty = msgs.length === 0;
  empty.classList.toggle('hidden', !isEmpty);
  pane.classList.toggle('has-empty', isEmpty);
  composer.classList.remove('hidden');
  if (isEmpty) {
    if (toolsNote) toolsNote.classList.add('hidden');
    updateEmptyState();
    updateToolsNote();
    return;
  }
  updateToolsNote();
  const frag = document.createDocumentFragment();
  msgs.forEach((m, i) => {
    frag.appendChild(renderMessage(m, i === msgs.length - 1, msgs));
  });
  wrap.appendChild(frag);
  wrap.scrollTop = wrap.scrollHeight;
}

function updateEmptyState() {
  if (!state.currentChat) {
    $('empty-context-line').textContent = '';
    return;
  }
  const pid = state.currentChat.projectId;
  const p = pid ? state.projects.find((x) => x.id === pid) : null;
  $('empty-context-line').textContent = p ? 'In ' + p.name : '';
}

function updateToolsNote() {
  const note = $('no-tools-note');
  if (!note) return;
  const chat = state.currentChat;
  const skills = (chat && (chat.skills || (chat.effectiveSkills || []))) || [];
  const hasSkills = skills.length > 0;
  const model = state.currentModel || state.settings.defaultModel;
  const mi = state.models.find((m) => m.id === model) || null;
  // absence of the flag => treat as capable (unknown model)
  const supportsTools = mi ? (mi.supportsTools !== false) : true;
  const noTools = hasSkills && !supportsTools;
  note.classList.toggle('hidden', !noTools);
  if (noTools) note.textContent = "This model can't call tools — skills are loaded as text only.";
}

function renderMessage(m, isLast, allMsgs) {
  if (m.role === 'user') {
    const wrap = document.createElement('div');
    wrap.className = 'msg msg-user';
    wrap.dataset.mid = m.id != null ? String(m.id) : '';
    wrap.dataset.role = 'user';
    const bubble = document.createElement('div');
    bubble.className = 'bubble';
    if (m.content) bubble.textContent = m.content || '';
    const atts = Array.isArray(m.attachments) ? m.attachments : [];
    if (atts.length) {
      const attBox = document.createElement('div');
      attBox.className = 'msg-attachments';
      atts.forEach((a) => {
        if (a.kind === 'image') {
          const img = document.createElement('img');
          img.className = 'msg-attachment-img';
          img.src = (state.currentChat ? '/api/chats/' + state.currentChat.id + '/attachments/' + a.id : '') ;
          img.alt = a.name || 'attachment';
          img.title = a.name || 'attachment';
          img.addEventListener('click', () => {
            import('./attachments.js').then((mod) => mod.openLightbox(img.src, img.alt));
          });
          attBox.appendChild(img);
        } else {
          const chip = document.createElement('div');
          chip.className = 'msg-attachment-file';
          const nm = document.createElement('span');
          nm.textContent = a.name || a.id || 'file';
          const size = document.createElement('span');
          size.className = 'att-size';
          size.textContent = fmtBytes(a.bytes != null ? a.bytes : 0);
          chip.appendChild(nm);
          chip.appendChild(size);
          attBox.appendChild(chip);
        }
      });
      wrap.appendChild(attBox);
    }
    wrap.appendChild(bubble);
    return wrap;
  }
  // assistant
  const wrap = document.createElement('div');
  wrap.className = 'msg msg-assistant';
  wrap.dataset.mid = m.id != null ? String(m.id) : '';
  wrap.dataset.role = 'assistant';

  if (m.error) {
    const err = document.createElement('div');
    err.className = 'msg-error';
    err.textContent = m.error;
    wrap.appendChild(err);
    return wrap;
  }

  // tool activity rows (B6) — above the assistant text
  const toolCalls = Array.isArray(m.toolCalls) ? m.toolCalls : [];
  if (toolCalls.length) {
    const toolBox = document.createElement('div');
    toolBox.className = 'msg-tools';
    appendToolCalls(toolBox, toolCalls);
    wrap.appendChild(toolBox);
  }

  const body = document.createElement('div');
  body.className = 'md-body';
  const rendered = renderMarkdown(m.content || '');
  body.appendChild(rendered);
  wrap.appendChild(body);

  const meta = document.createElement('div');
  meta.className = 'msg-meta';
  const parts = [];
  if (m.model) parts.push(m.model);
  if (m.usage) {
    const { prompt_tokens, completion_tokens, total_tokens, cost } = m.usage || {};
    const bits = [];
    if (total_tokens != null) bits.push(total_tokens + ' tokens');
    else if (prompt_tokens != null || completion_tokens != null) {
      bits.push(((prompt_tokens || 0) + (completion_tokens || 0)) + ' tokens');
    }
    if (cost != null) bits.push(fmtCost(cost));
    if (bits.length) parts.push(bits.join(' · '));
  }
  if (parts.length) {
    const dim = document.createElement('span');
    dim.textContent = parts.join('  ·  ');
    meta.appendChild(dim);
  }
  // D3: timestamp on hover (full local date-time as the tooltip)
  if (m.createdAt || m.at) {
    const ts = document.createElement('span');
    ts.className = 'msg-time';
    const d = new Date(m.createdAt || m.at);
    if (!Number.isNaN(d.getTime())) {
      ts.textContent = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      ts.title = d.toLocaleString();
    }
    if (m.role === 'user') {
      // user bubbles put the time next to the bubble (see CSS order)
      wrap.appendChild(ts);
    } else {
      meta.appendChild(ts);
    }
  }
  wrap.appendChild(meta);

  // D2: persisted reasoning block (collapsed, with saved summary)
  if (m.reasoning && !m.error) {
    const details = document.createElement('details');
    details.className = 'thinking';
    const sum = document.createElement('summary');
    sum.textContent = 'Thought for ' + fmtThinkingDuration(m.reasoningElapsed);
    details.appendChild(sum);
    const tbody = document.createElement('div');
    tbody.className = 'thinking-body';
    tbody.textContent = m.reasoning;
    details.appendChild(tbody);
    wrap.appendChild(details);
  }

  // D2: citations (numbered source chips, open in new tab)
  if (Array.isArray(m.citations) && m.citations.length) {
    const citBox = document.createElement('div');
    citBox.className = 'msg-citations';
    m.citations.forEach((c, i) => {
      const a = document.createElement('a');
      a.className = 'citation-chip';
      a.href = c.url || '#';
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.title = c.url || '';
      const num = document.createElement('span');
      num.className = 'cnum';
      num.textContent = String(i + 1);
      a.appendChild(num);
      a.appendChild(document.createTextNode((c.title || c.url || 'Source').slice(0, 60)));
      citBox.appendChild(a);
    });
    wrap.appendChild(citBox);
  }

  // D1: hover actions + branch switcher
  appendMessageActions(wrap, m, isLast);
  return wrap;
}

function fmtThinkingDuration(elapsedSec) {
  if (elapsedSec == null) return 'a moment';
  const s = Math.round(elapsedSec);
  return s + ' s';
}

/* ============================================================
   SSE STREAMING
   ============================================================ */
export async function sendMessage() {
  const textarea = $('composer');
  const content = textarea.value.trim();
  if (state.isStreaming) return;

  // capability gate: a blocked attachment disables Send
  const att = await import('./attachments.js');
  if (att.hasBlockedAttachments()) {
    toast('Remove or fix the flagged attachment before sending', true);
    return;
  }
  if (!content && att.pendingAttachments.length === 0) return;

  if (!state.currentChat) {
    try {
      await newChat();
    } catch (e) {
      toast('Could not start chat: ' + e.message, true);
      return;
    }
    if (!state.currentChat) return;
  }

  const chatId = state.currentChat.id;
  const body = { model: state.currentModel || undefined };
  if (content) body.content = content;
  if (att.pendingAttachments.length) {
    body.attachments = await att.buildAttachmentPayload();
    att.clearPendingAttachments();
  }
  textarea.value = '';
  autoGrow(textarea);
  const { updateSendState } = await import('./util.js');
  updateSendState();

  // D2: generation params (temperature / top_p / max_tokens / seed /
  // reasoning / webSearch / systemPrompt / style)
  const { paramsForRequest } = await import('./params.js');
  const params = paramsForRequest();
  if (Object.keys(params).length) body.params = params;
  await stream('/api/chats/' + chatId + '/messages', body);
}

function regenerate(chatId) {
  if (state.isStreaming) return;
  stream('/api/chats/' + chatId + '/regenerate', { model: state.currentModel || undefined });
}

/** regenerate with a specific model (Retry with…). */
export function streamRegenerate(chatId, modelId) {
  if (state.isStreaming) return;
  stream('/api/chats/' + chatId + '/regenerate', { model: modelId || undefined });
}

/** Edit & resend a user message (D1). */
export function streamEdit(url, body) {
  return stream(url, body);
}

/** Delete from here (D1). */
export function deleteFromMessage(chatId, messageId) {
  if (state.isStreaming) return;
  try {
    return api('/api/chats/' + chatId + '/messages/' + messageId, { method: 'DELETE' }).then(() => {
      toast('Messages removed');
      import('./sidebar.js').then((m) => m.openChat(chatId));
    }).catch((e) => {
      toast('Could not delete: ' + e.message, true);
    });
  } catch (e) {
    toast('Could not delete: ' + e.message, true);
  }
}

/** Restore a branch (D1). */
export function restoreBranch(chatId, branchId, newIdx) {
  if (state.isStreaming) return;
  return api('/api/chats/' + chatId + '/branches/' + branchId + '/restore', { method: 'POST' })
    .then(() => {
      import('./sidebar.js').then((m) => m.openChat(chatId));
      toast('Branch restored');
    })
    .catch((e) => toast('Could not restore branch: ' + e.message, true));
}

/** scroll a message into view (palette open) + flash highlight it */
export function scrollToMessage(messageId, flashMessageId) {
  const el = document.querySelector('.msg[data-mid="' + CSS.escape(String(messageId)) + '"]');
  if (!el) return;
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  if (flashMessageId) {
    el.classList.add('pal-flash');
    setTimeout(() => el.classList.remove('pal-flash'), 1800);
  }
}

/** edit-your-last-message (↑ in empty composer) */
export function editLastUserMessage(m) {
  const msgEl = document.querySelector('.msg[data-mid="' + CSS.escape(String(m.id)) + '"]');
  if (!msgEl) return;
  const acts = msgEl.querySelector('.msg-actions');
  if (acts) {
    import('./messageActions.js').then((mod) => mod.startEditFromRow(msgEl, m));
  }
}

/** keyboard support for the branch switcher arrows */
export function bindBranchArrowKeys(wrap) {
  wrap.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') {
      const p = wrap.querySelector('button[aria-label="Previous branch"]');
      if (p && !p.disabled) { e.preventDefault(); p.click(); }
    } else if (e.key === 'ArrowRight') {
      const n = wrap.querySelector('button[aria-label="Next branch"]');
      if (n && !n.disabled) { e.preventDefault(); n.click(); }
    }
  });
}

async function stream(url, body) {
  if (state.isStreaming) return;
  // extract chat id from the URL (/api/chats/:id/...) so the catch/final
  // paths below can refresh from server truth
  const chatId = (url.match(/\/api\/chats\/([^/]+)/) || [])[1];
  set('isStreaming', true);
  setStreamingUI(true);
  state.streamAbort = new AbortController();

  // optimistic user message
  let pendingAssistant = null;
  let lastRender = 0;

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: state.streamAbort.signal
    });

    if (!res.ok) {
      let msg = 'HTTP ' + res.status;
      try {
        const data = await res.json();
        if (data && data.error) msg = data.error;
      } catch (e) { /* ignore */ }
      toast(msg, true);
      return;
    }
    if (!res.body) throw new Error('Streaming not supported by this browser');

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let userMsg = null;
    let doneFlag = false;
    let gotError = false;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split('\n\n');
      buffer = events.pop();
      for (const raw of events) {
        handleSSEEvent(raw);
      }
    }
    // flush remaining
    if (buffer.trim()) handleSSEEvent(buffer);

    function handleSSEEvent(raw) {
      let event = 'message';
      const dataLines = [];
      for (const line of raw.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
      }
      if (!dataLines.length) return;
      const dataStr = dataLines.join('\n');
      let data;
      try { data = JSON.parse(dataStr); } catch (e) { return; }

      if (event === 'start') {
        userMsg = data.userMessage;
        appendUserBubble(userMsg);
      } else if (event === 'delta') {
        if (data.text) {
          if (!pendingAssistant) {
            pendingAssistant = createAssistantEl();
          }
          pendingAssistant.text += data.text;
          const now = Date.now();
          if (now - lastRender >= 80) {
            updateAssistantEl(pendingAssistant);
            lastRender = now;
          }
        }
      } else if (event === 'reasoning') {
        if (data.text) {
          if (!pendingAssistant) pendingAssistant = createAssistantEl();
          pendingAssistant.thinking = (pendingAssistant.thinking || '') + data.text;
          // only re-render details occasionally
          const now = Date.now();
          if (now - lastRender >= 80) {
            updateAssistantEl(pendingAssistant);
            lastRender = now;
          }
        }
      } else if (event === 'tool_call') {
        // live tool activity row (B6)
        onToolCall(data || {});
      } else if (event === 'tool_result') {
        onToolResult(data || {});
      } else if (event === 'tool_approval') {
        onToolApproval(chatId, data || {});
      } else if (event === 'done') {
        doneFlag = true;
        if (pendingAssistant) updateAssistantEl(pendingAssistant);
        if (data.message) {
          // replace optimistic assistant with the persisted one
          if (state.currentChat) {
            state.currentChat.messages.push(data.message);
          }
        }
        if (data.chat) {
          // refresh summary list
          if (state.currentChat) state.currentChat.title = data.chat.title;
          loadChats(state.selectedProjectId);
        }
      } else if (event === 'error') {
        gotError = true;
        const msg = data.message || 'Stream error';
        if (pendingAssistant) {
          pendingAssistant.isError = true;
          pendingAssistant.error = msg;
          updateAssistantEl(pendingAssistant);
        } else {
          // inline red notice in the message area (spec: show error events
          // as a red inline notice)
          const wrap = document.createElement('div');
          wrap.className = 'msg msg-assistant';
          const err = document.createElement('div');
          err.className = 'msg-error';
          err.textContent = msg;
          wrap.appendChild(err);
          $('messages').appendChild(wrap);
          scrollToBottomIfAtBottom();
        }
      }
    }

    // final refresh from server truth
    try {
      const full = await api('/api/chats/' + chatId);
      state.currentChat = full.chat;
      set('currentModel', state.currentChat.model || state.settings.defaultModel);
      updateModelLabel();
    } catch (e) { /* ignore */ }
    if (!(gotError && !pendingAssistant)) {
      // a full re-render would wipe an inline error notice (no assistant
      // message was persisted), so keep the DOM as-is in that case
      renderMessages();
    }
    const { updateHeader } = await import('./sidebar.js');
    updateHeader();
    const { loadChats } = await import('./sidebar.js');
    await loadChats(state.selectedProjectId);  } catch (e) {
    if (e.name === 'AbortError') {
      // stopped by user; refresh from server (partial text persisted there)
      try {
        const full = await api('/api/chats/' + chatId);
        state.currentChat = full.chat;
      } catch (e2) { /* ignore */ }
      renderMessages();
      const { updateHeader } = await import('./sidebar.js');
      updateHeader();
      const { loadChats } = await import('./sidebar.js');
      await loadChats(state.selectedProjectId);    } else {
      toast('Stream failed: ' + e.message, true);
    }
  } finally {
    set('isStreaming', false);
    state.streamAbort = null;
    setStreamingUI(false);
    const { updateSendState } = await import('./util.js');
    updateSendState();
  }
}

function appendUserBubble(userMsg) {
  if (!userMsg) return;
  if (!state.currentChat) state.currentChat = { messages: [] };
  if (!state.currentChat.messages) state.currentChat.messages = [];
  const wrap = $('messages');
  // don't duplicate if we already optimistically appended
  const last = state.currentChat.messages[state.currentChat.messages.length - 1];
  if (last && last.id === userMsg.id) return;
  state.currentChat.messages.push(userMsg);
  wrap.appendChild(renderMessage(userMsg, false, state.currentChat.messages));
  scrollToBottomIfAtBottom();
}

function createAssistantEl() {
  return { text: '', isError: false, error: null, thinking: '', thinkStart: null, el: null, thinkingEl: null, timer: null };
}

function updateAssistantEl(p) {
  if (!p.el) {
    p.el = $('messages').appendChild(document.createElement('div'));
    p.el.className = 'msg msg-assistant';
    p.el.dataset.role = 'assistant';
  }
  p.el.textContent = '';
  if (p.isError) {
    stopTimer(p);
    const err = document.createElement('div');
    err.className = 'msg-error';
    err.textContent = p.error || '';
    p.el.appendChild(err);
    return;
  }
  if (p.thinking) {
    const details = document.createElement('details');
    details.className = 'thinking';
    details.open = true;
    const sum = document.createElement('summary');
    if (p.thinkStart == null) p.thinkStart = Date.now();
    const timer = document.createElement('span');
    timer.className = 'thinking-timer';
    timer.textContent = '0 s';
    sum.textContent = 'Thinking ';
    sum.appendChild(timer);
    startTimer(p, timer);
    const tbody = document.createElement('div');
    tbody.className = 'thinking-body';
    tbody.textContent = p.thinking;
    details.appendChild(sum);
    details.appendChild(tbody);
    p.el.appendChild(details);
  } else {
    stopTimer(p);
  }
  const body = document.createElement('div');
  body.className = 'md-body';
  body.appendChild(renderMarkdown(p.text));
  p.el.appendChild(body);
  // D3: blinking caret at the end of streaming text
  if (state.isStreaming && p.text) {
    const caret = document.createElement('span');
    caret.className = 'stream-caret';
    caret.setAttribute('aria-hidden', 'true');
    body.appendChild(caret);
  }
  scrollToBottomIfAtBottom();
}

function startTimer(p, timerEl) {
  stopTimer(p);
  p.timer = setInterval(() => {
    const s = Math.max(0, Math.floor((Date.now() - p.thinkStart) / 1000));
    timerEl.textContent = s + ' s';
  }, 500);
}

function stopTimer(p) {
  if (p.timer) { clearInterval(p.timer); p.timer = null; }
}

/* ---------- composer UI ---------- */
export function setStreamingUI(streaming) {
  $('btn-send').classList.toggle('stop', streaming);
  $('send-icon').classList.toggle('hidden', streaming);
  $('stop-icon').classList.toggle('hidden', !streaming);
  $('btn-send').title = streaming ? 'Stop' : 'Send';
}

export function scrollToBottomIfAtBottom() {
  const wrap = $('messages');
  const nearBottom = wrap.scrollHeight - wrap.scrollTop - wrap.clientHeight < 80;
  if (nearBottom) wrap.scrollTop = wrap.scrollHeight;
}
