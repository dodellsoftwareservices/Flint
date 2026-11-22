/* ============================================================
   Flint Chat — project view + create-project modal
   ============================================================ */
import { api, jsonOpts } from './api.js';
import { state } from './state.js';
import { $, toast, fmtBytes, el } from './util.js';
import { populateModelSelect } from './models.js';
import { loadProjects, loadChats, renderProjects, setPageView, closePageView } from './sidebar.js';
import { confirmDialog } from './dialog.js';
import { loadSkills, buildSkillPicker, getSkillById, skillsAvailable } from './skills.js';
import { loadConnectors, getConnectors, getConnectorById, statusDot, connectorsAvailable, getConnectorsUnavailable } from './connectors.js';

export async function openProjectView(id) {
  document.dispatchEvent(new Event('flint:close-popovers'));
  try {
    const data = await api('/api/projects/' + id);
    state.editingProject = data.project;
    state.pendingProjectFiles = (data.project.files || []).slice().map((f) => {
      const kind = fileKind(f);
      return {
        ...f,
        kind,
        objectUrl: kind === 'image' ? (f.dataUrl || null) : null,
        enabled: f.enabled !== false
      };
    });
    // staged new image files keep their object URL
    state.pendingProjectFiles.forEach((f) => {
      if (f.id && f.id.startsWith('new-') && f.objectUrl) {
        try { URL.revokeObjectURL(f.objectUrl); } catch (e) { /* ignore */ }
      }
    });
    $('pane-project').classList.remove('hidden');
    $('pane-chat').classList.add('hidden');
    $('pane-skills').classList.add('hidden');
    $('btn-back').classList.remove('hidden');
    $('pv-heading').textContent = data.project.name;
    setPageView('project', data.project.name || 'Project');
    $('pv-name').value = data.project.name || '';
    $('pv-instructions').value = data.project.instructions || '';
    $('pv-group').value = data.project.group || '';
    populateGroupSuggestions();
    populateModelSelect($('pv-model'), data.project.model || '', true);
    renderProjectFiles();
    renderPvTokens();
    renderProjectSkills();
    renderProjectConnectors();
    renderCtxMeter(data.project);
  } catch (e) {
    toast('Could not open project: ' + e.message, true);
  }
}

function populateGroupSuggestions() {
  const dl = $('pv-group-list');
  if (!dl) return;
  dl.textContent = '';
  const groups = Array.from(new Set(state.projects.map((p) => (p.group || '').trim()).filter(Boolean)));
  groups.forEach((g) => {
    const opt = document.createElement('option');
    opt.value = g;
    dl.appendChild(opt);
  });
}

export function closeProjectView() {
  if ($('pane-project').classList.contains('hidden')) return;
  $('pane-project').classList.add('hidden');
  $('pane-chat').classList.remove('hidden');
  if ($('pane-skills').classList.contains('hidden')) $('btn-back').classList.add('hidden');
  state.editingProject = null;
  closePageView();
}

function fileKind(f) {
  const mime = (f.mime || f.kind || '').toLowerCase();
  const name = (f.name || '').toLowerCase();
  if (mime.startsWith('image/') || /^\.(png|jpe?g|webp|gif)$/.test(name)) return 'image';
  if (mime === 'application/pdf' || name.endsWith('.pdf')) return 'pdf';
  return 'text';
}

