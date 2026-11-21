/* ============================================================
   Flint Chat — Settings · Connectors (E3)
   ============================================================ */
import { el } from '../util.js';
import { loadConnectors, connectorsAvailable, getConnectors, getConnectorsUnavailable } from '../connectors.js';

export async function renderSection(ctx) {
  const section = el('div', { class: 'settings-section' });

  const card = el('div', { class: 'settings-card' });
  card.appendChild(el('h3', { text: 'Connectors' }));
  card.appendChild(el('p', { class: 'card-desc', text: 'A summary of configured connectors. Full management lives on the Connectors page.' }));

  const list = el('div', { class: 'fact-list' });
  card.appendChild(list);
  card.appendChild(el('button', { type: 'button', class: 'small-btn', text: 'Open Connectors', onclick: () => openConnectorsPage() }));
  section.appendChild(card);

  try {
    await loadConnectors({ silent: true });
  } catch (e) { /* keep the empty state */ }

  if (getConnectorsUnavailable() && !connectorsAvailable()) {
    list.appendChild(el('div', { class: 'usage-empty', text: 'Connectors are not available yet.' }));
  } else {
    const items = getConnectors();
    if (!items.length) {
      list.appendChild(el('div', { class: 'usage-empty', text: 'No connectors configured yet.' }));
    } else {
      items.forEach((c) => {
        const ok = c.status !== 'error' && c.status !== 'disconnected';
        const row = el('li', { style: { display: 'flex', alignItems: 'center', gap: '8px' } }, [
          el('span', { class: 'status-dot', style: { background: ok ? 'var(--green)' : 'var(--red)' }, title: c.status || 'unknown' }),
          el('span', { class: 'mono-value', text: c.name || c.id, style: { flex: '1', minWidth: '0' } }),
          el('span', { class: 'fact-value', text: c.kind || 'mcp' })
        ]);
        list.appendChild(row);
      });
    }
  }

  return section;
}
