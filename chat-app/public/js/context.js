/* ============================================================
   Flint Chat — Context popover (A5 + B6 skills) — stack icon
   ============================================================ */
import { api, jsonOpts } from './api.js';
import { state } from './state.js';
import { $, el, toast } from './util.js';
import { loadSkills, buildSkillPicker, getSkillById, skillsAvailable } from './skills.js';
import { loadConnectors, onConnectorsChanged, getConnectors, getConnectorById, statusDot, connectorsAvailable, getConnectorsUnavailable } from './connectors.js';

export function setupContextPopover() {
  const pop = $('context-popover');
  $('btn-context').addEventListener('click', (e) => {
    e.stopPropagation();
    const show = pop.classList.contains('hidden');
    if (show) {
      renderContextPopover();
      pop.classList.remove('hidden');
    } else {
      pop.classList.add('hidden');
    }
  });

  $('ctx-project').addEventListener('change', async (e) => {
    const projectId = e.target.value || null;
    if (state.currentChat) {
      try {
        await api('/api/chats/' + state.currentChat.id, jsonOpts('PUT', { projectId }));
        state.currentChat.projectId = projectId;
        const full = await api('/api/chats/' + state.currentChat.id);
        state.currentChat = full.chat;
      } catch (err) {
        // ignore; refresh below
      }
    } else {
      // sets it for the next new chat
      state.selectedProjectId = projectId;
    }
    renderContextPopover();
    updateStackDot();
  });

  $('ctx-open-project').addEventListener('click', () => {
    const projectId = $('ctx-project').value;
    if (!projectId) return;
    pop.classList.add('hidden');
    import('./projects.js').then((m) => m.openProjectView(projectId));
  });

  document.addEventListener('click', (e) => {
    if (!pop.classList.contains('hidden') &&
        !pop.contains(e.target) && e.target.id !== 'btn-context') {
      pop.classList.add('hidden');
    }
  });
}

function renderContextPopover() {
  const select = $('ctx-project');
  const currentId = state.currentChat ? state.currentChat.projectId : state.selectedProjectId;
  select.textContent = '';
  const none = document.createElement('option');
  none.value = '';
  none.textContent = 'No project';
  select.appendChild(none);
  state.projects.forEach((p) => {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name;
    select.appendChild(opt);
  });
  select.value = currentId || '';

  const summary = $('ctx-project-summary');
  const openBtn = $('ctx-open-project');
  if (currentId) {
    const p = state.projects.find((x) => x.id === currentId);
    // fetch files count + token estimate
    (async () => {
      try {
        const data = await api('/api/projects/' + currentId);
        const files = (data.project && data.project.files) || [];
        const skills = (data.project && data.project.skills) || [];
        const n = files.length;
        const tokens = files.reduce((acc, f) => acc + ((f.content || '').length / 4), 0);
        const tokTxt = tokens >= 1000 ? '~' + Math.round(tokens / 1000) + 'k tokens' : '~' + Math.round(tokens) + ' tokens';
        const skillTxt = skills.length ? ' · ' + skills.length + ' skill' + (skills.length === 1 ? '' : 's') : '';
        summary.textContent = (n === 1 ? '1 file' : n + ' files') + ' · ' + tokTxt + skillTxt;
      } catch (e) {
        summary.textContent = p ? p.name : '';
      }
    })();
    openBtn.classList.remove('hidden');
  } else {
    summary.textContent = '';
    openBtn.classList.add('hidden');
  }
  renderCtxSkills(currentId);
  setupConnectorsSubscription();
  renderCtxConnectors(currentId);
}

/* ---------------- Skills section (B6) ---------------- */

function renderCtxSkills(projectId) {
  const wrap = $('ctx-skills');
  if (!wrap) return;
  wrap.textContent = '';
  const placeholder = $('ctx-skills-placeholder');
  if (!placeholder) return;
  placeholder.classList.add('hidden');

  const chat = state.currentChat;
  const chatSkills = (chat && (chat.skills || [])) || [];
  const projSkills = [];

  (async () => {
    // project skills from the project record (locked chips)
    if (projectId) {
      try {
        const data = await api('/api/projects/' + projectId);
        const list = (data.project && data.project.skills) || [];
        projSkills.push(...list);
      } catch (e) { /* keep empty */ }
    }
    await loadSkills({ silent: true });

    const nothingToShow = !skillsAvailable() && !projSkills.length && !chatSkills.length;
    if (nothingToShow) {
      // re-show the "No skills yet" / unavailable placeholder from the popover
      placeholder.classList.remove('hidden');
      if (!skillsAvailable()) placeholder.textContent = 'Skills are not available yet';
      return;
    }
    placeholder.classList.add('hidden');

    // locked chips from the project
    if (projSkills.length) {
      const lockRow = document.createElement('div');
      lockRow.className = 'ctx-skills-locked';
      projSkills.forEach((id) => {
        const s = getSkillById(id);
        const chip = document.createElement('span');
        chip.className = 'ctx-skill-chip locked';
        chip.textContent = (s && s.name) || id;
        chip.title = 'from project';
        lockRow.appendChild(chip);
      });
      wrap.appendChild(lockRow);
    }

    // per-chat picker
    const pickerLabel = document.createElement('div');
    pickerLabel.className = 'ctx-skills-label dim';
    pickerLabel.textContent = 'Extra for this chat';
    wrap.appendChild(pickerLabel);
    if (skillsAvailable()) {
      const pickerBox = document.createElement('div');
      pickerBox.className = 'ctx-skills-picker';
      buildSkillPicker(pickerBox, {
        // always pass the live chat skills; after a toggle we update
        // state.currentChat immediately so a re-render keeps the tick
        checked: (state.currentChat && Array.isArray(state.currentChat.skills)) ? state.currentChat.skills : [],
        onToggle: async (checkedIds) => {
          if (!state.currentChat) return;
          // optimistic: keep the UI consistent even if the save fails
          state.currentChat.skills = checkedIds.slice();
          updateStackDot();
          try {
            await api('/api/chats/' + state.currentChat.id, jsonOpts('PUT', { skills: checkedIds }));
            const full = await api('/api/chats/' + state.currentChat.id);
            state.currentChat = full.chat;
            updateStackDot();
          } catch (e) {
            toast('Could not update chat skills: ' + e.message, true);
            renderCtxSkills(projectId);
          }
        }
      });
      wrap.appendChild(pickerBox);
    }
  })();
}

