/* ============================================================
   Flint Chat — Settings · Account (E3)
   ============================================================ */
import { el } from '../util.js';
import { api } from '../api.js';
import { initials, openExternal, saveSetting, typedConfirm } from '../settingsPage.js';

/* keep this import used so bundling is stable in tests */
void openExternal;
void typedConfirm;

export async function renderSection(ctx) {
  const section = el('div', { class: 'settings-section' });

  /* ---------------- profile ---------------- */
  const profile = el('div', { class: 'settings-card' });
  const profileHead = el('div', { style: { display: 'flex', alignItems: 'center', gap: '12px' } }, [
    el('span', { class: 'avatar-circle', text: initials(ctx.state.settings.displayName || '') }),
    el('div', {}, [
      el('div', { class: 'setting-label', text: (ctx.state.settings.displayName || '').trim() || 'Unnamed' }),
      el('div', { class: 'setting-hint', text: 'Initials avatar' })
    ])
  ]);
  profile.appendChild(profileHead);
  profile.appendChild(settingRow('Display name',
    textField('set-display-name', ctx.state.settings.displayName || '', (v) => ctx.saveSetting({ displayName: v }))
  ));
  profile.appendChild(settingRow('What should the assistant know about you',
    textField('set-about-you', ctx.state.settings.aboutYou || '', (v) => ctx.saveSetting({ aboutYou: v }), { placeholder: 'e.g. I work on macOS and prefer concise answers…' })
  ));
  profile.appendChild(settingRow('Preferred response style',
    selectField('set-response-style', ['Concise', 'Detailed', 'Balanced'], ctx.state.settings.responseStyle || 'Balanced', (v) => ctx.saveSetting({ responseStyle: v }))
  ));
  section.appendChild(profile);

  /* ---------------- OpenRouter account ---------------- */
  const accCard = el('div', { class: 'settings-card' });
  accCard.appendChild(el('h3', { text: 'OpenRouter account' }));
  accCard.appendChild(el('p', { class: 'card-desc', text: 'Live account info — same card as on the Usage dashboard.' }));
  const accBody = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } });
  accBody.appendChild(el('div', { class: 'skel' }));
  accBody.appendChild(el('div', { class: 'skel' }));
  accBody.appendChild(el('div', { class: 'skel' }));
  accCard.appendChild(accBody);
  section.appendChild(accCard);
  loadAccountCard(accBody);

  /* ---------------- API key ---------------- */
  const keyCard = el('div', { class: 'settings-card' });
  keyCard.appendChild(el('h3', { text: 'API key' }));
  keyCard.appendChild(el('p', { class: 'card-desc', text: 'The OpenRouter key in use and where it comes from.' }));
  keyCard.appendChild(el('div', { class: 'key-row' }, [
    el('span', { class: 'key-badge', text: keySourceLabel(ctx.state.settings.keySource) }),
    el('span', { class: 'masked-key', text: maskedKey(ctx.state.settings.keyPreview || ctx.state.settings.apiKeyMasked || (ctx.state.settings.hasKey ? '••••••••••••' : '—')) })
  ]));
  keyCard.appendChild(settingRow('Replace key',
    el('input', {
      type: 'password', id: 'set-api-key', value: '', placeholder: 'sk-or-…', autocomplete: 'off',
      onchange: (e) => {
        const v = e.target.value.trim();
        if (!v) return;
        ctx.saveSetting({ apiKey: v }, { revert: () => { e.target.value = ''; } });
      }
    })
  ));
  const keyBtns = el('div', { class: 'key-row' }, [
    el('button', { type: 'button', class: 'small-btn', text: 'Verify key', onclick: () => verifyKey(accBody) }),
    el('button', { type: 'button', class: 'small-btn', text: 'Remove key', onclick: () => {
      ctx.saveSetting({ apiKey: '' });
    } }),
    el('button', { type: 'button', class: 'link-btn', text: 'Get a key', onclick: () => openExternal('https://openrouter.ai/keys') })
  ]);
  keyCard.appendChild(keyBtns);
  section.appendChild(keyCard);

  return section;
}

