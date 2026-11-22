/* ============================================================
   Flint Chat — mode switch (chat / swarm). Kept exactly as before.
   ============================================================ */
import { state } from './state.js';
import { $ } from './util.js';
import { currentRepo, startSwarmAutoRefresh, stopSwarmAutoRefresh } from './swarm.js';

export function setMode(mode, remember) {
  const isChat = mode === 'chat';
  // leaving a view: close any popovers/model menu so stale context doesn't linger
  document.dispatchEvent(new Event('flint:close-popovers'));
  if (remember) {
    try { localStorage.setItem('flint.mode', mode); } catch (e) { /* ignore */ }
  }
  $('mode-chat').classList.toggle('active', isChat);
  $('mode-swarm').classList.toggle('active', !isChat);
  $('mode-chat').setAttribute('aria-selected', String(isChat));
  $('mode-swarm').setAttribute('aria-selected', String(!isChat));
  $('mode-title').textContent = isChat ? 'Chat Mode' : 'Swarm Mode';
  $('chat-title').classList.toggle('hidden', !isChat);
  $('btn-new-chat').classList.toggle('hidden', !isChat);
  const swarmEl = $('swarm-title');
  if (!isChat) {
    const repo = currentRepo();
    swarmEl.textContent = repo ? repo.slug : '';
    swarmEl.classList.remove('hidden');
  } else {
    swarmEl.classList.add('hidden');
  }

  $('chat-sidebar-sections').classList.toggle('hidden', !isChat);
  $('repos-section').classList.toggle('hidden', isChat);
  // The page rows (Skills, Connectors, Compare, Usage) and Settings belong to Chat Mode.
  const nav = $('sidebar-nav');
  if (nav) nav.classList.toggle('hidden', !isChat);
  // Leaving a full page behind would leave its title in the header.
  import('./sidebar.js').then((m) => {
    if (typeof m.closePageView === 'function') {
      m.closePageView();
      $('pane-chat').classList.toggle('hidden', !isChat);
      $('pane-swarm').classList.toggle('hidden', isChat);
    }
  }).catch(() => {});
  $('pane-swarm').classList.toggle('hidden', isChat);
  $('pane-chat').classList.toggle('hidden', !isChat);
  // project/skills views only exist inside chat mode; hide them while in swarm mode
  // (leaving chat mode closes them, coming back starts at the chat pane)
  // A mode change closes whatever full page was open.
  ['pane-project', 'pane-skills', 'pane-connectors', 'pane-compare', 'pane-usage', 'pane-settings'].forEach((id) => {
    const pane = $(id);
    if (pane) pane.classList.add('hidden');
  });
  const pconn = $('pane-connectors');
  if (pconn) pconn.classList.add('hidden');

  if (!isChat) {
    startSwarmAutoRefresh();
  } else {
    stopSwarmAutoRefresh();
  }
}

export function setModeInitial() {
  let mode = 'chat';
  try { mode = localStorage.getItem('flint.mode') || 'chat'; } catch (e) { /* ignore */ }
  if (mode !== 'swarm') mode = 'chat';
  // call directly without the side effects of toggling chat pane
  $('mode-chat').classList.toggle('active', mode === 'chat');
  $('mode-swarm').classList.toggle('active', mode === 'swarm');
  $('mode-chat').setAttribute('aria-selected', String(mode === 'chat'));
  $('mode-swarm').setAttribute('aria-selected', String(mode !== 'chat'));
  $('mode-title').textContent = mode === 'chat' ? 'Chat Mode' : 'Swarm Mode';
  $('chat-title').classList.toggle('hidden', mode !== 'chat');
  $('btn-new-chat').classList.toggle('hidden', mode !== 'chat');
  const swarmEl = $('swarm-title');
  if (mode === 'swarm') {
    const repo = currentRepo();
    swarmEl.textContent = repo ? repo.slug : '';
    swarmEl.classList.remove('hidden');
  } else {
    swarmEl.classList.add('hidden');
  }
  $('chat-sidebar-sections').classList.toggle('hidden', mode !== 'chat');
  $('repos-section').classList.toggle('hidden', mode === 'chat');
  $('pane-chat').classList.toggle('hidden', mode !== 'chat');
  $('pane-swarm').classList.toggle('hidden', mode === 'chat');
  // A mode change closes whatever full page was open.
  ['pane-project', 'pane-skills', 'pane-connectors', 'pane-compare', 'pane-usage', 'pane-settings'].forEach((id) => {
    const pane = $(id);
    if (pane) pane.classList.add('hidden');
  });
  const pconn2 = $('pane-connectors');
  if (pconn2) pconn2.classList.add('hidden');
  if (mode === 'swarm') startSwarmAutoRefresh();
  return mode;
}

export function setupModeSwitch() {
  $('mode-chat').addEventListener('click', () => setMode('chat', true));
  $('mode-swarm').addEventListener('click', () => setMode('swarm', true));
}

/* expose for main.js / FlintsTest */
export { state };
