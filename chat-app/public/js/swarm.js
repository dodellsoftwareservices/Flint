/* ============================================================
   Flint Chat — Swarm Mode
   ============================================================ */
import { api, jsonOpts } from './api.js';
import { state } from './state.js';
import { $, toast, fmtSecAgo } from './util.js';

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
  renderSwarmRepos();
  updateSwarmHeader();
  renderSwarmPane();
}

function renderSwarmRepos() {
  const listEl = $('repos-list');
  listEl.textContent = '';
  if (!state.swarmRepos.length) {
    const div = document.createElement('div');
    div.className = 'dim';
    div.style.padding = '6px 10px';
    div.style.fontSize = '12px';
    div.textContent = 'No repos';
    listEl.appendChild(div);
    return;
  }
  state.swarmRepos.forEach((r) => {
    const item = document.createElement('div');
    item.setAttribute('role', 'button');
    item.tabIndex = 0;
    item.className = 'side-item repo-item' + (state.swarmRepo === r.slug ? ' active' : '');
    const inner = document.createElement('div');
    inner.className = 'repo-inner';
    const title = document.createElement('div');
    title.className = 'repo-slug';
    title.textContent = r.slug;
    const path = document.createElement('div');
    path.className = 'repo-path';
    path.textContent = r.repo || '';
    path.title = r.repo || '';
    inner.appendChild(title);
    inner.appendChild(path);
    item.appendChild(inner);
    item.addEventListener('click', () => {
      state.swarmRepo = r.slug;
      try { localStorage.setItem('flint.swarmRepo', state.swarmRepo); } catch (e) { /* ignore */ }
      renderSwarmRepos();
      updateSwarmHeader();
      renderSwarmPane();
    });
    listEl.appendChild(item);
  });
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

export async function refreshSwarmStatus() {
  if (!state.swarmRepo) return;
  const repo = currentRepo();
  if (!repo) return;
  try {
    const data = await api('/api/swarm/status?repo=' + encodeURIComponent(repo.repo));
    state.swarmStatus = data;
    renderSwarmStatus();
  } catch (e) {
    state.swarmStatus = null;
    // don't spam toasts on auto-refresh
  }
}

function pick(obj, keys) {
  if (obj == null) return undefined;
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null) return obj[k];
  }
  return undefined;
}

