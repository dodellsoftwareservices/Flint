/* ============================================================
   Flint Chat — sidebar: projects + chat list (D1), nav pages,
   new chat, page-view integration, keyboard-driven context menu.
   ============================================================ */
import { api, jsonOpts } from './api.js';
import { state, set } from './state.js';
import { $, toast, relativeTime, fullDateTime, el } from './util.js';
import { confirmDialog, promptDialog } from './dialog.js';

let currentPageView = null;   // { kind, label } or null
let activeProjectId = null;   // project filter for the chat list
let navActive = null;         // 'skills' | 'connectors' | 'compare' | 'usage' | null
let sidebarCollapsed = false;

/* ============================================================
   Project list
   ============================================================ */

export async function loadProjects() {
  try {
    const data = await api('/api/projects');
    state.projects = Array.isArray(data.projects) ? data.projects : [];
  } catch (e) {
    if (e.status !== 404) toast('Could not load projects: ' + e.message, true);
    state.projects = [];
  }
  renderProjects();
}

export function renderProjects() {
  const wrap = $('projects-list');
  if (!wrap) return;
  wrap.textContent = '';
  // "All chats" row first — shows every chat, always present.
  wrap.appendChild(allChatsRow());
  const list = state.projects.slice();
  if (!list.length) {
    const none = document.createElement('div');
    none.className = 'dim projects-none';
    none.style.cssText = 'padding:4px 10px;font-size:12px;';
    none.textContent = 'No projects yet — create one to group chats.';
    wrap.appendChild(none);
    syncActiveState();
    return;
  }
  // chat counts per project (loaded state.chats may be empty if the API
  // hasn't returned yet; count what we know)
  const counts = {};
  (state.chats || []).forEach((c) => {
    if (c.projectId) counts[c.projectId] = (counts[c.projectId] || 0) + 1;
  });
  // Prefer the server's per-project count: state.chats only holds the chats of
  // the scope currently listed, so counting it undercounts other projects.
  const chatCountFor = (pid) => {
    const pr = (state.projects || []).find((x) => x.id === pid);
    return pr && typeof pr.chatCount === 'number' ? pr.chatCount : (counts[pid] || 0);
  };

  // Order: "All chats" row first, then ungrouped projects, then each group.
  const groups = new Map();
  const ungrouped = [];
  list.forEach((p) => {
    const g = (p.group || '').trim();
    if (g) {
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(p);
    } else {
      ungrouped.push(p);
    }
  });
  ungrouped.forEach((p) => wrap.appendChild(projectItem(p, chatCountFor)));
  groups.forEach((plist, g) => appendProjectGroup(wrap, plist, g, chatCountFor));
  syncActiveState();
}

function allChatsRow() {
  const row = el('button', {
    class: 'side-item all-chats-row' + (!activeProjectId && !state.currentChat ? ' active' : ''),
    type: 'button',
    dataset: { allChats: '1' },
    title: 'All chats',
    onclick: () => {
      setActiveProject(null);
      loadChats(null);
      if (!$('pane-project').classList.contains('hidden')) {
        import('./projects.js').then((m) => m.closeProjectView());
      } else {
        syncActiveState();
      }
    }
  });
  row.appendChild(el('span', { class: 'item-title', text: 'All chats' }));
  return row;
}


