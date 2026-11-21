/* ============================================================
   Flint Chat — message hover actions: Copy, Edit, Retry with…,
   Delete from here, branch switcher (D1).
   Rendered inside the per-message .msg-actions row (space is
   pre-reserved, so hovering never shifts layout).
   ============================================================ */
import { state } from './state.js';
import { $ } from './util.js';
import { modelById } from './models.js';

/**
 * Append the hover-action row to an assistant/user message element.
 * msgEl  — the .msg element
 * m      — the message object (role, content, id, model, branches…)
 * isLast — whether this is the current final message
 */
export function appendMessageActions(msgEl, m, isLast) {
  const acts = document.createElement('div');
  acts.className = 'msg-actions';

  const copy = mkAct('Copy');
  copy.addEventListener('click', () => {
    navigator.clipboard.writeText(m.content || '').then(
      () => { copy.textContent = 'Copied'; setTimeout(() => { copy.textContent = 'Copy'; }, 1200); },
      () => { import('./util.js').then((u) => u.toast('Copy failed', true)); }
    );
  });
  acts.appendChild(copy);

  if (m.role === 'user') {
    const edit = mkAct('Edit');
    edit.addEventListener('click', () => startEdit(msgEl, m, acts));
    acts.appendChild(edit);
  } else if (m.role === 'assistant' && !m.error) {
    const retry = mkAct('Retry with…');
    retry.addEventListener('click', (e) => openRetryMenu(retry, m));
    acts.appendChild(retry);
  }

  if (m.role === 'user' || m.role === 'assistant') {
    const del = mkAct('Delete from here');
    del.classList.add('destructive');
    del.addEventListener('click', () => deleteFromHere(m));
    acts.appendChild(del);
  }

  msgEl.appendChild(acts);

  // branch switcher (alternates for this message)
  const branches = Array.isArray(m.branches) ? m.branches : [];
  if (branches.length > 0 && m.branchIndex != null) {
    msgEl.appendChild(buildBranchSwitcher(m));
  }
}

function mkAct(label) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'mact';
  b.textContent = label;
  return b;
}

/* ============================================================
   Edit & resend (SSE through chat.stream)
   ============================================================ */

function startEdit(msgEl, m, actsRow) {
  const box = document.createElement('div');
  box.className = 'msg-edit-box';
  const ta = document.createElement('textarea');
  ta.value = m.content || '';
  ta.setAttribute('aria-label', 'Edit message');
  const actions = document.createElement('div');
  actions.className = 'msg-edit-actions';
  const save = document.createElement('button');
  save.type = 'button';
  save.className = 'primary-btn';
  save.textContent = 'Save & send';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'small-btn';
  cancel.textContent = 'Cancel';
  actions.appendChild(save);
  actions.appendChild(cancel);

  let settled = false;
  const teardown = () => {
    if (settled) return;
    settled = true;
    box.remove();
    actsRow.classList.remove('hidden');
    // restore the visual: render the original bubble content again
    import('./chat.js').then((m) => m.renderMessages());
  };
  cancel.addEventListener('click', teardown);
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); teardown(); }
  });

  save.addEventListener('click', async () => {
    const content = ta.value.trim();
    if (!content) { ta.focus(); return; }
    const chatId = state.currentChat && state.currentChat.id;
    if (!chatId) return;
    save.disabled = true;
    try {
      const { streamEdit } = await import('./chat.js');
      await streamEdit('/api/chats/' + chatId + '/messages/' + m.id + '/edit', { content, model: state.currentModel || undefined });
      settled = true;
    } catch (e) {
      import('./util.js').then((u) => u.toast('Edit failed: ' + e.message, true));
      save.disabled = false;
    }
  });

  // hide the hover row while editing so it doesn't fight the editor
  actsRow.classList.add('hidden');
  const atts = msgEl.querySelector('.msg-attachments');
  box.appendChild(ta);
  box.appendChild(actions);
  if (atts && atts.parentNode === msgEl) {
    msgEl.insertBefore(box, atts.nextSibling);
  } else {
    msgEl.appendChild(box);
  }
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
}

/* ============================================================
   Retry with… model menu
   ============================================================ */

