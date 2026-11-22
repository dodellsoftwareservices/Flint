/* ============================================================
   Flint Chat — Settings · Data & privacy (E3)
   ============================================================ */
import { el, toast, fmtBytes } from '../util.js';
import { api, jsonOpts } from '../api.js';
import { confirmDialog, promptDialog } from '../dialog.js';
import { revealPath, copyText, openExternal } from '../settingsPage.js';

export async function renderSection(ctx) {
  const section = el('div', { class: 'settings-section' });

  /* --- where data lives --- */
  const dataCard = el('div', { class: 'settings-card' });
  dataCard.appendChild(el('h3', { text: 'Where data lives' }));
  dataCard.appendChild(el('p', { class: 'card-desc', text: 'Everything is stored locally on this Mac — no cloud sync.' }));
  const row = settingRow('Data directory', el('span', { class: 'mono-value', id: 'set-data-path', text: '—' }));
  dataCard.appendChild(row);
  const btnRow = el('div', { class: 'key-row' }, [
    el('button', { type: 'button', class: 'small-btn', text: 'Reveal in Finder', onclick: () => revealPath(dataPath) }),
    el('button', { type: 'button', class: 'small-btn', text: 'Copy path', onclick: () => copyText(dataPath) })
  ]);
  dataCard.appendChild(btnRow);

  const sizes = el('div', { class: 'fact-list', style: { marginTop: '4px' } });
  sizes.appendChild(el('div', { class: 'skel' }));
  sizes.appendChild(el('div', { class: 'skel' }));
  sizes.appendChild(el('div', { class: 'skel' }));
  dataCard.appendChild(sizes);
  section.appendChild(dataCard);
  let dataPath = '';
  loadStats(sizes, (path) => { dataPath = path; const el0 = document.getElementById('set-data-path'); if (el0) el0.textContent = path || '—'; });

  /* --- export --- */
  const exportCard = el('div', { class: 'settings-card' });
  exportCard.appendChild(el('h3', { text: 'Export everything' }));
  exportCard.appendChild(el('p', { class: 'card-desc', text: 'One JSON bundle with settings (no secrets), projects, chats, the skills index and connectors (no secrets).' }));
  exportCard.appendChild(el('button', { type: 'button', class: 'small-btn', text: 'Export bundle', onclick: () => exportBundle() }));
  section.appendChild(exportCard);

  /* --- import --- */
  const importCard = el('div', { class: 'settings-card' });
  importCard.appendChild(el('h3', { text: 'Import bundle' }));
  importCard.appendChild(el('p', { class: 'card-desc', text: 'Merge a previously exported bundle into this install. Existing chats and projects are kept; secrets are never imported.' }));
  const fileInput = el('input', { type: 'file', id: 'set-import-file', accept: '.json,application/json', style: { display: 'none' } });
  importCard.appendChild(fileInput);
  importCard.appendChild(el('button', { type: 'button', class: 'small-btn', text: 'Choose bundle…', onclick: () => fileInput.click() }));
  fileInput.addEventListener('change', () => importBundle(fileInput));
  section.appendChild(importCard);

  /* --- destructive --- */
  const dangerCard = el('div', { class: 'settings-card' });
  dangerCard.appendChild(el('h3', { text: 'Danger zone' }));
  dangerCard.appendChild(el('p', { class: 'card-desc', text: 'Destructive actions require typing the confirmation phrase.' }));
  dangerCard.appendChild(settingRow('Delete all chats',
    el('button', { type: 'button', class: 'danger-btn', text: 'Delete all chats…', onclick: () => deleteAllChats() })
  ));
  dangerCard.appendChild(settingRow('Clear usage ledger',
    el('button', { type: 'button', class: 'danger-btn', text: 'Clear usage ledger…', onclick: () => clearLedger() })
  ));
  section.appendChild(dangerCard);

  /* --- privacy statement --- */
  const privacyCard = el('div', { class: 'settings-card' });
  privacyCard.appendChild(el('h3', { text: 'What leaves this machine' }));
  privacyCard.appendChild(el('p', { class: 'card-desc', text: 'Conversation text and attachments go to the model provider you pick, and to OpenRouter when the key in use is an OpenRouter key. Usage is metered locally. Nothing else is transmitted.' }));
  section.appendChild(privacyCard);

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

/* ---------------- stats ---------------- */

async function loadStats(sizes, onPath) {
  let data = null;
  try {
    data = await api('/api/data/stats');
  } catch (e) {
    data = null;
  }
  sizes.textContent = '';
  const empty = el('div', { class: 'usage-empty', text: 'Storage stats are not available yet — this will fill in once the data service ships.' });
  sizes.appendChild(empty);
  if (!data) return;
  // /api/data/stats → { path, chats:{count,bytes}, attachments:{bytes}, usage:{files,bytes}, skills:{count,bytes} }
  const size = (o) => (o && typeof o.bytes === 'number' ? fmtBytes(o.bytes) : '—');
  const plural = (n, word) => (typeof n === 'number' ? ` · ${n} ${word}${n === 1 ? '' : 's'}` : '');
  const rows = [
    ['Chats', size(data.chats) + plural(data.chats && data.chats.count, 'chat')],
    ['Attachments', size(data.attachments)],
    ['Usage ledger', size(data.usage) + plural(data.usage && data.usage.files, 'file')],
    ['Skill library', size(data.skills) + plural(data.skills && data.skills.count, 'skill')],
  ];
  sizes.textContent = '';
  rows.forEach(([label, value]) => {
    sizes.appendChild(el('li', { style: { display: 'flex', justifyContent: 'space-between', gap: '10px' } }, [
      el('span', { class: 'fact-label', text: label }),
      el('span', { class: 'fact-value num', text: value })
    ]));
  });
  if (data.path) onPath(data.path);
}

/* ---------------- export ---------------- */

async function exportBundle() {
  try {
    const res = await fetch('/api/data/export');
    if (!res.ok) {
      let msg = 'HTTP ' + res.status;
      try { const d = await res.json(); if (d && d.error) msg = d.error; } catch (e) { /* ignore */ }
      throw new Error(msg);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = el('a', { href: url, download: 'flint-export.json' });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    toast('Export started');
  } catch (e) {
    toast('Export failed: ' + e.message, true);
  }
}

async function importBundle(input) {
  const file = input.files && input.files[0];
  if (!file) return;
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object') throw new Error('Bundle is not a JSON object');
    const res = await fetch('/api/data/import', jsonOpts('POST', parsed));
    if (!res.ok) {
      let msg = 'HTTP ' + res.status;
      try { const d = await res.json(); if (d && d.error) msg = d.error; } catch (e) { /* ignore */ }
      throw new Error(msg);
    }
    input.value = '';
    toast('Bundle imported');
  } catch (e) {
    toast('Import failed: ' + e.message, true);
    input.value = '';
  }
}

/* ---------------- destructive ---------------- */

async function deleteAllChats() {
  const ok = await confirmDialog('Delete ALL chats? This cannot be undone.', { title: 'Delete all chats', danger: true, confirmLabel: 'Continue' });
  if (!ok) return;
  const phrase = await promptDialog('Type DELETE to confirm:', { title: 'Delete all chats', placeholder: 'DELETE', required: true, confirmLabel: 'Delete' });
  if (!phrase || phrase !== 'DELETE') { toast('Not confirmed — nothing deleted'); return; }
  try {
    await api('/api/data/chats', jsonOpts('DELETE', { confirm: 'DELETE' }));
    toast('All chats deleted');
  } catch (e) {
    toast('Could not delete chats: ' + e.message, true);
  }
}

async function clearLedger() {
  const ok = await confirmDialog('Clear the usage ledger? This cannot be undone.', { title: 'Clear usage ledger', danger: true, confirmLabel: 'Continue' });
  if (!ok) return;
  const phrase = await promptDialog('Type DELETE to confirm:', { title: 'Clear usage ledger', placeholder: 'DELETE', required: true, confirmLabel: 'Clear' });
  if (!phrase || phrase !== 'DELETE') { toast('Not confirmed — nothing cleared'); return; }
  try {
    await api('/api/usage', jsonOpts('DELETE', { confirm: 'DELETE' }));
    toast('Usage ledger cleared');
  } catch (e) {
    toast('Could not clear ledger: ' + e.message, true);
  }
}

void openExternal;