function renderSwarmStatus() {
  const s = state.swarmStatus || {};
  const daemon = s.daemon_running;
  const daemonEl = $('sw-daemon');
  daemonEl.textContent = daemon === undefined ? '—' : (daemon ? 'Running' : 'Stopped');
  const reasonEl = $('sw-daemon-reason');
  const stopReason = (s.run && s.run.stop_reason) || '';
  if (daemon === false && stopReason) {
    reasonEl.textContent = stopReason;
    reasonEl.classList.remove('hidden');
  } else {
    reasonEl.classList.add('hidden');
    reasonEl.textContent = '';
  }

  const queue = (s.queue && Array.isArray(s.queue)) ? s.queue.length : s.queue;
  const maxQueue = s.max_queue;
  $('sw-queue').textContent = (queue === undefined ? '—' : String(queue)) + ' / ' + (maxQueue === undefined ? '—' : String(maxQueue));

  const budget = s.budget || {};
  const remaining = budget.remaining;
  const usable = budget.usable;
  const reqEl = $('sw-requests');
  reqEl.textContent = (remaining === undefined ? '—' : String(remaining)) + ' / ' + (usable === undefined ? '—' : String(usable));
  const resetEl = $('sw-requests-reset');
  if (budget.resets_local) {
    resetEl.textContent = 'resets ' + budget.resets_local;
    resetEl.classList.remove('hidden');
  } else {
    resetEl.classList.add('hidden');
    resetEl.textContent = '';
  }

  const spend = s.spend || {};
  const used = spend.used;
  const cap = spend.cap;
  const fmtUsd = (x) => (x === undefined || x === null ? '—' : '$' + Number(x).toFixed(2));
  if (cap === 0 || cap === undefined || cap === null) {
    $('sw-spend').textContent = '—';
  } else {
    $('sw-spend').textContent = fmtUsd(used) + ' / ' + fmtUsd(cap);
  }

  $('sw-landed').textContent = s.landed === undefined ? '—' : String(s.landed);
  $('sw-parked').textContent = s.parked === undefined ? '—' : String(s.parked);

  const pacing = s.pacing;
  const paceEl = $('sw-pacing');
  if (pacing === undefined || pacing === null || pacing.allowed_now === true) {
    paceEl.textContent = 'OK';
  } else if (typeof pacing === 'object') {
    const wait = (pacing.wait_s === undefined ? '' : 'Wait ' + pacing.wait_s + 's');
    const reason = (pacing.reason === undefined ? '' : ' — ' + pacing.reason);
    paceEl.textContent = (wait + reason).trim() || '—';
  } else {
    paceEl.textContent = '—';
  }

  $('sw-raw').textContent = JSON.stringify(s, null, 2);

  // overview headline + why
  const ov = s.overview || {};
  $('sw-headline').textContent = ov.headline === undefined ? '—' : String(ov.headline);
  $('sw-why').textContent = ov.why === undefined ? '' : String(ov.why);
  const warns = $('sw-warnings');
  const warnList = (Array.isArray(s.config_warnings) ? s.config_warnings : []).slice();
  if (s.config_kind === 'default') warnList.unshift('Using default config');
  if (warnList.length) {
    warns.textContent = '⚠ ' + warnList.join(' · ');
    warns.classList.remove('hidden');
  } else {
    warns.classList.add('hidden');
    warns.textContent = '';
  }

  // queue tab: render from status.queue when present
  if (Array.isArray(s.queue) && (($('swarm-tabs').querySelector('.swarm-tab.active') || {}).dataset || {}).tab === 'queue') {
    renderSwarmTab('queue', s.queue);
  }
}

async function loadSwarmTab(tab) {
  if (!state.swarmRepo) return;
  const repo = currentRepo();
  if (!repo) return;
  let url = null;
  if (tab === 'landed') url = '/api/swarm/landed?repo=' + encodeURIComponent(repo.repo);
  else if (tab === 'parked') url = '/api/swarm/parked?repo=' + encodeURIComponent(repo.repo);
  else if (tab === 'activity') url = '/api/swarm/activity?repo=' + encodeURIComponent(repo.repo);
  if (!url) { renderSwarmTab('queue', null); return; }
  try {
    const data = await api(url);
    renderSwarmTab(tab, data);
  } catch (e) {
    renderSwarmTab(tab, { error: e.message });
  }
}

function emptyState(text) {
  const div = document.createElement('div');
  div.className = 'sw-empty';
  div.textContent = text;
  return div;
}

