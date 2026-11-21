/* ============================================================
   Flint Chat — tiny helpers: formatters, el(), toast
   ============================================================ */

export const $ = (id) => document.getElementById(id);

export function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function fmtBytes(n) {
  if (n == null) return '';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / (1024 * 1024)).toFixed(1) + ' MB';
}

export function fmtCtx(len) {
  if (!len) return '';
  return len >= 1000 ? Math.round(len / 1000) + 'k' : String(len);
}

export function fmtMoney(perM) {
  if (perM == null) return '—';
  if (perM === 0) return '$0';
  if (perM < 0.01) {
    // tiny per-million prices: up to 4 significant decimals, trimmed
    let s = Number(perM).toPrecision(4);
    s = s.replace(/\.?0+$/, '');
    if (s === '0') s = '0';
    return '$' + s;
  }
  return '$' + perM.toFixed(2);
}

export function fmtCost(cost) {
  if (cost == null) return null;
  if (cost === 0) return 'free';
  if (cost < 0.01) {
    // at least 4 decimals, trimmed of trailing zeros
    let s = cost.toFixed(6);
    s = s.replace(/\.?0+$/, '');
    const [int, frac] = s.split('.');
    if (frac && frac.length < 4) s = int + '.' + frac.padEnd(4, '0');
    return '$' + s;
  }
  return '$' + cost.toFixed(4);
}

export function relativeTime(iso) {
  if (!iso) return '';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return '';
  const diff = Date.now() - t;
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'now';
  if (min < 60) return min + 'm';
  const hr = Math.floor(min / 60);
  if (hr < 24) return hr + 'h';
  const d = Math.floor(hr / 24);
  if (d < 7) return d + 'd';
  return new Date(iso).toLocaleDateString();
}

export function fmtSecAgo(unixSec) {
  if (unixSec == null) return '';
  const t = new Date(unixSec * 1000).getTime();
  if (Number.isNaN(t)) return '';
  const diff = Date.now() - t;
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'now';
  if (min < 60) return min + 'm';
  const hr = Math.floor(min / 60);
  if (hr < 24) return hr + 'h';
  const d = Math.floor(hr / 24);
  if (d < 7) return d + 'd';
  return new Date(t).toLocaleDateString();
}

export function toast(msg, isError) {
  const el = document.createElement('div');
  el.className = 'toast' + (isError ? ' error' : '');
  el.textContent = msg;
  $('toasts').appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity .3s ease';
    setTimeout(() => el.remove(), 320);
  }, 2600);
}

export function autoGrow(textarea) {
  textarea.style.height = 'auto';
  textarea.style.height = Math.min(textarea.scrollHeight, 160) + 'px';
}

/** send button: dim background when empty, bright when there's something to send */
export function updateSendState() {
  const ta = document.getElementById('composer');
  if (!ta) return;
  const hasText = ta.value.trim().length > 0;
  const blocked = !!(window.__flintBlockedAttachments);
  const btn = document.getElementById('btn-send');
  btn.classList.toggle('can-send', hasText);
  btn.disabled = blocked;
  btn.title = blocked ? 'Remove the flagged attachment' : (hasText ? 'Send' : 'Send');
}

/**
 * el(tag, props, children) — tiny DOM helper.
 * props: { class, className, text, html (use sparingly: only trusted HTML),
 *          title, dataset: {...}, onclick, ...other attributes/events }
 * children: string | Node | array of those.
 */
export function el(tag, props, children) {
  const node = document.createElement(tag);
  if (props) {
    for (const key of Object.keys(props)) {
      const val = props[key];
      if (val == null) continue;
      if (key === 'class' || key === 'className') {
        node.className = val;
      } else if (key === 'text' || key === 'textContent') {
        node.textContent = val;
      } else if (key === 'html') {
        node.innerHTML = val; // trusted HTML only
      } else if (key === 'dataset') {
        Object.assign(node.dataset, val);
      } else if (key.startsWith('on') && typeof val === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), val);
      } else if (key === 'style' && typeof val === 'object') {
        Object.assign(node.style, val);
      } else if (key in node && typeof val !== 'object') {
        node[key] = val;
      } else {
        node.setAttribute(key, String(val));
      }
    }
  }
  if (children != null) {
    const list = Array.isArray(children) ? children : [children];
    for (const child of list) {
      if (child == null) continue;
      node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    }
  }
  return node;
}
