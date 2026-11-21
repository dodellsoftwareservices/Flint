/* ============================================================
   Flint Chat — ⌘K command palette (D1): searches chats and
   messages via GET /api/search (150 ms debounce), ↑↓ + Enter
   opens the chat scrolled to the match and flash-highlights it.
   Empty input lists quick actions.
   ============================================================ */
import { api } from './api.js';
import { $, toast, el } from './util.js';
import { rememberFocus } from './focus.js';

let highlight = -1;
let rows = [];
let restoreFocus = null;

export function openPalette() {
  const bd = $('palette-backdrop');
  bd.classList.remove('hidden');
  restoreFocus = rememberFocus();
  const input = $('palette-input');
  input.value = '';
  highlight = -1;
  rows = [];
  $('palette-results').textContent = '';
  renderActions(searchActions());
  setTimeout(() => input.focus(), 10);
}

export function closePalette() {
  $('palette-backdrop').classList.add('hidden');
  if (restoreFocus) { try { restoreFocus(); } catch (e) { /* ignore */ } restoreFocus = null; }
}

export function isPaletteOpen() {
  return !$('palette-backdrop').classList.contains('hidden');
}

function searchActions() {
  return [
    { title: 'New chat', hot: '⌘N', run: () => import('./sidebar.js').then((m) => m.newChat()) },
    { title: 'New project', run: () => import('./projects.js').then((m) => m.createProjectModal()) },
    { title: 'Switch mode', run: () => import('./mode.js').then((m) => m.setMode($('mode-chat').classList.contains('active') ? 'swarm' : 'chat', true)) },
    { title: 'Settings', hot: '⌘,', run: () => import('./settingsPage.js').then((m) => m.openSettingsPage()) },
    { title: 'Skills', run: () => import('./skills.js').then((m) => m.openSkillsPage()) },
    { title: 'Connectors', run: () => import('./connectors.js').then((m) => m.openConnectorsPage()) },
    { title: 'Usage', run: () => import('./usage.js').then((m) => m.openUsagePage()) },
    { title: 'Compare models', hot: '⌘⇧C', run: () => import('./compare.js').then((m) => m.openCompareView()) }
  ];
}

function renderActions(actions) {
  const box = $('palette-actions');
  box.textContent = '';
  const results = $('palette-results');
  results.textContent = '';
  rows = [];
  actions.forEach((a, i) => {
    const b = el('button', {
      type: 'button',
      class: 'pal-row',
      role: 'option',
      dataset: { idx: String(i) }
    });
    b.appendChild(el('span', { class: 'pal-title', text: a.title }));
    if (a.hot) b.appendChild(el('span', { class: 'pal-hot', text: a.hot }));
    b.addEventListener('mousedown', (e) => { e.preventDefault(); runAction(a); });
    box.appendChild(b);
    rows.push(a);
  });
  setHighlight(0);
}

let debounceTimer = null;
export function setupPalette() {
  const input = $('palette-input');
  input.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      const q = input.value.trim();
      if (!q) {
        renderActions(searchActions());
        return;
      }
      runSearch(q);
    }, 150);
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setHighlight(highlight + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHighlight(highlight - 1); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      const item = rows[highlight];
      if (item) runAction(item);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closePalette();
    }
  });

  $('palette-backdrop').addEventListener('mousedown', (e) => {
    if (e.target === $('palette-backdrop')) closePalette();
  });
  $('palette-backdrop').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closePalette();
  });
}

function setHighlight(i) {
  const items = document.querySelectorAll('#palette-actions .pal-row');
  if (!items.length) return;
  highlight = (i + items.length) % items.length;
  items.forEach((b, idx) => b.classList.toggle('hl', idx === highlight));
  items[highlight].scrollIntoView({ block: 'nearest' });
}

function runAction(a) {
  closePalette();
  a.run();
}

async function runSearch(q) {
  let data;
  try {
    data = await api('/api/search?q=' + encodeURIComponent(q) + (stateProjectFilter()));
  } catch (e) {
    if (e.status === 404 || e.status === 400) {
      renderEmpty('Search is not available yet.');
      return;
    }
    toast('Search failed: ' + e.message, true);
    renderEmpty('Search failed.');
    return;
  }
  const results = (data && Array.isArray(data.results)) ? data.results : [];
  if (!results.length) {
    renderEmpty('No matches.');
    return;
  }
  renderResults(results);
}

function stateProjectFilter() {
  try {
    const { state } = window.__flintState ? window.__flintState : { state: null };
    if (state && state.selectedProjectId) return '&projectId=' + encodeURIComponent(state.selectedProjectId);
  } catch (e) { /* ignore */ }
  return '';
}

function renderResults(results) {
  const box = $('palette-actions');
  box.textContent = '';
  const resultsBox = $('palette-results');
  resultsBox.textContent = '';
  rows = [];
  results.forEach((r, i) => {
    const b = el('button', {
      type: 'button',
      class: 'pal-row',
      role: 'option',
      dataset: { idx: String(i) },
      title: r.title || 'Untitled chat'
    });
    b.appendChild(el('span', { class: 'pal-title', text: (r.title || 'Untitled chat') + (r.role ? ' · ' + r.role : '') }));
    const sub = el('span', { class: 'pal-sub', text: snippet(r.snippet) });
    b.appendChild(sub);
    b.addEventListener('mousedown', (e) => { e.preventDefault(); openResult(r); });
    resultsBox.appendChild(b);
    rows.push({ run: () => openResult(r) });
  });
  setHighlight(0);
}

function renderEmpty(msg) {
  const box = $('palette-actions');
  box.textContent = '';
  const resultsBox = $('palette-results');
  resultsBox.textContent = '';
  rows = [];
  resultsBox.appendChild(el('div', { class: 'pal-empty', text: msg }));
}

function snippet(s) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > 60 ? t.slice(0, 60) + '…' : t;
}

function openResult(r) {
  closePalette();
  import('./sidebar.js').then((m) => m.openChat(r.chatId, {
    scrollToMessageId: r.messageId,
    flashMessageId: r.messageId
  }));
}

/* ---------- window.FlintTest hook ---------- */
export async function paletteSearch(q) {
  openPalette();
  const input = $('palette-input');
  input.value = q;
  await runSearch(q);
}
