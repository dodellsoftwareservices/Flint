/* ============================================================
   Flint Chat — Settings · Usage & budget (E3)
   ============================================================ */
import { el, toast } from '../util.js';
import { api } from '../api.js';
import { openSettingsPage } from '../settingsPage.js';

export async function renderSection(ctx) {
  const section = el('div', { class: 'settings-section' });
  const s = ctx.state.settings;
  const budget = s.budget || {};

  /* --- budget controls --- */
  const budgetCard = el('div', { class: 'settings-card' });
  budgetCard.appendChild(el('h3', { text: 'Monthly budget' }));
  budgetCard.appendChild(el('p', { class: 'card-desc', text: 'A spend cap per calendar month. Crossing the warn threshold turns the Usage meter cyan; over budget turns it red.' }));

  const usdRow = settingRow('Monthly budget (USD)',
    el('input', {
      type: 'number', id: 'set-budget-usd', value: budget.monthlyUsd != null ? budget.monthlyUsd : '', step: '0.01', min: '0',
      placeholder: 'No cap',
      onchange: (e) => {
        const raw = e.target.value;
        const v = raw === '' ? null : Number(raw);
        if (raw !== '' && (!isFinite(v) || v < 0)) { e.target.value = ''; toast('Enter a valid amount', true); return; }
        ctx.saveSetting({ budget: { ...(s.budget || {}), monthlyUsd: v } });
      }
    })
  );
  budgetCard.appendChild(usdRow);

  const warnRow = settingRow('Warn at',
    el('input', {
      type: 'number', id: 'set-budget-warn', value: budget.warnAt != null ? budget.warnAt : 0.8, step: '0.05', min: '0', max: '1',
      onchange: (e) => {
        const v = Number(e.target.value);
        if (!isFinite(v) || v < 0 || v > 1) { toast('Warn threshold must be between 0 and 1', true); e.target.value = budget.warnAt ?? 0.8; return; }
        ctx.saveSetting({ budget: { ...(s.budget || {}), warnAt: v } });
      }
    })
  );
  warnRow.firstChild.textContent = 'Warn when spent fraction reaches';
  budgetCard.appendChild(warnRow);

  const hardRow = settingRow('Hard stop',
    el('input', {
      type: 'checkbox', id: 'set-budget-hardstop',
      checked: !!budget.hardStop,
      onchange: (e) => ctx.saveSetting({ budget: { ...(s.budget || {}), hardStop: e.target.checked } })
    })
  );
  budgetCard.appendChild(hardRow);
  budgetCard.appendChild(el('p', { class: 'card-desc', text: 'Hard stop blocks paid model requests once the month is over budget (free and local models keep working).' }));
  section.appendChild(budgetCard);

  /* --- month-to-date + dashboard link --- */
  const mtdCard = el('div', { class: 'settings-card' });
  mtdCard.appendChild(el('h3', { text: 'Month to date' }));
  const mtdBody = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } });
  mtdBody.appendChild(el('div', { class: 'skel' }));
  mtdBody.appendChild(el('div', { class: 'skel' }));
  mtdCard.appendChild(mtdBody);
  mtdCard.appendChild(el('button', { type: 'button', class: 'small-btn', text: 'Open Usage dashboard', onclick: () => import('../usage.js').then((m) => m.openUsagePage()) }));
  mtdCard.appendChild(el('button', { type: 'button', class: 'small-btn', text: 'Go to Budget in Usage', onclick: () => openSettingsPage('usage') }));
  section.appendChild(mtdCard);
  loadMtd(mtdBody);

  /* --- per-project budgets --- */
  const projCard = el('div', { class: 'settings-card' });
  projCard.appendChild(el('h3', { text: 'Per-project budgets' }));
  projCard.appendChild(el('p', { class: 'card-desc', text: 'An optional spend cap for each project’s chats.' }));
  const projects = Array.isArray(ctx.state.projects) ? ctx.state.projects : [];
  if (!projects.length) {
    projCard.appendChild(el('div', { class: 'usage-empty', text: 'No projects yet — create one to set a per-project budget.' }));
  } else {
    const table = el('table', { class: 'proj-budgets' });
    const thead = el('thead');
    const tr = el('tr');
    ['Project', 'Budget (USD)'].forEach((h) => tr.appendChild(el('th', { text: h })));
    thead.appendChild(tr);
    table.appendChild(thead);
    const tbody = el('tbody');
    const projBudget = s.projectBudgets || {};
    projects.forEach((p) => {
      const r = el('tr');
      r.appendChild(el('td', { text: p.name || p.id }));
      const td = el('td');
      td.appendChild(el('input', {
        type: 'number', min: '0', step: '0.01',
        value: projBudget[p.id] != null ? projBudget[p.id] : '',
        placeholder: 'No cap',
        onchange: (e) => {
          const raw = e.target.value;
          const v = raw === '' ? null : Number(raw);
          if (raw !== '' && (!isFinite(v) || v < 0)) { toast('Enter a valid amount', true); e.target.value = ''; return; }
          const next = { ...(s.projectBudgets || {}), [p.id]: v };
          ctx.saveSetting({ projectBudgets: next });
        }
      }));
      r.appendChild(td);
      tbody.appendChild(r);
    });
    table.appendChild(tbody);
    projCard.appendChild(table);
  }
  section.appendChild(projCard);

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

async function loadMtd(body) {
  let data = null;
  try {
    data = await api('/api/usage/summary?from=' + firstOfMonth() + '&to=' + today());
  } catch (e) {
    data = null;
  }
  body.textContent = '';
  const b = (data && data.budget) || {};
  if (data && data.totals) {
    body.appendChild(el('div', { class: 'mtd-tile' }, [
      el('span', { class: 'mtd-label', text: 'Spent this month' }),
      el('span', { class: 'mtd-value num', text: money(data.totals.cost) })
    ]));
    if (b.monthlyUsd != null) {
      const frac = Math.max(0, Math.min(1, Number(b.fraction) || 0));
      body.appendChild(el('div', { class: 'flint-meter' }, [
        el('div', { class: 'flint-meter-track' }, [el('div', { class: 'flint-meter-fill' + (b.state === 'warn' ? ' is-warn' : b.state === 'over' ? ' is-over' : ''), style: { width: (frac * 100).toFixed(2) + '%' } })]),
        el('span', { class: 'flint-meter-label', text: money(data.totals.cost) + ' of ' + money(b.monthlyUsd) + ' · ' + (b.state || 'ok') })
      ]));
    } else {
      body.appendChild(el('div', { class: 'usage-empty', text: 'No monthly budget set.' }));
    }
  } else {
    body.appendChild(el('div', { class: 'usage-empty', text: 'Usage data is not available yet — the metering service will populate this tile.' }));
  }
}

function firstOfMonth() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-01';
}
function today() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function money(v) {
  if (v == null || !isFinite(Number(v))) return '—';
  const n = Number(v);
  if (n === 0) return '$0.00';
  if (Math.abs(n) < 0.01) return '$' + n.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
  return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