function renderSwarmTab(tab, data) {
  const box = $('swarm-tab-content');
  box.textContent = '';
  if (tab === 'queue') {
    if (data == null) {
      box.appendChild(emptyState('No queue info in status.'));
      return;
    }
    const arr = Array.isArray(data) ? data : [];
    if (!arr.length) box.appendChild(emptyState('Nothing queued.'));
    arr.forEach((item) => box.appendChild(renderQueueItem(item)));
    const recent = (state.swarmStatus && Array.isArray(state.swarmStatus.recent)) ? state.swarmStatus.recent : [];
    if (recent.length) {
      const sec = document.createElement('div');
      sec.className = 'sw-recent';
      const h = document.createElement('h4');
      h.textContent = 'Recent';
      const block = document.createElement('div');
      block.className = 'sw-recent-block';
      block.textContent = recent.join('\n');
      sec.appendChild(h);
      sec.appendChild(block);
      box.appendChild(sec);
    }
    return;
  }
  if (tab === 'activity') {
    const act = data || {};
    const lines = (Array.isArray(act.lines) ? act.lines : []).map((l) => String(l));
    if (act.exists === false) {
      box.appendChild(emptyState('No log for ' + (act.day || '') + ' yet.'));
      return;
    }
    if (!lines.length) {
      box.appendChild(emptyState('Nothing here yet.'));
      return;
    }
    const pre = document.createElement('pre');
    pre.className = 'sw-activity';
    pre.textContent = lines.join('\n');
    box.appendChild(pre);
    pre.scrollTop = pre.scrollHeight;
    return;
  }
  // landed / parked
  let arr = Array.isArray(data) ? data : null;
  if (!arr && data && typeof data === 'object') {
    for (const v of Object.values(data)) {
      if (Array.isArray(v)) { arr = v; break; }
    }
  }
  if (arr == null) {
    box.appendChild(emptyState('Nothing here yet.'));
    return;
  }
  if (!arr.length) {
    box.appendChild(emptyState('Nothing here yet.'));
    return;
  }
  const frag = document.createDocumentFragment();
  arr.forEach((item) => {
    frag.appendChild(tab === 'landed' ? renderLandedItem(item) : renderParkedItem(item));
  });
  box.appendChild(frag);
}

function renderQueueItem(item) {
  const div = document.createElement('div');
  div.className = 'sw-item';
  const title = pick(item, ['title', 'subject', 'id']);
  if (title != null) {
    const t = document.createElement('div');
    t.className = 'sw-title';
    t.textContent = String(title);
    div.appendChild(t);
  }
  const bits = [];
  if (item && item.kind != null) bits.push('kind: ' + item.kind);
  if (item && item.priority != null) bits.push('priority: ' + item.priority);
  if (item && item.status != null) bits.push('status: ' + item.status);
  if (bits.length) {
    const f = document.createElement('div');
    f.className = 'sw-fields';
    f.textContent = bits.join(' · ');
    div.appendChild(f);
  }
  const extra = objectExtraFields(item, ['title', 'subject', 'id', 'kind', 'priority', 'status']);
  if (extra) {
    const f = document.createElement('div');
    f.className = 'sw-fields';
    f.textContent = extra;
    div.appendChild(f);
  }
  return div;
}

function renderLandedItem(item) {
  const div = document.createElement('div');
  div.className = 'sw-item';
  const subject = pick(item, ['subject', 'title', 'task', 'id']);
  if (subject != null) {
    const t = document.createElement('div');
    t.className = 'sw-title';
    t.textContent = String(subject);
    div.appendChild(t);
  }
  const parts = [];
  if (item && item.short != null) parts.push(String(item.short));
  if (item && item.model != null) parts.push(String(item.model));
  if (item && item.reviewer != null) parts.push('reviewed by ' + item.reviewer);
  if (item && item.reward != null) parts.push('reward ' + Number(item.reward).toFixed(2));
  if (item && item.at != null) parts.push(fmtSecAgo(item.at));
  if (parts.length) {
    const sub = document.createElement('div');
    sub.className = 'sw-sub';
    sub.textContent = parts.join(' · ');
    div.appendChild(sub);
  }
  const extra = objectExtraFields(item, ['subject', 'title', 'task', 'id', 'short', 'model', 'reviewer', 'reward', 'at', 'sha', 'usd']);
  if (extra) {
    const f = document.createElement('div');
    f.className = 'sw-fields';
    f.textContent = extra;
    div.appendChild(f);
  }
  return div;
}

function renderParkedItem(item) {
  const div = document.createElement('div');
  div.className = 'sw-item';
  const title = pick(item, ['title', 'subject', 'id']);
  if (title != null) {
    const t = document.createElement('div');
    t.className = 'sw-title';
    t.textContent = String(title);
    div.appendChild(t);
  }
  if (item && item.reason != null) {
    const r = document.createElement('div');
    r.className = 'sw-fields';
    r.textContent = String(item.reason);
    div.appendChild(r);
  }
  const extra = objectExtraFields(item, ['title', 'subject', 'id', 'reason']);
  if (extra) {
    const f = document.createElement('div');
    f.className = 'sw-fields';
    f.textContent = extra;
    div.appendChild(f);
  }
  return div;
}

