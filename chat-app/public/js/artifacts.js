/* ============================================================
   Flint Chat — Artifacts side panel (D3).

   Fenced code blocks tagged `html`/`svg` (previewable) or any
   code block over 25 lines get an "Open" button. Clicking opens
   a right-hand, resizable panel (45% default, width remembered)
   with Preview (html/svg only) / Code tabs, Copy, Download,
   close and a version dropdown when the same chat produced
   several artifacts.

   Preview runs in <iframe sandbox="allow-scripts" srcdoc=…>
   with NO allow-same-origin, and a strict CSP meta is injected
   so previews can never call the local API or the network.

   Backend: none needed — everything here is client-side.
   Graceful: no artifacts to open => buttons simply never render.
   ============================================================ */
import { $, toast } from './util.js';

const ARTIFACT_LANGS = new Set(['html', 'svg']);
const LONG_LINES = 25;
const MIN_W = 340;
const STORE_KEY = 'flint.artifactsWidth';

/* Registry: chatId -> [ { hash, code, lang, name, at } ] */
const registry = new Map();

/* Currently open artifact in the panel: { chatId, hash } or null */
let current = null;
let currentIndex = 0; // index within the version list
let versions = [];

/* ------------------------------------------------------------ */

/** cheap content hash so re-renders of the same text stay one artifact */
function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

function artName(lang) {
  return lang === 'html' ? 'HTML' : lang === 'svg' ? 'SVG' : (lang ? lang : 'Code');
}

function detectLang(block) {
  const cls = (block.className || '') + ' ' + ((block.parentElement && block.parentElement.className) || '');
  const m = /(?:^|\s)language-([a-z0-9_+-]+)/i.exec(cls);
  if (m) return m[1].toLowerCase();
  // hljs adds e.g. class "hljs language-javascript" to <code>
  const m2 = /(?:^|\s)lang-([a-z0-9_+-]+)/i.exec(cls);
  if (m2) return m2[1].toLowerCase();
  return null;
}

function findOrCreateArtifact(chatId, code, lang) {
  const hash = fnv1a(code);
  const list = registry.get(chatId) || [];
  let art = list.find((a) => a.hash === hash);
  if (!art) {
    art = { hash, code, lang, name: artName(lang), at: Date.now() };
    list.push(art);
    registry.set(chatId, list);
  }
  return art;
}

/**
 * Scan a rendered markdown container for openable code blocks and add
 * the header bar (language label, Copy, wrap toggle, Open). Called from
 * markdown.js after each render, so streaming re-renders stay in sync.
 */
export function scanCodeBlocks(container, chatId) {
  if (!container) return;
  const chatIdFor = chatId || (window.__flintCurrentChatId ? window.__flintCurrentChatId() : null);
  container.querySelectorAll('pre code').forEach((block) => {
    const pre = block.parentElement;
    if (!pre || pre.classList.contains('scanned')) return;
    const lang = detectLang(block);
    const text = (block.innerText != null ? block.innerText : block.textContent) || '';
    const code = text.replace(/\n+$/, '');
    const isPreview = !!lang && ARTIFACT_LANGS.has(lang);
    const isLong = text.split('\n').length > LONG_LINES;
    if (!isPreview && !isLong) return;
    pre.classList.add('scanned');

    const art = findOrCreateArtifact(chatIdFor, code, lang);
    addOpenButton(pre, lang, art, isPreview);
  });
}

/** Append the "Open" button to the code header (created by markdown.js). */
function addOpenButton(pre, lang, art, isPreview) {
  let head = pre.querySelector('.code-head');
  if (!head) {
    // markdown.js normally created it; be defensive and build a minimal one
    head = document.createElement('div');
    head.className = 'code-head';
    const langEl = document.createElement('span');
    langEl.className = 'code-lang';
    langEl.textContent = lang || 'text';
    head.appendChild(langEl);
    pre.appendChild(head);
  }
  if (head.querySelector('.code-open')) return;
  const open = document.createElement('button');
  open.type = 'button';
  open.textContent = 'Open';
  open.className = 'code-open';
  open.title = 'Open in the artifacts panel';
  open.addEventListener('click', () => openArtifact(art, isPreview));
  head.appendChild(open);
}