function renderProjectFiles() {
  const listEl = $('pv-files-list');
  listEl.textContent = '';
  $('pv-files-count').textContent = state.pendingProjectFiles.length ? '(' + state.pendingProjectFiles.length + ')' : '';
  const emptyEl = $('pv-files-empty');
  if (emptyEl) emptyEl.classList.toggle('show', state.pendingProjectFiles.length === 0);
  state.pendingProjectFiles.forEach((f, idx) => {
    const row = document.createElement('div');
    row.className = 'pv-file' + (f.enabled === false ? ' off' : '');
    const kind = fileKind(f);
    if (kind === 'image' && f.objectUrl) {
      const img = document.createElement('img');
      img.className = 'pv-file-thumb';
      img.src = f.objectUrl;
      img.alt = f.name || 'file';
      row.appendChild(img);
    } else {
      const icon = document.createElement('span');
      icon.className = 'pv-file-kind k-' + kind;
      icon.textContent = kind === 'pdf' ? 'PDF' : kind === 'image' ? 'IMG' : 'TXT';
      row.appendChild(icon);
    }
    const name = document.createElement('span');
    name.className = 'pv-file-name';
    name.textContent = f.name || f.id;
    const size = document.createElement('span');
    size.className = 'pv-file-size';
    size.textContent = fmtBytes(f.bytes != null ? f.bytes : (f.content || '').length);
    const toggle = document.createElement('label');
    toggle.className = 'pv-file-toggle';
    toggle.title = f.enabled === false ? 'Disabled files stay out of context' : 'File is included in context';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = f.enabled !== false;
    cb.addEventListener('change', async () => {
      const next = cb.checked;
      f.enabled = next;
      renderProjectFiles();
      renderPvTokens();
      if (state.editingProject && f.id && !f.id.startsWith('new-')) {
        try {
          await api('/api/projects/' + state.editingProject.id + '/files/' + f.id, jsonOpts('PUT', { enabled: next }));
        } catch (e) {
          f.enabled = !next;
          renderProjectFiles();
          renderPvTokens();
          toast('Could not update file: ' + e.message, true);
        }
      }
    });
    toggle.appendChild(cb);
    toggle.appendChild(document.createTextNode('on'));
    const rm = document.createElement('button');
    rm.className = 'pv-file-remove';
    rm.textContent = 'Remove';
    rm.addEventListener('click', async () => {
      if (!state.editingProject) return;
      if (f.id && f.id.startsWith('new-')) {
        state.pendingProjectFiles.splice(idx, 1);
        revokeFileObject(f);
        renderProjectFiles();
        renderPvTokens();
      } else {
        try {
          await api('/api/projects/' + state.editingProject.id + '/files/' + f.id, { method: 'DELETE' });
          state.pendingProjectFiles.splice(idx, 1);
          revokeFileObject(f);
          renderProjectFiles();
          renderPvTokens();
        } catch (e) {
          toast('Could not remove file: ' + e.message, true);
        }
      }
    });
    row.appendChild(name);
    row.appendChild(size);
    row.appendChild(toggle);
    row.appendChild(rm);
    listEl.appendChild(row);
  });
}

function revokeFileObject(f) {
  if (f && f.objectUrl) {
    try { URL.revokeObjectURL(f.objectUrl); } catch (e) { /* ignore */ }
    f.objectUrl = null;
  }
}

function renderPvTokens() {
  const chars = state.pendingProjectFiles.reduce((acc, f) => acc + (f.content || '').length, 0) +
                ($('pv-instructions').value || '').length;
  $('pv-tokens').textContent = Math.round(chars / 4) + ' tokens (approx.)';
  renderCtxMeter(null);
}

/**
 * Context meter: project context tokens vs the model's context_length.
 * var(--accent) normally, var(--cyan) above 50%, var(--red) above 90%,
 * with the numbers as text. Graceful: no context_length => hidden.
 */
function renderCtxMeter(project) {
  const host = $('pv-ctx-meter');
  if (!host) return;
  host.textContent = '';
  const p = project || state.editingProject;
  const files = Array.isArray(state.pendingProjectFiles) ? state.pendingProjectFiles : [];
  const chars = files.reduce((acc, f) => {
    if (f.enabled === false) return acc;
    return acc + (f.content || '').length + ((f.kind === 'image' || f.kind === 'pdf') ? 0 : 0);
  }, 0) + (($('pv-instructions') && $('pv-instructions').value) || '').length;
  const tokens = Math.round(chars / 4);
  const modelId = (p && p.model) || $('pv-model').value || state.currentModel || state.settings.defaultModel;
  const model = state.models.find((m) => m.id === modelId) || null;
  const limit = model && model.context_length;
  if (!limit) {
    host.classList.add('hidden');
    return;
  }
  host.classList.remove('hidden');
  const frac = Math.min(1, tokens / limit);
  const cls = frac > 0.9 ? 'over' : frac > 0.5 ? 'warn' : '';
  const track = document.createElement('div');
  track.className = 'pv-ctx-track';
  const fill = document.createElement('div');
  fill.className = 'pv-ctx-fill' + (cls ? ' ' + cls : '');
  fill.style.width = Math.max(0.5, Math.round(frac * 1000) / 10) + '%';
  track.appendChild(fill);
  const label = document.createElement('div');
  label.className = 'pv-ctx-label';
  const limTxt = limit >= 1000 ? Math.round(limit / 1000) + 'k' : String(limit);
  const tokTxt = tokens >= 1000 ? Math.round(tokens / 1000) + 'k' : String(tokens);
  label.appendChild(document.createTextNode('Context '));
  const b = document.createElement('b');
  b.className = cls;
  b.textContent = tokTxt + ' / ' + limTxt + ' tokens (' + Math.round(frac * 100) + '%)';
  label.appendChild(b);
  host.appendChild(track);
  host.appendChild(label);
}

