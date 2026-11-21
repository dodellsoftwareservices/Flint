/* ============================================================
   Flint Chat — models: list refresh, helpers, picker popover
   ============================================================ */
import { api } from './api.js';
import { state, set } from './state.js';
import { $, toast, fmtCtx, fmtMoney } from './util.js';

/* ---------------- model helpers ---------------- */
export function ensureModel(id) {
  if (id && state.models.some((m) => m.id === id)) return id;
  return state.settings.defaultModel || 'openrouter/auto';
}

export function modelById(id) {
  return state.models.find((m) => m.id === id) || null;
}

/**
 * Capability flags, tolerant of the backend not having shipped A1 yet:
 * - a missing flag is treated as false;
 * - but if NO model in the list has the supportsImages field at all,
 *   fall back to modalities.includes('image') (same for files).
 */
function flagName(kind) {
  return { image: 'supportsImages', file: 'supportsFiles', tool: 'supportsTools', reasoning: 'supportsReasoning' }[kind];
}

export function modelSupports(model, kind) {
  if (!model) return false;
  const flag = flagName(kind);
  if (!flag) return false;
  const anyHas = state.models.some((m) => Object.prototype.hasOwnProperty.call(m, flag));
  if (!anyHas) {
    // old backend: derive from modalities
    const mods = model.modalities || model.inputModalities || [];
    if (kind === 'image') return mods.includes('image');
    if (kind === 'file') return mods.includes('file');
    return false;
  }
  return !!model[flag];
}

/* ---------------- list refresh ---------------- */
export async function refreshModels(force) {
  try {
    const data = await api('/api/models' + (force ? '?refresh=1' : ''));
    state.models = Array.isArray(data.models) ? data.models : [];
  } catch (e) {
    // keep old list; maybe show toast once
    if (!state.models.length) toast('Could not load models: ' + e.message, true);
  }
  updateModelLabel();
  emitModelsChanged();
}

/** pub/sub so the composer/attachments/picker can react to model changes */
let modelListeners = [];
export function onModelsChanged(fn) { modelListeners.push(fn); return () => { modelListeners = modelListeners.filter((f) => f !== fn); }; }
function emitModelsChanged() { modelListeners.slice().forEach((fn) => fn()); }

/* ---------------- label ---------------- */
export function updateModelLabel() {
  const m = state.currentModel ? modelById(state.currentModel) : null;
  const id = state.currentModel || state.settings.defaultModel;
  const label = m && m.name ? m.name : id;
  const labelEl = $('model-picker-label');
  labelEl.textContent = label;
  labelEl.title = id;
  const emptyModel = $('empty-model');
  if (emptyModel) emptyModel.textContent = state.currentModel || state.settings.defaultModel;
  // keep popover list fresh
  if (!$('model-popover').classList.contains('hidden')) renderModelList();
}

/* ---------------- model picker popover ---------------- */
function toggleModelPopover(force) {
  const pop = $('model-popover');
  const show = force === undefined ? pop.classList.contains('hidden') : force;
  if (!show) { pop.classList.add('hidden'); return; }
  if (!state.models.length) refreshModels(true);
  pop.classList.remove('hidden');
  state.modelHighlight = -1;
  $('model-search').value = '';
  $('model-free-only').checked = false;
  renderModelList();
  setTimeout(() => $('model-search').focus(), 10);
}

function modelFilter() {
  const q = ($('model-search').value || '').toLowerCase().trim();
  const showFree = $('model-free-only').checked || $('model-filters').querySelector('[data-filter="free"]').classList.contains('active');
  const filterVision = $('model-filters').querySelector('[data-filter="vision"]').classList.contains('active');
  const filterTools = $('model-filters').querySelector('[data-filter="tools"]').classList.contains('active');
  const filterReasoning = $('model-filters').querySelector('[data-filter="reasoning"]').classList.contains('active');
  return state.models.filter((m) => {
    if (showFree && !m.free) return false;
    if (filterVision && !modelSupports(m, 'image')) return false;
    if (filterTools && !modelSupports(m, 'tool')) return false;
    if (filterReasoning && !modelSupports(m, 'reasoning')) return false;
    if (!q) return true;
    return (m.id || '').toLowerCase().includes(q) || (m.name || '').toLowerCase().includes(q);
  });
}