function appendProjectGroup(wrap, projects, groupName, chatCountFor) {
  if (!projects.length) return;
  if (groupName === null) {
    projects.forEach((p) => wrap.appendChild(projectItem(p, chatCountFor)));
    return;
  }
  const head = document.createElement('button');
  head.type = 'button';
  head.className = 'pg-head';
  head.setAttribute('aria-expanded', 'true');
  head.dataset.group = groupName;
  head.title = 'Collapse "' + groupName + '"';
  const caret = document.createElement('span');
  caret.className = 'pg-caret';
  caret.textContent = '▼';
  head.appendChild(caret);
  head.appendChild(document.createTextNode(groupName));
  const totalCount = projects.reduce((acc, p) => acc + (chatCountFor ? chatCountFor(p.id) : 0), 0);
  const count = document.createElement('span');
  count.className = 'pg-count';
  count.textContent = String(totalCount);
  head.appendChild(count);

  // collapse state remembered per group
  let collapsed = false;
  try { collapsed = localStorage.getItem('flint.group.' + groupName) === '1'; } catch (e) { /* ignore */ }
  if (collapsed) head.classList.add('collapsed');
  head.addEventListener('click', () => {
    head.classList.toggle('collapsed');
    head.setAttribute('aria-expanded', String(!head.classList.contains('collapsed')));
    try { localStorage.setItem('flint.group.' + groupName, head.classList.contains('collapsed') ? '1' : '0'); } catch (e) { /* ignore */ }
  });

  // drop target: move any project onto this group
  head.addEventListener('dragover', (e) => {
    if (!e.dataTransfer || !e.dataTransfer.types || !Array.from(e.dataTransfer.types).includes('text/x-flint-project')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    head.classList.add('pg-droptarget');
  });
  head.addEventListener('dragleave', () => head.classList.remove('pg-droptarget'));
  head.addEventListener('drop', (e) => {
    e.preventDefault();
    head.classList.remove('pg-droptarget');
    const pid = readDragData(e, 'text/x-flint-project');
    if (pid) moveProjectGroup(pid, groupName);
  });

  wrap.appendChild(head);

  const body = document.createElement('div');
  body.className = 'pg-body';
  projects.forEach((p) => body.appendChild(projectItem(p, chatCountFor)));
  wrap.appendChild(body);
}

function projectItem(p, chatCountFor) {
  const item = el('button', {
    class: 'side-item project-item' + (activeProjectId === p.id ? ' active' : ''),
    type: 'button',
    dataset: { projectId: p.id },
    title: p.name || p.id,
    draggable: 'true',
    onclick: () => {
      // moved to setupSidebarButtons' delegation
    }
  });
  const title = el('span', { class: 'item-title', text: p.name || p.id });
  item.appendChild(title);
  const count = chatCountFor ? chatCountFor(p.id) : 0;
  item.appendChild(el('span', { class: 'item-count dim', text: String(count) }));
  item.appendChild(el('span', { class: 'item-dots', role: 'button', tabindex: '0', 'aria-label': 'Actions for ' + (p.name || p.id), title: 'Project actions', text: '⋯' }));
  item.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!e.defaultPrevented) openProjectFromSidebar(p.id);
  });
  // drag: projects between groups / chats between projects
  item.addEventListener('dragstart', (e) => {
    try {
      e.dataTransfer.setData('text/x-flint-project', p.id);
      e.dataTransfer.effectAllowed = 'move';
    } catch (err) { /* ignore */ }
    item.classList.add('dragging');
  });
  item.addEventListener('dragend', () => item.classList.remove('dragging'));

  // ⋯ menu for keyboard users: Open / Rename / Move to group ▸ / Delete
  item.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    openProjectMenu(p, e.clientX, e.clientY);
  });
  const dots = item.querySelector('.item-dots');
  if (dots) {
    dots.addEventListener('click', (ev) => {
      ev.stopPropagation();
      ev.preventDefault();
      openProjectMenu(p, ev.clientX, ev.clientY);
    });
    dots.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.stopPropagation();
        ev.preventDefault();
        openProjectMenu(p, ev.clientX, ev.clientY);
      }
    });
  }

  // drop a chat onto this project to move it here
  item.addEventListener('dragover', (e) => {
    if (!e.dataTransfer || !e.dataTransfer.types || !Array.from(e.dataTransfer.types).includes('text/x-flint-chat')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    item.classList.add('pg-droptarget');
  });
  item.addEventListener('dragleave', () => item.classList.remove('pg-droptarget'));
  item.addEventListener('drop', (e) => {
    e.preventDefault();
    item.classList.remove('pg-droptarget');
    const cid = readDragData(e, 'text/x-flint-chat');
    if (cid) moveChatProject(cid, p.id);
  });
  return item;
}

function moveChatProject(cid, projectId) {
  api('/api/chats/' + cid, jsonOpts('PUT', { projectId }))
    .then(() => {
      toast('Chat moved to project');
      loadChats(activeProjectId);
      if (state.currentChat && state.currentChat.id === cid) {
        state.currentChat.projectId = projectId;
        updateHeader();
        import('./context.js').then((m) => m.updateStackDot());
      }
    })
    .catch((e) => toast('Could not move chat: ' + e.message, true));
}

function readDragData(e, type) {
  try {
    if (e.dataTransfer && typeof e.dataTransfer.getData === 'function') return e.dataTransfer.getData(type);
  } catch (err) { /* ignore */ }
  return null;
}