function openRetryMenu(anchorBtn, m) {
  const existing = document.getElementById('retry-menu');
  if (existing) existing.remove();
  const menu = document.createElement('div');
  menu.id = 'retry-menu';
  menu.className = 'msg-menu';
  menu.setAttribute('role', 'menu');

  const label = document.createElement('div');
  label.className = 'msg-menu-label dim';
  label.textContent = 'Retry with…';
  menu.appendChild(label);

  const build = (modelId) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'mm-item';
    item.setAttribute('role', 'menuitem');
    const mi = modelById(modelId);
    item.textContent = mi ? (mi.name || modelId) : modelId;
    item.addEventListener('click', () => {
      menu.remove();
      retryWith(m, modelId);
    });
    return item;
  };

  // current chat model + any alternates
  const chatModel = state.currentChat && state.currentChat.model;
  const seen = new Set();
  if (chatModel) { seen.add(chatModel); menu.appendChild(build(chatModel)); }
  (Array.isArray(m.alternateModels) ? m.alternateModels : []).slice(0, 6).forEach((id) => {
    if (seen.has(id)) return;
    seen.add(id);
    menu.appendChild(build(id));
  });
  if (seen.size === 0) {
    const none = document.createElement('div');
    none.className = 'mm-empty dim';
    none.textContent = 'No alternate models available';
    menu.appendChild(none);
  }

  const rect = anchorBtn.getBoundingClientRect();
  menu.style.left = rect.left + 'px';
  menu.style.top = (rect.bottom + 4) + 'px';
  document.body.appendChild(menu);
  const first = menu.querySelector('button');
  if (first) first.focus();

  const close = (e) => {
    if (e.type === 'keydown' && e.key !== 'Escape') return;
    menu.remove();
    document.removeEventListener('mousedown', close);
    document.removeEventListener('keydown', close);
  };
  setTimeout(() => {
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
  }, 0);
}

function retryWith(m, modelId) {
  const chatId = state.currentChat && state.currentChat.id;
  if (!chatId || state.isStreaming) return;
  import('./chat.js').then((c) => c.streamRegenerate(chatId, modelId));
}

/* ============================================================
   Delete from here (truncate + branch snapshot, server-side)
   ============================================================ */

function deleteFromHere(m) {
  const chatId = state.currentChat && state.currentChat.id;
  if (!chatId) return;
  import('./dialog.js').then((d) =>
    d.confirmDialog('Delete this message and everything after it? The removed tail is kept as a branch you can restore.',
      { confirmLabel: 'Delete from here', danger: true })
  ).then((ok) => {
    if (!ok) return;
    import('./chat.js').then((c) => c.deleteFromMessage(chatId, m.id));
  });
}

/* ============================================================
   Branch switcher
   ============================================================ */

function buildBranchSwitcher(m) {
  const branches = Array.isArray(m.branches) ? m.branches : [];
  const total = branches.length + 1; // alternates + the current continuation
  const idx = m.branchIndex != null ? m.branchIndex : 0;
  const wrap = document.createElement('div');
  wrap.className = 'branch-switch';
  const prev = document.createElement('button');
  prev.type = 'button';
  prev.setAttribute('aria-label', 'Previous branch');
  prev.textContent = '‹';
  prev.disabled = idx <= 0;
  const next = document.createElement('button');
  next.type = 'button';
  next.setAttribute('aria-label', 'Next branch');
  next.textContent = '›';
  next.disabled = idx >= total - 1;
  const label = document.createElement('span');
  label.className = 'bs-count';
  label.textContent = (idx + 1) + ' / ' + total;
  wrap.appendChild(prev);
  wrap.appendChild(label);
  wrap.appendChild(next);

  prev.addEventListener('click', () => restoreBranch(m, branches, idx - 1));
  next.addEventListener('click', () => restoreBranch(m, branches, idx + 1));
  import('./chat.js').then((c) => c.bindBranchArrowKeys(wrap));
  return wrap;
}

function restoreBranch(m, branches, newIdx) {
  const branch = branches[newIdx];
  if (!branch) return;
  const chatId = state.currentChat && state.currentChat.id;
  if (!chatId) return;
  import('./chat.js').then((c) => c.restoreBranch(chatId, branch.id, newIdx));
}

export function startEditFromRow(msgEl, m) {
  startEdit(msgEl, m, msgEl.querySelector('.msg-actions'));
}