/* ------------------------------------------------------------
   Panel open / render / tabs
   ------------------------------------------------------------ */

export function openArtifactByCode(code) {
  if (!code) return;
  const lang = detectLangFromCode(code) || 'html';
  const art = findOrCreateArtifact(chatIdNow(), code, lang);
  openArtifact(art, ARTIFACT_LANGS.has(lang));
}

export function openArtifact(art, isPreviewable) {
  if (!art) return;
  const panel = $('artifacts-panel');
  if (!panel) return;
  const chatId = chatIdNow();
  openPanel();
  current = { chatId, hash: art.hash };
  renderToPanel(art, isPreviewable !== false && !!art.lang && ARTIFACT_LANGS.has(art.lang));
}

function chatIdNow() {
  if (window.__flintCurrentChatId) {
    try {
      const id = window.__flintCurrentChatId();
      if (id) return id;
    } catch (e) { /* ignore */ }
  }
  return 'local';
}

/** FlintsTest helper: open the index-th "Open" button currently in the DOM */
export function openArtifactByIndex(index) {
  const buttons = Array.from(document.querySelectorAll('.code-open'));
  const btn = buttons[Number(index)];
  if (!btn) return false;
  btn.click();
  return true;
}

function openPanel() {
  const panel = $('artifacts-panel');
  panel.classList.remove('hidden');
  $('artifacts-empty').classList.add('hidden');
  applySavedWidth();
  if (window.__flintArtifactsOpen) window.__flintArtifactsOpen();
}

export function closePanel() {
  const panel = $('artifacts-panel');
  if (panel) panel.classList.add('hidden');
  current = null;
  versions = [];
}

function renderToPanel(art, previewable) {
  const previewTab = $('artifacts-tab-preview');
  const codeTab = $('artifacts-tab-code');
  const previewPane = $('artifacts-preview');
  const codePane = $('artifacts-code');

  // tabs visibility
  previewTab.classList.toggle('hidden', !previewable);
  previewTab.setAttribute('aria-disabled', String(!previewable));
  const showPreview = previewable && !previewTab.classList.contains('hidden') &&
    previewTab.getAttribute('aria-selected') === 'true';
  previewTab.setAttribute('aria-selected', String(showPreview));
  codeTab.setAttribute('aria-selected', String(!showPreview));
  previewPane.classList.toggle('hidden', !showPreview);
  codePane.classList.toggle('hidden', showPreview);

  // title
  $('artifacts-name').textContent = art.name;

  // version dropdown: same-name artifacts in this chat, newest last
  const chatId = current ? current.chatId : chatIdNow();
  versions = (registry.get(chatId) || [])
    .filter((a) => a.name === art.name)
    .sort((a, b) => a.at - b.at);
  const sel = $('artifacts-version');
  sel.textContent = '';
  versions.forEach((v, i) => {
    const opt = document.createElement('option');
    opt.value = String(i);
    opt.textContent = 'v' + (i + 1) + (v.hash === art.hash ? ' (current)' : '');
    sel.appendChild(opt);
  });
  if (versions.length > 1) {
    $('artifacts-version').parentElement.classList.add('show');
    currentIndex = versions.findIndex((v) => v.hash === art.hash);
    sel.value = String(currentIndex);
  } else {
    $('artifacts-version').parentElement.classList.remove('show');
  }

  // preview content
  const iframe = $('artifacts-iframe');
  const isPreviewable = previewable;
  if (isPreviewable) {
    iframe.srcdoc = srcdocFor(art.code);
  } else {
    iframe.srcdoc = '';
  }

  // code tab
  $('artifacts-code-el').textContent = art.code || '';

  if (!showPreview && !previewable) {
    // non-previewable artifacts default to the Code tab
    previewTab.classList.add('hidden');
    previewTab.setAttribute('aria-selected', 'false');
    codeTab.setAttribute('aria-selected', 'true');
    previewPane.classList.add('hidden');
    codePane.classList.remove('hidden');
    codePane.scrollTop = 0;
  }
}

const CSP_META = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src data: blob:">';