function moveProjectGroup(pid, group) {
  api('/api/projects/' + pid, jsonOpts('PUT', { group: group || '' }))
    .then(() => { loadProjects(); toast(group ? 'Project moved to "' + group + '"' : 'Project moved to Ungrouped'); })
    .catch((e) => toast('Could not move project: ' + e.message, true));
}

function openProjectMenu(p, x, y) {
  openProjectMenuAsync(p, x, y);
}

async function openProjectMenuAsync(p, x, y) {
  const helpers = await dialogHelpers();
  const { promptDialog, confirmDialog } = helpers;
  const menu = el('div', { id: 'project-menu', role: 'menu', 'aria-label': 'Project actions' });
  document.body.appendChild(menu);
  const btn = (label, fn, cls) => {
    const b = el('button', { type: 'button', class: 'cm-item' + (cls ? ' ' + cls : ''), role: 'menuitem', text: label, onclick: fn });
    menu.appendChild(b);
    return b;
  };
  btn('Open', () => { menu.remove(); openProjectFromSidebar(p.id); });
  btn('Rename', async () => {
    menu.remove();
    const name = await promptDialog('Rename project', { value: p.name || p.id, required: false });
    if (name == null || !name.trim()) return;
    api('/api/projects/' + p.id, jsonOpts('PUT', { name: name.trim() }))
      .then(() => { loadProjects(); toast('Project renamed'); if (state.editingProject && state.editingProject.id === p.id) state.editingProject.name = name.trim(); })
      .catch((e) => toast('Could not rename project: ' + e.message, true));
  });
  const groups = Array.from(new Set(state.projects.map((x) => (x.group || '').trim()).filter(Boolean)));
  if (groups.length) {
    const moveBtn = btn('Move to group', '▸', null);
    const sub = el('div', { class: 'cm-submenu hidden' });
    groups.forEach((g) => {
      sub.appendChild(el('button', {
        type: 'button', class: 'cm-item', role: 'menuitem',
        text: g,
        onclick: () => { menu.remove(); moveProjectGroup(p.id, g); }
      }));
    });
    if (p.group) {
      sub.appendChild(el('button', {
        type: 'button', class: 'cm-item', role: 'menuitem',
        text: 'Ungrouped',
        onclick: () => { menu.remove(); moveProjectGroup(p.id, ''); }
      }));
    }
    moveBtn.appendChild(sub);
    moveBtn.addEventListener('mouseenter', () => sub.classList.remove('hidden'));
    moveBtn.addEventListener('mouseleave', () => sub.classList.add('hidden'));
  } else if (p.group) {
    btn('Move to Ungrouped', () => { menu.remove(); moveProjectGroup(p.id, ''); });
  }
  btn('Delete', async () => {
    menu.remove();
    const ok = await confirmDialog('Delete project "' + (p.name || p.id) + '"? Its chats stay in the chat list.', { confirmLabel: 'Delete', danger: true });
    if (!ok) return;
    try {
      await api('/api/projects/' + p.id, { method: 'DELETE' });
      if (state.selectedProjectId === p.id) setActiveProject(null);
      if (state.editingProject && state.editingProject.id === p.id) state.editingProject = null;
      loadProjects();
      toast('Project deleted');
    } catch (e) {
      toast('Could not delete project: ' + e.message, true);
    }
  }, 'danger');
  const vw = window.innerWidth, vh = window.innerHeight;
  menu.style.left = Math.min(x, vw - 190) + 'px';
  menu.style.top = Math.min(y, vh - 40) + 'px';
  menu.classList.remove('hidden');
  menu.firstElementChild && menu.firstElementChild.focus();
  const close = (ev) => {
    if (ev.type === 'mousedown' && menu.contains(ev.target)) return;
    menu.remove();
    document.removeEventListener('mousedown', close);
    document.removeEventListener('keydown', close);
  };
  document.addEventListener('mousedown', close);
  document.addEventListener('keydown', close);
}

function dialogHelpers() {
  // local import indirection to avoid a module-scope cycle with dialog.js
  return window.__flintDialogHelpers ? window.__flintDialogHelpers() : { promptDialog: async () => null, confirmDialog: async () => false };
}

function openProjectFromSidebar(id) {
  setActiveProject(id);
  // load the chat list for the selected project
  loadChats(id);
  // open the project view if there is no chat open yet
  const chat = state.currentChat;
  if (!chat || chat.projectId !== id) {
    import('./projects.js').then((m) => m.openProjectView(id));
  }
}