function renderModelList() {
  const listEl = $('model-list');
  const items = modelFilter();
  listEl.textContent = '';
  $('model-count').textContent = items.length === 1 ? '1 model' : items.length + ' models';
  // store the filtered ids for keyboard navigation
  const ids = items.map((m) => m.id);
  listEl.dataset.ids = JSON.stringify(ids);
  if (!items.length) {
    const div = document.createElement('div');
    div.className = 'model-row';
    div.style.color = 'var(--fg-faint)';
    div.textContent = 'No models match';
    listEl.appendChild(div);
    return;
  }
  const frag = document.createDocumentFragment();
  // Group by provider when any connector (local) models exist; otherwise flat list.
  const hasConnectorModels = items.some((m) => typeof m.id === 'string' && m.id.startsWith('conn:'));
  if (!hasConnectorModels) {
    items.forEach((m) => frag.appendChild(buildModelRow(m, items)));
  } else {
    const groups = new Map(); // provider -> models
    items.forEach((m) => {
      const prov = m.provider || 'OpenRouter';
      if (!groups.has(prov)) groups.set(prov, []);
      groups.get(prov).push(m);
    });
    groups.forEach((list, prov) => {
      const head = document.createElement('div');
      head.className = 'model-group-head';
      head.textContent = prov;
      frag.appendChild(head);
      list.forEach((m) => frag.appendChild(buildModelRow(m, items)));
    });
  }
  listEl.appendChild(frag);

  // keep the highlight stable across re-renders
  const rows = listEl.querySelectorAll('.model-row');
  if (state.modelHighlight >= 0 && state.modelHighlight < rows.length) {
    rows[state.modelHighlight].classList.add('selected');
  }
}

function buildModelRow(m, allItems) {
  const row = document.createElement('div');
  row.className = 'model-row';
  row.dataset.id = m.id;
  row.setAttribute('role', 'option');

  const name = document.createElement('div');
  name.className = 'mr-name';
  name.textContent = m.name || m.id;

  const idEl = document.createElement('div');
  idEl.className = 'mr-id';
  idEl.textContent = m.id || '';

  const meta = document.createElement('div');
  meta.className = 'mr-meta';
  const ctx = document.createElement('span');
  ctx.textContent = fmtCtx(m.context_length) || '—';
  const price = document.createElement('span');
  const isConnector = typeof m.id === 'string' && m.id.startsWith('conn:');
  if (isConnector) {
    const badge = document.createElement('span');
    badge.className = 'local-badge';
    badge.textContent = 'local';
    price.appendChild(badge);
  } else if (m.free) {
    const badge = document.createElement('span');
    badge.className = 'free-badge';
    badge.textContent = 'free';
    price.appendChild(badge);
  } else {
    price.textContent = fmtMoney(m.promptPrice) + ' / ' + fmtMoney(m.completionPrice) + ' per M';
  }
  meta.appendChild(ctx);
  meta.appendChild(price);

  // capability badges (A4)
  const badges = document.createElement('div');
  badges.className = 'model-badges';
  const caps = [
    ['vision', modelSupports(m, 'image')],
    ['files', modelSupports(m, 'file')],
    ['tools', modelSupports(m, 'tool')],
    ['reasoning', modelSupports(m, 'reasoning')]
  ];
  caps.forEach(([label, on]) => {
    const b = document.createElement('span');
    b.className = 'model-badge' + (on ? ' on' : '');
    b.textContent = label;
    badges.appendChild(b);
  });

  if (m.id === state.currentModel) {
    const check = document.createElement('span');
    check.className = 'mr-check';
    check.textContent = '✓';
    row.appendChild(check);
  }

  row.appendChild(name);
  row.appendChild(idEl);
  row.appendChild(meta);
  row.appendChild(badges);
  row.addEventListener('mousedown', (ev) => {
    ev.preventDefault();
    selectModel(m.id);
  });
  return row;
}

