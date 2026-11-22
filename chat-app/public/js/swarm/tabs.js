/* ============================================================
   Swarm Mode — tabs: Queue, Landed, Parked, Activity, Report,
   Receipts + the evidence side panel.
   All bridge text is rendered with textContent (untrusted).
   ============================================================ */
import { state } from '../../state.js';
import { $, toast, fmtSecAgo, el } from '../../util.js';
import { api, jsonOpts } from '../../api.js';
import { confirmDialog } from '../../dialog.js';
import { currentRepo, refreshSwarmStatus } from '../swarm.js';

function emptyState(msg) {
  const div = document.createElement('div');
  div.className = 'sw-empty';
  div.textContent = msg;
  return div;
}

function errorBlock(e) {
  const div = document.createElement('div');
  div.className = 'sw-error';
  div.textContent = 'Request failed: ' + (e && e.message ? e.message : String(e));
  if (e && (e.stdout || e.stderr)) {
    const details = document.createElement('details');
    const sum = document.createElement('summary');
    sum.textContent = 'Bridge stdout/stderr';
    details.appendChild(sum);
    const pre = document.createElement('pre');
    pre.textContent = 'stdout:\n' + (e.stdout || '') + '\nstderr:\n' + (e.stderr || '');
    details.appendChild(pre);
    div.appendChild(details);
  }
  return div;
}

function badge(text, cls) {
  const b = document.createElement('span');
  b.className = 'sw-badge' + (cls ? ' ' + cls : '');
  b.textContent = text;
  return b;
}

/* ------------------------------------------------------------------ */
/* Queue                                                               */
/* ------------------------------------------------------------------ */

export function renderQueueTab(box, status) {
  const queue = Array.isArray(status.queue) ? status.queue : null;
  if (queue == null) {
    box.appendChild(emptyState('No queue info in status.'));
    return;
  }
  if (!queue.length) {
    box.appendChild(emptyState('Nothing queued.'));
    return;
  }
  queue.forEach((item) => box.appendChild(renderQueueItem(item)));
}

function renderQueueItem(item) {
  const card = document.createElement('div');
  card.className = 'sw-item sw-queue-card';

  const head = document.createElement('div');
  head.className = 'sw-card-head';
  const title = document.createElement('div');
  title.className = 'sw-title';
  title.textContent = String(item.title || item.subject || item.id || 'untitled');
  head.appendChild(title);
  const status = String(item.status || 'queued');
  head.appendChild(badge(status, status === 'claimed' ? 'running' : ''));
  card.appendChild(head);

  const fields = document.createElement('div');
  fields.className = 'sw-fields';
  const bits = [];
  if (item.kind != null) bits.push('kind: ' + item.kind);
  if (item.priority != null) bits.push('priority: ' + item.priority);
  if (item.attempts != null) bits.push('attempts: ' + item.attempts);
  if (item.created != null) bits.push(fmtSecAgo(item.created));
  fields.textContent = bits.join(' · ');
  card.appendChild(fields);

  if (item.plain) {
    const p = document.createElement('div');
    p.className = 'sw-sub';
    p.textContent = String(item.plain);
    card.appendChild(p);
  }
  if (item.scope_gap) {
    const g = document.createElement('div');
    g.className = 'sw-fields sw-scope-gap';
    g.textContent = 'scope: ' + item.scope_gap;
    card.appendChild(g);
  }
  const blockedReason = item.blocked_reason || (item.plain && /blocked/i.test(item.plain) ? item.plain : '');
  if (item.blocked_by && item.blocked_by.length) {
    const b = document.createElement('div');
    b.className = 'sw-fields sw-scope-gap';
    b.textContent = 'blocked by: ' + item.blocked_by.map((x) => x.title || x.id).join(', ');
    card.appendChild(b);
  } else if (blockedReason) {
    const b = document.createElement('div');
    b.className = 'sw-fields sw-scope-gap';
    b.textContent = 'blocked: ' + blockedReason;
    card.appendChild(b);
  }

  // actions: Retry / Requeue where the endpoints exist
  const actions = document.createElement('div');
  actions.className = 'sw-card-actions';
  const repo = currentRepo();
  if (repo) {
    if (item.status === 'retry' || item.harness_failures > 0 || /retry/i.test(String(item.status || ''))) {
      actions.appendChild(actionBtn('Retry', () => queueAction('/api/swarm/queue/retry', repo.repo, item.id, 'Retried')));
    }
    if (item.status === 'parked' || item.status === 'split') {
      actions.appendChild(actionBtn('Requeue', () => queueAction('/api/swarm/queue/requeue', repo.repo, item.id, 'Requeued')));
    }
  }
  if (actions.childNodes.length) card.appendChild(actions);
  return card;
}