/* ---------------- Connectors section (C3) ---------------- */
let ctxConnInited = false;
function setupConnectorsSubscription() {
  if (ctxConnInited) return;
  ctxConnInited = true;
  onConnectorsChanged(() => {
    if (!$('context-popover').classList.contains('hidden')) {
      const currentId = state.currentChat ? state.currentChat.projectId : state.selectedProjectId;
      renderCtxConnectors(currentId);
    }
  });
}

function renderCtxConnectors(projectId) {
  const wrap = $('ctx-connectors');
  const placeholder = $('ctx-connectors-placeholder');
  if (!wrap || !placeholder) return;
  wrap.textContent = '';
  const chat = state.currentChat;
  const chatConns = (chat && (Array.isArray(chat.connectors) ? chat.connectors : [])) || [];
  const projConnsIds = [];
  (async () => {
    if (projectId) {
      try {
        const data = await api('/api/projects/' + projectId);
        const list = (data.project && data.project.connectors) || [];
        projConnsIds.push(...list);
      } catch (e) { /* keep empty */ }
    }
    if (!connectorsAvailable() && !getConnectorsUnavailable()) await loadConnectors({ silent: true });
    placeholder.classList.add('hidden');
    const allIds = new Set([...projConnsIds, ...chatConns]);
    if (!allIds.size) {
      placeholder.textContent = getConnectorsUnavailable() ? 'Connectors are not available yet' : 'No connectors yet';
      placeholder.classList.remove('hidden');
      return;
    }
    if (projConnsIds.length) {
      const lockRow = el('div', { class: 'ctx-skills-locked' });
      projConnsIds.forEach((id) => {
        const c = getConnectorById(id);
        const chip = el('span', { class: 'ctx-skill-chip locked' });
        chip.appendChild(statusDot(c));
        chip.appendChild(document.createTextNode(' ' + ((c && c.name) || id)));
        chip.title = 'from project';
        lockRow.appendChild(chip);
      });
      wrap.appendChild(lockRow);
    }
    if (getConnectorsUnavailable()) return;
    const label = el('div', { class: 'ctx-skills-label dim', text: 'Extra for this chat' });
    wrap.appendChild(label);
    const box = el('div', { class: 'ctx-skills-picker' });
    getConnectors().forEach((c) => {
      const rowEl = el('label', { class: 'skill-picker-row' });
      rowEl.appendChild(statusDot(c));
      const cb = el('input', { type: 'checkbox', checked: chatConns.includes(c.id) });
      cb.addEventListener('change', () => toggleChatConnector(c.id, cb.checked, projectId));
      rowEl.appendChild(cb);
      rowEl.appendChild(el('span', { class: 'skill-picker-name', text: ' ' + (c.name || c.id) }));
      box.appendChild(rowEl);
    });
    wrap.appendChild(box);
  })();
}

async function toggleChatConnector(id, checked, projectId) {
  if (!state.currentChat) return;
  try {
    const list = (state.currentChat.connectors || []).slice();
    const i = list.indexOf(id);
    if (checked && i < 0) list.push(id);
    if (!checked && i >= 0) list.splice(i, 1);
    await api('/api/chats/' + state.currentChat.id, jsonOpts('PUT', { connectors: list }));
    const full = await api('/api/chats/' + state.currentChat.id);
    state.currentChat = full.chat;
    updateStackDot();
    renderCtxConnectors(projectId);
  } catch (e) {
    toast('Could not update connectors: ' + e.message, true);
  }
}

/** accent dot + count badge on the stack icon */
export function updateStackDot() {
  const has = !!(state.currentChat && state.currentChat.projectId) || !!state.selectedProjectId;
  $('btn-context').classList.toggle('has-project', has);
  const chat = state.currentChat;
  const skills = (chat && (chat.skills || (chat.effectiveSkills || []))) || [];
  const conns = (chat && (Array.isArray(chat.connectors) ? chat.connectors : (chat.effectiveConnectors || []))) || [];
  const total = skills.length + conns.length;
  const badge = $('ctx-badge');
  if (total) {
    badge.textContent = total > 99 ? '99+' : String(total);
    badge.classList.remove('hidden');
  } else {
    badge.classList.add('hidden');
    badge.textContent = '';
  }
}