/* ---------------- project skills (B6) ---------------- */

let pvSkillsCache = []; // project's attached skills (ids)
let pvSkillPickerOpen = false;

/** source of truth for the project's selected skills: persist into the
 *  editing-project object so re-renders (picker filter, open/close) never
 *  discard a tick — the old code reset the cache from
 *  state.editingProject.skills on every render, so a fresh tick was lost
 *  the moment buildSkillPicker re-rendered. */
function getPvSkills() {
  return (state.editingProject && Array.isArray(state.editingProject.skills)) ? state.editingProject.skills : [];
}
function setPvSkills(list) {
  pvSkillsCache = list.slice();
  if (state.editingProject) state.editingProject.skills = list.slice();
}

function renderProjectSkills() {
  const listEl = $('pv-skills-list');
  listEl.textContent = '';
  const ids = getPvSkills();
  if (pvSkillsCache.length !== ids.length || pvSkillsCache.some((x, i) => x !== ids[i])) {
    pvSkillsCache = ids.slice();
  }
  $('pv-skills-count').textContent = ids.length ? '(' + ids.length + ')' : '';

  const skillSizeChars = ids.reduce((acc, id) => {
    const s = getSkillById(id);
    return acc + (s && s.bytes ? s.bytes : 0);
  }, 0);
  const skillTokens = Math.round(skillSizeChars / 4);
  // combined size: files + instructions + skills (chars/4)
  const chars = state.pendingProjectFiles.reduce((acc, f) => acc + (f.content || '').length, 0) +
                ($('pv-instructions').value || '').length;
  const totalTokens = Math.round(chars / 4) + skillTokens;
  $('pv-tokens').textContent = totalTokens + ' tokens (approx.)' + (skillTokens ? ' · ' + skillTokens + ' from skills' : '');
  if (skillTokens > 60000) {
    const warn = document.createElement('div');
    warn.className = 'pv-skill-warn';
    warn.textContent = 'Over the 60k skills budget';
    listEl.appendChild(warn);
  }

  if (!ids.length) {
    const div = document.createElement('div');
    div.className = 'dim';
    div.style.padding = '4px 2px';
    div.style.fontSize = '12.5px';
    div.textContent = 'No skills attached.';
    listEl.appendChild(div);
  } else {
    ids.forEach((id) => {
      const s = getSkillById(id);
      const chip = document.createElement('span');
      chip.className = 'pv-skill-chip';
      chip.textContent = (s && s.name) || id;
      chip.title = (s && s.name) || id;
      const x = document.createElement('button');
      x.type = 'button';
      x.className = 'pv-skill-remove';
      x.textContent = '×';
      x.title = 'Remove';
      x.addEventListener('click', () => {
        const list = pvSkillsCache.slice();
        const i = list.indexOf(id);
        if (i >= 0) list.splice(i, 1);
        setPvSkills(list);
        renderProjectSkills();
      });
      chip.appendChild(x);
      listEl.appendChild(chip);
    });
  }
  renderSkillPicker(listEl);
}

function renderSkillPicker(listEl) {
  const picker = $('pv-skills-picker');
  if (!picker) return;
  if (pvSkillPickerOpen) {
    picker.classList.remove('hidden');
    buildSkillPicker($('pv-skills-picker-list'), {
      checked: pvSkillsCache,
      onToggle: (checkedIds) => {
        setPvSkills(checkedIds);
        renderProjectSkills();
      }
    });
  } else {
    picker.classList.add('hidden');
  }
}

function togglePvSkillPicker() {
  pvSkillPickerOpen = !pvSkillPickerOpen;
  renderProjectSkills();
}

/* ---------------- project connectors (C3) ---------------- */

let pvConnsCache = [];       // project's attached connectors (ids)
let pvConnPickerOpen = false;