async function queueAction(url, repo, id, label) {
  try {
    const data = await api(url, jsonOpts('POST', { repo, id }));
    toast(label + (data && data.ok ? '' : ' (check output)'));
    await refreshSwarmStatus();
    const box = $('swarm-tab-content');
    if (box) renderQueueTab(box, state.swarmStatus || {});
  } catch (e) {
    toast((e && e.message) || 'Action failed', true);
  }
}

function actionBtn(label, fn) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'small-btn';
  b.textContent = label;
  b.addEventListener('click', fn);
  return b;
}

/* ------------------------------------------------------------------ */
/* Landed (review cards)                                               */
/* ------------------------------------------------------------------ */

export async function renderLandedTab(box) {
  const repo = currentRepo();
  if (!repo) { box.appendChild(emptyState('No repo selected.')); return; }
  box.appendChild(el('div', { class: 'sw-loading', text: 'Loading…' }));
  try {
    const data = await api('/api/swarm/review?repo=' + encodeURIComponent(repo.repo));
    const commits = Array.isArray(data.commits) ? data.commits : [];
    if (!commits.length) { box.textContent = ''; box.appendChild(emptyState('Nothing landed yet.')); return; }
    box.textContent = '';
    commits.forEach((c) => box.appendChild(renderLandedCard(c, repo.repo)));
  } catch (e) {
    box.textContent = '';
    box.appendChild(errorBlock(e));
  }
}

function renderLandedCard(c, repoPath) {
  const card = document.createElement('div');
  card.className = 'sw-item sw-landed-card';
  const head = document.createElement('div');
  head.className = 'sw-card-head';
  const title = document.createElement('div');
  title.className = 'sw-title';
  title.textContent = String(c.title || c.subject || c.sha || 'landed change');
  head.appendChild(title);
  if (c.accepted === false) head.appendChild(badge('new', 'accent'));
  card.appendChild(head);

  const fields = document.createElement('div');
  fields.className = 'sw-fields';
  const bits = [];
  if (c.model) bits.push('model: ' + c.model);
  if (c.reviewer) bits.push('reviewer: ' + c.reviewer);
  if (c.reward != null) bits.push('reward ' + Number(c.reward).toFixed(2));
  if (c.at != null) bits.push(fmtSecAgo(c.at));
  if (c.short) bits.push(c.short);
  fields.textContent = bits.join(' · ');
  card.appendChild(fields);

  if (c.does) {
    const d = document.createElement('div');
    d.className = 'sw-sub';
    d.textContent = String(c.does);
    card.appendChild(d);
  }
  if (Array.isArray(c.files) && c.files.length) {
    const files = document.createElement('div');
    files.className = 'sw-files';
    files.textContent = c.files.slice(0, 6).map((f) => (f.how ? f.how + ' ' : '') + f.path).join('\n')
      + (c.more_files ? '\n+' + c.more_files + ' more' : '');
    card.appendChild(files);
  }
  const actions = document.createElement('div');
  actions.className = 'sw-card-actions';
  if (c.sha) {
    actions.appendChild(actionBtn('Show diff command', () => {
      const cmd = 'git -C ' + repoPath + ' show --stat ' + c.sha;
      copyText(cmd, 'Diff command copied');
    }));
  }
  if (actions.childNodes.length) card.appendChild(actions);
  return card;
}

