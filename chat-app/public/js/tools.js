/* ============================================================
   Flint Chat — tool activity (B5/B6): rows in the transcript from
   tool_call / tool_result SSE events and message.toolCalls.
   ============================================================ */
import { $ } from './util.js';
import { getConnectors } from './connectors.js';

const TOOL_EVENTS = new Set(['tool_call', 'tool_result']);
const running = new Map(); // tool_call id -> { name, el }

export function isToolEvent(event) {
  return TOOL_EVENTS.has(event);
}

function fmtArgs(args) {
  if (args == null) return '';
  if (typeof args === 'string') return args;
  try { return JSON.stringify(args, null, 2); } catch (e) { return String(args); }
}

function fmtMs(ms) {
  if (ms == null) return '';
  return Number(ms) >= 0 ? Number(ms).toFixed(0) + ' ms' : '';
}

/* ---------- live SSE rows (streaming) ---------- */

export function onToolCall(data) {
  const id = data.id != null ? data.id : String(Math.random());
  const name = data.name || 'tool';
  const args = fmtArgs(data.arguments);
  const el = buildToolRow(name);
  el.classList.add('tool-running');
  const spinnerWrap = el.querySelector('.tool-spinner');
  if (spinnerWrap) spinnerWrap.classList.remove('hidden');
  const argBox = el.querySelector('.tool-args');
  if (argBox && args) argBox.textContent = args;
  running.set(id, { name, el });
  $('messages').appendChild(el);
  scrollToBottomIfAtBottom();
}

export function onToolResult(data) {
  const id = data.id != null ? data.id : null;
  const rec = id != null ? running.get(id) : null;
  const name = data.name || (rec && rec.name) || 'tool';
  const ok = data.ok !== false;
  const summary = data.summary || '';
  const ms = fmtMs(data.ms);
  if (rec && rec.el) {
    rec.el.classList.remove('tool-running');
    const spinnerWrap = rec.el.querySelector('.tool-spinner');
    if (spinnerWrap) spinnerWrap.classList.add('hidden');
    const status = rec.el.querySelector('.tool-status');
    if (status) status.textContent = (ok ? '' : 'failed · ') + ms;
    rec.el.classList.toggle('tool-failed', !ok);
    const sumEl = rec.el.querySelector('.tool-summary');
    if (sumEl && summary) sumEl.textContent = summary;
    if (id != null) running.delete(id);
  } else {
    // a result without a seen call (e.g. render after reload) — one-line row
    const row = buildToolRow(name);
    row.classList.toggle('tool-failed', !ok);
    const status = row.querySelector('.tool-status');
    if (status) status.textContent = (ok ? '' : 'failed · ') + ms;
    const sumEl = row.querySelector('.tool-summary');
    if (sumEl && summary) sumEl.textContent = summary;
    $('messages').appendChild(row);
    scrollToBottomIfAtBottom();
  }
}

function slugFor(name) {
  return String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 24);
}

/** Display label for tool rows. mcp tools are named `mcp__<slug>__<tool>`; render as `Used <connector> · <tool>`. */
function displayToolName(name) {
  const s = String(name || '');
  if (!s.startsWith('mcp__')) return s || 'tool';
  const parts = s.split('__');
  const slug = parts[1] || '';
  const tool = parts.slice(2).join('__') || 'tool';
  const conn = getConnectors().find((c) => slugFor(c.name) === slug);
  return 'Used ' + (conn ? conn.name : slug) + ' · ' + tool;
}

function buildToolRow(name) {
  const row = document.createElement('div');
  row.className = 'msg-tool';

  const summary = document.createElement('summary');
  summary.className = 'tool-summary-line';
  const spinner = document.createElement('span');
  spinner.className = 'tool-spinner hidden';
  const caret = document.createElement('span');
  caret.className = 'tool-caret';
  caret.textContent = '▸';
  const nameEl = document.createElement('span');
  nameEl.className = 'tool-name';
  nameEl.textContent = displayToolName(name);
  const status = document.createElement('span');
  status.className = 'tool-status dim';
  summary.appendChild(spinner);
  summary.appendChild(caret);
  summary.appendChild(nameEl);
  summary.appendChild(status);

  const detail = document.createElement('div');
  detail.className = 'tool-detail hidden';
  const argsEl = document.createElement('pre');
  argsEl.className = 'tool-args';
  const sumEl = document.createElement('div');
  sumEl.className = 'tool-summary';
  detail.appendChild(argsEl);
  detail.appendChild(sumEl);

  const details = document.createElement('details');
  details.className = 'tool-details';
  details.appendChild(summary);
  details.appendChild(detail);
  details.addEventListener('toggle', () => {
    detail.classList.toggle('hidden', !details.open);
  });

  row.appendChild(details);
  return row;
}

function scrollToBottomIfAtBottom() {
  const wrap = $('messages');
  if (!wrap) return;
  const nearBottom = wrap.scrollHeight - wrap.scrollTop - wrap.clientHeight < 80;
  if (nearBottom) wrap.scrollTop = wrap.scrollHeight;
}

/* ---------- static rows from message.toolCalls (reload) ---------- */

export function appendToolCalls(container, toolCalls) {
  const list = Array.isArray(toolCalls) ? toolCalls : [];
  list.forEach((tc) => {
    const name = tc.name || 'tool';
    const ok = tc.ok !== false;
    const ms = fmtMs(tc.ms);
    const args = fmtArgs(tc.arguments);
    const summary = tc.summary || '';
    const row = buildToolRow(name);
    row.classList.toggle('tool-failed', !ok);
    const status = row.querySelector('.tool-status');
    if (status) status.textContent = (ok ? '' : 'failed · ') + ms;
    const argBox = row.querySelector('.tool-args');
    if (argBox && args) argBox.textContent = args;
    const sumEl = row.querySelector('.tool-summary');
    if (sumEl && summary) sumEl.textContent = summary;
    container.appendChild(row);
  });
}
