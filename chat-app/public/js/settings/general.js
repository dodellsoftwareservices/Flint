/* ============================================================
   Flint Chat — Settings · General (E3)
   ============================================================ */
import { $, el } from '../util.js';
import { populateModelSelect } from '../models.js';

export async function renderSection(ctx) {
  const section = el('div', { class: 'settings-section' });
  const s = ctx.state.settings;

  /* --- appearance --- */
  const appear = el('div', { class: 'settings-card' });
  appear.appendChild(el('h3', { text: 'Appearance' }));
  appear.appendChild(el('p', { class: 'card-desc', text: 'Theme, text size and where the app opens.' }));
  appear.appendChild(settingRow('Theme',
    radioSeg('set-theme', ['Dark', 'Light', 'Match system'], s.theme || 'Dark', (v) => {
      ctx.saveSetting({ theme: v });
      applyTheme(v);
      try { localStorage.setItem('flint.theme', v.toLowerCase().replace(/\s+/g, '-')); } catch (e) { /* ignore */ }
    })
  ));
  appear.appendChild(settingRow('Font size',
    radioSeg('set-font-size', ['S', 'M', 'L'], s.fontSize || 'M', (v) => {
      ctx.saveSetting({ fontSize: v });
      applyFontSize(v);
      try { localStorage.setItem('flint.fontSize', v); } catch (e) { /* ignore */ }
    })
  ));
  appear.appendChild(settingRow('Start page',
    radioSeg('set-start-page', ['New chat', 'Last chat'], s.startPage || 'New chat', (v) => ctx.saveSetting({ startPage: v }))
  ));
  section.appendChild(appear);

  /* --- chat behaviour --- */
  const chat = el('div', { class: 'settings-card' });
  chat.appendChild(el('h3', { text: 'Chat behaviour' }));
  chat.appendChild(el('p', { class: 'card-desc', text: 'The default model for new chats and how messages are sent.' }));
  const modelSel = el('select', { id: 'set-default-model' });
  populateModelSelect(modelSel, s.defaultModel || 'openrouter/auto', false);
  chat.appendChild(settingRow('Default model', modelSel));
  modelSel.addEventListener('change', () => {
    ctx.saveSetting({ defaultModel: modelSel.value });
    if (!ctx.state.currentModel) {
      ctx.state.currentModel = modelSel.value;
    }
  });
  chat.appendChild(settingRow('Send with', radioSeg('set-send-key',
    ['Enter', '⌘ Enter'],
    s.sendWithEnter === false ? '⌘ Enter' : 'Enter',
    (v) => ctx.saveSetting({ sendWithEnter: v === 'Enter' })
  )));
  section.appendChild(chat);

  /* --- titles --- */
  const title = el('div', { class: 'settings-card' });
  title.appendChild(el('h3', { text: 'Chat titles' }));
  title.appendChild(el('p', { class: 'card-desc', text: 'Auto-title new chats and which model writes the titles.' }));
  const autoTitle = el('input', { type: 'checkbox', id: 'set-auto-title' });
  autoTitle.checked = s.autoTitle !== false;
  title.appendChild(settingRow('Auto-title new chats', autoTitle));
  autoTitle.addEventListener('change', () => ctx.saveSetting({ autoTitle: autoTitle.checked }));
  const titleModel = el('select', { id: 'set-title-model' });
  populateModelSelect(titleModel, s.titleModel || s.defaultModel || 'openrouter/auto', true);
  title.appendChild(settingRow('Title model', titleModel));
  titleModel.addEventListener('change', () => ctx.saveSetting({ titleModel: titleModel.value }));
  section.appendChild(title);

  return section;
}

/* ---------------- helpers ---------------- */

function settingRow(label, control) {
  const row = el('div', { class: 'setting-row' });
  row.appendChild(el('div', { class: 'setting-label', text: label }));
  const wrap = el('div', { class: 'setting-control' });
  wrap.appendChild(control);
  row.appendChild(wrap);
  return row;
}

function radioSeg(id, options, value, onSave) {
  const seg = el('div', { class: 'seg', role: 'radiogroup', id, 'aria-label': id });
  options.forEach((o) => {
    const btn = el('button', {
      type: 'button', role: 'radio', class: 'seg-btn' + (o === value ? ' active' : ''),
      'aria-checked': String(o === value), text: o,
      onclick: () => {
        seg.querySelectorAll('.seg-btn').forEach((b) => { b.classList.remove('active'); b.setAttribute('aria-checked', 'false'); });
        btn.classList.add('active');
        btn.setAttribute('aria-checked', 'true');
        onSave(o);
      }
    });
    seg.appendChild(btn);
  });
  return seg;
}

function applyTheme(theme) {
  const root = document.documentElement;
  root.dataset.theme = String(theme || 'dark').toLowerCase().replace(/\s+/g, '-');
  try { window.__flintTheme = root.dataset.theme; } catch (e) { /* ignore */ }
}

function applyFontSize(size) {
  const root = document.documentElement;
  const v = String(size || 'M').toUpperCase();
  if (v === 'M') root.removeAttribute('data-font-size');
  else root.setAttribute('data-font-size', v.toLowerCase());
}

/* helper used by tests */
export function __generalApplyTheme(t) { applyTheme(t); }
void $;