function copyText(text, label) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(() => toast(label)).catch(() => fallbackCopy(text, label));
  } else fallbackCopy(text, label);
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

/* ------------------------------------------------------------------ */
/* Parked                                                              */
/* ------------------------------------------------------------------ */

export async function renderParkedTab(box) {
  const repo = currentRepo();
  if (!repo) { box.appendChild(emptyState('No repo selected.')); return; }
  box.appendChild(el('div', { class: 'sw-loading', text: 'Loading…' }));
  try {
    const data = await api('/api/swarm/parked?repo=' + encodeURIComponent(repo.repo) + '&limit=20');
    const parked = Array.isArray(data.parked) ? data.parked : [];
    if (!parked.length) { box.textContent = ''; box.appendChild(emptyState('Nothing parked. Good.')); return; }
    box.textContent = '';
    parked.forEach((p) => box.appendChild(renderParkedCard(p, repo.repo)));
  } catch (e) {
    box.textContent = '';
    box.appendChild(errorBlock(e));
  }
}

function renderParkedCard(p, repoPath) {
  const card = document.createElement('div');
  card.className = 'sw-item sw-parked-card';
  const head = document.createElement('div');
  head.className = 'sw-card-head';
  const title = document.createElement('div');
  title.className = 'sw-title';
  title.textContent = String(p.title || p.id || 'parked task');
  head.appendChild(title);
  head.appendChild(badge(String(p.status || 'parked'), 'blocked'));
  card.appendChild(head);

  // reason prominently
  const reason = document.createElement('div');
  reason.className = 'sw-parked-reason';
  reason.textContent = p.why || p.note || p.plain || 'no reason recorded';
  card.appendChild(reason);

  const fields = document.createElement('div');
  fields.className = 'sw-fields';
  const bits = [];
  if (p.failure_class) bits.push('failure: ' + p.failure_class);
  if (p.stage) bits.push('stage: ' + p.stage);
  if (p.attempts != null) bits.push('attempts: ' + p.attempts);
  if (p.finished != null) bits.push(fmtSecAgo(p.finished));
  fields.textContent = bits.join(' · ');
  card.appendChild(fields);

  const actions = document.createElement('div');
  actions.className = 'sw-card-actions';
  actions.appendChild(actionBtn('Evidence', () => openEvidence(repoPath, p.id, p.title)));
  const dismissBtn = document.createElement('button');
  dismissBtn.type = 'button';
  dismissBtn.className = 'small-btn danger';
  dismissBtn.textContent = 'Dismiss';
  dismissBtn.addEventListener('click', async () => {
    const ok = await confirmDialog('Dismiss "' + (p.title || p.id) + '"? Evidence is kept.', { danger: true, confirmLabel: 'Dismiss', title: 'Dismiss parked task' });
    if (!ok) return;
    try {
      await api('/api/swarm/parked-dismiss', jsonOpts('POST', { repo: repoPath, id: p.id }));
      toast('Dismissed');
      renderParkedTab($('swarm-tab-content'));
    } catch (e) {
      toast((e && e.message) || 'Dismiss failed', true);
    }
  });
  actions.appendChild(dismissBtn);
  card.appendChild(actions);
  return card;
}

/* ------------------------------------------------------------------ */
/* Activity (live tail)                                                */
/* ------------------------------------------------------------------ */

let activityTimer = null;
let activityPaused = false;
let activityOffset = 0;

