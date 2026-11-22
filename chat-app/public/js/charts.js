/* ============================================================
   Flint Chat — tiny hand-written inline-SVG charts (E2).

   Pure functions building SVG with document.createElementNS.
   No chart library, no remote URLs. Colours come only from the
   CSS variables in styles.css (var(--accent), var(--border), …).
   Every chart gets role="img" + an aria-label text summary so
   it is never colour/visual-only. Bars are real <rect role="img">
   elements that are keyboard-focusable and expose tooltips on
   hover AND keyboard focus (via a shared tooltip element that
   lives under <body>).
   ============================================================ */

const SVGNS = 'http://www.w3.org/2000/svg';

export function svgEl(tag, attrs = {}, children = []) {
  const node = document.createElementNS(SVGNS, tag);
  for (const k of Object.keys(attrs)) {
    const v = attrs[k];
    if (v == null) continue;
    if (k === 'text') node.textContent = v;
    else node.setAttribute(k, String(v));
  }
  for (const c of Array.isArray(children) ? children : [c]) {
    if (c) node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return node;
}

/* ---------------- shared tooltip ---------------- */

let tipEl = null;
function tip() {
  if (!tipEl) {
    tipEl = document.createElement('div');
    tipEl.id = 'flint-chart-tip';
    tipEl.setAttribute('role', 'tooltip');
    document.body.appendChild(tipEl);
  }
  return tipEl;
}
export function hideTip() {
  if (tipEl) tipEl.classList.remove('show');
}
function showTip(content, anchor) {
  const t = tip();
  t.textContent = content;
  t.classList.add('show');
  const rect = anchor.getBoundingClientRect();
  const tw = t.offsetWidth;
  let x = rect.left + rect.width / 2 - tw / 2;
  x = Math.max(8, Math.min(x, window.innerWidth - tw - 8));
  const y = rect.top - 8;
  t.style.left = x + 'px';
  t.style.top = (y < 8 ? rect.bottom + 8 : y) + 'px';
}
function bindBarTip(node, content) {
  node.addEventListener('mouseenter', () => showTip(content, node));
  node.addEventListener('mousemove', () => showTip(content, node));
  node.addEventListener('mouseleave', hideTip);
  node.addEventListener('focus', () => showTip(content, node));
  node.addEventListener('blur', hideTip);
  return node;
}

/* ---------------- shared text helpers ---------------- */

function gridLabel(y, text) {
  return svgEl('text', { x: 0, y: y + 3, class: 'chart-grid-label', text });
}

/* ============================================================
   barChart

   barChart({ data: [{label, value}], format, height })
   -> an <svg> with one focusable bar per datum, 3–4 horizontal
      gridlines with labels, first/last date labels, role="img"
      and an aria-label summary. Resizes with the pane
      (viewBox + preserveAspectRatio="none").
   ============================================================ */
export function barChart({ data, format, height = 180, summary, periodLabel }) {
  const svg = svgEl('svg', {
    viewBox: '0 0 1000 ' + height,
    preserveAspectRatio: 'none',
    class: 'chart-bar-svg',
    role: 'img'
  });
  const items = (data || []).filter((d) => d && typeof d.value === 'number' && isFinite(d.value));
  const n = items.length;
  if (!n) return svg; // caller renders an empty state around it

  const LAB = 30;
  const PAD = 4;
  const plotW = 1000 - LAB - PAD;
  const plotH = height - 14;
  // Scale to the data. (A floor of 1 flattened sub-dollar spend into invisible bars.)
  const peak = Math.max(0, ...items.map((d) => d.value));
  const niceMax = (v) => {
    if (!(v > 0)) return 1;
    const pow = Math.pow(10, Math.floor(Math.log10(v)));
    const unit = v / pow;
    return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * pow;
  };
  const max = niceMax(peak);
  const fmt = format || ((v) => String(v));

  // 3–4 gridlines (0, 1/3, 2/3, 1 of max)
  const ticks = [0, 0.33, 0.66, 1];
  ticks.forEach((f) => {
    const gy = plotH - f * (plotH - 8);
    svg.appendChild(svgEl('line', { x1: LAB, x2: 1000 - PAD, y1: gy, y2: gy, class: 'chart-grid' }));
    svg.appendChild(gridLabel(gy, fmt(max * f)));
  });

  const slot = plotW / n;
  const barW = Math.max(2, Math.min(26, slot * 0.62));
  const labelEvery = Math.max(1, Math.ceil(n / 6));

  items.forEach((d, i) => {
    const h = Math.max(2, (d.value / max) * (plotH - 8));
    const x = LAB + slot * i + (slot - barW) / 2;
    const y = plotH - h;
    const bar = svgEl('rect', {
      x, y, width: barW, height: h,
      rx: Math.min(3, barW / 2),
      class: 'chart-bar',
      tabindex: '0',
      role: 'img',
      'aria-label': d.label + ': ' + fmt(d.value)
    });
    bindBarTip(bar, d.label + ' — ' + fmt(d.value));
    svg.appendChild(bar);
    if (i % labelEvery === 0 || i === n - 1) {
      const tl = svgEl('text', {
        x: x + barW / 2, y: height - 1,
        class: 'chart-date-label',
        'text-anchor': 'middle',
        text: d.label
      });
      svg.appendChild(tl);
    }
  });

  const summaryText = summary || (periodLabel ? periodLabel + '. Total: ' + fmt(items.reduce((a, b) => a + b.value, 0)) : '');
  if (summaryText) svg.setAttribute('aria-label', summaryText);
  else svg.removeAttribute('aria-label');
  return svg;
}

/* ============================================================
   hBarList — compact horizontal-bar list (By project / By kind).
   Rows are real DOM rows (label, inline bar, value). The bar is
   an inline <span> so no SVG needed; the whole row is a <li>.
   Returns a <ul class="hbar-list">.
   ============================================================ */
export function hBarList({ data, format, maxValue, labelClass }) {
  const ul = document.createElement('ul');
  ul.className = 'hbar-list';
  const items = (data || []).filter((d) => d && d.label != null);
  if (!items.length) return ul;
  const max = maxValue || Math.max(1e-9, ...items.map((d) => Math.max(0, Number(d.value) || 0)));
  items.forEach((d) => {
    const li = document.createElement('li');
    li.className = 'hbar-item';
    const v = Math.max(0, Number(d.value) || 0);
    const head = document.createElement('div');
    head.className = 'hbar-head';
    const name = document.createElement('span');
    name.className = labelClass || 'hbar-label';
    name.textContent = d.label;
    name.title = d.label;
    const val = document.createElement('span');
    val.className = 'hbar-value';
    val.textContent = format ? format(v, d) : String(v);
    head.appendChild(name);
    head.appendChild(val);
    const track = document.createElement('div');
    track.className = 'hbar-track';
    const fill = document.createElement('div');
    fill.className = 'hbar-fill';
    fill.style.width = (v / max) * 100 + '%';
    track.appendChild(fill);
    li.appendChild(head);
    li.appendChild(track);
    ul.appendChild(li);
  });
  return ul;
}

/* ============================================================
   meter — a labelled progress meter (budget spend, account
   credits). Returns { root, fill, label } where root is a
   <div role="img" aria-label=…>; the caller can re-render by
   calling meter again.
   ============================================================ */
export function meter({ fraction, label, stateName }) {
  const root = document.createElement('div');
  root.className = 'flint-meter';
  const f = Math.max(0, Math.min(1, Number(fraction) || 0));
  root.setAttribute('role', 'img');
  root.setAttribute('aria-label', (label || 'meter') + ': ' + Math.round(f * 100) + '%');
  root.setAttribute('tabindex', '0');
  const track = document.createElement('div');
  track.className = 'flint-meter-track';
  const fill = document.createElement('div');
  fill.className = 'flint-meter-fill';
  fill.style.width = (f * 100).toFixed(2) + '%';
  if (stateName === 'warn') fill.classList.add('is-warn');
  else if (stateName === 'over') fill.classList.add('is-over');
  track.appendChild(fill);
  const lab = document.createElement('span');
  lab.className = 'flint-meter-label';
  lab.textContent = label || '';
  root.appendChild(track);
  root.appendChild(lab);
  return { root, fill, label: lab };
}

/* ============================================================
   sparkline — tiny inline trend line (last N days cost).
   Returns an <svg class="sparkline" role="img">.
   ============================================================ */
export function sparkline({ data, width = 220, height = 40, format }) {
  const svg = svgEl('svg', {
    viewBox: '0 0 ' + width + ' ' + height,
    class: 'sparkline',
    role: 'img',
    'aria-label': 'Mini trend of daily spend'
  });
  const values = (data || []).map((d) => Number(d && d.value) || 0);
  if (!values.length) return svg;
  const max = Math.max(1e-9, ...values);
  const n = values.length;
  const pts = values.map((v, i) => {
    const x = n === 1 ? width / 2 : (i / (n - 1)) * (width - 4) + 2;
    const y = height - 4 - (v / max) * (height - 12);
    return [x, y];
  });
  const line = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
  svg.appendChild(svgEl('polyline', { points: line, class: 'spark-line', fill: 'none' }));
  pts.forEach((p) => svg.appendChild(svgEl('circle', { cx: p[0], cy: p[1], r: 2.2, class: 'spark-dot' })));
  const total = values.reduce((a, b) => a + b, 0);
  svg.setAttribute('aria-label', (format ? format(total) : String(total)) + ' over ' + n + ' days');
  return svg;
}

/* ============================================================
   chartSummary — builds a human-readable <p class="chart-summary">
   describing the chart's data (used by callers in addition to
   the SVG aria-label).
   ============================================================ */
export function chartSummary(title, items, format) {
  const p = document.createElement('p');
  p.className = 'chart-summary';
  if (!items || !items.length) {
    p.textContent = title + ': no data';
    return p;
  }
  const top = [...items].sort((a, b) => b.value - a.value)[0];
  p.textContent = title + ' summary — largest: ' + top.label + ' (' + (format ? format(top.value) : top.value) + ') across ' + items.length + ' values.';
  return p;
}