function renderProjectConnectors() {
  const listEl = $('pv-connectors-list');
  if (!listEl) return;
  listEl.textContent = '';
  const ids = (state.editingProject && Array.isArray(state.editingProject.connectors)) ? state.editingProject.connectors : [];
  if (pvConnsCache.length !== ids.length || pvConnsCache.some((x, i) => x !== ids[i])) {
    pvConnsCache = ids.slice();
  }
  $('pv-connectors-count').textContent = ids.length ? '(' + ids.length + ')' : '';

  if (!connectorsAvailable()) loadConnectors({ silent: true });
  if (!ids.length) {
    const div = el('div', { class: 'dim', style: { padding: '4px 2px', fontSize: '12px' }, text: 'No connectors attached.' });
    listEl.appendChild(div);
  } else {
    ids.forEach((id) => {
      const c = getConnectorById(id);
      const chip = el('span', { class: 'pv-skill-chip' });
      chip.appendChild(statusDot(c));
      chip.appendChild(document.createTextNode(' ' + ((c && c.name) || id)));
      chip.title = (c && c.name) || id;
      const x = el('button', { type: 'button', class: 'pv-skill-remove', text: '×', title: 'Remove' });
      x.addEventListener('click', () => {
        const list = pvConnsCache.slice();
        const i = list.indexOf(id);
        if (i >= 0) list.splice(i, 1);
        pvConnsCache = list;
        if (state.editingProject) state.editingProject.connectors = list.slice();
        renderProjectConnectors();
      });
      chip.appendChild(x);
      listEl.appendChild(chip);
    });
  }
  renderConnPicker(listEl);
}

function renderConnPicker() {
  const picker = $('pv-connectors-picker');
  if (!picker) return;
  if (pvConnPickerOpen) {
    picker.classList.remove('hidden');
    const box = $('pv-connectors-picker-list');
    box.textContent = '';
    const conns = getConnectors();
    if (!conns.length) {
      box.appendChild(el('div', { class: 'dim', text: getConnectorsUnavailable() ? 'Connectors are not available yet' : 'No connectors to add' }));
      return;
    }
    conns.forEach((c) => {
      const rowEl = el('label', { class: 'skill-picker-row' });
      rowEl.appendChild(statusDot(c));
      const cb = el('input', { type: 'checkbox', checked: pvConnsCache.includes(c.id) });
      cb.addEventListener('change', () => {
        const set = new Set(pvConnsCache);
        if (cb.checked) set.add(c.id); else set.delete(c.id);
        pvConnsCache = Array.from(set);
        if (state.editingProject) state.editingProject.connectors = pvConnsCache.slice();
        renderProjectConnectors();
      });
      rowEl.appendChild(cb);
      rowEl.appendChild(el('span', { class: 'skill-picker-name', text: ' ' + (c.name || c.id) }));
      box.appendChild(rowEl);
    });
  } else {
    picker.classList.add('hidden');
  }
}

function togglePvConnPicker() {
  if (!connectorsAvailable()) loadConnectors({ silent: true });
  pvConnPickerOpen = !pvConnPickerOpen;
  renderProjectConnectors();
}

async function addFilesFromInput(fileList) {
  if (!fileList || !fileList.length) return;
  const notices = [];
  for (const file of fileList) {
    if (file.size > 1024 * 1024) {
      notices.push('Skipped "' + file.name + '" (larger than 1 MB)');
      continue;
    }
    const kind = guessProjectFileKind(file);
    if (kind === 'image' || kind === 'pdf') {
      let dataUrl = null;
      try {
        dataUrl = await readAsDataUrl(file);
      } catch (e) {
        notices.push('Could not read "' + file.name + '"');
        continue;
      }
      state.pendingProjectFiles.push({
        id: 'new-' + crypto.randomUUID(),
        name: file.name,
        mime: file.type || (kind === 'pdf' ? 'application/pdf' : 'application/octet-stream'),
        kind,
        bytes: file.size,
        dataUrl,
        objectUrl: kind === 'image' ? URL.createObjectURL(file) : null,
        enabled: true
      });
      continue;
    }
    let text;
    try {
      text = await file.text();
    } catch (e) {
      notices.push('Could not read "' + file.name + '"');
      continue;
    }
    if (text.includes('\u0000')) {
      notices.push('Skipped "' + file.name + '" (contains NUL)');
      continue;
    }
    state.pendingProjectFiles.push({ id: 'new-' + crypto.randomUUID(), name: file.name, content: text, bytes: text.length, enabled: true });
  }
  renderProjectFiles();
  renderPvTokens();
  if (notices.length) toast(notices.join('\n'), true);
}

function guessProjectFileKind(file) {
  const t = (file.type || '').toLowerCase();
  const n = (file.name || '').toLowerCase();
  if (t.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/.test(n)) return 'image';
  if (t === 'application/pdf' || n.endsWith('.pdf')) return 'pdf';
  return 'text';
}

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error || new Error('read failed'));
    r.readAsDataURL(file);
  });
}

