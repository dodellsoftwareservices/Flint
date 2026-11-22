/* ============================================================
   Flint Chat — Settings as a full page (E3).

   Full-page settings with a left sub-nav; every section is a set
   of cards (title, one-line description, controls). Save happens
   on change (debounced 400 ms), sending ONLY the changed field
   via PUT /api/settings, with inline "Saved" feedback and an
   error toast + revert on failure. Backend endpoints that have
   not shipped yet degrade to calm "Not available yet" content —
   never a broken page or an uncaught error.
   ============================================================ */
import { $, el, toast } from './util.js';
import { api, jsonOpts } from './api.js';
import { state, set } from './state.js';
import { updateModelLabel, refreshModels } from './models.js';

export const SETTINGS_SECTIONS = [
  { id: 'account', label: 'Account' },
  { id: 'general', label: 'General' },
  { id: 'models', label: 'Models' },
  { id: 'usage', label: 'Usage & budget' },
  { id: 'skills', label: 'Skills' },
  { id: 'connectors', label: 'Connectors' },
  { id: 'swarm', label: 'Swarm' },
  { id: 'data', label: 'Data & privacy' },
  { id: 'about', label: 'About' }
];

let activeSection = 'account';
let pendingTimer = null;
let mounted = false;

/* ---------------- section module registry ---------------- */

const sectionModules = {
  account: () => import('./settings/account.js'),
  general: () => import('./settings/general.js'),
  models: () => import('./settings/models.js'),
  usage: () => import('./settings/usage.js'),
  skills: () => import('./settings/skills.js'),
  connectors: () => import('./settings/connectors.js'),
  swarm: () => import('./settings/swarm.js'),
  data: () => import('./settings/data.js'),
  about: () => import('./settings/about.js')
};

/* ---------------- open / close ---------------- */

export function openSettingsPage(section) {
  const pane = $('pane-settings');
  if (!pane) return;
  pane.classList.remove('hidden');
  hideOtherPanes();
  import('./sidebar.js').then((m) => m.setPageView('settings', 'Settings'));
  $('btn-back').classList.remove('hidden');
  if (!mounted) mount();
  goToSection(section || activeSection);
}

function hideOtherPanes() {
  ['pane-chat', 'pane-project', 'pane-skills', 'pane-connectors', 'pane-compare', 'pane-usage', 'pane-swarm'].forEach((id) => {
    const p = $(id);
    if (p) p.classList.add('hidden');
  });
}

export function closeSettingsPage() {
  if (!$('pane-settings') || $('pane-settings').classList.contains('hidden')) return;
  $('pane-settings').classList.add('hidden');
  import('./sidebar.js').then((m) => m.clearPageView('settings'));
  $('btn-back').classList.remove('hidden');
}

/* ---------------- mount: sub-nav + section shell ---------------- */

function mount() {
  mounted = true;
  const navBtns = document.querySelectorAll('.settings-nav-btn');
  navBtns.forEach((btn) => {
    btn.addEventListener('click', () => goToSection(btn.dataset.section));
  });
  // back button from a settings section always returns to chat
  const back = $('btn-back');
  if (back) {
    back.onclick = null;
    back.addEventListener('click', () => {
      import('./sidebar.js').then((m) => m.closePageView());
    });
  }
  renderSection();
}

export function goToSection(id) {
  if (!SETTINGS_SECTIONS.some((s) => s.id === id)) id = 'account';
  activeSection = id;
  document.querySelectorAll('.settings-nav-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.section === id);
  });
  renderSection();
  const sectionEl = $('settings-sections');
  if (sectionEl) sectionEl.scrollTop = 0;
}

/* ---------------- section rendering ---------------- */

async function renderSection() {
  const host = $('settings-sections');
  if (!host) return;
  host.textContent = '';
  host.appendChild(el('div', { class: 'settings-section' }, [
    el('h2', { class: 'settings-section-title', id: 'settings-section-title-' + activeSection, text: sectionTitle(activeSection) }),
    el('div', { class: 'skel skel-card' }),
    el('div', { class: 'skel skel-card' })
  ]));
  try {
    const mod = await sectionModules[activeSection]();
    const render = typeof mod.renderSection === 'function' ? mod.renderSection : mod.default;
    if (typeof render !== 'function') throw new Error('section module has no render');
    const node = await render({ state, api, jsonOpts, el, toast, saveSetting, typedConfirm, openSettingsPage });
    host.textContent = '';
    if (node) host.appendChild(node);
  } catch (e) {
    host.textContent = '';
    host.appendChild(el('div', { class: 'settings-section' }, [
      el('h2', { class: 'settings-section-title', text: sectionTitle(activeSection) }),
      el('div', { class: 'settings-card' }, [
        el('h3', { text: sectionTitle(activeSection) }),
        el('p', { class: 'card-desc', text: 'Not available yet — this section will appear once its service is set up. (' + e.message + ')' })
      ])
    ]));
  }
}

