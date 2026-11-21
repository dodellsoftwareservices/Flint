/* ============================================================
   Flint Chat — Settings · Models (E3)
   ============================================================ */
import { el } from '../util.js';

export async function renderSection(ctx) {
  const section = el('div', { class: 'settings-section' });
  const s = ctx.state.settings;

  /* --- generation defaults --- */
  const gen = el('div', { class: 'settings-card' });
  gen.appendChild(el('h3', { text: 'Generation defaults' }));
  gen.appendChild(el('p', { class: 'card-desc', text: 'Default sampling values for model calls. Numeric defaults apply where the UI offers no explicit control.' }));
  const num = (v, d) => (v == null || v === '' ? d : Number(v));
  gen.appendChild(settingRow('Temperature',
    numField('set-temp', s.temperature != null ? s.temperature : 0.7, (v) => ctx.saveSetting({ temperature: Number(v) }))
  ));
  gen.appendChild(settingRow('Top P',
    numField('set-top-p', s.topP != null ? s.topP : 1, (v) => ctx.saveSetting({ topP: Number(v) }))
  ));
  gen.appendChild(settingRow('Max tokens',
    numField('set-max-tokens', s.maxTokens != null ? s.maxTokens : 4096, (v) => ctx.saveSetting({ maxTokens: Number(v) }), 256)
  ));
  gen.appendChild(settingRow('Reasoning effort', (() => {
    const sel = el('select', { id: 'set-reasoning' });
    ['low', 'medium', 'high'].forEach((r) => sel.appendChild(el('option', { value: r, text: r })));
    sel.value = s.reasoningEffort || 'low';
    sel.addEventListener('change', () => ctx.saveSetting({ reasoningEffort: sel.value }));
    return sel;
  })()));

  section.appendChild(gen);

  /* --- pinned models --- */
  const pin = el('div', { class: 'settings-card' });
  pin.appendChild(el('h3', { text: 'Pinned models' }));
  pin.appendChild(el('p', { class: 'card-desc', text: 'A short, reorderable list shown first in the model picker.' }));
  const list = el('div', { id: 'set-pinned-list', class: 'fact-list' });
  pin.appendChild(list);
  const pinned = Array.isArray(s.pinnedModels) ? s.pinnedModels.slice() : [];
  renderPinned(pin, list, pinned, ctx);
  section.appendChild(pin);

  /* --- hidden providers --- */
  const hide = el('div', { class: 'settings-card' });
  hide.appendChild(el('h3', { text: 'Hide models from providers…' }));
  hide.appendChild(el('p', { class: 'card-desc', text: 'Hide every model from the provider picker.' }));
  const provRow = el('div', { class: 'setting-row' });
  provRow.appendChild(el('div', { class: 'setting-label', text: 'Hidden providers' }));
  const provInput = el('input', { type: 'text', id: 'set-hidden-providers', value: (s.hiddenProviders || []).join(', '), placeholder: 'openrouter, deepseek…', autocomplete: 'off' });
  const provWrap = el('div', { class: 'setting-control' });
  provWrap.appendChild(provInput);
  provRow.appendChild(provWrap);
  provInput.addEventListener('change', () => {
    const arr = provInput.value.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
    ctx.saveSetting({ hiddenProviders: arr });
  });
  hide.appendChild(provRow);
  section.appendChild(hide);

  return section;
}

function settingRow(label, control) {
  const row = el('div', { class: 'setting-row' });
  row.appendChild(el('div', { class: 'setting-label', text: label }));
  const wrap = el('div', { class: 'setting-control' });
  wrap.appendChild(control);
  row.appendChild(wrap);
  return row;
}

function numField(id, value, onSave, width) {
  const input = el('input', {
    type: 'number', id, value, step: 'any', min: '0',
    style: width ? { width: width + 'px' } : null,
    onchange: (e) => {
      const v = e.target.value;
      if (v === '' || !isFinite(Number(v))) return;
      onSave(v);
    }
  });
  return input;
}

function renderPinned(card, list, pinned, ctx) {
  list.textContent = '';
  if (!pinned.length) {
    list.appendChild(el('div', { class: 'usage-empty', text: 'No pinned models yet.' }));
  } else {
    pinned.forEach((id, i) => {
      const row = el('div', { class: 'setting-row' });
      row.appendChild(el('span', { class: 'mono-value', text: id, style: { flex: '1', minWidth: '0' } }));
      const btns = el('div', { style: { display: 'flex', gap: '4px', flex: 'none' } });
      if (i > 0) {
        btns.appendChild(el('button', { type: 'button', class: 'small-btn', text: '↑', title: 'Move up', onclick: () => { movePinned(pinned, i, -1); renderPinned(card, list, pinned, ctx); ctx.saveSetting({ pinnedModels: pinned.slice() }); } }));
      }
      if (i < pinned.length - 1) {
        btns.appendChild(el('button', { type: 'button', class: 'small-btn', text: '↓', title: 'Move down', onclick: () => { movePinned(pinned, i, 1); renderPinned(card, list, pinned, ctx); ctx.saveSetting({ pinnedModels: pinned.slice() }); } }));
      }
      btns.appendChild(el('button', { type: 'button', class: 'small-btn', text: '✕', title: 'Unpin', onclick: () => { pinned.splice(i, 1); renderPinned(card, list, pinned, ctx); ctx.saveSetting({ pinnedModels: pinned.slice() }); } }));
      row.appendChild(btns);
      list.appendChild(row);
    });
  }
}

function movePinned(arr, i, dir) {
  const j = i + dir;
  if (j < 0 || j >= arr.length) return;
  const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
}
