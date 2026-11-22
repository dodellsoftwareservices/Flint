/* ============================================================
   Flint Chat — Skills (B6): skills page, project skills section,
   Context popover skills, skill pickers, skill file viewer.
   ============================================================ */
import { api, jsonOpts } from './api.js';
import { state } from './state.js';
import { $, el, toast, fmtBytes } from './util.js';
import { renderMarkdown } from './markdown.js';
import { confirmDialog } from './dialog.js';

/* ---------------- state ---------------- */
let skillsCache = { skills: [], sources: [] };   // last /api/skills payload
let skillsLoaded = false;                        // true once /api/skills succeeded

/* ---------------- data ---------------- */

/** Fetch /api/skills. Graceful: 404 (backend not shipped) -> { skills: [], sources: [] }. */
export async function loadSkills({ silent } = {}) {
  try {
    const data = await api('/api/skills');
    skillsCache = {
      skills: Array.isArray(data.skills) ? data.skills : [],
      sources: Array.isArray(data.sources) ? data.sources : []
    };
    skillsLoaded = true;
  } catch (e) {
    if (!silent && e.status !== 404) toast('Could not load skills: ' + e.message, true);
    skillsCache = { skills: [], sources: [] };
    skillsLoaded = false;
  }
  return skillsCache;
}

export function skillsAvailable() {
  return skillsLoaded;
}

export function getSkills() {
  return skillsCache.skills.slice();
}

export function getSkillById(id) {
  return skillsCache.skills.find((s) => s.id === id) || null;
}

export function getSourceLabel(source) {
  const s = skillsCache.sources.find((x) => x.kind === source);
  return s ? (s.label || s.path || source) : source;
}

/** Latest sources array from GET /api/skills (path, label, kind, count). */
export function getSources() {
  return (skillsCache.sources || []).slice();
}

/* ============================================================
   SKILLS PAGE (opens in the main pane, like the project view)
   ============================================================ */

export async function openSkillsPage() {
  document.dispatchEvent(new Event('flint:close-popovers'));
  $('pane-skills').classList.remove('hidden');
  $('pane-chat').classList.add('hidden');
  $('pane-project').classList.add('hidden');
  $('btn-back').classList.remove('hidden');
  const { setPageView } = await import('./sidebar.js');
  setPageView('skills', 'Skills');
  await loadSkills();
  if (!skillsLoaded) {
    $('skills-heading').textContent = 'Skills';
    $('skills-body').textContent = '';
    $('skills-body').appendChild(el('p', { class: 'dim skills-unavailable' }, 'Skills are not available yet'));
    return;
  }
  renderSkillsPage();
}

export function closeSkillsPage() {
  if ($('pane-skills').classList.contains('hidden')) return;
  $('pane-skills').classList.add('hidden');
  $('btn-back').classList.add('hidden');
  import('./sidebar.js').then((m) => m.closePageView());
  if (!$('pane-project').classList.contains('hidden')) return;
  $('pane-chat').classList.remove('hidden');
}

