/* ============================================================
   Flint Chat — Swarm Mode (dashboard entry point)
   ============================================================
   The Swarm pane is split into small modules under ./swarm/ so
   each tab stays readable. This file keeps the exports the rest
   of the app imports (mode.js, main.js) and wires the tabs,
   status strip, shift card and interview flow.
   ============================================================ */
import { api, jsonOpts } from '../api.js';
import { state } from '../state.js';
import { $, toast } from '../util.js';
import { confirmDialog } from '../dialog.js';
import { renderStatusStrip, renderOverview, loadShiftCard, rawStatusEl } from './swarm/status.js';
import { renderRepos } from './swarm/repos.js';
import { renderQueueTab, renderLandedTab, renderParkedTab, renderActivityTab, renderReportTab, renderReceiptsTab, setupEvidencePanel } from './swarm/tabs.js';
import { renderInterview, runInterview } from './swarm/interview.js';

/* ------------------------------------------------------------------ */
/* repo selection                                                      */
/* ------------------------------------------------------------------ */

export async function loadSwarmRepos() {
  try {
    const data = await api('/api/swarm/repos');
    state.swarmRepos = Array.isArray(data.repos) ? data.repos : [];
  } catch (e) {
    state.swarmRepos = [];
    toast('Could not load swarm repos: ' + e.message, true);
  }
  let saved = null;
  try { saved = localStorage.getItem('flint.swarmRepo'); } catch (e) { /* ignore */ }
  if (saved && state.swarmRepos.some((r) => r.slug === saved)) {
    state.swarmRepo = saved;
  } else if (!state.swarmRepo && state.swarmRepos.length) {
    state.swarmRepo = state.swarmRepos[0].slug;
  } else if (!state.swarmRepos.some((r) => r.slug === state.swarmRepo)) {
    state.swarmRepo = state.swarmRepos.length ? state.swarmRepos[0].slug : null;
  }
  renderRepos();
  updateSwarmHeader();
  renderSwarmPane();
}

export function currentRepo() {
  return state.swarmRepos.find((r) => r.slug === state.swarmRepo) || null;
}

function updateSwarmHeader() {
  const swarmEl = $('swarm-title');
  if (swarmEl.classList.contains('hidden')) return;
  const repo = currentRepo();
  swarmEl.textContent = repo ? repo.slug : '';
}

/* ------------------------------------------------------------------ */
/* status refresh + auto-refresh                                       */
/* ------------------------------------------------------------------ */

export async function refreshSwarmStatus() {
  if (!state.swarmRepo) return;
  const repo = currentRepo();
  if (!repo) return;
  try {
    const data = await api('/api/swarm/status?repo=' + encodeURIComponent(repo.repo));
    state.swarmStatus = data;
    renderStatusStrip();
    renderOverview();
    if (rawStatusEl()) rawStatusEl().textContent = JSON.stringify(data, null, 2);
  } catch (e) {
    state.swarmStatus = null;
    // don't spam toasts on auto-refresh
  }
}

export function startSwarmAutoRefresh() {
  stopSwarmAutoRefresh();
  const tick = () => {
    const pane = $('pane-swarm');
    if (!pane || pane.classList.contains('hidden')) return;   // only while visible
    if (document.hidden) return;                              // and window focused
    refreshSwarmStatus();
  };
  state.swarmInterval = setInterval(tick, 15000);
}

export function stopSwarmAutoRefresh() {
  if (state.swarmInterval) { clearInterval(state.swarmInterval); state.swarmInterval = null; }
}

/* ------------------------------------------------------------------ */
/* tab switching                                                       */
/* ------------------------------------------------------------------ */

export function activeTab() {
  const el = $('swarm-tabs').querySelector('.swarm-tab.active');
  return el ? el.dataset.tab : 'queue';
}

function renderSwarmTab(tab) {
  const box = $('swarm-tab-content');
  box.textContent = '';
  if (tab === 'queue') renderQueueTab(box, state.swarmStatus || {});
  else if (tab === 'activity') renderActivityTab(box);
  else if (tab === 'landed') renderLandedTab(box);
  else if (tab === 'parked') renderParkedTab(box);
  else if (tab === 'report') renderReportTab(box);
  else if (tab === 'receipts') renderReceiptsTab(box);
}

function loadSwarmTab(tab) {
  renderSwarmTab(tab);
}

/* ------------------------------------------------------------------ */
/* main pane render                                                    */
/* ------------------------------------------------------------------ */

export function renderSwarmPane() {
  const repo = currentRepo();
  if (!state.swarmRepos.length) {
    $('swarm-norepos').classList.remove('hidden');
    $('swarm-main').classList.add('hidden');
    return;
  }
  $('swarm-norepos').classList.add('hidden');
  $('swarm-main').classList.remove('hidden');
  if (!state.swarmStatus) {
    $('sw-daemon').textContent = '—';
    $('sw-queue').textContent = '—';
    $('sw-requests').textContent = '—';
    $('sw-spend').textContent = '—';
    $('sw-landed').textContent = '—';
    $('sw-parked').textContent = '—';
    $('sw-pacing').textContent = '—';
  }
  refreshSwarmStatus();
  loadShiftCard();
  renderSwarmTab(activeTab());
}

/* ------------------------------------------------------------------ */
/* interview flow                                                      */
/* ------------------------------------------------------------------ */

async function submitInterview() {
  const repo = currentRepo();
  if (!repo) { toast('No repo selected', true); return; }
  const wish = $('sw-wish').value.trim();
  if (!wish) { toast('Describe the change first', true); return; }
  $('sw-interview-error').classList.add('hidden');
  $('sw-interview-error').textContent = '';
  const btn = $('btn-interview');
  btn.disabled = true;
  btn.textContent = 'Drafting…';
  try {
    const data = await runInterview(repo.repo, wish);
    renderInterview(data, repo.repo);
  } catch (e) {
    showInterviewError(e);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Draft work order';
  }
}