export function setActiveProject(id) {
  activeProjectId = id || null;
  state.selectedProjectId = activeProjectId;
  renderProjects();
}

/* ============================================================
   Chat list (D1): starred section, archived link, context menu
   ============================================================ */

export async function loadChats(projectId, opts = {}) {
  if (projectId !== undefined) activeProjectId = projectId || null;
  const showArchived = !!opts.archived;
  let url = '/api/chats';
  const qs = [];
  if (activeProjectId) qs.push('projectId=' + encodeURIComponent(activeProjectId));
  if (showArchived) qs.push('archived=1');
  if (qs.length) url += '?' + qs.join('&');
  try {
    const data = await api(url);
    state.chats = Array.isArray(data.chats) ? data.chats : [];
  } catch (e) {
    toast('Could not load chats: ' + e.message, true);
    state.chats = [];
  }
  renderChatsList(showArchived);
}

function sortChats(list, showArchived) {
  const visible = list.filter((c) => !!c.archived === !!showArchived);
  const starred = visible.filter((c) => c.starred);
  const rest = visible.filter((c) => !c.starred);
  return [...starred, ...rest];
}

function renderChatsList(showArchived) {
  const wrap = $('chats-list');
  if (!wrap) return;
  wrap.textContent = '';
  const titleEl = $('chats-section-title');
  if (titleEl) titleEl.textContent = showArchived ? 'Archived' : 'Chats';
  $('btn-archived').classList.toggle('hidden', showArchived);
  $('btn-archived').classList.toggle('active', showArchived);

  if (showArchived) {
    $('chats-section-hint').classList.add('hidden');
    appendChatGroup(wrap, state.chats.filter((c) => c.archived), showArchived);
    syncActiveState();
    return;
  }
  const sorted = sortChats(state.chats, false);
  const starred = sorted.filter((c) => c.starred);
  const rest = sorted.filter((c) => !c.starred);
  const hasAny = state.chats.some((c) => !c.archived);
  $('chats-section-hint').classList.toggle('hidden', hasAny);
  $('chats-section-hint').textContent = state.chats.some((c) => c.archived)
    ? 'Show archived chats to manage them.'
    : 'No chats yet — start one with ⌘N.';
  const archiveCount = state.chats.filter((c) => c.archived).length;
  $('btn-archived').classList.toggle('hidden', !state.chats.some((c) => c.archived));
  if (!hasAny) {
    wrap.appendChild(el('div', { class: 'chats-none dim', style: { padding: '6px 10px', fontSize: '12.5px' }, text: 'No chats yet.' }));
    syncActiveState();
    return;
  }
  // sub-headers in the same small-caps style as the section titles: "Starred"
  // always has one; the rest live under "Recent". Hide both when nothing is
  // starred (the section header "Chats" covers the list then).
  const showStarredHeader = starred.length > 0;
  if (showStarredHeader) {
    const seg = document.createElement('div');
    seg.className = 'chats-segment';
    const segLabel = el('div', { class: 'segment-label', text: 'Starred' });
    seg.appendChild(segLabel);
    appendChatGroup(seg, starred, false);
    wrap.appendChild(seg);
  }
  if (rest.length) {
    const seg = document.createElement('div');
    seg.className = 'chats-segment';
    seg.appendChild(el('div', { class: 'segment-label', text: 'Recent' }));
    appendChatGroup(seg, rest, false);
    wrap.appendChild(seg);
  }
  void archiveCount;
  syncActiveState();
}

function appendChatGroup(wrap, chats, showArchived) {
  if (!chats.length) {
    wrap.appendChild(el('div', {
      class: 'dim', style: { padding: '6px 10px', fontSize: '12.5px' },
      text: showArchived ? 'No archived chats.' : 'No chats here yet.'
    }));
    return;
  }
  chats.forEach((c) => wrap.appendChild(chatRow(c)));
}