function renderSkillsPage() {
  $('skills-heading').textContent = 'Skills';
  const body = $('skills-body');
  body.textContent = '';

  // page header: title + one-line description, action on the right
  const head = el('div', { class: 'page-head' });
  const headTxt = el('div', {});
  headTxt.appendChild(el('h2', { text: 'Skills' }));
  headTxt.appendChild(el('p', { class: 'page-sub', text: 'Folders of text the assistant can read — attach them to projects or chats.' }));
  head.appendChild(headTxt);
  const headActions = el('div', { class: 'page-actions' });
  headActions.appendChild(el('button', { type: 'button', class: 'primary-btn', text: 'New skill', onclick: () => openNewSkillForm() }));
  head.appendChild(headActions);
  body.appendChild(head);
  // sources + "Add folder…"
  const srcBox = el('div', { class: 'skills-sources' });
  const srcTitle = el('div', { class: 'skills-sources-title' }, 'Sources');
  srcBox.appendChild(srcTitle);
  (skillsCache.sources.length ? skillsCache.sources : []).forEach((s) => {
    const row = el('div', { class: 'skill-source-row' });
    const label = el('span', { class: 'skill-source-label' }, (s.label || s.path || s.kind) + (s.count != null ? ' · ' + s.count : ''));
    row.appendChild(label);
    if (s.kind === 'folder') {
      const rm = el('button', {
        type: 'button',
        class: 'small-btn skill-source-remove',
        text: 'Remove',
        onclick: () => removeSkillFolder(s.path)
      });
      row.appendChild(rm);
    }
    srcBox.appendChild(row);
  });
  const addWrap = el('div', { class: 'skill-source-add' });
  const input = el('input', { type: 'text', id: 'skills-add-folder', placeholder: 'Add folder…', autocomplete: 'off' });
  const addBtn = el('button', { type: 'button', class: 'small-btn', text: 'Add', onclick: () => addSkillFolder(input.value) });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') addSkillFolder(input.value); });
  addWrap.appendChild(input);
  addWrap.appendChild(addBtn);
  srcBox.appendChild(addWrap);
  body.appendChild(srcBox);

  // search box
  const search = el('input', { type: 'text', id: 'skills-search', placeholder: 'Search skills…', autocomplete: 'off' });
  search.addEventListener('input', () => renderSkillList(search.value));
  body.appendChild(search);

  // new skill button + list
  const newBtn = el('button', { type: 'button', class: 'small-btn', text: 'New skill', onclick: () => openNewSkillForm() });
  const toolbar = el('div', { class: 'skills-toolbar' }, [el('span', { id: 'skills-count', class: 'skills-count dim' }), newBtn]);
  body.appendChild(toolbar);
  const list = el('div', { id: 'skills-list', class: 'skills-list' });
  body.appendChild(list);

  renderSkillList('');
}

