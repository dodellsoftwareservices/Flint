/* ============================================================
   Flint Chat — Compare view (D2): pick 2–4 models, one shared
   composer, columns stream side by side (POST /api/compare SSE
   multiplexed per model; final all_done). "Keep this one"
   creates a normal chat via POST /api/compare/keep.
   ============================================================ */
import { api, jsonOpts } from './api.js';
import { state } from './state.js';
import { $, toast, el } from './util.js';
import { modelById, modelSupports } from './models.js';
import { renderMarkdown } from './markdown.js';

let selected = [];       // model ids
let columns = new Map(); // modelId -> { el, stats, buf }
let running = false;
let aborter = null;

export function openCompareView() {
  document.dispatchEvent(new Event('flint:close-popovers'));
  hideOtherPanes();
  $('pane-compare').classList.remove('hidden');
  import('./sidebar.js').then((m) => m.setPageView('compare', 'Compare'));
  $('nav-compare').classList.add('active');
  // page header: title + one-line description
  const heading = $('compare-heading');
  const tool = $('compare-toolbar');
  if (heading && tool && !tool.querySelector('.page-sub')) {
    const sub = document.createElement('p');
    sub.className = 'page-sub';
    sub.textContent = 'Ask 2–4 models the same prompt and stream their answers side by side.';
    tool.appendChild(sub);
  }
  initDefaultModels();
  renderModelChips();
  renderCompareEmpty();
  $('compare-input').focus();
}

export function closeCompareView() {
  if ($('pane-compare').classList.contains('hidden')) return;
  $('pane-compare').classList.add('hidden');
  $('nav-compare').classList.remove('active');
  import('./sidebar.js').then((m) => m.clearPageView('compare'));
}

function hideOtherPanes() {
  ['pane-chat', 'pane-project', 'pane-skills', 'pane-connectors', 'pane-swarm'].forEach((id) => {
    const p = $(id);
    if (p) p.classList.add('hidden');
  });
  $('btn-back').classList.remove('hidden');
  $('mode-title').classList.remove('hidden');
}

function initDefaultModels() {
  if (selected.length) return;
  // pick up to 2 sensible defaults: current model + a different one if available
  const cur = state.currentModel || state.settings.defaultModel;
  const add = (id) => { if (id && !selected.includes(id)) selected.push(id); };
  add(cur);
  state.models.forEach((m) => {
    if (selected.length >= 2) return;
    if (m.id !== cur) add(m.id);
  });
  if (!selected.length && state.models.length) selected.push(state.models[0].id);
}

function renderModelChips() {
  const box = $('compare-models');
  box.textContent = '';
  if (!state.models.length) {
    box.appendChild(el('div', { class: 'empty-hint' }, [
      el('p', { text: 'No models are available yet — compare needs at least two to run.' })
    ]));
    return;
  }
  selected.forEach((id) => {
    const chip = el('span', { class: 'compare-slot' });
    const mi = modelById(id);
    const name = mi ? (mi.name || id) : id;
    chip.appendChild(el('b', { text: name, title: id }));
    const rm = el('button', { type: 'button', 'aria-label': 'Remove ' + name, text: '×', onclick: () => removeModel(id) });
    chip.appendChild(rm);
    box.appendChild(chip);
  });
  if (selected.length < 4) {
    const addRow = el('span', { class: 'compare-add-row' });
    const select = el('select', { 'aria-label': 'Add a model' });
    select.appendChild(el('option', { value: '', text: '+ Add model…' }));
    const cands = state.models.filter((m) => !selected.includes(m.id));
    cands.forEach((m) => {
      select.appendChild(el('option', { value: m.id, text: (m.name || m.id) + (mSupportsCompare(m) ? '' : ' (no tools)') }));
    });
    select.addEventListener('change', () => {
      if (select.value) addModel(select.value);
      select.value = '';
    });
    addRow.appendChild(select);
    box.appendChild(addRow);
  }
  $('compare-count').textContent = selected.length < 2
    ? 'Pick 2–4 models'
    : (selected.length + ' models — ' + (running ? 'streaming…' : 'ready'));
  $('compare-run').disabled = selected.length < 2 || running;
}

function renderCompareEmpty() {
  // an inline hint under the composer before the first run
  const cols = $('compare-cols');
  if (cols && !cols.children.length) {
    cols.appendChild(el('div', { class: 'cc-empty dim', text: 'Pick two or more models and ask the same question — their answers stream side by side.' }));
  }
}

function mSupportsCompare(m) {
  // any model can compare; this is a hint for the picker dropdown
  return true;
}

function addModel(id) {
  if (selected.length >= 4) { toast('At most 4 models in a comparison', true); return; }
  if (selected.includes(id)) return;
  selected.push(id);
  renderModelChips();
}

function removeModel(id) {
  selected = selected.filter((x) => x !== id);
  if (running) columns.get(id) && columns.get(id).el.remove();
  renderModelChips();
}

export function setupCompare() {
  $('compare-run').addEventListener('click', () => runCompare());
  $('compare-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      runCompare();
    }
  });
}