function chatRow(c) {
  const row = el('button', {
    class: 'side-item chat-row' + (c.starred ? ' starred' : ''),
    type: 'button',
    dataset: { chatId: c.id },
    title: c.title || 'Untitled chat',
    draggable: 'true'
  });
  const title = el('span', { class: 'item-title', text: c.title || 'Untitled chat' });
  row.appendChild(title);
  const time = el('span', { class: 'item-time', text: relativeTime(c.at || c.updatedAt), title: fullDateTime(c.at || c.updatedAt) });
  row.appendChild(time);
  const star = el('button', {
    class: 'star-btn',
    type: 'button',
    title: c.starred ? 'Unstar' : 'Star',
    'aria-label': (c.starred ? 'Unstar ' : 'Star ') + (c.title || 'chat'),
    onclick: (e) => {
      e.stopPropagation();
      toggleStar(c, star);
    },
    html: '<svg width="12" height="12" viewBox="0 0 16 16" fill="' + (c.starred ? 'currentColor' : 'none') + '" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true"><path d="M8 1.8 9.8 5.6l4.2.5-3.1 2.9.8 4.2L8 11.4 4.3 13.2l.8-4.2L2 6.1l4.2-.5z"/></svg>'
  });
  row.prepend(star);
  row.addEventListener('click', () => {
    if (!row.disabled) openChat(c.id);
  });
  row.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    import('./chatMenu.js').then((m) => m.openChatMenu(e.clientX, e.clientY, c.id));
  });
  // drag a chat onto a project row to move it between projects
  row.addEventListener('dragstart', (e) => {
    try {
      e.dataTransfer.setData('text/x-flint-chat', c.id);
      e.dataTransfer.effectAllowed = 'move';
    } catch (err) { /* ignore */ }
    row.classList.add('dragging');
  });
  row.addEventListener('dragend', () => row.classList.remove('dragging'));
  return row;
}

function toggleStar(chat, starBtnEl) {
  const next = !chat.starred;
  // optimistic
  chat.starred = next;
  refreshChatsList();
  api('/api/chats/' + chat.id, jsonOpts('PUT', { starred: next }))
    .then(() => { /* ok */ })
    .catch((e) => {
      chat.starred = !next;
      refreshChatsList();
      toast('Could not update star: ' + e.message, true);
    });
}

/* ---------- open / new / rename ---------- */

export async function openChat(chatId, opts = {}) {
  document.dispatchEvent(new Event('flint:close-popovers'));
  const { scrollToMessageId, flashMessageId } = opts;
  try {
    const data = await api('/api/chats/' + chatId);
    state.currentChat = data.chat;
    set('currentModel', state.currentChat.model || state.settings.defaultModel || 'openrouter/auto');
    import('./models.js').then((m) => m.updateModelLabel());
    import('./context.js').then((m) => m.updateStackDot());
    import('./chat.js').then((m) => m.renderMessages());
    import('./params.js').then((m) => m.syncParamsUI());
    updateHeader();
    setPageView(null);
    import('./projects.js').then((m) => m.closeProjectView());
    import('./skills.js').then((m) => m.closeSkillsPage());
    import('./connectors.js').then((m) => m.closeConnectorsPage());
    import('./compare.js').then((m) => m.closeCompareView());
    import('./usage.js').then((m) => m.closeUsagePage());
    if (scrollToMessageId) {
      setTimeout(() => {
        import('./chat.js').then((m) => m.scrollToMessage(scrollToMessageId, flashMessageId));
      }, 60);
    }
    refreshChatsList();
  } catch (e) {
    toast('Could not open chat: ' + e.message, true);
  }
}

export async function newChat() {
  document.dispatchEvent(new Event('flint:close-popovers'));
  try {
    const data = await api('/api/chats', jsonOpts('POST', {
      projectId: state.selectedProjectId || undefined
    }));
    state.currentChat = data.chat;
    set('currentModel', state.currentChat.model || state.settings.defaultModel || 'openrouter/auto');
    import('./models.js').then((m) => m.updateModelLabel());
    import('./chat.js').then((m) => m.renderMessages());
    import('./context.js').then((m) => m.updateStackDot());
    import('./params.js').then((m) => m.syncParamsUI());
    updateHeader();
    refreshChatsList();
    return data.chat;
  } catch (e) {
    toast('Could not start a new chat: ' + e.message, true);
    throw e;
  }
}

/** after any structural change: reload summaries and keep the active row. */
export async function refreshChatsList() {
  try {
    const data = await api('/api/chats' + (activeProjectId ? '?projectId=' + encodeURIComponent(activeProjectId) : ''));
    state.chats = Array.isArray(data.chats) ? data.chats : [];
  } catch (e) { /* keep old list */ }
  renderChatsList(false);
}

export function setupChatTitleRename() {
  const titleEl = $('chat-title');
  titleEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      const v = titleEl.textContent.trim();
      if (v && state.currentChat) {
        api('/api/chats/' + state.currentChat.id, jsonOpts('PUT', { title: v }))
          .then(() => { toast('Chat renamed'); refreshChatsList(); updateHeader(); })
          .catch((err) => toast('Could not rename: ' + err.message, true));
      }
    }
  });
}