function renderSkillList(query) {
  const list = $('skills-list');
  if (!list) return;
  list.textContent = '';
  const q = (query || '').toLowerCase().trim();
  const list2 = skillsCache.skills.filter((s) => {
    if (!q) return true;
    return (s.name || '').toLowerCase().includes(q) || (s.description || '').toLowerCase().includes(q);
  });
  const count = $('skills-count');
  if (count) count.textContent = list2.length === 1 ? '1 skill' : list2.length + ' skills';
  if (!list2.length) {
    const box = el('div', { class: 'empty-hint' });
    box.appendChild(el('p', { text: q ? 'No skills match “' + q + '”.' : 'No skills yet — skills are folders of text the assistant can read.' }));
    if (!q) {
      box.appendChild(el('button', { type: 'button', class: 'primary-btn', text: 'New skill', onclick: () => openNewSkillForm() }));
    }
    list.appendChild(box);
    return;
  }
  // group by source, keeping the source order from the API; each group
  // header carries the skill count for that source.
  const sourceOrder = (skillsCache.sources || []).map((s) => s.kind);
  const groups = {};
  list2.forEach((s) => {
    const key = s.source || 'folder';
    (groups[key] = groups[key] || []).push(s);
  });
  const orderedKeys = Object.keys(groups).sort((a, b) => {
    const ia = sourceOrder.indexOf(a);
    const ib = sourceOrder.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
  orderedKeys.forEach((key) => {
    const label = key === 'library' ? (getSourceLabel('library') || 'Library') : (getSourceLabel(key) || key);
    const grp = el('div', { class: 'skills-group' });
    const title = el('div', { class: 'skills-group-title' });
    title.appendChild(document.createTextNode(label));
    title.appendChild(el('span', { class: 'skills-group-count', text: ' · ' + groups[key].length }));
    grp.appendChild(title);
    groups[key].forEach((s) => grp.appendChild(skillCard(s)));
    list.appendChild(grp);
  });
}

function skillCard(skill) {
  const card = el('div', { class: 'skill-card', role: 'button', tabIndex: 0 });
  const head = el('div', { class: 'skill-card-head' });
  const name = el('span', { class: 'skill-card-name', text: skill.name || skill.id, title: skill.name || skill.id });
  head.appendChild(name);
  const meta = el('span', { class: 'skill-card-meta' });
  const size = el('span', { class: 'skill-card-size dim', text: fmtBytes(skill.bytes) });
  meta.appendChild(size);
  if (skill.fileCount != null) {
    meta.appendChild(document.createTextNode(' · '));
    meta.appendChild(el('span', { class: 'skill-card-files dim', text: skill.fileCount + ' file' + (skill.fileCount === 1 ? '' : 's') }));
  }
  head.appendChild(meta);
  card.appendChild(head);
  const desc = el('div', { class: 'skill-card-desc', text: skill.description || '' });
  card.appendChild(desc);
  const badge = el('span', { class: 'skill-source-badge', text: skill.source === 'library' ? 'library' : 'folder' });
  card.appendChild(badge);
  card.addEventListener('click', () => openSkillDetail(skill.id));
  card.addEventListener('keydown', (e) => { if (e.key === 'Enter') openSkillDetail(skill.id); });
  return card;
}

/* ---------------- skill detail ---------------- */

export async function openSkillDetail(id) {
  try {
    const data = await api('/api/skills/' + id);
    const skill = data.skill || null;
    if (!skill) { toast('Skill not found', true); return; }
    const body = $('skills-body');
    body.textContent = '';
    body.appendChild(el('button', { type: 'button', class: 'small-btn', text: '← Back to skills', onclick: () => renderSkillsPage() }));

    const head = el('div', { class: 'skill-detail-head' });
    head.appendChild(el('h3', { text: skill.name || skill.id }));
    const actions = el('div', { class: 'skill-detail-actions' });
    if (skill.source === 'library') {
      actions.appendChild(el('button', { type: 'button', class: 'small-btn', text: 'Edit', onclick: () => openEditSkillForm(skill) }));
      actions.appendChild(el('button', { type: 'button', class: 'danger-btn', text: 'Delete', onclick: () => deleteSkill(skill) }));
    } else {
      actions.appendChild(el('button', { type: 'button', class: 'small-btn', text: 'Copy to library', onclick: () => copySkillToLibrary(skill) }));
    }
    head.appendChild(actions);
    body.appendChild(head);

    if (skill.description) body.appendChild(el('p', { class: 'dim', text: skill.description }));

    if (skill.body) {
      const md = renderMarkdown(skill.body);
      md.className = 'md-body skill-body';
      body.appendChild(md);
      // Relative markdown links inside SKILL.md point at other files in the
      // skill folder. Open them in the side panel via the file endpoint
      // instead of navigating (the base URL is the app root, so without this
      // a relative href would 404 or leave the app). External links open in
      // the OS browser.
      interceptSkillLinks(md, skill.id);
    }

    // file list
    const files = Array.isArray(skill.files) ? skill.files : [];
    if (files.length) {
      const filesTitle = el('div', { class: 'skills-files-title' }, 'Files (' + files.length + ')');
      body.appendChild(filesTitle);
      const fileList = el('div', { class: 'skill-files-list' });
      files.forEach((f) => {
        const row = el('div', { class: 'skill-file-row', role: 'button', tabIndex: 0, title: f });
        row.appendChild(el('span', { class: 'skill-file-name', text: f }));
        row.addEventListener('click', () => openSkillFile(skill.id, f));
        row.addEventListener('keydown', (e) => { if (e.key === 'Enter') openSkillFile(skill.id, f); });
        fileList.appendChild(row);
      });
      body.appendChild(fileList);
    } else {
      body.appendChild(el('div', { class: 'dim skills-none' }, 'No files in this skill'));
    }
  } catch (e) {
    toast('Could not open skill: ' + e.message, true);
  }
}

async function openSkillFile(skillId, path) {
  try {
    const data = await api('/api/skills/' + skillId + '/file?path=' + encodeURIComponent(path));
    const wrap = $('skills-body');
    wrap.textContent = '';
    wrap.appendChild(el('button', { type: 'button', class: 'small-btn', text: '← Back to skill', onclick: () => openSkillDetail(skillId) }));
    wrap.appendChild(el('div', { class: 'skill-file-path', text: path }));
    const pre = el('pre', { class: 'skill-file-content' });
    pre.textContent = data.content == null ? '' : String(data.content);
    wrap.appendChild(pre);
  } catch (e) {
    toast('Could not read file: ' + e.message, true);
  }
}

/**
 * Wire click handling for the links inside a rendered SKILL.md body:
 * - relative hrefs (no scheme, not starting with /, # or mailto) open the
 *   linked file in the side panel via GET /api/skills/:id/file?path=…;
 * - everything else (http(s), anchors) falls through to the default
 *   behaviour (external links open via flintNative.openExternal / new tab).
 */
function interceptSkillLinks(md, skillId) {
  md.addEventListener('click', (e) => {
    const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    const href = a.getAttribute('href') || '';
    const isRelative = !/^[a-z][a-z0-9+.-]*:/i.test(href) && !href.startsWith('#') && !href.startsWith('//') && !href.startsWith('mailto:') && !href.startsWith('tel:');
    if (isRelative) {
      e.preventDefault();
      e.stopPropagation();
      const path = decodeURIComponent(href.split('#')[0].split('?')[0]);
      if (path) openSkillFile(skillId, path);
      return;
    }
    // external link: prefer the desktop shell when present
    if (!href.startsWith('#') && !href.startsWith('mailto:') && !href.startsWith('tel:')) {
      e.preventDefault();
      e.stopPropagation();
      import('./native.js').then((n) => n.openExternal(href)).catch(() => {});
    }
  });
}

function openNewSkillForm() {
  openSkillForm(null);
}

function openEditSkillForm(skill) {
  openSkillForm(skill);
}

function openSkillForm(skill) {
  const body = $('skills-body');
  body.textContent = '';
  body.appendChild(el('button', { type: 'button', class: 'small-btn', text: '← Back to skills', onclick: () => renderSkillsPage() }));
  body.appendChild(el('h3', { text: skill ? 'Edit skill' : 'New skill' }));

  const nameInput = el('input', { type: 'text', id: 'skill-form-name', value: skill ? skill.name : '', placeholder: 'Skill name', autocomplete: 'off' });
  const descInput = el('input', { type: 'text', id: 'skill-form-desc', value: skill ? (skill.description || '') : '', placeholder: 'Short description (one line)', autocomplete: 'off' });
  const bodyTA = el('textarea', { id: 'skill-form-body', rows: 12, placeholder: '# Skill name\n\nDescribe what the skill does and how to use it.\n\n## Instructions\n\n...' });
  if (skill && skill.body) bodyTA.value = skill.body;

  body.appendChild(el('label', { for: 'skill-form-name', text: 'Name' }));
  body.appendChild(nameInput);
  body.appendChild(el('label', { for: 'skill-form-desc', text: 'Description' }));
  body.appendChild(descInput);
  body.appendChild(el('label', { for: 'skill-form-body', text: 'Body (Markdown)' }));
  body.appendChild(bodyTA);
  body.appendChild(el('div', { class: 'skill-form-actions' }, [
    el('button', {
      type: 'button',
      class: 'primary-btn',
      text: skill ? 'Save' : 'Create',
      onclick: () => saveSkillForm(skill, nameInput, descInput, bodyTA)
    }),
    el('button', { type: 'button', class: 'small-btn', text: 'Cancel', onclick: () => renderSkillsPage() })
  ]));
}

async function saveSkillForm(skill, nameInput, descInput, bodyTA) {
  const name = nameInput.value.trim();
  const description = descInput.value.trim();
  const body = bodyTA.value;
  if (!name) { toast('Name is required', true); return; }
  try {
    if (skill) {
      await api('/api/skills/' + skill.id, jsonOpts('PUT', { name, description, body }));
      toast('Skill saved');
    } else {
      await api('/api/skills', jsonOpts('POST', { name, description, body }));
      toast('Skill created');
    }
    await loadSkills({ silent: true });
    renderSkillsPage();
  } catch (e) {
    toast('Could not save skill: ' + e.message, true);
  }
}

async function deleteSkill(skill) {
  const ok = await confirmDialog('Delete skill "' + (skill.name || skill.id) + '"?', { confirmLabel: 'Delete', danger: true });
  if (!ok) return;
  try {
    await api('/api/skills/' + skill.id, { method: 'DELETE' });
    toast('Skill deleted');
    await loadSkills({ silent: true });
    renderSkillsPage();
  } catch (e) {
    toast('Could not delete skill: ' + e.message, true);
  }
}

async function copySkillToLibrary(skill) {
  try {
    const data = await api('/api/skills/import', jsonOpts('POST', { path: skill.folder }));
    toast('Copied "' + (data.skill && data.skill.name) + '" to library');
    await loadSkills({ silent: true });
    renderSkillsPage();
  } catch (e) {
    toast('Could not copy skill: ' + e.message, true);
  }
}

/* ---------------- skill folders (settings) ---------------- */

async function addSkillFolder(path) {
  const p = (path || '').trim();
  if (!p) return;
  try {
    const folders = (state.settings.skillFolders || []).concat([p]);
    state.settings = await api('/api/settings', jsonOpts('PUT', { skillFolders: folders }));
    toast('Folder added');
    await loadSkills();
    renderSkillsPage();
  } catch (e) {
    toast('Could not add folder: ' + e.message, true);
  }
}

async function removeSkillFolder(path) {
  try {
    const folders = (state.settings.skillFolders || []).filter((f) => f !== path);
    state.settings = await api('/api/settings', jsonOpts('PUT', { skillFolders: folders }));
    toast('Folder removed');
    await loadSkills();
    renderSkillsPage();
  } catch (e) {
    toast('Could not remove folder: ' + e.message, true);
  }
}

/* ============================================================
   PICKERS (searchable checkbox list of skills)
   ============================================================ */

/**
 * Build a searchable checkbox list. onToggle(checkedIds) fires on every change.
 * Returns the container element.
 *
 * The checkbox set is tracked in a live mutable Set so that re-renders
 * (search filtering, caller re-renders) never revert to a stale snapshot:
 * previously `checked` was captured once and every change handler closed
 * over it, so ticking a skill and then typing in the search box erased the
 * tick. Callers that want the selection to survive re-render must also
 * keep their own source of truth up to date in onToggle.
 */
export async function buildSkillPicker(container, opts = {}) {
  const { checked = [], onToggle = () => {}, placeholder = 'No skills yet' } = opts;
  const selected = new Set(checked); // live set; mutated on every toggle
  const identity = (list) => Array.from(new Set(list)); // dedupe but keep order
  container.textContent = '';
  await loadSkills({ silent: true });
  if (!skillsLoaded) {
    container.appendChild(el('div', { class: 'ctx-placeholder dim', text: 'Skills are not available yet' }));
    return container;
  }
  const input = el('input', { type: 'text', placeholder: 'Search skills…', autocomplete: 'off' });
  const listEl = el('div', { class: 'skill-picker-list' });
  const render = () => {
    const q = (input.value || '').toLowerCase().trim();
    listEl.textContent = '';
    const filtered = skillsCache.skills.filter((s) => {
      if (!q) return true;
      return (s.name || '').toLowerCase().includes(q) || (s.description || '').toLowerCase().includes(q);
    });
    if (!filtered.length) {
      listEl.appendChild(el('div', { class: 'ctx-placeholder dim', text: 'No matching skills' }));
      return;
    }
    filtered.forEach((s) => {
      const row = el('label', { class: 'skill-picker-row' });
      const cb = el('input', { type: 'checkbox', checked: selected.has(s.id) });
      cb.addEventListener('change', () => {
        if (cb.checked) selected.add(s.id); else selected.delete(s.id);
        onToggle(identity(Array.from(selected)));
      });
      const name = el('span', { class: 'skill-picker-name', text: s.name || s.id });
      const src = el('span', { class: 'dim skill-picker-src', text: s.source === 'library' ? 'library' : 'folder' });
      row.appendChild(cb);
      row.appendChild(name);
      row.appendChild(src);
      listEl.appendChild(row);
    });
  };
  input.addEventListener('input', render);
  container.appendChild(input);
  container.appendChild(listEl);
  render();
  return container;
}