/* ---------------- helpers ---------------- */

function settingRow(label, control) {
  const row = el('div', { class: 'setting-row' });
  const lab = el('div', {}, [el('div', { class: 'setting-label', text: label })]);
  row.appendChild(lab);
  const wrap = el('div', { class: 'setting-control' });
  wrap.appendChild(control);
  row.appendChild(wrap);
  return row;
}

function textField(id, value, onSave, opts = {}) {
  return el('input', {
    type: 'text', id, value, placeholder: opts.placeholder || '', autocomplete: 'off',
    onchange: (e) => onSave(e.target.value.trim())
  });
}

function selectField(id, options, value, onSave) {
  const sel = el('select', { id });
  options.forEach((o) => sel.appendChild(el('option', { value: o, text: o, selected: o === value ? 'selected' : null })));
  sel.value = value;
  sel.addEventListener('change', () => onSave(sel.value));
  return sel;
}

function keySourceLabel(src) {
  if (!src) return 'Not set';
  if (src === 'env') return 'Environment';
  if (src === 'file' || src === 'envfile' || src === 'flint.env') return 'Flint .env';
  return 'Settings';
}

function maskedKey(k) {
  if (!k) return '—';
  const s = String(k);
  if (s.length <= 10) return s;
  return s.slice(0, 4) + '…' + s.slice(-4);
}

async function verifyKey(accBody) {
  accBody.textContent = '';
  accBody.appendChild(el('div', { class: 'skel' }));
  accBody.appendChild(el('div', { class: 'skel' }));
  let acc = null;
  try {
    acc = await api('/api/account');
  } catch (e) {
    acc = { ok: false, error: e.status === 404 ? 'Account endpoint not available yet.' : e.message };
  }
  accBody.textContent = '';
  if (acc && acc.ok !== false && (acc.label != null || acc.credits != null)) {
    accBody.appendChild(el('div', { class: 'account-line' }, [el('span', { class: 'account-label', text: 'Account' }), el('span', { class: 'account-value', text: acc.label || '—' })]));
    if (acc.credits) {
      accBody.appendChild(el('div', { class: 'account-line' }, [
        el('span', { class: 'account-label', text: 'Credits' }),
        el('span', { class: 'account-value num', text: money(acc.credits.remaining) + ' of ' + money(acc.credits.total) + ' left' })
      ]));
    }
    if (acc.isFreeTier != null) {
      accBody.appendChild(el('div', { class: 'account-line' }, [el('span', { class: 'account-label', text: 'Tier' }), el('span', { class: 'account-value', text: acc.isFreeTier ? 'Free tier' : 'Paid' })]));
    }
    if (acc.usageMonthly != null || acc.usage != null) {
      accBody.appendChild(el('div', { class: 'account-line' }, [
        el('span', { class: 'account-label', text: 'Usage this month' }),
        el('span', { class: 'account-value num', text: money(acc.usageMonthly != null ? acc.usageMonthly : acc.usage) })
      ]));
    }
    if (acc.rateLimit) {
      accBody.appendChild(el('div', { class: 'account-line' }, [
        el('span', { class: 'account-label', text: 'Rate limit' }),
        el('span', { class: 'account-value num', text: String(acc.rateLimit.requests || '—') + ' req / ' + (acc.rateLimit.interval || '—') })
      ]));
    }
  } else {
    accBody.appendChild(el('div', { class: 'account-line' }, [
      el('span', { class: 'account-label', text: 'Account' }),
      el('span', { class: 'account-value', text: (acc && acc.error) || 'Not available yet' })
    ]));
  }
}

function money(v) {
  if (v == null || !isFinite(Number(v))) return '—';
  const n = Number(v);
  if (n === 0) return '$0.00';
  if (Math.abs(n) < 0.01) return '$' + n.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
  return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/* re-export used by the shared facade */
export { saveSetting as saveAccountSetting };
