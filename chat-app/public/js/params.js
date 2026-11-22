/* ============================================================
   Flint Chat — generation parameters (D2): composer pills for
   Web search / Extended thinking / Style, and the Parameters
   popover (temperature, top_p, max_tokens, seed, system prompt).
   Chat.params overrides Project.params overrides settings
   defaultParams; only defined values are sent upstream.
   ============================================================ */
import { api, jsonOpts } from './api.js';
import { state } from './state.js';
import { $, toast, el } from './util.js';
import { modelSupports, modelById } from './models.js';

export const REASONING_LEVELS = ['off', 'low', 'medium', 'high'];
export const STYLE_BUILTINS = ['normal', 'concise', 'explanatory', 'formal'];
export const PILL_TYPES = ['web', 'thinking', 'style'];

/* ---------------- effective params ---------------- */

export function defaultParams() {
  const d = (state.settings && state.settings.defaultParams) || {};
  return {
    temperature: d.temperature,
    top_p: d.top_p,
    max_tokens: d.max_tokens,
    seed: d.seed,
    reasoning: d.reasoning,
    webSearch: d.webSearch,
    systemPrompt: d.systemPrompt,
    style: d.style
  };
}

export function projectParams() {
  const pid = state.currentChat && state.currentChat.projectId;
  if (!pid) return {};
  const p = state.projects.find((x) => x.id === pid);
  return (p && p.params) || {};
}

export function chatParams() {
  return (state.currentChat && state.currentChat.params) || {};
}

/** resolved view for the UI: chat overrides project overrides settings */
export function effectiveParams() {
  const p = { ...defaultParams(), ...projectParams(), ...chatParams() };
  return p;
}

export function paramsForRequest() {
  const v = effectiveParams();
  const out = {};
  if (v.temperature != null) out.temperature = clamp(Number(v.temperature), 0, 2);
  if (v.top_p != null) out.top_p = clamp(Number(v.top_p), 0, 1);
  if (v.max_tokens != null) out.max_tokens = Math.max(1, Math.min(200000, Math.round(Number(v.max_tokens))));
  if (v.seed != null && v.seed !== '') out.seed = Math.max(0, Math.round(Number(v.seed)));
  if (v.reasoning && v.reasoning !== 'off') out.reasoning = v.reasoning;
  if (v.webSearch) out.webSearch = true;
  if (v.systemPrompt) out.systemPrompt = v.systemPrompt;
  if (v.style && v.style !== 'normal') out.style = v.style;
  return out;
}

function clamp(n, lo, hi) {
  if (Number.isNaN(n)) return lo;
  return Math.min(hi, Math.max(lo, n));
}

function modelReasoningSupported() {
  const model = modelById(state.currentModel || state.settings.defaultModel);
  return model ? modelSupports(model, 'reasoning') : true; // unknown model: allow
}

/* ============================================================
   Composer pills (Web search / Thinking / Style)
   ============================================================ */

export function renderPills() {
  const box = $('composer-pills');
  if (!box) return;
  box.textContent = '';
  const p = effectiveParams();
  const pills = [];

  if (p.webSearch) {
    pills.push(pill('web', 'Web search', () => setParam('webSearch', false)));
  }
  if (p.reasoning && p.reasoning !== 'off') {
    const on = modelReasoningSupported();
    pills.push(pill('thinking', 'Thinking', () => {
      if (!on) return;
      setParam('reasoning', 'off');
    }, on ? 'Thinking · ' + p.reasoning : 'Thinking unavailable', !on));
  }
  if (p.style && p.style !== 'normal') {
    pills.push(pill('style', 'Style: ' + p.style, () => setParam('style', 'normal')));
  }
  pills.forEach((x) => box.appendChild(x));
}

function pill(kind, label, onClick, title, disabled) {
  const p = el('span', { class: 'gen-pill', dataset: { on: '1' } });
  if (title) p.title = title;
  if (disabled) p.classList.add('disabled');
  p.appendChild(el('b', { text: label }));
  const rm = el('button', {
    type: 'button',
    'aria-label': 'Remove ' + label,
    text: '×',
    onclick: () => { if (!disabled) onClick(); }
  });
  p.appendChild(rm);
  return p;
}

