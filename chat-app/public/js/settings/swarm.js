/* ============================================================
   Flint Chat — Settings · Swarm (E3)
   ============================================================ */
import { el, toast } from '../util.js';
import { api } from '../api.js';

export async function renderSection(ctx) {
  const section = el('div', { class: 'settings-section' });
  const s = ctx.state.settings;

  const card = el('div', { class: 'settings-card' });
  card.appendChild(el('h3', { text: 'Swarm' }));
  card.appendChild(el('p', { class: 'card-desc', text: 'Where Flint runs its swarm agents and how they execute.' }));

  const rootRow = settingRow('Flint root path',
    el('input', {
      type: 'text', id: 'set-swarm-root', value: s.flintRoot || '', placeholder: '/path/to/flint', autocomplete: 'off',
      onchange: (e) => ctx.saveSetting({ flintRoot: e.target.value.trim() })
    })
  );
  card.appendChild(rootRow);

  const reposRow = settingRow('Detected repos',
    el('span', { class: 'mono-value', id: 'set-swarm-repos', text: '—' })
  );
  card.appendChild(reposRow);

  const pyRow = settingRow('Python path',
    el('input', {
      type: 'text', id: 'set-swarm-python', value: s.pythonPath || '', placeholder: 'python3', autocomplete: 'off',
      onchange: (e) => ctx.saveSetting({ pythonPath: e.target.value.trim() })
    })
  );
  card.appendChild(pyRow);

  const checkRow = el('div', { class: 'setting-row' });
  checkRow.appendChild(el('div', { class: 'setting-label', text: 'Connection check' }));
  const checkWrap = el('div', { class: 'setting-control', style: { display: 'flex', gap: '8px', alignItems: 'center' } });
  const checkBtn = el('button', { type: 'button', class: 'small-btn', text: 'Check', onclick: () => runCheck(checkBtn, facts) });
  const facts = el('div', { class: 'fact-list', style: { width: '100%', marginTop: '4px' } });
  checkWrap.appendChild(checkBtn);
  checkRow.appendChild(checkWrap);
  card.appendChild(checkRow);
  card.appendChild(facts);
  section.appendChild(card);

  suggestRepos(card, 'set-swarm-repos');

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

async function suggestRepos(card, id) {
  const el0 = document.getElementById(id);
  if (!el0) return;
  try {
    const data = await api('/api/projects');
    const repos = Array.isArray(data.projects) ? data.projects.map((p) => p.name || p.id).slice(0, 12) : [];
    el0.textContent = repos.length ? repos.join(', ') : 'None detected';
  } catch (e) {
    el0.textContent = 'Not available yet';
  }
}

async function runCheck(btn, facts) {
  btn.disabled = true;
  btn.textContent = 'Checking…';
  facts.textContent = '';
  facts.appendChild(el('div', { class: 'skel' }));
  facts.appendChild(el('div', { class: 'skel' }));
  try {
    const data = await api('/api/swarm/info');
    facts.textContent = '';
    const rows = [
      ['Model pool size', data.modelPoolSize != null ? String(data.modelPoolSize) : '—'],
      ['Sandbox', data.sandbox ? String(data.sandbox) : (data.sandboxType || '—')],
      ['API key present', data.apiKeyPresent ? 'yes' : 'no']
    ];
    rows.forEach(([label, value]) => {
      facts.appendChild(el('li', {}, [
        el('span', { class: 'fact-label', text: label }),
        el('span', { class: 'fact-value' + (label === 'API key present' ? (value === 'yes' ? ' ok' : ' bad') : ''), text: value })
      ]));
    });
  } catch (e) {
    facts.textContent = '';
    facts.appendChild(el('div', { class: 'fact-value', text: e.status === 404 ? 'Swarm info is not available yet.' : 'Check failed: ' + e.message }));
  }
  btn.disabled = false;
  btn.textContent = 'Check';
  void toast;
}