export async function selectModel(id) {
  toggleModelPopover(false);
  const m = modelById(id);
  set('currentModel', id);
  updateModelLabel();
  emitModelsChanged();
  // attachments capability gating may change with the new model
  import('./attachments.js').then((att) => att.recheckPendingCapabilities());
  if (state.currentChat) {
    try {
      await api('/api/chats/' + state.currentChat.id, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: id })
      });
      // re-fetch via GET so we keep the full message list
      const full = await api('/api/chats/' + state.currentChat.id);
      state.currentChat = full.chat;
      const { refreshChatsList } = await import('./sidebar.js');
      await refreshChatsList();
      const { renderMessages } = await import('./chat.js');
      renderMessages();
    } catch (e) {
      toast('Could not update chat model: ' + e.message, true);
    }
  } else {
    // model for the next new chat
    const em = $('empty-model');
    if (em) em.textContent = id;
  }
}

export function setupModelPicker() {
  const pop = $('model-popover');
  $('btn-model-picker').addEventListener('click', (e) => {
    e.stopPropagation();
    // D2: the params popover is anchored to the same button — close it when opening the model picker
    const pp = document.getElementById('params-popover');
    if (pp && !pp.classList.contains('hidden')) pp.classList.add('hidden');
    toggleModelPopover();
  });

  // typing resets the highlight to the first row without rebuilding the list
  function highlightRow(i) {
    const items = $('model-list').querySelectorAll('.model-row');
    if (!items.length) return;
    state.modelHighlight = (i + items.length) % items.length;
    items.forEach((el, idx) => el.classList.toggle('selected', idx === state.modelHighlight));
    items[state.modelHighlight].scrollIntoView({ block: 'nearest' });
  }
  $('model-search').addEventListener('input', () => {
    renderModelList();
    highlightRow(0);
  });
  $('model-free-only').addEventListener('change', () => {
    renderModelList();
    highlightRow(0);
  });

  // filter chips (Free / Vision / Tools / Reasoning)
  $('model-filters').addEventListener('click', (e) => {
    const chip = e.target.closest('.filter-chip');
    if (!chip) return;
    chip.classList.toggle('active');
    if (chip.dataset.filter === 'free') {
      $('model-free-only').checked = chip.classList.contains('active');
    }
    renderModelList();
    highlightRow(0);
  });

  // keyboard navigation: ArrowUp/Down move selection, Enter picks, Esc closes
  $('model-search').addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); highlightRow(state.modelHighlight + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); highlightRow(state.modelHighlight - 1); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      const sel = $('model-list').querySelector('.model-row.selected');
      if (sel) selectModel(sel.dataset.id);
      else if ($('model-list').dataset.ids) {
        const ids = JSON.parse($('model-list').dataset.ids);
        if (ids.length) selectModel(ids[0]);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      toggleModelPopover(false);
    }
  });
  document.addEventListener('click', (e) => {
    if (!pop.classList.contains('hidden') && !pop.contains(e.target) &&
        e.target.id !== 'btn-model-picker') {
      toggleModelPopover(false);
    }
  });
}

/** populate a <select> with models (settings / project view). */
export function populateModelSelect(select, current, includeEmpty) {
  select.innerHTML = '';
  if (includeEmpty) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = '(use chat default)';
    select.appendChild(opt);
  }
  const list = state.models.length ? state.models : [{ id: state.settings.defaultModel, name: state.settings.defaultModel }];
  list.forEach((m) => {
    const opt = document.createElement('option');
    opt.value = m.id;
    opt.textContent = m.name + ' (' + m.id + ')';
    select.appendChild(opt);
  });
  if (current) select.value = current;
  if (select.value !== current && current) {
    // current not in list; add it as an option so it stays selectable
    const opt = document.createElement('option');
    opt.value = current;
    opt.textContent = current;
    select.appendChild(opt);
    select.value = current;
  }
}