/** handle a param change from any control: persists to the chat */
export async function setParam(key, value) {
  const chat = state.currentChat;
  const params = { ...chatParams() };
  if (value == null || value === '' || value === false || value === 'off' || value === 'normal') {
    delete params[key];
  } else {
    params[key] = value;
  }
  renderPills();
  if (!chat) {
    // no chat yet: remember for the next chat (in-memory only)
    state.settings.defaultParams = { ...defaultParams(), ...params };
    return;
  }
  try {
    await api('/api/chats/' + chat.id, jsonOpts('PUT', { params }));
    if (state.currentChat) state.currentChat.params = params;
    renderPills();
  } catch (e) {
    toast('Could not save parameters: ' + e.message, true);
    renderPills();
  }
}

/* ============================================================
   + menu wiring (web search toggle, thinking levels, style list)
   ============================================================ */

export function setupParams() {
  $('attach-menu-websearch').addEventListener('click', () => {
    const p = effectiveParams();
    setParam('webSearch', !p.webSearch);
    syncAttachMenuState();
    closeAttachMenuIfOpen();
  });

  $('attach-menu-reasoning').addEventListener('click', () => {
    const sub = $('thinking-levels');
    const showing = sub.classList.contains('hidden');
    sub.classList.toggle('hidden', !showing);
    $('attach-menu-reasoning').setAttribute('aria-expanded', String(showing));
  });

  $('thinking-levels').addEventListener('click', (e) => {
    const btn = e.target.closest('.tl-item');
    if (!btn || btn.disabled) return;
    setParam('reasoning', btn.dataset.level);
    $('thinking-levels').classList.add('hidden');
    $('attach-menu-reasoning').setAttribute('aria-expanded', 'false');
    syncAttachMenuState();
  });

  $('attach-menu-style-btn').addEventListener('click', () => {
    const sub = $('style-list');
    const showing = sub.classList.contains('hidden');
    sub.classList.toggle('hidden', !showing);
    $('attach-menu-style-btn').setAttribute('aria-expanded', String(showing));
  });

  $('style-list').addEventListener('click', (e) => {
    const btn = e.target.closest('.style-item');
    if (!btn) return;
    setParam('style', btn.dataset.styleId);
    $('style-list').classList.add('hidden');
    $('attach-menu-style-btn').setAttribute('aria-expanded', 'false');
    syncAttachMenuState();
  });

  // Opened from the Context popover ("Generation parameters…"), not from the
  // model button — that one belongs to the model picker.
  const opener = $('ctx-open-params');
  if (opener) {
    opener.addEventListener('click', (e) => {
      e.stopPropagation();
      closeAttachMenuIfOpen();
      $('params-popover').classList.remove('hidden');
      syncParamsUI();
    });
  }

  // range inputs
  bindRange('param-temperature', 'temperature', 1);
  bindRange('param-top-p', 'top_p', 2);
  bindRange('param-max-tokens', 'max_tokens', 0);
  bindNumber('param-seed', 'seed');
  bindSystemPrompt();

  $('params-reset').addEventListener('click', async () => {
    const chat = state.currentChat;
    if (!chat) return;
    try {
      await api('/api/chats/' + chat.id, jsonOpts('PUT', { params: {} }));
      if (state.currentChat) state.currentChat.params = {};
      syncParamsUI();
      toast('Parameters reset to defaults');
      renderPills();
    } catch (e) {
      toast('Could not reset parameters: ' + e.message, true);
    }
  });

  updateReasoningAvailability();
  loadStyles();
  renderPills();
}

function bindRange(inputId, key, decimals) {
  const input = $(inputId);
  input.addEventListener('input', () => {
    const v = parseFloat(input.value);
    $(inputId + '-val').textContent = decimals ? v.toFixed(decimals) : String(Math.round(v));
  });
  input.addEventListener('change', () => {
    const v = parseFloat(input.value);
    $(inputId + '-val').textContent = decimals ? v.toFixed(decimals) : String(Math.round(v));
    setParam(key, v);
  });
}