export function renderActivityTab(box) {
  stopActivity();
  box.textContent = '';
  const toolbar = document.createElement('div');
  toolbar.className = 'sw-activity-toolbar';
  const pauseBtn = document.createElement('button');
  pauseBtn.type = 'button';
  pauseBtn.className = 'small-btn';
  pauseBtn.textContent = 'Pause';
  const follow = document.createElement('label');
  follow.className = 'sw-follow';
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.checked = true;
  follow.appendChild(cb);
  follow.appendChild(document.createTextNode(' auto-scroll'));
  toolbar.appendChild(pauseBtn);
  toolbar.appendChild(follow);
  box.appendChild(toolbar);

  const pre = document.createElement('pre');
  pre.className = 'sw-activity';
  pre.textContent = 'Loading activity…';
  box.appendChild(pre);

  const repo = currentRepo();
  if (!repo) { pre.textContent = 'No repo selected.'; return; }

  const tick = async () => {
    if (activityPaused) return;
    if (!document.getElementById('pane-swarm') || document.getElementById('pane-swarm').classList.contains('hidden')) {
      return; // paused while hidden; resume on tab re-open
    }
    try {
      const atBottom = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 40;
      const data = await api('/api/swarm/activity?repo=' + encodeURIComponent(repo.repo) + '&offset=' + activityOffset);
      const lines = Array.isArray(data.lines) ? data.lines : [];
      if (data.offset != null) activityOffset = Number(data.offset);
      if (pre.textContent === 'Loading activity…') pre.textContent = '';
      if (lines.length) {
        const more = pre.textContent ? '\n' : '';
        pre.textContent += more + lines.join('\n');
        if (cb.checked && atBottom) pre.scrollTop = pre.scrollHeight;
      }
      if (data.exists === false && !pre.textContent) {
        pre.textContent = 'No daemon log for ' + (data.day || 'today') + ' yet.';
      }
    } catch (e) {
      if (pre.textContent === 'Loading activity…') pre.textContent = '';
      pre.textContent += (pre.textContent ? '\n' : '') + 'Activity error: ' + (e.message || e);
    }
  };

  pauseBtn.addEventListener('click', () => {
    activityPaused = !activityPaused;
    pauseBtn.textContent = activityPaused ? 'Resume' : 'Pause';
    if (!activityPaused) tick();
  });

  tick();
  activityTimer = setInterval(tick, 5000);
  box._stopActivity = stopActivity;
}

function stopActivity() {
  if (activityTimer) { clearInterval(activityTimer); activityTimer = null; }
  activityOffset = 0;
  activityPaused = false;
}

/* ------------------------------------------------------------------ */
/* Report                                                              */
/* ------------------------------------------------------------------ */

export async function renderReportTab(box) {
  const repo = currentRepo();
  if (!repo) { box.appendChild(emptyState('No repo selected.')); return; }
  box.appendChild(el('div', { class: 'sw-loading', text: 'Loading…' }));
  try {
    const data = await api('/api/swarm/report?repo=' + encodeURIComponent(repo.repo) + '&hours=24');
    if (!data.markdown) { box.textContent = ''; box.appendChild(emptyState('No report yet.')); return; }
    box.textContent = '';
    const sections = parseMarkdownSections(String(data.markdown));
    const grid = document.createElement('div');
    grid.className = 'sw-report-grid';
    sections.forEach((sec) => grid.appendChild(renderReportSection(sec)));
    box.appendChild(grid);
    const raw = document.createElement('details');
    raw.className = 'raw-status';
    const sum = document.createElement('summary');
    sum.textContent = 'Raw JSON';
    raw.appendChild(sum);
    const pre = document.createElement('pre');
    pre.textContent = JSON.stringify(data, null, 2);
    raw.appendChild(pre);
    box.appendChild(raw);
  } catch (e) {
    box.textContent = '';
    box.appendChild(errorBlock(e));
  }
}