async function runCompare() {
  if (running) return;
  const content = $('compare-input').value.trim();
  if (!content) { toast('Type a prompt first', true); $('compare-input').focus(); return; }
  if (selected.length < 2) return;

  running = true;
  renderModelChips();
  $('compare-cols').textContent = '';
  columns = new Map();
  selected.forEach((id) => {
    const col = buildColumn(id);
    $('compare-cols').appendChild(col.el);
    columns.set(id, { el: col, stats: freshStats(), buf: '' });
  });
  // scroll into view
  $('compare-cols').scrollIntoView({ block: 'nearest' });

  const body = {
    content,
    models: selected.slice(),
    projectId: state.selectedProjectId || undefined,
    params: await import('./params.js').then((m) => m.paramsForRequest())
  };

  aborter = new AbortController();
  try {
    const res = await fetch('/api/compare', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: aborter.signal
    });
    if (!res.ok) {
      let msg = 'HTTP ' + res.status;
      try { const d = await res.json(); if (d && d.error) msg = d.error; } catch (e) { /* ignore */ }
      throw new Error(msg);
    }
    if (!res.body) throw new Error('Streaming not supported');
    await consumeStream(res.body);
  } catch (e) {
    if (e.name === 'AbortError') {
      columns.forEach((c) => c.el.classList.remove('streaming'));
      toast('Comparison stopped');
    } else {
      columns.forEach((c) => showColError(c, e.message));
    }
  } finally {
    running = false;
    aborter = null;
    renderModelChips();
  }
}

export function stopCompare() {
  if (aborter) aborter.abort();
}

function freshStats() {
  return { t0: null, ttfb: null, tEnd: null, tokens: 0, cost: 0, done: false };
}

function buildColumn(id) {
  const col = el('div', { class: 'compare-col' });
  const head = el('div', { class: 'compare-col-header' });
  const mi = modelById(id);
  head.appendChild(el('span', { class: 'cc-model', text: mi ? (mi.name || id) : id, title: id }));
  col.appendChild(head);
  const stats = el('div', { class: 'compare-col-stats' });
  col.appendChild(stats);
  const body = el('div', { class: 'md-body' });
  body.appendChild(el('div', { class: 'cc-empty dim', text: 'Waiting…' }));
  col.appendChild(body);
  const actions = el('div', { class: 'cc-actions' });
  const keep = el('button', { type: 'button', class: 'small-btn', text: 'Keep this one', disabled: true, onclick: () => keepColumn(id) });
  actions.appendChild(keep);
  col.appendChild(actions);
  return { el: col, body, stats, keep };
}

function showColError(colRec, msg) {
  colRec.el.classList.remove('streaming');
  colRec.body.textContent = '';
  colRec.body.appendChild(el('div', { class: 'cc-error', text: msg }));
}

function updateColStats(colRec) {
  const s = colRec.stats;
  const bits = [];
  if (s.ttfb != null) bits.push('first token ' + s.ttfb + 's');
  if (s.tEnd != null) bits.push('total ' + s.tEnd.toFixed(1) + 's');
  if (s.tokens) bits.push(s.tokens + ' tokens');
  if (s.cost) bits.push('$' + s.cost.toFixed(4));
  colRec.statsEl.textContent = bits.join(' · ');
}

/* ---------------- SSE consumption ---------------- */

async function consumeStream(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let allDone = false;

  function handle(raw) {
    let event = 'message';
    const lines = [];
    for (const line of raw.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) lines.push(line.slice(5).trim());
    }
    if (!lines.length) return;
    let data;
    try { data = JSON.parse(lines.join('\n')); } catch (e) { return; }
    const model = data.model;
    const rec = model != null ? columns.get(model) : null;

    if (event === 'start' && rec) {
      rec.stats.t0 = Date.now();
      rec.col.body.textContent = '';
      rec.col.el.classList.add('streaming');
    } else if (event === 'delta' && rec) {
      if (data.text) {
        if (rec.stats.t0 == null) rec.stats.t0 = Date.now();
        if (rec.stats.ttfb == null) rec.stats.ttfb = ((Date.now() - rec.stats.t0) / 1000).toFixed(1);
        rec.buf += data.text;
        rec.col.body.textContent = '';
        rec.col.body.appendChild(renderMarkdown(rec.buf));
      }
    } else if (event === 'reasoning' && rec) {
      rec.thinkText = (rec.thinkText || '') + (data.text || '');
      rec.col.body.textContent = '';
      rec.col.body.appendChild(renderMarkdown(rec.buf));
      rec.thinkingEl.textContent = rec.thinkText;
    } else if (event === 'done' && rec) {
      rec.stats.tEnd = (Date.now() - rec.stats.t0) / 1000;
      rec.stats.tokens = data.usage ? (data.usage.total_tokens || data.usage.prompt_tokens + data.usage.completion_tokens || 0) : 0;
      rec.stats.cost = data.usage ? data.usage.cost || 0 : 0;
      rec.stats.done = true;
      rec.keep.disabled = false;
      rec.col.el.classList.remove('streaming');
      updateColStats(rec);
    } else if (event === 'error') {
      if (rec) showColError(rec, data.message || 'Stream error');
      else toast('Compare error: ' + (data.message || 'unknown'), true);
    } else if (event === 'all_done') {
      allDone = true;
    }
  }

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const events = buffer.split('\n\n');
    buffer = events.pop();
    for (const raw of events) handle(raw);
  }
  if (buffer.trim()) handle(buffer);
  return allDone;
}

/* ---------------- keep this one ---------------- */

async function keepColumn(id) {
  const rec = columns.get(id);
  if (!rec) return;
  const content = $('compare-input').value.trim();
  if (!content) { toast('The prompt is empty', true); return; }
  rec.keep.disabled = true;
  rec.keep.textContent = 'Saving…';
  try {
    const data = await api('/api/compare/keep', jsonOpts('POST', {
      content,
      model: id,
      text: rec.buf,
      projectId: state.selectedProjectId || undefined
    }));
    toast('Saved to a chat');
    import('./sidebar.js').then((m) => m.openChat(data.chat ? data.chat.id : null));
  } catch (e) {
    toast('Could not keep: ' + e.message, true);
    rec.keep.disabled = false;
    rec.keep.textContent = 'Keep this one';
  }
}

/* ---------- test hook ---------- */
export function compareReady() {
  return selected.length >= 2 && !running;
}
