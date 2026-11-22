/* ============================================================
   Flint Chat — Settings · Skills (E3)
   ============================================================ */
import { el, toast } from '../util.js';
import { api, jsonOpts } from '../api.js';
import { loadSkills, skillsAvailable, getSkills, getSources } from '../skills.js';

export async function renderSection(ctx) {
  const section = el('div', { class: 'settings-section' });

  const card = el('div', { class: 'settings-card' });
  card.appendChild(el('h3', { text: 'Skill folders' }));
  card.appendChild(el('p', { class: 'card-desc', text: 'Folders scanned for skills. Files in these folders appear in the Skills page and context popover.' }));

  const list = el('div', { class: 'fact-list' });
  card.appendChild(list);

  let folders = Array.isArray(ctx.state.settings.skillFolders) ? ctx.state.settings.skillFolders.slice() : [];
  const counts = {};

  const renderList = () => {
    list.textContent = '';
    if (!folders.length) {
      list.appendChild(el('div', { class: 'usage-empty', text: 'No skill folders yet.' }));
      return;
    }
    folders.forEach((f) => {
      const row = el('li', {}, [
        el('span', { class: 'mono-value', text: f, style: { flex: '1', minWidth: '0' } }),
        el('span', { class: 'fact-value', text: counts[f] != null ? counts[f] + ' skills' : '' }),
        el('button', { type: 'button', class: 'small-btn', text: 'Remove', onclick: () => removeFolder(f) })
      ]);
      row.style.display = 'flex';
      row.style.alignItems = 'center';
      row.style.gap = '8px';
      list.appendChild(row);
    });
  };

  const removeFolder = async (f) => {
    folders = folders.filter((x) => x !== f);
    try {
      ctx.state.settings = await api('/api/settings', jsonOpts('PUT', { skillFolders: folders }));
      toast('Folder removed');
      renderList();
    } catch (e) {
      folders = folders.concat([f]);
      toast('Could not remove folder: ' + e.message, true);
    }
  };

  const addRow = el('div', { class: 'setting-row' });
  addRow.appendChild(el('div', { class: 'setting-label', text: 'Add folder' }));
  const wrap = el('div', { class: 'setting-control', style: { display: 'flex', gap: '6px' } });
  const input = el('input', { type: 'text', placeholder: '/absolute/path/to/skills', autocomplete: 'off' });
  const addBtn = el('button', { type: 'button', class: 'small-btn', text: 'Add', onclick: () => addFolder(input.value) });
  const addFolder = async (path) => {
    const p = (path || '').trim();
    if (!p) return;
    if (folders.includes(p)) { toast('Folder already added', true); return; }
    try {
      ctx.state.settings = await api('/api/settings', jsonOpts('PUT', { skillFolders: folders.concat([p]) }));
      folders = folders.concat([p]);
      input.value = '';
      toast('Folder added');
      renderList();
      void refreshSkills();
    } catch (e) {
      toast('Could not add folder: ' + e.message, true);
    }
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') addFolder(input.value); });
  wrap.appendChild(input);
  wrap.appendChild(addBtn);
  addRow.appendChild(wrap);
  card.appendChild(addRow);
  card.appendChild(el('div', { class: 'setting-row' }, [
    el('div', { class: 'setting-label', text: 'Skills page' }),
    el('button', { type: 'button', class: 'small-btn', text: 'Open Skills', onclick: () => openSkillsPage() })
  ]));
  section.appendChild(card);

  renderList();
  void refreshSkills();

  async function refreshSkills() {
    try {
      await loadSkills({ silent: true });
    } catch (e) { /* empty */ }
    counts.__proto__ = null;
    // accurate per-folder counts come from /api/skills sources (the API
    // counts every skill that resolves to each source path, not just the
    // ones still attached); fall back to grouping by skill source.
    const srcs = getSources();
    if (srcs.length) {
      srcs.forEach((s) => { counts[s.path] = s.count != null ? s.count : 0; });
    } else {
      getSkills().forEach((s) => {
        const src = (s.source === 'library' ? (s.sourceLabel || 'library') : (s.folder || 'folder'));
        counts[src] = (counts[src] || 0) + 1;
      });
    }
    // only folders the user manages get a count
    folders.forEach((f) => { if (counts[f] == null) counts[f] = 0; });
    renderList();
  }

  return section;
}

function openSkillsPage() {
  import('../sidebar.js').then(() => import('../skills.js').then((m) => m.openSkillsPage()));
}
void skillsAvailable;