function showInterviewError(e) {
  const errEl = $('sw-interview-error');
  errEl.classList.remove('hidden');
  const msg = e && e.message ? e.message : String(e);
  errEl.textContent = 'Draft failed: ' + msg;
  if (e && (e.stdout || e.stderr)) {
    const details = document.createElement('details');
    const sum = document.createElement('summary');
    sum.textContent = 'Bridge output';
    details.appendChild(sum);
    const pre = document.createElement('pre');
    pre.textContent = 'stdout:\n' + (e.stdout || '') + '\nstderr:\n' + (e.stderr || '');
    details.appendChild(pre);
    errEl.appendChild(details);
  }
}

/* ------------------------------------------------------------------ */
/* manual new-task form (advanced)                                     */
/* ------------------------------------------------------------------ */

async function submitSwarmTask(preview) {
  const repo = currentRepo();
  if (!repo) { toast('No repo selected', true); return; }
  const title = $('nt-title').value.trim();
  if (!title) { toast('Title is required', true); return; }
  const body = {
    repo: repo.repo,
    title,
    detail: $('nt-detail').value.trim() || undefined,
    kind: $('nt-kind').value || 'feature',
    priority: parseInt($('nt-priority').value || '1', 10) || 1
  };
  const acceptance = window.__swarmAcceptance && window.__swarmAcceptance();
  if (acceptance && acceptance.length) body.acceptance = acceptance;
  if (preview) body.preview = true;
  try {
    const data = await api('/api/swarm/task', jsonOpts('POST', body));
    const pre = $('nt-result');
    pre.classList.remove('hidden');
    pre.textContent = JSON.stringify(data, null, 2);
    if (!preview) {
      $('nt-title').value = '';
      $('nt-detail').value = '';
      if (window.__swarmAcceptance) window.__swarmAcceptance(true);
      toast('Task queued');
      await refreshSwarmStatus();
      renderSwarmTab('queue');
    }
  } catch (e) {
    const pre = $('nt-result');
    pre.classList.remove('hidden');
    pre.textContent = 'Error: ' + e.message + (e.stdout ? '\nstdout:\n' + e.stdout : '') + (e.stderr ? '\nstderr:\n' + e.stderr : '');
  }
}

/* ------------------------------------------------------------------ */
/* setup                                                               */
/* ------------------------------------------------------------------ */

export function setupSwarmUI() {
  $('btn-swarm-refresh').addEventListener('click', () => {
    refreshSwarmStatus();
    loadShiftCard();
    renderSwarmTab(activeTab());
  });
  const noReposRefresh = $('btn-swarm-refresh-norepos');
  if (noReposRefresh) noReposRefresh.addEventListener('click', () => loadSwarmRepos());

  $('swarm-tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.swarm-tab');
    if (!btn) return;
    $('swarm-tabs').querySelectorAll('.swarm-tab').forEach((b) => {
      b.classList.toggle('active', b === btn);
      b.setAttribute('aria-selected', String(b === btn));
    });
    const tab = btn.dataset.tab;
    if (tab === 'queue') renderSwarmTab('queue');
    else loadSwarmTab(tab);
  });

  // shift card copy buttons
  $('btn-copy-grind').addEventListener('click', () => copyCmd('sw-grind-cmd', 'Copied start command'));
  $('btn-copy-stop').addEventListener('click', () => copyCmd('sw-stop-cmd', 'Copied stop command'));

  // interview
  $('btn-interview').addEventListener('click', submitInterview);

  // manual task form
  $('nt-preview').addEventListener('click', () => submitSwarmTask(true));
  $('nt-queue').addEventListener('click', () => submitSwarmTask(false));
  setupAcceptanceRows();

  setupEvidencePanel();

  // resume activity polling when the pane becomes visible again
  document.addEventListener('flint:close-popovers', () => {
    const pane = $('pane-swarm');
    if (pane && !pane.classList.contains('hidden')) {
      const box = $('swarm-tab-content');
      if (box && activeTab() === 'activity') renderActivityTab(box);
    }
  });
}

function copyCmd(id, label) {
  const el = $(id);
  if (!el || !el.textContent) { toast('Nothing to copy yet', true); return; }
  const text = el.textContent;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(() => toast(label)).catch(() => fallbackCopy(text, label));
  } else {
    fallbackCopy(text, label);
  }
}

function fallbackCopy(text, label) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand('copy'); toast(label); } catch (e) { toast('Copy failed', true); }
  ta.remove();
}

// 1–5 acceptance criteria rows in the Advanced form (bridge task supports
// --acceptance; check help in the backend, flag exists).
function setupAcceptanceRows() {
  const host = $('nt-acceptance');
  if (!host) return;
  const label = document.createElement('label');
  label.textContent = 'Acceptance criteria (1–5, observable)';
  host.appendChild(label);
  const rows = [];
  for (let i = 0; i < 5; i++) {
    const input = document.createElement('input');
    input.type = 'text';
    input.placeholder = 'Criterion ' + (i + 1) + ' — e.g. `npm test` passes';
    input.autocomplete = 'off';
    input.dataset.idx = String(i);
    host.appendChild(input);
    rows.push(input);
  }
  window.__swarmAcceptance = (clear) => {
    if (clear) { rows.forEach((r) => { r.value = ''; }); return []; }
    return rows.map((r) => r.value.trim()).filter(Boolean);
  };
}
