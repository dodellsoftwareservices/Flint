/* ============================================================
   Flint Chat — Settings · About (E3)
   ============================================================ */
import { el, toast } from '../util.js';
import { api } from '../api.js';
import { openExternal } from '../settingsPage.js';

export async function renderSection(ctx) {
  const section = el('div', { class: 'settings-section' });

  const card = el('div', { class: 'settings-card' });
  card.appendChild(el('h3', { text: 'Flint Chat' }));
  card.appendChild(el('p', { class: 'card-desc', text: 'A local-first chat app with skills, connectors, compare mode and a full usage dashboard.' }));

  const versionRow = settingRow('Version', el('span', { class: 'mono-value num', id: 'set-about-version', text: ctx.state.settings.version || '0.0.0' }));
  card.appendChild(versionRow);

  const licenceRow = settingRow('Licence', el('span', { class: 'mono-value', text: ctx.state.settings.licence || 'MIT' }));
  card.appendChild(licenceRow);

  const links = el('div', { class: 'key-row' }, [
    el('button', { type: 'button', class: 'link-btn', text: 'README', onclick: () => openExternal('https://github.com/flint/chat-app#readme') }),
    el('button', { type: 'button', class: 'link-btn', text: 'GUIDE', onclick: () => openExternal('https://github.com/flint/chat-app/blob/main/docs/GUIDE.md') }),
    el('button', { type: 'button', class: 'small-btn', text: 'Open logs', onclick: () => openLogs() })
  ]);
  card.appendChild(links);
  section.appendChild(card);

  loadBuild(card);
  loadVersion(card);
  return section;
}

/** Ask the desktop shell for its real version (falls back to the static one). */
function loadVersion(card) {
  const n = window.flintNative;
  if (n && typeof n.getVersion === 'function') {
    try {
      Promise.resolve(n.getVersion()).then((v) => {
        const el0 = document.getElementById('set-about-version');
        if (el0 && v) el0.textContent = String(v);
      }).catch(() => {});
    } catch (e) { /* keep placeholder */ }
  }
}

function settingRow(label, control) {
  const row = el('div', { class: 'setting-row' });
  row.appendChild(el('div', { class: 'setting-label', text: label }));
  const wrap = el('div', { class: 'setting-control' });
  wrap.appendChild(control);
  row.appendChild(wrap);
  return row;
}

async function loadBuild(card) {
  let info = null;
  try {
    info = await api('/api/swarm/info'); // safe guess at a build-info endpoint; tolerate absence
  } catch (e) {
    info = null;
  }
  if (!info) return;
  const build = info.build || info.version || null;
  if (!build) return;
  const row = settingRow('Build info', el('span', { class: 'mono-value num', text: String(build) }));
  card.appendChild(row);
}

function openLogs() {
  const n = window.flintNative;
  if (n && typeof n.openLogs === 'function') {
    try { n.openLogs(); return; } catch (e) { /* fall through */ }
  }
  toast('Logs live in the app data directory — Reveal it from Data & privacy.');
}
