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
  const now = new Date();
  const diff = now.getTime() - t;
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'now';
  if (min < 60) return min + 'm';
  const hr = Math.floor(min / 60);
  if (hr < 24) return hr + 'h';
  const d = new Date(t);
  const dayDiff = Math.floor((Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())) / 86400000);
  if (dayDiff === 1) return 'yesterday';
  if (dayDiff < 7) return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()];
  if (d.getFullYear() === now.getFullYear()) {
    return d.toLocaleDateString([], { day: 'numeric', month: 'short' }); // 12 Nov
  }
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' }); // 12 Nov 2025
}

/** Full date-time for tooltips: "12 Nov 2025, 14:03". */
export function fullDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString([], { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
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

/* ---------- toasts ----------
   Error toasts stack bottom-centre, auto-dismiss after 6 s (pause on
   hover), cap at 3 visible, each with a close button, and never show
   the same message twice in a row within 2 s. */
let lastToastMsg = null;
let lastToastAt = 0;
let toastTimers = new Map(); // el -> timeout id

function dismissToast(elNode) {
  const t = toastTimers.get(elNode);
  if (t) { clearTimeout(t); toastTimers.delete(elNode); }
  if (!elNode.parentNode) return;
  elNode.classList.add('leaving');
  setTimeout(() => elNode.remove(), 260);
}

export function toast(msg, isError) {
  const text = String(msg);
  const now = Date.now();
  if (text === lastToastMsg && now - lastToastAt < 2000) return; // dedupe
  lastToastMsg = text;
  lastToastAt = now;
  const host = $('toasts');
  if (!host) return;
  // cap at 3 visible (oldest leaves first)
  while (host.children.length >= 3) dismissToast(host.firstElementChild);

  const node = document.createElement('div');
  node.className = 'toast' + (isError ? ' error' : '');
  node.setAttribute('role', isError ? 'alert' : 'status');
  const label = document.createElement('span');
  label.className = 'toast-msg';
  label.textContent = text;
  node.appendChild(label);
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'toast-close';
  close.title = 'Dismiss';
  close.setAttribute('aria-label', 'Dismiss notification');
  close.textContent = '✕';
  close.addEventListener('click', () => dismissToast(node));
  node.appendChild(close);
  host.appendChild(node);

  let timer = setTimeout(() => dismissToast(node), 6000);
  toastTimers.set(node, timer);
  // pause on hover
  node.addEventListener('mouseenter', () => {
    const t = toastTimers.get(node);
    if (t) { clearTimeout(t); toastTimers.delete(node); }
  });
  node.addEventListener('mouseleave', () => {
    if (!toastTimers.has(node) && node.parentNode) {
      const t2 = setTimeout(() => dismissToast(node), 6000);
      toastTimers.set(node, t2);
    }
  });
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

/** Shared page header: 22px title, 13px dim one-line description under it,
    actions right-aligned on the same row, 24px gap below. */
export function pageHeader(title, sub, actions) {
  const head = el('div', { class: 'page-head page-head-consolidated' });
  const txt = el('div', { class: 'page-head-text' });
  txt.appendChild(el('h2', { text: title }));
  if (sub) txt.appendChild(el('p', { class: 'page-sub', text: sub }));
  head.appendChild(txt);
  if (actions && actions.length) {
    const acts = el('div', { class: 'page-actions' });
    actions.forEach((a) => acts.appendChild(a));
    head.appendChild(acts);
  }
  return head;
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