/* ============================================================
   Header / page-view integration
   ============================================================ */

export function updateHeader() {
  const chat = state.currentChat;
  const titleEl = $('chat-title');
  const pageTitle = $('page-title');
  const projectBtn = $('header-project-btn');
  const headerTitle = $('header-title');
  if (currentPageView) {
    titleEl.classList.add('hidden');
    pageTitle.classList.remove('hidden');
    pageTitle.textContent = currentPageView.label;
    headerTitle.classList.add('hidden');
    projectBtn.classList.add('hidden');
    notifyDocTitle();
    return;
  }
  pageTitle.classList.add('hidden');
  titleEl.classList.remove('hidden');
  const inChat = !!chat;
  if (inChat) {
    titleEl.textContent = chat.title || 'New chat';
    titleEl.title = chat.title || 'New chat';
    titleEl.setAttribute('contenteditable', 'true');
    titleEl.setAttribute('role', 'textbox');
    titleEl.setAttribute('aria-label', 'Chat title (Enter to rename)');
    headerTitle.classList.add('hidden');
    projectBtn.classList.remove('hidden');
    const pid = chat.projectId;
    const p = pid ? state.projects.find((x) => x.id === pid) : null;
    projectBtn.textContent = p ? p.name : 'No project';
    projectBtn.title = p ? p.name : 'No project';
    projectBtn.onclick = () => {
      if (pid) import('./projects.js').then((m) => m.openProjectView(pid));
    };
    // clear any page view directly (we are already inside updateHeader —
    // calling setPageView here would re-enter updateHeader forever)
    currentPageView = null;
    syncActiveState();
  } else {
    titleEl.textContent = 'New chat';
    titleEl.title = 'New chat';
    titleEl.removeAttribute('contenteditable');
    titleEl.removeAttribute('role');
    headerTitle.textContent = '';
    headerTitle.classList.add('hidden');
    projectBtn.classList.add('hidden');
    syncActiveState();
  }
  notifyDocTitle();
}

function notifyDocTitle() {
  import('./title.js').then((t) => t.notifyViewChange()).catch(() => {});
}

/* ---------- nav pages (skills / connectors / compare) ---------- */

function updateNavRows() {
  $('nav-skills').classList.toggle('active', navActive === 'skills');
  $('nav-connectors').classList.toggle('active', navActive === 'connectors');
  $('nav-compare').classList.toggle('active', navActive === 'compare');
  $('nav-usage').classList.toggle('active', navActive === 'usage');
}

/* ---------- single source of truth for active state ----------
   Exactly one thing is highlighted in the sidebar: the open page
   (a nav row) if one is open, otherwise the open chat row.
   Opening a chat clears any page highlight; opening a page clears
   the chat highlight. */
export function syncActiveState() {
  if (currentPageView && currentPageView.kind) {
    // page is open -> nav row highlight
    const kind = currentPageView.kind;
    navActive = (kind === 'skills' || kind === 'connectors' || kind === 'compare' || kind === 'usage') ? kind : null;
  } else {
    navActive = null;
  }
  updateNavRows();
  // chat rows: exactly one may be active (the open chat)
  const chatId = state.currentChat ? state.currentChat.id : null;
  document.querySelectorAll('#chats-list .chat-row').forEach((row) => {
    row.classList.toggle('active', chatId != null && row.dataset.chatId === chatId);
  });
  // project rows: highlight the currently selected project when no chat is open
  document.querySelectorAll('#projects-list .side-item').forEach((row) => {
    const pid = row.dataset.projectId;
    row.classList.toggle('active', chatId == null && activeProjectId != null && pid === activeProjectId);
  });
  // "All chats" row: active only when no chat and no project filter is set
  const allChats = document.querySelector('#projects-list .all-chats-row');
  if (allChats) allChats.classList.toggle('active', chatId == null && !activeProjectId);
}

function setNavActive(kind) {
  navActive = kind;   // 'skills' | 'connectors' | 'compare' | 'usage' | null
  updateNavRows();
}

export function setPageView(kind, label) {
  const next = kind ? { kind, label } : null;
  if (currentPageView && next && currentPageView.kind === next.kind && currentPageView.label === next.label) return;
  if (!currentPageView && !next) return; // already cleared — no re-entry
  currentPageView = next;
  updateHeader();
  syncActiveState();
}