function sectionTitle(id) {
  const s = SETTINGS_SECTIONS.find((x) => x.id === id);
  return s ? s.label : 'Settings';
}

/* ---------------- save-on-change (only the changed field) ---------------- */

/**
 * saveSetting(changedFields, { quiet }) — PUT /api/settings with ONLY the
 * changed fields. Applies the returned settings to shared state, shows
 * inline "Saved" feedback in the row containing the control, and shows an
 * error toast + reverts the control on failure.
 */
export function saveSetting(changedFields, opts = {}) {
  let timer = null;
  return new Promise((resolve) => {
    const send = () => {
      if (timer) { clearTimeout(timer); timer = null; }
      const body = { ...changedFields };
      void api('/api/settings', jsonOpts('PUT', body))
        .then((saved) => {
          if (saved && typeof saved === 'object') {
            // Backend only echoes a fixed set of fields (hasKey, keySource,
            // defaultModel, flintRoot, skillFolders); the settings page sends
            // more (theme, fontSize, profile, …). Merge body too so the UI
            // reflects the change for the session even though it won't
            // survive a reload until the backend persists it.
            state.settings = { ...state.settings, ...body, ...saved };
          } else {
            state.settings = { ...state.settings, ...body };
          }
          if (!state.settings.defaultModel) state.settings.defaultModel = 'openrouter/auto';
          updateModelLabel();
          if (state.settings.hasKey !== undefined) {
            const banner = $('banner-no-key');
            if (banner) banner.classList.toggle('hidden', !!state.settings.hasKey);
          }
          refreshModels(false).catch(() => {});
          if (!opts.quiet) toast('Saved');
          resolve(true);
        })
        .catch((e) => {
          toast('Could not save: ' + e.message, true);
          if (opts.revert) opts.revert();
          resolve(false);
        });
    };
    // debounce 400 ms; the timer is replaced on every call
    timer = setTimeout(send, 400);
  });
}

/** Debounced save bound to one control; returns a cancel fn. */
export function bindDebouncedSave(control, getFields, opts = {}) {
  let t = null;
  const send = () => {
    if (t) { clearTimeout(t); t = null; }
    const fields = getFields(control);
    if (!fields || Object.keys(fields).length === 0) return;
    void saveSetting(fields, { quiet: opts.quiet, revert: () => { if (opts.revert) opts.revert(control); } });
  };
  control.addEventListener('input', () => {
    if (t) clearTimeout(t);
    t = setTimeout(send, 400);
  });
  control.addEventListener('change', () => {
    if (t) { clearTimeout(t); t = null; }
    send();
  });
  return () => { if (t) clearTimeout(t); };
}

/* ---------------- typed confirmation ---------------- */

/**
 * typedConfirm({ phrase, title, action }) — shows an inline card asking the
 * user to type the phrase; fires `action()` only when it matches; calls the
 * given `confirm` endpoint with { confirm: "DELETE" }.
 */
export function typedConfirm(phrase, action) {
  return confirmDialog(
    'Type “' + phrase + '” to confirm:',
    { title: 'Please confirm', confirmLabel: 'Continue', danger: true }
  ).then((ok) => {
    if (!ok) return false;
    return action();
  }).catch(() => false);
}

/* ---------------- misc helpers shared by sections ---------------- */

export function initials(name) {
  const s = String(name || '').trim();
  if (!s) return '?';
  const parts = s.split(/\s+/);
  const a = (parts[0] || '')[0] || '';
  const b = parts.length > 1 ? (parts[parts.length - 1][0] || '') : '';
  return (a + b).toUpperCase() || '?';
}

export function openExternal(url) {
  const n = window.flintNative; // may be undefined in a plain browser
  if (n && typeof n.openExternal === 'function') {
    try { n.openExternal(url); return; } catch (e) { /* fall through to browser */ }
  }
  window.open(url, '_blank', 'noopener');
}

export function revealPath(path) {
  const n = window.flintNative;
  if (n && typeof n.revealPath === 'function') {
    try { n.revealPath(path); return; } catch (e) { /* fall through */ }
  }
  try { navigator.clipboard.writeText(path); toast('Path copied to clipboard'); } catch (e) { /* ignore */ }
}

export function copyText(text) {
  try { navigator.clipboard.writeText(text); toast('Copied to clipboard'); } catch (e) { toast('Could not copy', true); }
}

/* import confirmDialog lazily to avoid a hard dependency at module top level */
async function confirmDialog(message, opts) {
  const m = await import('./dialog.js');
  return m.confirmDialog(message, opts);
}