function bindNumber(inputId, key) {
  const input = $(inputId);
  input.addEventListener('change', () => {
    const v = input.value.trim();
    if (v === '') { setParam(key, null); return; }
    const n = parseInt(v, 10);
    if (Number.isNaN(n) || n < 0) { toast('Seed must be a non-negative integer', true); syncParamsUI(); return; }
    setParam(key, n);
  });
}

function bindSystemPrompt() {
  const ta = $('param-system-prompt');
  let timer = null;
  ta.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const v = ta.value;
      setParam('systemPrompt', v.trim() === '' ? null : v);
    }, 400);
  });
}

/** reflect saved params into the popover controls */
export function syncParamsUI() {
  const v = effectiveParams();
  setRangeVal('param-temperature', 'temperature', v.temperature, 1);
  setRangeVal('param-top-p', 'top_p', v.top_p, 2);
  setRangeVal('param-max-tokens', 'max_tokens', v.max_tokens, 0);
  $('param-seed').value = v.seed != null ? String(v.seed) : '';
  $('param-system-prompt').value = v.systemPrompt || '';
  renderPills();
  updateReasoningAvailability();
}

function setRangeVal(inputId, key, val, decimals) {
  const input = $(inputId);
  const label = $(inputId + '-val');
  if (val == null) {
    input.value = inputId === 'param-max-tokens' ? 4096 : (inputId === 'param-temperature' ? 1 : 0.5);
    label.textContent = '—';
  } else {
    input.value = val;
    label.textContent = decimals ? Number(val).toFixed(decimals) : String(Math.round(val));
  }
}

/* ---------------- styles (GET /api/styles) ---------------- */
let stylesCache = null; // null = not loaded, [] = endpoint missing

export function getStyles() {
  return stylesCache || [];
}

export async function loadStyles() {
  try {
    const data = await api('/api/styles');
    stylesCache = Array.isArray(data.styles) ? data.styles : [];
  } catch (e) {
    if (e.status === 404) stylesCache = [];
    else toast('Could not load styles: ' + e.message, true);
  }
  renderStyleList();
}

function renderStyleList() {
  const list = $('style-list');
  if (!list) return;
  list.textContent = '';
  if (!stylesCache) {
    list.classList.add('hidden');
    return;
  }
  const current = effectiveParams().style || 'normal';
  const items = stylesCache.length ? stylesCache : STYLE_BUILTINS.map((id) => ({ id, name: id[0].toUpperCase() + id.slice(1), builtin: true }));
  items.forEach((s) => {
    const btn = el('button', {
      type: 'button',
      class: 'style-item' + (s.id === current ? ' active' : ''),
      dataset: { styleId: s.id },
      text: s.name || s.id
    });
    if (s.builtin) btn.appendChild(el('span', { class: 'style-builtin', text: 'built-in' }));
    list.appendChild(btn);
  });
}

function updateReasoningAvailability() {
  const on = modelReasoningSupported();
  const btn = $('attach-menu-reasoning');
  const levels = $('thinking-levels');
  if (!btn || !levels) return;
  btn.disabled = !on;
  btn.title = on ? 'Extended thinking' : modelReasoningLabel();
  levels.querySelectorAll('.tl-item').forEach((b) => {
    b.disabled = !on;
  });
}

function modelReasoningLabel() {
  const model = modelById(state.currentModel || state.settings.defaultModel);
  return (model ? (model.name || model.id) : 'This model') + " doesn't support reasoning";
}

/** keep the + menu open state consistent after toggles */
export function syncAttachMenuState() {
  const p = effectiveParams();
  const ws = $('attach-menu-websearch');
  const r = $('attach-menu-reasoning');
  const s = $('attach-menu-style-btn');
  if (ws) ws.classList.toggle('active', !!p.webSearch);
  if (r) r.classList.toggle('active', !!(p.reasoning && p.reasoning !== 'off'));
  if (s) s.classList.toggle('active', !!(p.style && p.style !== 'normal'));
  renderPills();
}

function closeAttachMenuIfOpen() {
  import('./attachments.js').then((m) => m.closeAttachMenu());
}

/** refresh the availability hint when the model changes */
export function onModelChanged() {
  updateReasoningAvailability();
  renderPills();
}