function parseMarkdownSections(md) {
  const sections = [];
  let current = null;
  for (const line of md.split('\n')) {
    if (/^#{1,3}\s/.test(line)) {
      current = { title: line.replace(/^#+\s*/, '').trim(), lines: [] };
      sections.push(current);
    } else if (current) {
      current.lines.push(line);
    }
  }
  return sections;
}

function renderReportSection(sec) {
  const card = document.createElement('div');
  card.className = 'sw-report-card';
  const h = document.createElement('h4');
  h.textContent = sec.title;
  card.appendChild(h);
  const body = document.createElement('div');
  body.className = 'sw-report-body';
  const text = sec.lines.join('\n').trim();
  if (!text) {
    body.appendChild(el('div', { class: 'dim', text: '(empty)' }));
  } else if (/^\s*\|/.test(text)) {
    // markdown table → real table
    const table = markdownTable(sec.lines);
    if (table) body.appendChild(table);
    else body.appendChild(pre(text));
  } else {
    body.appendChild(pre(text));
  }
  card.appendChild(body);
  return card;
}

function pre(text) {
  const p = document.createElement('pre');
  p.className = 'sw-report-pre';
  p.textContent = text;
  return p;
}

function markdownTable(lines) {
  const rows = lines.filter((l) => l.trim().startsWith('|'));
  if (rows.length < 2) return null;
  const split = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
  const header = split(rows[0]);
  const table = document.createElement('table');
  table.className = 'sw-table';
  const thead = document.createElement('thead');
  const tr = document.createElement('tr');
  header.forEach((h) => { const th = document.createElement('th'); th.textContent = h; tr.appendChild(th); });
  thead.appendChild(tr);
  table.appendChild(thead);
  const tbody = document.createElement('tbody');
  for (let i = 2; i < rows.length; i++) {
    const cells = split(rows[i]);
    const tr2 = document.createElement('tr');
    cells.forEach((c, j) => {
      const td = document.createElement(j === 0 ? 'td' : 'td');
      td.textContent = c.replace(/^`|`$/g, '');
      tr2.appendChild(td);
    });
    tbody.appendChild(tr2);
  }
  table.appendChild(tbody);
  return table;
}

/* ------------------------------------------------------------------ */
/* Receipts                                                            */
/* ------------------------------------------------------------------ */

export async function renderReceiptsTab(box) {
  box.appendChild(el('div', { class: 'sw-loading', text: 'Loading…' }));
  try {
    const data = await api('/api/swarm/receipts?hours=24');
    box.textContent = '';
    const summary = data.summary || {};
    const tiles = document.createElement('div');
    tiles.className = 'sw-receipt-tiles';
    tiles.appendChild(receiptTile('Total', '$' + Number(summary.total_usd || 0).toFixed(6)));
    tiles.appendChild(receiptTile('Requests', String(summary.requests || 0)));
    tiles.appendChild(receiptTile('Paid', String(summary.paid_requests || 0)));
    tiles.appendChild(receiptTile('Local', String(summary.local_requests || 0)));
    box.appendChild(tiles);

    const tail = Array.isArray(data.tail) ? data.tail : [];
    if (!tail.length) { box.appendChild(emptyState('No receipts in the last 24h.')); return; }
    const table = document.createElement('table');
    table.className = 'sw-table';
    const thead = document.createElement('thead');
    const hr = document.createElement('tr');
    ['time', 'model', 'backend', 'cost', 'tokens', 'status'].forEach((h) => {
      const th = document.createElement('th'); th.textContent = h; hr.appendChild(th);
    });
    thead.appendChild(hr);
    table.appendChild(thead);
    const tbody = document.createElement('tbody');
    tail.forEach((r) => {
      const tr = document.createElement('tr');
      const cells = [
        r.timestamp ? String(r.timestamp).slice(0, 19).replace('T', ' ') : (r.at ? fmtSecAgo(r.at) : '—'),
        r.model || r.requested_model || r.actual_model || '—',
        r.backend || r.requested_backend || '—',
        '$' + Number(r.usd != null ? r.usd : (r.cost_usd || 0)).toFixed(6),
        (r.input_tokens != null ? r.input_tokens + '→' + (r.output_tokens != null ? r.output_tokens : '?') : '—'),
        r.status || '—',
      ];
      cells.forEach((c) => { const td = document.createElement('td'); td.textContent = c; tr.appendChild(td); });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    box.appendChild(table);
  } catch (e) {
    box.textContent = '';
    box.appendChild(errorBlock(e));
  }
}

function receiptTile(label, value) {
  const t = document.createElement('div');
  t.className = 'sw-receipt-tile';
  const l = document.createElement('div');
  l.className = 'status-label';
  l.textContent = label;
  const v = document.createElement('div');
  v.className = 'sw-receipt-value';
  v.textContent = value;
  t.appendChild(l);
  t.appendChild(v);
  return t;
}

/* ------------------------------------------------------------------ */
/* Evidence side panel                                                 */
/* ------------------------------------------------------------------ */

export function setupEvidencePanel() {
  const closeBtn = $('btn-evidence-close');
  if (closeBtn) closeBtn.addEventListener('click', closeEvidence);
  const backdrop = $('sw-evidence-backdrop');
  if (backdrop) backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeEvidence(); });
}

async function openEvidence(repoPath, id, title) {
  const backdrop = $('sw-evidence-backdrop');
  const body = $('sw-evidence-body');
  $('sw-evidence-title').textContent = 'Evidence · ' + (title || id);
  backdrop.classList.remove('hidden');
  body.textContent = '';
  body.appendChild(el('div', { class: 'sw-loading', text: 'Loading evidence…' }));
  try {
    const data = await api('/api/swarm/evidence?repo=' + encodeURIComponent(repoPath) + '&id=' + encodeURIComponent(id));
    const attempts = Array.isArray(data.attempts) ? data.attempts : [];
    if (!attempts.length) { body.textContent = ''; body.appendChild(emptyState('No attempts recorded for this task.')); return; }
    body.textContent = '';
    attempts.forEach((a) => body.appendChild(renderAttempt(a)));
  } catch (e) {
    body.textContent = '';
    body.appendChild(errorBlock(e));
  }
}

function renderAttempt(a) {
  const card = document.createElement('div');
  card.className = 'sw-item sw-evidence-card';
  const head = document.createElement('div');
  head.className = 'sw-card-head';
  const t = document.createElement('div');
  t.className = 'sw-title';
  t.textContent = a.phase ? 'Phase: ' + a.phase : ('Attempt ' + (a.attempt || ''));
  head.appendChild(t);
  card.appendChild(head);
  const bits = [];
  if (a.started != null) bits.push('started ' + fmtSecAgo(a.started));
  if (a.seconds != null) bits.push(String(a.seconds) + 's');
  if (a.branch) bits.push(a.branch);
  if (a.commit) bits.push(a.commit.slice(0, 8));
  if (a.strategy) bits.push('strategy: ' + a.strategy);
  if (a.reviewer) bits.push('reviewer: ' + a.reviewer);
  if (a.repairs != null) bits.push('repairs: ' + a.repairs);
  if (bits.length) {
    const f = document.createElement('div');
    f.className = 'sw-fields';
    f.textContent = bits.join(' · ');
    card.appendChild(f);
  }
  if (a.note) {
    const n = document.createElement('div');
    n.className = 'sw-sub';
    n.textContent = String(a.note);
    card.appendChild(n);
  }
  if (Array.isArray(a.files) && a.files.length) {
    const fl = document.createElement('div');
    fl.className = 'sw-files';
    fl.textContent = 'files:\n' + a.files.map((f) => f.name).join('\n');
    card.appendChild(fl);
  }
  if (a.handoff) {
    const h = document.createElement('div');
    h.className = 'sw-fields';
    h.textContent = 'handoff: ' + a.handoff;
    card.appendChild(h);
  }
  return card;
}

function closeEvidence() {
  const backdrop = $('sw-evidence-backdrop');
  if (backdrop) backdrop.classList.add('hidden');
}