export function clearPageView(kind) {
  if (currentPageView && currentPageView.kind === kind) currentPageView = null;
  updateHeader();
  syncActiveState();
}

export function closePageView() {
  currentPageView = null;
  const pv = $('pane-project');
  if (pv) pv.classList.add('hidden');
  const ps = $('pane-skills');
  if (ps) ps.classList.add('hidden');
  const pc = $('pane-connectors');
  if (pc) pc.classList.add('hidden');
  const pcom = $('pane-compare');
  if (pcom) pcom.classList.add('hidden');
  const pus = $('pane-usage');
  if (pus) pus.classList.add('hidden');
  $('pane-chat').classList.remove('hidden');
  $('btn-back').classList.add('hidden');
  syncActiveState();
  updateHeader();
}

export function openProjectPage(projectId) {
  import('./projects.js').then((m) => m.openProjectView(projectId));
}

/* ============================================================
   Sidebar setup
   ============================================================ */

export function setupSidebarButtons() {
  $('btn-new-chat').addEventListener('click', () => newChat());
  $('btn-settings').addEventListener('click', () => import('./settingsPage.js').then((m) => m.openSettingsPage()));
  $('btn-banner-settings').addEventListener('click', () => import('./settingsPage.js').then((m) => m.openSettingsPage()));
  $('btn-new-project').addEventListener('click', () => import('./projects.js').then((m) => m.createProjectModal()));

  $('nav-skills').addEventListener('click', () => {
    setNavActive('skills');
    setPageView('skills', 'Skills');
    $('btn-back').classList.remove('hidden');
    import('./skills.js').then((m) => m.openSkillsPage());
  });
  $('nav-connectors').addEventListener('click', () => {
    setNavActive('connectors');
    setPageView('connectors', 'Connectors');
    $('btn-back').classList.remove('hidden');
    import('./connectors.js').then((m) => m.openConnectorsPage());
  });
  $('nav-compare').addEventListener('click', () => {
    setNavActive('compare');
    setPageView('compare', 'Compare');
    $('btn-back').classList.remove('hidden');
    import('./compare.js').then((m) => { m.openCompareView(); });
  });
  $('nav-usage').addEventListener('click', () => {
    setNavActive('usage');
    setPageView('usage', 'Usage');
    $('btn-back').classList.remove('hidden');
    import('./usage.js').then((m) => m.openUsagePage());
  });

  $('btn-archived').addEventListener('click', () => {
    const show = !$('btn-archived').classList.contains('active');
    if (show) {
      loadChats(activeProjectId, { archived: true });
    } else {
      loadChats(activeProjectId, { archived: false });
    }
  });

  $('btn-back').addEventListener('click', () => {
    if (!$('pane-settings').classList.contains('hidden')) {
      import('./settingsPage.js').then((m) => m.closeSettingsPage());
      closePageView();
      $('pane-chat').classList.remove('hidden');
      return;
    }
    if (!$('pane-usage').classList.contains('hidden')) {
      import('./usage.js').then((m) => m.closeUsagePage());
      closePageView();
      $('pane-chat').classList.remove('hidden');
      return;
    }
    if (!$('pane-compare').classList.contains('hidden')) {
      import('./compare.js').then((m) => m.closeCompareView());
      closePageView();
      $('pane-chat').classList.remove('hidden');
      return;
    }
    closePageView();
    // restore the previously focused nav row so keyboard users land somewhere sane
    if (navActive) {
      const btn = $('nav-' + navActive);
      if (btn) btn.focus();
    }
    navActive = null;
    syncActiveState();
  });
}

/* ============================================================
   Sidebar collapse (⌘⇧S) — window remains, sidebar toggles
   ============================================================ */

export function toggleSidebar(force) {
  const show = force === undefined ? sidebarCollapsed : !force;
  sidebarCollapsed = !show;
  $('sidebar').classList.toggle('collapsed', !show);
  try { localStorage.setItem('flint.sidebarCollapsed', sidebarCollapsed ? '1' : '0'); } catch (e) { /* ignore */ }
}

export function setupSidebarCollapse() {
  let saved = false;
  try { saved = localStorage.getItem('flint.sidebarCollapsed') === '1'; } catch (e) { /* ignore */ }
  sidebarCollapsed = saved;
  $('sidebar').classList.toggle('collapsed', saved);
}