async function saveProjectView({ silent } = {}) {
  if (!state.editingProject) return;
  const id = state.editingProject.id;
  const name = $('pv-name').value.trim();
  if (!name) { toast('Name is required', true); return; }
  try {
    await api('/api/projects/' + id, jsonOpts('PUT', {
      name,
      instructions: $('pv-instructions').value,
      model: $('pv-model').value || '',
      group: $('pv-group').value.trim(),
      skills: pvSkillsCache,
      connectors: pvConnsCache
    }));
    // upload staged new files (text, or binary images/PDFs via dataBase64)
    for (const f of state.pendingProjectFiles) {
      if (f.id && f.id.startsWith('new-')) {
        if (f.kind === 'image' || f.kind === 'pdf') {
          const base64 = (f.dataUrl || '').split(',')[1] || '';
          await api('/api/projects/' + id + '/files', jsonOpts('POST', { name: f.name, mime: f.mime, dataBase64: base64, kind: f.kind }));
        } else {
          await api('/api/projects/' + id + '/files', jsonOpts('POST', { name: f.name, content: f.content }));
        }
      }
    }
    if (!silent) { toast('Project saved'); }
    state.editingProject.skills = pvSkillsCache.slice();
    state.editingProject.connectors = pvConnsCache.slice();
    state.editingProject.group = $('pv-group').value.trim();
    await loadProjects();
    await openProjectView(id);
  } catch (e) {
    toast('Could not save project: ' + e.message, true);
  }
}

async function saveProjectSkillsAndClose() {
  await saveProjectView({ silent: true });
}

async function deleteProject() {
  if (!state.editingProject) return;
  const ok = await confirmDialog('Delete project "' + state.editingProject.name + '"? Its chats will also be deleted.', { confirmLabel: 'Delete', danger: true });
  if (!ok) return;
  try {
    await api('/api/projects/' + state.editingProject.id, { method: 'DELETE' });
    if (state.selectedProjectId === state.editingProject.id) state.selectedProjectId = null;
    if (state.currentChat && state.currentChat.projectId === state.editingProject.id) {
      state.currentChat = null;
      const { renderMessages } = await import('./chat.js');
      renderMessages();
      const { updateHeader } = await import('./sidebar.js');
      updateHeader();
    }
    closeProjectView();
    await loadProjects();
    await loadChats(null);
    toast('Project deleted');
  } catch (e) {
    toast('Could not delete project: ' + e.message, true);
  }
}

export function createProjectModal() {
  $('m-pc-name').value = '';
  $('modal-project-create').classList.remove('hidden');
  setTimeout(() => $('m-pc-name').focus(), 30);
}

async function submitProjectModal() {
  const name = $('m-pc-name').value.trim();
  if (!name) { toast('Project name is required', true); return; }
  try {
    const data = await api('/api/projects', jsonOpts('POST', { name }));
    $('modal-project-create').classList.add('hidden');
    state.selectedProjectId = data.project.id;
    await loadProjects();
    await loadChats(state.selectedProjectId);
    renderProjects();
  } catch (e) {
    toast('Could not create project: ' + e.message, true);
  }
}

/* re-render the projects list after creating one (avoid circular import at
   module scope by delegating through sidebar's renderProjects) */

export function setupProjectView() {
  $('pv-save').addEventListener('click', saveProjectSkillsAndClose);
  $('pv-delete').addEventListener('click', deleteProject);
  $('pv-instructions').addEventListener('input', renderPvTokens);
  $('pv-model').addEventListener('change', renderPvTokens);
  $('pv-group').addEventListener('change', () => {
    if (!state.editingProject) return;
    const group = $('pv-group').value.trim();
    api('/api/projects/' + state.editingProject.id, jsonOpts('PUT', { group }))
      .then(() => { loadProjects(); toast('Group updated'); })
      .catch((e) => toast('Could not update group: ' + e.message, true));
  });
  $('pv-skills-add').addEventListener('click', togglePvSkillPicker);
  const pvConnAdd = $('pv-connectors-add');
  if (pvConnAdd) pvConnAdd.addEventListener('click', togglePvConnPicker);

  // create project modal
  $('m-pc-create').addEventListener('click', submitProjectModal);
  $('m-pc-cancel').addEventListener('click', () => $('modal-project-create').classList.add('hidden'));
  $('m-pc-name').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submitProjectModal();
  });

  // project drag & drop + file input
  const projectPane = $('pane-project');
  projectPane.addEventListener('dragover', (e) => {
    if (!state.editingProject) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  projectPane.addEventListener('drop', (e) => {
    if (!state.editingProject) return;
    e.preventDefault();
    addFilesFromInput(e.dataTransfer.files);
  });
  $('pv-add-files').addEventListener('click', () => $('pv-file-input').click());
  $('pv-file-input').addEventListener('change', (e) => {
    addFilesFromInput(e.target.files);
    e.target.value = '';
  });
}