function objectExtraFields(item, known) {
  if (!item || typeof item !== 'object') return '';
  const parts = [];
  for (const k of Object.keys(item)) {
    if (known.includes(k)) continue;
    if (item[k] == null) continue;
    let v = item[k];
    if (typeof v === 'object') v = JSON.stringify(v);
    parts.push(k + ': ' + String(v));
  }
  return parts.join(' · ');
}

function renderSwarmPane() {
  const repo = currentRepo();
  if (!state.swarmRepos.length) {
    $('swarm-norepos').classList.remove('hidden');
    $('swarm-main').classList.add('hidden');
    return;
  }
  $('swarm-norepos').classList.add('hidden');
  $('swarm-main').classList.remove('hidden');
  // reset raw status until fetched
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
  const activeTab = $('swarm-tabs').querySelector('.swarm-tab.active');
  const tab = activeTab ? activeTab.dataset.tab : 'queue';
  if (tab === 'queue') renderSwarmTab('queue', null);
  else loadSwarmTab(tab);
}

async function submitSwarmTask(preview) {
  const repo = currentRepo();
  if (!repo) {
    toast('No repo selected', true);
    return;
  }
  const title = $('nt-title').value.trim();
  if (!title) {
    toast('Title is required', true);
    return;
  }
  const body = {
    repo: repo.repo,
    title,
    detail: $('nt-detail').value.trim() || undefined,
    kind: $('nt-kind').value || 'feature',
    priority: parseInt($('nt-priority').value || '1', 10) || 1
  };
  if (preview) body.preview = true;
  try {
    const data = await api('/api/swarm/task', jsonOpts('POST', body));
    const pre = $('nt-result');
    pre.classList.remove('hidden');
    pre.textContent = JSON.stringify(data, null, 2);
    if (!preview) {
      $('nt-title').value = '';
      $('nt-detail').value = '';
      toast('Task queued');
      await refreshSwarmStatus();
      const activeTab = $('swarm-tabs').querySelector('.swarm-tab.active');
      const tab = activeTab ? activeTab.dataset.tab : 'queue';
      if (tab === 'queue') renderSwarmTab('queue', (state.swarmStatus && state.swarmStatus.queue) || null);
    }
  } catch (e) {
    const pre = $('nt-result');
    pre.classList.remove('hidden');
    pre.textContent = 'Error: ' + e.message;
  }
}

export function startSwarmAutoRefresh() {
  stopSwarmAutoRefresh();
  state.swarmInterval = setInterval(() => {
    if (!$('pane-swarm').classList.contains('hidden')) refreshSwarmStatus();
  }, 15000);
}

export function stopSwarmAutoRefresh() {
  if (state.swarmInterval) { clearInterval(state.swarmInterval); state.swarmInterval = null; }
}

export function setupSwarmUI() {
  $('btn-swarm-refresh').addEventListener('click', () => {
    refreshSwarmStatus();
    const activeTab = $('swarm-tabs').querySelector('.swarm-tab.active');
    const tab = activeTab ? activeTab.dataset.tab : 'queue';
    if (tab !== 'queue') loadSwarmTab(tab);
  });
  $('swarm-tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.swarm-tab');
    if (!btn) return;
    $('swarm-tabs').querySelectorAll('.swarm-tab').forEach((b) => {
      b.classList.toggle('active', b === btn);
      b.setAttribute('aria-selected', String(b === btn));
    });
    const tab = btn.dataset.tab;
    if (tab === 'queue') renderSwarmTab('queue', null);
    else loadSwarmTab(tab);
  });
  $('nt-preview').addEventListener('click', () => submitSwarmTask(true));
  $('nt-queue').addEventListener('click', () => submitSwarmTask(false));
}
