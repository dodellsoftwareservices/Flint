/* ============================================================
   Swarm Mode — repo list in the sidebar (slug, path, status dot)
   ============================================================ */
import { state } from '../../state.js';
import { $, toast } from '../../util.js';
import { api } from '../../api.js';
import { refreshSwarmStatus, currentRepo, renderSwarmPane as rerender } from '../swarm.js';

// status dot: running / idle / blocked, derived from each repo's status
export function repoStatusDot(repo) {
  const dot = document.createElement('span');
  dot.className = 'sw-repo-dot';
  dot.setAttribute('role', 'img');
  if (repo._status) {
    const s = repo._status;
    const blocked = (s.overview && s.overview.state === 'waiting') ||
      (Array.isArray(s.config_warnings) && s.config_warnings.length > 0) ||
      (s.run && s.run.state === 'Stopped' && (s.run.stop_reason || '').toLowerCase().includes('quota'));
    const running = s.daemon_running === true;
    if (blocked) { dot.classList.add('blocked'); dot.title = 'blocked'; dot.textContent = ''; }
    else if (running) { dot.classList.add('running'); dot.title = 'running'; dot.textContent = ''; }
    else { dot.classList.add('idle'); dot.title = 'idle'; dot.textContent = ''; }
  } else {
    dot.classList.add('idle');
    dot.title = 'unknown';
  }
  return dot;
}

async function fetchStatusFor(repo) {
  try {
    const data = await api('/api/swarm/status?repo=' + encodeURIComponent(repo.repo));
    repo._status = data;
  } catch (e) {
    repo._status = null;
  }
  return repo;
}

export async function renderRepos() {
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
  // fetch status for each repo (parallel, best-effort) so the dots are live
  const withStatus = await Promise.all(state.swarmRepos.map(fetchStatusFor));
  state.swarmRepos = withStatus;

  withStatus.forEach((r) => {
    const item = document.createElement('div');
    item.setAttribute('role', 'button');
    item.tabIndex = 0;
    item._repoPath = r.repo || '';
    item.className = 'side-item repo-item' + (state.swarmRepo === r.slug ? ' active' : '');
    const inner = document.createElement('div');
    inner.className = 'repo-inner';
    const top = document.createElement('div');
    top.className = 'repo-top';
    top.appendChild(repoStatusDot(r));
    const title = document.createElement('span');
    title.className = 'repo-slug';
    title.textContent = r.slug;
    top.appendChild(title);
    inner.appendChild(top);
    const path = document.createElement('div');
    path.className = 'repo-path';
    path.textContent = r.repo || '';
    path.title = r.repo || '';
    inner.appendChild(path);
    item.appendChild(inner);
    item.addEventListener('click', () => {
      state.swarmRepo = r.slug;
      try { localStorage.setItem('flint.swarmRepo', state.swarmRepo); } catch (e) { /* ignore */ }
      renderRepos();
      const header = document.getElementById('swarm-title');
      if (header) header.textContent = r.slug;
      refreshSwarmStatus();
      rerender();
    });
    item.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); item.click(); }
    });
    listEl.appendChild(item);
  });
}