/** Build the srcdoc: strict CSP meta at the top, no network access. */
function srcdocFor(code) {
  const body = /<html[\s>]/i.test(code) || /<!doctype\s+html/i.test(code)
    ? code
    : '<body>\n' + code + '\n</body>';
  return '<!doctype html>\n<html><head><meta charset="utf-8">\n' + CSP_META + '\n</head>' + body + '</html>';
}

function detectLangFromCode(code) {
  if (/^\s*<svg[\s>]/i.test(code)) return 'svg';
  if (/^\s*<!doctype\s+html/i.test(code) || /^\s*<html[\s>]/i.test(code)) return 'html';
  return 'html';
}

/* ------------------------------------------------------------
   Actions: copy / download / close / version switch / tabs
   ------------------------------------------------------------ */

function currentArtifact() {
  if (!current) return null;
  const list = registry.get(current.chatId) || [];
  return list.find((a) => a.hash === current.hash) || null;
}

function copyCurrent() {
  const art = currentArtifact();
  if (!art) return;
  navigator.clipboard.writeText(art.code).then(
    () => { const b = $('artifacts-copy'); b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy'; }, 1200); },
    () => toast('Copy failed', true)
  );
}

function downloadCurrent() {
  const art = currentArtifact();
  if (!art) return;
  const ext = art.lang === 'svg' ? 'svg' : art.lang === 'html' ? 'html' : 'txt';
  const slug = (art.name || 'artifact').toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const v = versions.length > 1 ? '-' + (currentIndex + 1) : '';
  const blob = new Blob([art.code], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = slug + v + '.' + ext;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/* ------------------------------------------------------------
   Resize: drag handle, width remembered (percent)
   ------------------------------------------------------------ */

function applySavedWidth() {
  const panel = $('artifacts-panel');
  let pct = 45;
  try {
    const saved = parseFloat(localStorage.getItem(STORE_KEY));
    if (saved >= 20 && saved <= 80) pct = saved;
  } catch (e) { /* ignore */ }
  panel.style.width = pct + '%';
}

function setupResize() {
  const handle = $('artifacts-drag');
  const panel = $('artifacts-panel');
  let dragging = false;

  handle.addEventListener('pointerdown', (e) => {
    dragging = true;
    handle.classList.add('dragging');
    panel.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  handle.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const avail = window.innerWidth;
    const want = avail - e.clientX;
    const max = avail - 300;
    const w = Math.min(max, Math.max(MIN_W, want));
    panel.style.width = w + 'px';
  });
  const end = () => {
    if (!dragging) return;
    dragging = false;
    handle.classList.remove('dragging');
    const pct = Math.round((panel.getBoundingClientRect().width / window.innerWidth) * 100);
    try { localStorage.setItem(STORE_KEY, String(pct)); } catch (e) { /* ignore */ }
  };
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
}

/* ------------------------------------------------------------
   Setup
   ------------------------------------------------------------ */

export function setupArtifacts() {
  const panel = $('artifacts-panel');
  if (!panel) return;

  $('artifacts-close').addEventListener('click', closePanel);
  $('artifacts-copy').addEventListener('click', copyCurrent);
  $('artifacts-download').addEventListener('click', downloadCurrent);

  $('artifacts-tab-preview').addEventListener('click', () => {
    $('artifacts-tab-preview').setAttribute('aria-selected', 'true');
    $('artifacts-tab-code').setAttribute('aria-selected', 'false');
    $('artifacts-preview').classList.remove('hidden');
    $('artifacts-code').classList.add('hidden');
  });
  $('artifacts-tab-code').addEventListener('click', () => {
    $('artifacts-tab-preview').setAttribute('aria-selected', 'false');
    $('artifacts-tab-code').setAttribute('aria-selected', 'true');
    $('artifacts-preview').classList.add('hidden');
    $('artifacts-code').classList.remove('hidden');
    const pre = $('artifacts-code');
    pre.scrollTop = 0;
  });

  $('artifacts-version').addEventListener('change', (e) => {
    if (!current) return;
    const v = versions[Number(e.target.value)];
    if (!v) return;
    current.hash = v.hash;
    currentIndex = Number(e.target.value);
    renderToPanel(v, !!v.lang && ARTIFACT_LANGS.has(v.lang));
  });

  // Esc closes the panel
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !panel.classList.contains('hidden')) {
      closePanel();
    }
  });

  setupResize();
}
