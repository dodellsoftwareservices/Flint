/* ============================================================
   Flint Chat — Usage dashboard (E2).

   One scrolling page opened from the sidebar nav row "Usage".
   Data comes only from the E1 endpoints; when the backend has not
   shipped yet (404) every card falls back to a calm
   "Not available yet" empty state — never a broken page.
   ============================================================ */
import { api } from './api.js';
import { state } from './state.js';
import { $, el, toast, esc, pageHeader, fullDateTime } from './util.js';
import { barChart, hBarList, meter, sparkline, chartSummary, hideTip } from './charts.js';

/* ---------------- formatters (spec: numbers are tabular) ---------------- */

export function fmtMoney(v) {
  if (v == null || !isFinite(Number(v))) return '—';
  const n = Number(v);
  if (n === 0) return '$0.00';
  const neg = n < 0 ? '-' : '';
  const a = Math.abs(n);
  if (a < 0.01) {
    // up to 4 decimals under one cent
    let s = a.toFixed(4).replace(/0+$/, '');
    if (s === '0.' || s === '0') s = '0.0000';
    s = s.replace(/\.$/, '');
    return neg + '$' + s;
  }
  return neg + '$' + a.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function fmtTokens(v) {
  if (v == null || !isFinite(Number(v))) return '—';
  const n = Number(v);
  if (n < 1000) return String(Math.round(n));
  if (n < 1e6) return trimTok((n / 1e3).toFixed(1)) + 'k';
  if (n < 1e9) return trimTok((n / 1e6).toFixed(1)) + 'M';
  return trimTok((n / 1e9).toFixed(1)) + 'B';
}
function trimTok(s) { return s.replace(/\.0$/, ''); }

function fmtMs(v) {
  if (v == null || !isFinite(Number(v))) return '—';
  const n = Number(v);
  if (n < 1000) return Math.round(n) + ' ms';
  return (n / 1000).toFixed(1) + ' s';
}
function fmtPct(v) {
  if (v == null || !isFinite(Number(v))) return '—';
  return Math.round(v * 100) / 100 + '%';
}
function fmtTime(iso) {
  if (!iso) return '—';
  return fullDateTime(iso) || '—';
}

/* ---------------- page state ---------------- */

let summaryData = null;        // last /api/usage/summary payload
let unavailable = false;       // true when the endpoint 404s (backend not shipped)
let range = '30d';             // '7d' | '30d' | '90d' | 'month' | 'custom'
let customFrom = '';
let customTo = '';
let projectFilter = '';        // '' = all
let modelFilter = '';
let chartMode = 'spend';       // spend | tokens | requests
let sortModel = 'cost';        // active sort for the by-model table
let sortModelDir = 1;
let eventsState = { data: [], nextBefore: null, loading: false };
let projectsCache = [];
let modelsCache = [];
let refreshing = false;

const RANGES = [
  { id: '7d', label: '7d' },
  { id: '30d', label: '30d' },
  { id: '90d', label: '90d' },
  { id: 'month', label: 'This month' },
  { id: 'custom', label: 'Custom…' }
];

/* ---------------- helpers ---------------- */

function dateStr(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return y + '-' + m + '-' + day;
}
function rangeParam() {
  const to = new Date();
  const from = new Date();
  if (range === '7d') from.setDate(to.getDate() - 6);
  else if (range === '90d') from.setDate(to.getDate() - 89);
  else if (range === 'month') from = new Date(to.getFullYear(), to.getMonth(), 1);
  else if (range === 'custom') return (customFrom || dateStr(from)) + '..' + (customTo || dateStr(to));
  else from.setDate(to.getDate() - 29); // 30d default
  return dateStr(from) + '..' + dateStr(to);
}
function summaryQuery() {
  const q = ['from=' + rangeParam().split('..')[0], 'to=' + rangeParam().split('..')[1]];
  if (projectFilter) q.push('projectId=' + encodeURIComponent(projectFilter));
  if (modelFilter) q.push('model=' + encodeURIComponent(modelFilter));
  return '/api/usage/summary?' + q.join('&');
}

/* ---------------- exported API (used by main.js / FlintsTest) ---------------- */

export function openUsagePage() {
  document.dispatchEvent(new Event('flint:close-popovers'));
  hideOtherPanes();
  $('pane-usage').classList.remove('hidden');
  import('./sidebar.js').then((m) => m.setPageView('usage', 'Usage'));
  $('btn-back').classList.remove('hidden');
  populateFiltersCached();
  renderPage();
  void loadSummary();
}

function hideOtherPanes() {
  ['pane-chat', 'pane-project', 'pane-skills', 'pane-connectors', 'pane-compare', 'pane-swarm'].forEach((id) => {
    const p = $(id);
    if (p) p.classList.add('hidden');
  });
  $('btn-back').classList.remove('hidden');
}

export function closeUsagePage() {
  hideTip();
  if ($('pane-usage').classList.contains('hidden')) return;
  $('pane-usage').classList.add('hidden');
  $('btn-back').classList.add('hidden');
  import('./sidebar.js').then((m) => m.clearPageView('usage'));
  if (!$('pane-project').classList.contains('hidden')) return;
  $('pane-chat').classList.remove('hidden');
}

async function loadSummary() {
  if (refreshing) return;
  refreshing = true;
  setLoading(true);
  try {
    const data = await api(summaryQuery());
    summaryData = data || {};
    unavailable = false;
    renderPage();
    if (eventsState.data.length === 0) loadEvents(true);
    if (!projectsCache.length || !modelsCache.length) loadFiltersAsync();
  } catch (e) {
    if (e.status === 404) {
      unavailable = true;
      summaryData = null;
      renderPage();
      renderEventsUnavailable();
      $('usage-filter-bar').classList.add('hidden');
    } else {
      toast('Could not load usage: ' + e.message, true);
      setLoading(false);
    }
  }
  refreshing = false;
}

function setLoading(on) {
  const tiles = $('kpi-tiles');
  if (tiles) tiles.classList.toggle('is-loading', on);
  const over = $('usage-overview-row');
  if (over) over.classList.toggle('is-loading', on);
  const tables = $('usage-tables-row');
  if (tables) tables.classList.toggle('is-loading', on);
}

function skeleton() {
  const s = document.createElement('div');
  s.className = 'skel';
  s.setAttribute('aria-hidden', 'true');
  return s;
}
function skeletonCard(width) {
  return el('div', { class: 'card skel-card', style: width ? { width } : null }, [
    skeleton(), skeleton(), skeleton(), skeleton()
  ]);
}

/* ---------------- render: header + filters ---------------- */

function renderPage() {
  renderRangeControl();
  const hostBody = $('usage-page-body');
  hostBody.textContent = '';
  // shared page header (title + one-line description); the date-range and
  // filters above stay as the action row.
  // The toolbar above already carries the page title and description.
  if (unavailable || !summaryData) {
    $('usage-toolbar') && $('usage-toolbar').classList.add('usage-hidden');
    const uv = document.querySelector('#pane-usage .usage-view');
    if (uv) uv.classList.add('usage-unavailable');
    hostBody.appendChild(emptyStateEl({
      icon: 'chart',
      text: 'Usage data isn\'t available right now — the metering service may be starting up.',
      onRetry: () => { unavailable = false; loadSummary(); }
    }));
    $('usage-filter-bar').classList.add('hidden');
    return;
  }
  const tb = $('usage-toolbar');
  if (tb) tb.classList.remove('usage-hidden');
  const uv = document.querySelector('#pane-usage .usage-view');
  if (uv) uv.classList.remove('usage-unavailable');
  const wrap = el('div', { class: 'usage-anchor', id: 'usage-sections' });
  // Some sections build and return an element; the account and events cards
  // instead fill a host element on their own (they load data asynchronously).
  const add = (node) => { if (node instanceof Node) wrap.appendChild(node); };
  add(renderKpiRow());
  add(renderBudgetSection());
  if (!$('usage-account')) wrap.appendChild(el('div', { id: 'usage-account', class: 'usage-anchor' }));
  add(renderOverviewRow());
  add(renderTablesRow());
  add(renderTopChatsCard());
  hostBody.appendChild(wrap);
  if (!$('usage-events')) hostBody.appendChild(el('div', { id: 'usage-events', class: 'usage-anchor' }));
  void renderAccountCard();
  renderEventsCard();
  $('usage-filter-bar').classList.remove('hidden');
  renderFiltersChanged();
}

/* single centred empty state shared by the main pages */
export function emptyStateEl({ icon, text, onRetry, actionLabel }) {
  const box = el('div', { class: 'page-empty' });
  if (icon) box.appendChild(el('div', { class: 'page-empty-icon' }, EMPTY_ICONS[icon] || EMPTY_ICONS.default));
  box.appendChild(el('p', { class: 'page-empty-text', text }));
  box.appendChild(el('button', { type: 'button', class: 'primary-btn', text: onRetry ? 'Retry' : (actionLabel || 'Retry'), onclick: onRetry }));
  return box;
}

const EMPTY_ICONS = {
  chart: '<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h16"/><rect x="6" y="11" width="3" height="6" rx="0.6"/><rect x="11" y="7" width="3" height="10" rx="0.6"/><rect x="16" y="4" width="3" height="13" rx="0.6"/></svg>',
  plug: '<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 7V3M15 7V3M7 7h10v4a5 5 0 0 1-10 0z"/><path d="M12 16v5"/></svg>',
  skills: '<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6z"/><path d="M18 10v8a2 2 0 0 1-2 0"/></svg>',
  compare: '<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="6" height="16" rx="1"/><rect x="14" y="4" width="6" height="16" rx="1"/><path d="M10 4v16M14 4v16"/></svg>',
  default: '<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v4M12 16h.01"/></svg>'
};

/* ---------------- range + filters ---------------- */

function renderRangeControl() {
  const box = $('usage-range');
  if (!box) return;
  box.textContent = '';
  RANGES.forEach((r) => {
    box.appendChild(el('button', {
      type: 'button', class: 'seg-btn' + (range === r.id ? ' active' : ''),
      text: r.label,
      onclick: () => { range = r.id; if (r.id !== 'custom') renderPage(); loadSummary(); }
    }));
  });
  if (range === 'custom') {
    box.appendChild(el('input', { type: 'date', class: 'range-date', 'aria-label': 'From', value: customFrom || '', onchange: (e) => { customFrom = e.target.value; loadSummary(); } }));
    box.appendChild(el('span', { class: 'dim', text: '→' }));
    box.appendChild(el('input', { type: 'date', class: 'range-date', 'aria-label': 'To', value: customTo || '', onchange: (e) => { customTo = e.target.value; loadSummary(); } }));
  }
}

async function loadFiltersAsync() {
  try {
    const p = await api('/api/projects');
    projectsCache = Array.isArray(p.projects) ? p.projects : [];
  } catch (e) { projectsCache = []; }
  try {
    const m = await api('/api/models');
    modelsCache = Array.isArray(m.models) ? m.models : [];
  } catch (e) { modelsCache = []; }
  populateFiltersCached();
  renderFiltersChanged();
}

function populateFiltersCached() {
  const ps = $('usage-project');
  if (ps) {
    const cur = ps.value;
    ps.textContent = '';
    ps.appendChild(el('option', { value: '', text: 'All projects' }));
    (state.projects.length ? state.projects : projectsCache).forEach((p) => {
      ps.appendChild(el('option', { value: p.id, text: p.name || p.id }));
    });
    if (cur) ps.value = cur;
  }
  const ms = $('usage-model');
  if (ms) {
    const cur = ms.value;
    ms.textContent = '';
    ms.appendChild(el('option', { value: '', text: 'All models' }));
    (state.models.length ? state.models : modelsCache).slice(0, 60).forEach((m) => {
      ms.appendChild(el('option', { value: m.id, text: m.name || m.id }));
    });
    if (cur) ms.value = cur;
  }
}

function renderFiltersChanged() {
  const ps = $('usage-project');
  if (ps && ps.value !== projectFilter) projectFilter = ps.value || '';
  const ms = $('usage-model');
  if (ms && ms.value !== modelFilter) modelFilter = ms.value || '';
}

function bindFilterControls() {
  const ps = $('usage-project');
  if (ps) ps.addEventListener('change', () => { projectFilter = ps.value || ''; loadSummary(); });
  const ms = $('usage-model');
  if (ms) ms.addEventListener('change', () => { modelFilter = ms.value || ''; loadSummary(); });
  const exp = $('usage-export');
  if (exp) exp.addEventListener('click', () => doExport());
  const ref = $('usage-refresh');
  if (ref) ref.addEventListener('click', () => { if (!refreshing) { renderPage(); loadSummary(); loadEvents(true); } });
  ['usage-chart-spend', 'usage-chart-tokens', 'usage-chart-requests'].forEach((id) => {
    const b = $(id);
    if (b) b.addEventListener('click', () => { chartMode = id.split('-')[2]; renderPage(); });
  });
}

function doExport() {
  import('./dialog.js').then((m) =>
    m.promptDialog('Export as CSV or JSON?', { value: 'csv', placeholder: 'csv or json' })
  ).then((fmt) => {
    if (!fmt || !/^(csv|json)$/i.test(fmt)) return;
    const q = summaryQuery().replace('/api/usage/summary', '/api/usage/export&format=' + fmt.toLowerCase());
    const link = document.createElement('a');
    link.href = q;
    link.download = 'usage-export.' + fmt.toLowerCase();
    document.body.appendChild(link);
    link.click();
    link.remove();
    toast('Export started (' + fmt.toUpperCase() + ')');
  });
}

/* ---------------- KPI tiles ---------------- */

function num(numOrUndef) { return numOrUndef == null ? null : Number(numOrUndef); }

function deltaHtml(cur, prev, opts = {}) {
  const c = num(cur);
  const p = num(prev);
  const span = document.createElement('span');
  span.className = 'delta';
  if (c == null || p == null || p === 0) {
    span.textContent = '—';
    span.setAttribute('aria-label', 'no comparison available');
    return span;
  }
  const goodDown = !!opts.goodDown;
  const diff = c - p;
  const pct = Math.abs((diff / p) * 100);
  const up = diff > 0;
  const arrow = up ? '▲' : '▼';
  const text = arrow + ' ' + (pct >= 100 ? Math.round(pct) : pct < 10 ? pct.toFixed(1) : Math.round(pct)) + '%';
  span.textContent = text;
  span.classList.add('up', 'down'); // never colour alone: arrow + % text
  if (goodDown) {
    span.classList.add(up ? 'bad' : 'good');
  } else {
    span.classList.add(up ? 'good' : 'bad');
  }
  span.title = (up ? 'up' : 'down') + ' vs previous period';
  return span;
}

function kpiTile(title, valueEl, sub, delta, opts = {}) {
  const tile = el('div', { class: 'card kpi-tile' });
  tile.appendChild(el('div', { class: 'kpi-title', text: title }));
  const row = el('div', { class: 'kpi-value-row' });
  row.appendChild(valueEl);
  if (delta) row.appendChild(delta);
  tile.appendChild(row);
  if (sub) tile.appendChild(el('div', { class: 'kpi-sub', text: sub }));
  void opts;
  return tile;
}

function renderKpiRow() {
  const t = (summaryData && summaryData.totals) || {};
  const p = (summaryData && summaryData.previous) || {};
  const row = el('div', { class: 'kpi-grid', id: 'kpi-tiles' });
  const goodDown = true;

  const spendVal = el('span', { class: 'kpi-value num', text: fmtMoney(t.cost) });
  row.appendChild(kpiTile('Spend', spendVal, budgetBlurb(), deltaHtml(t.cost, p.cost, { goodDown }), { goodDown }));

  const reqVal = el('span', { class: 'kpi-value num', text: fmtTokens(t.requests) });
  row.appendChild(kpiTile('Requests', reqVal, t.errors ? (t.errors + ' errors') : 'all successful', deltaHtml(t.requests, p.requests)));

  const tokVal = el('span', { class: 'kpi-value num', text: fmtTokens(t.totalTokens) });
  row.appendChild(kpiTile('Tokens', tokVal,
    (fmtTokens(t.promptTokens) || '—') + ' in · ' + (fmtTokens(t.completionTokens) || '—') + ' out',
    deltaHtml(t.totalTokens, p.totalTokens)));

  const avgVal = el('span', { class: 'kpi-value num', text: fmtMs(t.avgMs) });
  const sub = 'time to first token ' + fmtMs(t.avgTtftMs);
  row.appendChild(kpiTile('Avg response time', avgVal, sub, deltaHtml(t.avgMs, p.avgMs, { goodDown }), { goodDown }));
  return row;
}

function budgetBlurb() {
  const b = (summaryData && summaryData.budget) || {};
  if (b.monthlyUsd == null) return 'No monthly budget set';
  return fmtMoney(b.spentThisMonth) + ' of ' + fmtMoney(b.monthlyUsd) + ' this month';
}

/* ---------------- budget card ---------------- */

function renderBudgetSection() {
  const b = (summaryData && summaryData.budget) || {};
  const card = el('div', { class: 'card' });
  const head = el('div', { class: 'card-head' });
  head.appendChild(el('h3', { text: 'Monthly budget' }));
  const chip = el('span', { class: 'budget-state ' + (b.state || 'ok') });
  chip.textContent = b.state === 'warn' ? 'approaching limit' : b.state === 'over' ? 'over budget' : 'on track';
  if (b.monthlyUsd != null) head.appendChild(chip); // no state to report without a budget
  card.appendChild(head);
  if (b.monthlyUsd == null) {
    card.appendChild(el('p', { class: 'usage-empty', text: 'No monthly budget set yet — set one in Settings → Usage & budget.' }));
    card.appendChild(el('button', { type: 'button', class: 'small-btn', text: 'Go to Settings → Usage & budget', onclick: () => import('./settingsPage.js').then((m) => m.openSettingsPage('usage')) }));
    return card;
  }
  const frac = Math.max(0, Math.min(1, Number(b.fraction) || 0));
  const m = meter({ fraction: frac, label: fmtMoney(b.spentThisMonth) + ' of ' + fmtMoney(b.monthlyUsd), stateName: b.state });
  card.appendChild(m.root);
  const note = el('p', { class: 'budget-note' });
  note.textContent = b.state === 'warn'
    ? 'Over ' + Math.round((b.warnAt || 0.8) * 100) + '% of the monthly budget — the meter turns cyan.'
    : b.state === 'over'
      ? 'The monthly budget is reached. Hard-stop (if enabled) blocks paid models until next month.'
      : (Math.round(frac * 100) + '% of the monthly budget used this month.');
  card.appendChild(note);
  if (b.state === 'warn') card.classList.add('budget-warn');
  else if (b.state === 'over') card.classList.add('budget-over');
  card.appendChild(el('button', { type: 'button', class: 'small-btn', text: 'Adjust in Settings', onclick: () => import('./settingsPage.js').then((m) => m.openSettingsPage('usage')) }));
  return card;
}

/* ---------------- account card (OpenRouter) ---------------- */

async function fetchAccount() {
  try {
    return await api('/api/account');
  } catch (e) {
    if (e.status === 404) return { ok: false, error: 'Account endpoint not available yet.' };
    return { ok: false, error: e.message };
  }
}

async function renderAccountCard() {
  const host = $('usage-account');
  if (!host) return;
  host.textContent = '';
  const card = el('div', { class: 'card', id: 'usage-account-card' });
  card.appendChild(el('h3', { text: 'OpenRouter account' }));
  const body = el('div', { class: 'account-body' });
  body.appendChild(el('div', { class: 'skel' }));
  body.appendChild(el('div', { class: 'skel' }));
  body.appendChild(el('div', { class: 'skel' }));
  card.appendChild(body);
  host.appendChild(card);
  const acc = await fetchAccount();
  body.textContent = '';
  if (acc && acc.ok !== false && (acc.label != null || acc.credits != null)) {
    const line1 = el('div', { class: 'account-line' });
    line1.appendChild(el('span', { class: 'account-label', text: 'Account' }));
    line1.appendChild(el('span', { class: 'account-value', text: acc.label || '—' }));
    body.appendChild(line1);
    if (acc.credits) {
      const cred = el('div', { class: 'account-line' });
      cred.appendChild(el('span', { class: 'account-label', text: 'Credits' }));
      cred.appendChild(el('span', { class: 'account-value num', text: fmtMoney(acc.credits.remaining) + ' of ' + fmtMoney(acc.credits.total) + ' left' }));
      body.appendChild(cred);
      const cm = meter({ fraction: acc.credits.total ? acc.credits.remaining / acc.credits.total : 0, label: 'credits remaining' });
      body.appendChild(cm.root);
    }
    const usageLine = el('div', { class: 'account-line' });
    usageLine.appendChild(el('span', { class: 'account-label', text: 'Usage this month' }));
    usageLine.appendChild(el('span', { class: 'account-value num', text: fmtMoney(acc.usageMonthly != null ? acc.usageMonthly : acc.usage) }));
    body.appendChild(usageLine);
    if (acc.rateLimit) {
      const rl = el('div', { class: 'account-line' });
      rl.appendChild(el('span', { class: 'account-label', text: 'Rate limit' }));
      rl.appendChild(el('span', { class: 'account-value num', text: String(acc.rateLimit.requests || '—') + ' req / ' + (acc.rateLimit.interval || '—') }));
      body.appendChild(rl);
    }
    if (acc.isFreeTier != null) {
      body.appendChild(el('div', { class: 'account-line' }, [el('span', { class: 'account-label', text: 'Tier' }), el('span', { class: 'account-value', text: acc.isFreeTier ? 'Free tier' : 'Paid' })]));
    }
    body.appendChild(el('div', { class: 'account-foot dim', text: 'Fetched live from OpenRouter' + (acc.fetchedAt ? ' at ' + fmtTime(acc.fetchedAt) : '') }));
  } else {
    const msg = (acc && acc.error) || 'Account details are not available right now.';
    body.appendChild(el('p', { class: 'usage-empty', text: msg }));
    body.appendChild(el('button', { type: 'button', class: 'small-btn', text: 'Get a key', onclick: () => openKeyLink() }));
  }
}

function openKeyLink() {
  const n = window.flintNative;
  if (n && typeof n.openExternal === 'function') {
    try { n.openExternal('https://openrouter.ai/keys'); return; } catch (e) { /* fall through */ }
  }
  window.open('https://openrouter.ai/keys', '_blank', 'noopener');
}

/* ---------------- spend over time + toggle ---------------- */

function renderOverviewRow() {
  const wrap = el('div', { class: 'overview-row', id: 'usage-overview-row' });
  wrap.appendChild(renderSpendCard());
  wrap.appendChild(renderTopModelsCard());
  return wrap;
}

function daySeries() {
  const byDay = (summaryData && summaryData.byDay) || [];
  return byDay.map((d) => ({
    label: shortDate(d.date),
    value: chartMode === 'tokens' ? (d.totalTokens || 0) : chartMode === 'requests' ? (d.requests || 0) : (d.cost || 0)
  }));
}
function shortDate(dateStr2) {
  if (!dateStr2) return '';
  const parts = String(dateStr2).split('-');
  if (parts.length !== 3) return dateStr2;
  return parts[1] + '/' + parts[2];
}

function seriesFormat() {
  if (chartMode === 'tokens') return fmtTokens;
  if (chartMode === 'requests') return fmtTokens;
  return fmtMoney;
}

function renderSpendCard() {
  const card = el('div', { class: 'card spend-card' });
  const head = el('div', { class: 'card-head' });
  head.appendChild(el('h3', { text: 'Spend over time' }));
  const seg = el('div', { class: 'seg', role: 'tablist', 'aria-label': 'Chart value' });
  [['spend', 'Spend'], ['tokens', 'Tokens'], ['requests', 'Requests']].forEach(([id, label]) => {
    seg.appendChild(el('button', {
      type: 'button', role: 'tab', class: 'seg-btn' + (chartMode === id ? ' active' : ''),
      'aria-selected': String(chartMode === id),
      id: 'usage-chart-' + id, text: label
    }));
  });
  head.appendChild(seg);
  card.appendChild(head);
  const days = daySeries();
  if (!days.length) {
    card.appendChild(el('p', { class: 'usage-empty', text: 'No usage in this period yet.' }));
    return card;
  }
  const fmt = seriesFormat();
  const aLabel = (chartMode === 'tokens' ? 'Tokens' : chartMode === 'requests' ? 'Requests' : 'Spend') + ' per day over this period';
  card.appendChild(barChart({ data: days, format: fmt, height: 200, summary: aLabel }));
  card.appendChild(chartSummary(chartMode === 'tokens' ? 'Tokens' : chartMode === 'requests' ? 'Requests' : 'Spend', days, fmt));
  return card;
}

function renderTopModelsCard() {
  const card = el('div', { class: 'card' });
  card.appendChild(el('h3', { text: 'Top models this period' }));
  const byModel = (summaryData && summaryData.byModel) || [];
  if (!byModel.length) {
    card.appendChild(el('p', { class: 'usage-empty', text: 'No usage in this period yet.' }));
    return card;
  }
  const top = byModel.slice(0, 5);
  const data = top.map((m) => ({ label: m.model || m.name || m.id, value: m.cost || 0 }));
  card.appendChild(hBarList({ data, format: fmtMoney, labelClass: 'hbar-label' }));
  card.appendChild(el('button', { type: 'button', class: 'small-btn', text: 'See full table below', onclick: () => {
    const t = $('by-model-table');
    if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } }));
  return card;
}

/* ---------------- tables row: by model (sorted), by project, by kind ---------------- */

function renderTablesRow() {
  const wrap = el('div', { class: 'tables-row', id: 'usage-tables-row' });
  const modelCard = el('div', { class: 'card table-card', id: 'by-model-table' });
  modelCard.appendChild(el('h3', { text: 'By model' }));
  const byModel = [...((summaryData && summaryData.byModel) || [])];
  if (!byModel.length) {
    modelCard.appendChild(el('p', { class: 'usage-empty', text: 'No usage in this period yet.' }));
  } else {
    byModel.sort((a, b) => {
      const av = a[sortModel], bv = b[sortModel];
      let cmp;
      if (typeof av === 'string') cmp = String(av).localeCompare(String(bv));
      else cmp = (Number(av) || 0) - (Number(bv) || 0);
      return cmp * sortModelDir;
    });
    modelCard.appendChild(buildModelTable(byModel));
    if (byModel.length > 8) {
      let expanded = false;
      const btn = el('button', { type: 'button', class: 'small-btn show-all-btn', text: 'Show all (' + byModel.length + ')' });
      btn.addEventListener('click', () => {
        expanded = !expanded;
        btn.textContent = expanded ? 'Show top 8' : 'Show all (' + byModel.length + ')';
        const rows = modelCard.querySelectorAll('tbody tr.row-rest');
        rows.forEach((r) => r.classList.toggle('hidden', !expanded));
      });
      modelCard.appendChild(btn);
    }
  }
  wrap.appendChild(modelCard);

  const side = el('div', { class: 'side-lists' });
  side.appendChild(renderByProjectCard());
  side.appendChild(renderByKindCard());
  wrap.appendChild(side);
  return wrap;
}

const MODEL_COLS = [
  { key: 'model', label: 'Model', sortable: true, text: true },
  { key: 'provider', label: 'Provider', sortable: true, text: true },
  { key: 'requests', label: 'Requests', sortable: true, num: true, fmt: fmtTokens },
  { key: 'totalTokens', label: 'Tokens', sortable: true, num: true, fmt: fmtTokens },
  { key: 'cost', label: 'Spend', sortable: true, num: true, fmt: fmtMoney, def: true },
  { key: 'share', label: 'Share', sortable: false, share: true },
  { key: 'avgMs', label: 'Avg time', sortable: true, num: true, fmt: fmtMs },
  { key: 'errorRate', label: 'Error rate', sortable: true, num: true, fmt: fmtPct }
];

function buildModelTable(rows) {
  const table = el('table', { class: 'data-table' });
  const thead = el('thead');
  const tr = el('tr');
  MODEL_COLS.forEach((c) => {
    const th = el('th', { class: c.num ? 'num' : '', text: c.label });
    if (c.sortable) {
      th.classList.add('sortable');
      th.setAttribute('aria-sort', sortModel === c.key ? (sortModelDir === 1 ? 'ascending' : 'descending') : 'none');
      th.addEventListener('click', () => {
        if (sortModel === c.key) sortModelDir = -sortModelDir;
        else { sortModel = c.key; sortModelDir = c.def ? -1 : 1; }
        renderPage();
      });
    }
    tr.appendChild(th);
  });
  thead.appendChild(tr);
  table.appendChild(thead);
  const tbody = el('tbody');
  rows.forEach((m, idx) => {
    const r = el('tr', { class: idx >= 8 ? 'row-rest hidden' : '' });
    MODEL_COLS.forEach((c) => {
      const td = el('td', { class: c.num ? 'num' : '' });
      if (c.fmt) td.textContent = c.fmt(m[c.key]);
      else if (c.key === 'share') {
        const share = el('div', { class: 'share-cell' });
        const track = el('div', { class: 'share-track' });
        const fill = el('div', { class: 'share-fill' });
        fill.style.width = Math.max(0, Math.min(100, Number(m.share) || 0)) + '%';
        track.appendChild(fill);
        share.appendChild(track);
        share.appendChild(el('span', { class: 'share-pct num', text: fmtPct(m.share) }));
        td.appendChild(share);
      } else {
        td.textContent = m[c.key] != null ? String(m[c.key]) : '—';
      }
      r.appendChild(td);
    });
    tbody.appendChild(r);
  });
  table.appendChild(tbody);
  return table;
}

function renderByProjectCard() {
  const card = el('div', { class: 'card' });
  card.appendChild(el('h3', { text: 'By project' }));
  const list = (summaryData && summaryData.byProject) || [];
  if (!list.length) {
    card.appendChild(el('p', { class: 'usage-empty', text: 'No usage in this period yet.' }));
    return card;
  }
  const data = list.map((p) => ({ label: p.name || p.projectId, value: p.cost || 0 }));
  card.appendChild(hBarList({ data, format: fmtMoney }));
  return card;
}

function renderByKindCard() {
  const card = el('div', { class: 'card' });
  card.appendChild(el('h3', { text: 'By kind' }));
  const list = (summaryData && summaryData.byKind) || [];
  if (!list.length) {
    card.appendChild(el('p', { class: 'usage-empty', text: 'No usage in this period yet.' }));
    return card;
  }
  card.appendChild(hBarList({ data: list.map((k) => ({ label: kindLabel(k.kind), value: k.cost || 0 })), format: fmtMoney }));
  return card;
}
function kindLabel(k) {
  return { chat: 'Chat', regenerate: 'Regenerate', edit: 'Edit', compare: 'Compare', title: 'Title', transcribe: 'Transcribe' }[k] || k;
}

/* ---------------- top chats ---------------- */

function renderTopChatsCard() {
  const card = el('div', { class: 'card' });
  card.appendChild(el('h3', { text: 'Top chats' }));
  const list = (summaryData && summaryData.topChats) || [];
  if (!list.length) {
    card.appendChild(el('p', { class: 'usage-empty', text: 'No usage in this period yet.' }));
    return card;
  }
  const ul = el('ul', { class: 'top-chats' });
  list.forEach((c) => {
    const li = el('li', { class: 'top-chat' });
    const a = el('button', { type: 'button', class: 'top-chat-title', text: c.title || 'Untitled chat' });
    a.addEventListener('click', () => {
      import('./sidebar.js').then((m) => m.openChat(c.chatId));
    });
    li.appendChild(a);
    li.appendChild(el('span', { class: 'top-chat-meta num', text: fmtTokens(c.totalTokens) + ' tok · ' + fmtMoney(c.cost) + ' · ' + fmtTokens(c.requests) + ' req' }));
    ul.appendChild(li);
  });
  card.appendChild(ul);
  return card;
}

/* ---------------- recent requests (paginated table) ---------------- */

async function loadEvents(reset) {
  if (eventsState.loading) return;
  if (reset) { eventsState.data = []; eventsState.nextBefore = null; }
  eventsState.loading = true;
  const host = $('usage-events');
  if (host) {
    host.textContent = '';
    const body = el('div', { class: 'card' });
    body.appendChild(el('h3', { text: 'Recent requests' }));
    body.appendChild(el('div', { class: 'skel' }));
    body.appendChild(el('div', { class: 'skel' }));
    body.appendChild(el('div', { class: 'skel' }));
    host.appendChild(body);
  }
  try {
    let url = '/api/usage/events?limit=100';
    if (eventsState.nextBefore) url += '&before=' + encodeURIComponent(eventsState.nextBefore);
    const data = await api(url);
    const events = Array.isArray(data.events) ? data.events : [];
    eventsState.data = eventsState.data.concat(events);
    eventsState.nextBefore = data.nextBefore || null;
    renderEventsTable();
  } catch (e) {
    if (e.status === 404) renderEventsUnavailable();
    else { toast('Could not load requests: ' + e.message, true); renderEventsTable(); }
  }
  eventsState.loading = false;
}

function renderEventsUnavailable() {
  const host = $('usage-events');
  if (!host) return;
  host.textContent = '';
  const card = el('div', { class: 'card' });
  card.appendChild(el('p', { class: 'usage-empty', text: 'Request history will appear here once the metering service is set up.' }));
  host.appendChild(card);
}

function renderEventsCard() {
  const host = $('usage-events');
  if (!host) return;
  host.textContent = '';
  const card = el('div', { class: 'card', id: 'usage-events-card' });
  card.appendChild(el('h3', { text: 'Recent requests' }));
  card.appendChild(el('div', { class: 'skel' }));
  card.appendChild(el('div', { class: 'skel' }));
  const p = renderEventsTable({ silent: true });
  host.appendChild(p || card);
}

function renderEventsTable(opts = {}) {
  const host = $('usage-events');
  if (!host) return null;
  const list = eventsState.data;
  if (!list.length) return null;
  const card = el('div', { class: 'card' });
  card.appendChild(el('h3', { text: 'Recent requests' }));
  const table = el('table', { class: 'data-table' });
  const thead = el('thead');
  const tr = el('tr');
  ['When', 'Model', 'Kind', 'Tokens', 'Cost', 'Duration', 'Status'].forEach((h) => {
    tr.appendChild(el('th', { class: h === 'Tokens' || h === 'Cost' ? 'num' : '', text: h }));
  });
  thead.appendChild(tr);
  table.appendChild(thead);
  const tbody = el('tbody');
  list.forEach((ev) => {
    const r = el('tr', { title: ev.error || '' });
    r.appendChild(el('td', { text: fmtTime(ev.at) }));
    r.appendChild(el('td', { class: 'cell-model', text: ev.model || '—' }));
    r.appendChild(el('td', { text: kindLabel(ev.kind) }));
    r.appendChild(el('td', { class: 'num', text: fmtTokens(ev.totalTokens) }));
    r.appendChild(el('td', { class: 'num', text: fmtMoney(ev.cost) }));
    r.appendChild(el('td', { class: 'num', text: fmtMs(ev.ms) }));
    const st = el('td');
    const badge = el('span', { class: 'event-status ' + (ev.ok === false ? 'failed' : 'ok') });
    badge.textContent = ev.ok === false ? 'failed' : 'ok';
    if (ev.ok === false && ev.error) badge.title = ev.error;
    st.appendChild(badge);
    r.appendChild(st);
    tbody.appendChild(r);
  });
  table.appendChild(tbody);
  card.appendChild(table);
  if (eventsState.nextBefore) {
    card.appendChild(el('button', { type: 'button', class: 'small-btn', text: 'Load older', onclick: () => loadEvents(false) }));
  }
  host.textContent = '';
  host.appendChild(card);
  return card;
}

/* ---------------- domcontent init ---------------- */

export function setupUsage() {
  if (!$('pane-usage')) return;
  const rangeBox = $('usage-range');
  if (rangeBox) renderRangeControl();
  bindFilterControls();
  populateFiltersCached();
}

/* keep export used by main.js imports; no-op guard */
export function usageReady() { return true; }