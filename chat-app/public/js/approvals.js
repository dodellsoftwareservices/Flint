/* ============================================================
   Flint Chat — Tool approvals (C6): approval card in the
   transcript, composer "Waiting for your approval…" state.
   ============================================================ */
import { api, jsonOpts } from './api.js';
import { state } from './state.js';
import { $, el, toast } from './util.js';

const pending = new Map(); // callId -> { card, el }

export function hasPendingApproval() { return pending.size > 0; }

/** Handle a `tool_approval` SSE event. */
export function onToolApproval(chatId, data) {
  if (!data || data.id == null) return;
  const { id, name, connector, tool, arguments: args, readOnly } = data;
  const wrap = $('messages');
  const card = el('div', { class: 'approval-card' });
  const head = el('div', { class: 'approval-head', text: 'Tool approval needed' });
  card.appendChild(head);
  const toolLine = el('div', { class: 'approval-tool' });
  if (connector) toolLine.appendChild(el('span', { class: 'approval-connector', text: connector }));
  const toolNameEl = el('code', { class: 'approval-tool-name', text: tool || name || 'tool' });
  toolLine.appendChild(toolNameEl);
  if (readOnly) toolLine.appendChild(el('span', { class: 'approval-readonly', text: 'read-only' }));
  card.appendChild(toolLine);
  if (!readOnly) {
    card.appendChild(el('div', { class: 'approval-warn', text: 'This tool can change things on the connected system.' }));
  }
  const argPre = el('div', { class: 'approval-args' });
  let argTxt = '';
  try { argTxt = JSON.stringify(args, null, 2); } catch (e) { argTxt = String(args || ''); }
  argPre.textContent = argTxt; // untrusted -> textContent
  card.appendChild(argPre);

  const actions = el('div', { class: 'approval-actions' });
  const allow = el('button', { type: 'button', class: 'small-btn', text: 'Allow once', onclick: () => answer(chatId, id, 'allow') });
  const always = el('button', { type: 'button', class: 'small-btn', text: 'Always allow in this chat', onclick: () => answer(chatId, id, 'always') });
  const deny = el('button', { type: 'button', class: 'small-btn', text: 'Deny', onclick: () => answer(chatId, id, 'deny') });
  actions.appendChild(allow);
  actions.appendChild(always);
  actions.appendChild(deny);
  card.appendChild(actions);

  wrap.appendChild(card);
  scrollMessages();
  pending.set(id, { card, el });
  setComposerWaiting(true);

  function answer(chatId2, callId, decision) {
    if (!pending.has(callId)) return;
    allow.disabled = always.disabled = deny.disabled = true;
    api('/api/chats/' + chatId2 + '/tool-approvals/' + callId, jsonOpts('POST', { decision }))
      .then(() => { finalize(callId, null); })
      .catch((e) => {
        toast('Could not send decision: ' + e.message, true);
        allow.disabled = always.disabled = deny.disabled = false;
      });
  }
}

function finalize(callId, _err) {
  const rec = pending.get(callId);
  if (!rec) return;
  rec.card.style.opacity = '0.45';
  rec.card.querySelectorAll('button').forEach((b) => { b.disabled = true; });
  pending.delete(callId);
  if (!pending.size) setComposerWaiting(false);
  scrollMessages();
}

/** Toggle the "Waiting for your approval…" composer notice. */
export function setComposerWaiting(waiting) {
  const el = $('approval-waiting');
  if (!el) return;
  el.classList.toggle('hidden', !waiting);
}

/** (re)set the waiting notice from pending approvals when the stream re-renders. */
export function syncWaiting() {
  setComposerWaiting(pending.size > 0);
}

export function clearPending() {
  pending.clear();
  setComposerWaiting(false);
}

function scrollMessages() {
  const wrap = $('messages');
  if (wrap) wrap.scrollTop = wrap.scrollHeight;
}

/* expose for FlintsTest */
export { state };