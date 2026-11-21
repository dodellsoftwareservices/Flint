/* ============================================================
   Flint Chat — sidebar chat ⋯ / right-click menu (D1):
   Rename, Star, Move to project ▸, Duplicate, Export ▸,
   Archive / Unarchive, Delete. Also handles chat actions wired
   from the palette.
   ============================================================ */
import { api, jsonOpts } from './api.js';
import { state } from './state.js';
import { $, toast, el } from './util.js';
import { promptDialog, confirmDialog } from './dialog.js';

let lastChatId = null;

export function openChatMenu(x, y, chatId) {
  lastChatId = chatId;
  closeChatMenu();
  const chat = findChat(chatId);
  const menu = el('div', { id: 'chat-menu', role: 'menu', 'aria-label': 'Chat actions' });
  document.body.appendChild(menu);

  const item = (label, sub, fn, cls) => {
    const b = el('button', { type: 'button', class: 'cm-item' + (cls ? ' ' + cls : ''), role: 'menuitem', text: label, onclick: fn });
    if (sub) b.appendChild(el('span', { class: 'cm-sub', text: sub }));
    return b;
  };

  const isArchived = !!(chat && chat.archived);

  menu.appendChild(item('Rename', null, () => renameChat(chatId)));
  menu.appendChild(item(isArchived ? 'Unarchive' : 'Archive', null, () => setArchived(chatId, !isArchived)));

  const starLabel = chat && chat.starred ? 'Unstar' : 'Star';
  menu.appendChild(item(starLabel, null, () => toggleStar(chatId)));

  // move to project ▸ (submenu)
  const moveBtn = item('Move to project', '▸', null);
  menu.appendChild(moveBtn);
  const sub = el('div', { class: 'cm-submenu hidden' });
  state.projects.forEach((p) => {
    sub.appendChild(el('button', {
      type: 'button', class: 'cm-item', role: 'menuitem',
      text: p.name || p.id,
      onclick: () => { closeChatMenu(); moveToProject(chatId, p.id); }
    }));
  });
  sub.appendChild(el('button', {
    type: 'button', class: 'cm-item', role: 'menuitem',
    text: 'No project',
    onclick: () => { closeChatMenu(); moveToProject(chatId, null); }
  }));
  moveBtn.appendChild(sub);
  moveBtn.addEventListener('mouseenter', () => sub.classList.remove('hidden'));
  moveBtn.addEventListener('mouseleave', () => sub.classList.add('hidden'));

  menu.appendChild(item('Duplicate', null, () => duplicateChat(chatId)));

  // export ▸ (submenu)
  const expBtn = item('Export', '▸', null);
  menu.appendChild(expBtn);
  const expSub = el('div', { class: 'cm-submenu hidden' });
  [['Markdown', 'md'], ['JSON', 'json']].forEach(([label, fmt]) => {
    expSub.appendChild(el('button', {
      type: 'button', class: 'cm-item', role: 'menuitem',
      text: label,
      onclick: () => { closeChatMenu(); exportChat(chatId, fmt); }
    }));
  });
  expBtn.appendChild(expSub);
  expBtn.addEventListener('mouseenter', () => expSub.classList.remove('hidden'));
  expBtn.addEventListener('mouseleave', () => expSub.classList.add('hidden'));

  menu.appendChild(item('Delete', null, () => deleteChat(chatId), 'danger'));

  // position within the viewport
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const w = 210;
  const h = Math.min(menu.scrollHeight, vh - 20);
  menu.style.left = Math.min(x, vw - w - 8) + 'px';
  menu.style.top = Math.min(y, vh - h - 8) + 'px';
  menu.style.width = w + 'px';
  menu.style.maxHeight = (vh - 24) + 'px';
  menu.classList.remove('hidden');
  menu.firstElementChild && menu.firstElementChild.focus();

  // close on outside click / Esc, returning focus to nothing specific (menu is transient)
  setTimeout(() => {
    const close = (e) => {
      if (e.type === 'keydown' && e.key !== 'Escape') return;
      if (e.type === 'mousedown' && menu.contains(e.target)) return;
      closeChatMenu();
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
      window.removeEventListener('blur', close);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    window.addEventListener('blur', close);
  }, 0);
  // keep submenus open when hovering them
  menu.addEventListener('mouseleave', () => {
    if (!menu.contains(document.activeElement) || !menu.matches(':hover')) { /* leave visible while moving */ }
  });
}

export function closeChatMenu() {
  const m = $('chat-menu');
  if (m) m.remove();
}

function findChat(id) {
  return state.chats.find((c) => c.id === id) || null;
}

async function reloadChats() {
  const { refreshChatsList, loadChats } = await import('./sidebar.js');
  if ($('btn-archived') && $('btn-archived').classList.contains('active')) {
    await loadChats(state.selectedProjectId, { archived: true });
  } else {
    await refreshChatsList();
  }
}

async function renameChat(chatId) {
  const chat = findChat(chatId);
  const name = await promptDialog('Chat title', { value: (chat && chat.title) || '', required: false });
  closeChatMenu();
  if (name == null) return;
  try {
    await api('/api/chats/' + chatId, jsonOpts('PUT', { title: name }));
    toast('Chat renamed');
    await reloadChats();
    if (state.currentChat && state.currentChat.id === chatId) {
      state.currentChat.title = name;
      const { updateHeader } = await import('./sidebar.js');
      updateHeader();
    }
  } catch (e) {
    toast('Could not rename chat: ' + e.message, true);
  }
}

async function toggleStar(chatId) {
  closeChatMenu();
  const chat = findChat(chatId);
  if (!chat) return;
  try {
    await api('/api/chats/' + chatId, jsonOpts('PUT', { starred: !chat.starred }));
    await reloadChats();
  } catch (e) {
    toast('Could not update star: ' + e.message, true);
  }
}

async function setArchived(chatId, archived) {
  closeChatMenu();
  try {
    await api('/api/chats/' + chatId, jsonOpts('PUT', { archived }));
    toast(archived ? 'Chat archived' : 'Chat restored');
    await reloadChats();
    if (archived && state.currentChat && state.currentChat.id === chatId) {
      // keep the open chat, but clear the active row
      state.currentChat.archived = true;
    }
  } catch (e) {
    toast('Could not update chat: ' + e.message, true);
  }
}

async function moveToProject(chatId, projectId) {
  try {
    await api('/api/chats/' + chatId, jsonOpts('PUT', { projectId }));
    toast('Chat moved');
    await reloadChats();
    const { updateHeader } = await import('./sidebar.js');
    if (state.currentChat && state.currentChat.id === chatId) {
      state.currentChat.projectId = projectId;
      updateHeader();
      import('./context.js').then((m) => m.updateStackDot());
    }
  } catch (e) {
    toast('Could not move chat: ' + e.message, true);
  }
}

async function duplicateChat(chatId) {
  closeChatMenu();
  try {
    const data = await api('/api/chats/' + chatId + '/duplicate', jsonOpts('POST', {}));
    toast('Chat duplicated');
    const { openChat } = await import('./sidebar.js');
    if (data.chat) openChat(data.chat.id);
    else await reloadChats();
  } catch (e) {
    toast('Could not duplicate chat: ' + e.message, true);
  }
}

async function exportChat(chatId, format) {
  closeChatMenu();
  try {
    const res = await fetch('/api/chats/' + chatId + '/export?format=' + format);
    if (!res.ok) {
      let msg = 'HTTP ' + res.status;
      try { const d = await res.json(); if (d && d.error) msg = d.error; } catch (e) { /* ignore */ }
      throw new Error(msg);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = (chatId) + '.' + (format === 'json' ? 'json' : 'md');
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  } catch (e) {
    toast('Export failed: ' + e.message, true);
  }
}

async function deleteChat(chatId) {
  closeChatMenu();
  const chat = findChat(chatId);
  const ok = await confirmDialog('Delete "' + ((chat && chat.title) || 'this chat') + '"? This cannot be undone.', { confirmLabel: 'Delete', danger: true });
  if (!ok) return;
  try {
    await api('/api/chats/' + chatId, { method: 'DELETE' });
    toast('Chat deleted');
    if (state.currentChat && state.currentChat.id === chatId) {
      state.currentChat = null;
      import('./chat.js').then((m) => m.renderMessages());
      import('./sidebar.js').then((m) => m.updateHeader());
    }
    await reloadChats();
  } catch (e) {
    toast('Could not delete chat: ' + e.message, true);
  }
}

/* expose for palette / tests */
export function chatMenuLastId() { return lastChatId; }
