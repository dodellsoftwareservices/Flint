/* ============================================================
   Flint Chat — markdown rendering (marked + DOMPurify + hljs)

   D3: code blocks get a header bar with the language label, Copy,
   a wrap toggle, and (for html/svg or >25-line blocks) an "Open"
   button that opens the artifacts side panel. Rendered content is
   scanned by artifacts.js so Open buttons stay in sync.
   ============================================================ */
import { toast } from './util.js';

/**
 * renderMarkdown(text) -> a <div> element.
 * Uses window.marked + window.DOMPurify when present; falls back
 * to plain textContent otherwise. Never inserts unsanitised HTML.
 */
export function renderMarkdown(text) {
  const container = document.createElement('div');
  const hasLibs = typeof window.marked !== 'undefined' && typeof window.DOMPurify !== 'undefined';
  if (!hasLibs) {
    container.textContent = text || '';
    return container;
  }
  let html;
  try {
    html = window.marked.parse(text || '', { async: false }) || '';
  } catch (e) {
    container.textContent = text || '';
    return container;
  }
  const clean = window.DOMPurify.sanitize(html, {
    ADD_ATTR: ['target', 'rel'],
    afterSanitizeAttributes: function (node) {
      if (node.tagName === 'A' && node.hasAttribute('href')) {
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer');
      }
    }
  });
  container.innerHTML = clean;
  container.querySelectorAll('pre code').forEach((block) => {
    if (window.hljs) {
      try { window.hljs.highlightElement(block); } catch (e) { /* leave as-is */ }
    }
    addCodeChrome(block);
  });

  // D3: give artifacts.js a chance to add Open buttons + version registry
  try {
    import('./artifacts.js').then((m) => m.scanCodeBlocks(container));
  } catch (e) { /* ignore */ }
  return container;
}

/** Header bar with language label, Copy, wrap toggle (Open added by artifacts). */
function addCodeChrome(block) {
  const pre = block.parentNode;
  if (!pre || pre.querySelector('.code-head')) return;
  const lang = detectLang(block) || 'text';

  const head = document.createElement('div');
  head.className = 'code-head';

  const langEl = document.createElement('span');
  langEl.className = 'code-lang';
  langEl.textContent = lang;

  const copy = document.createElement('button');
  copy.type = 'button';
  copy.textContent = 'Copy';
  copy.addEventListener('click', () => {
    const text = block.innerText || block.textContent || '';
    navigator.clipboard.writeText(text).then(
      () => { copy.textContent = 'Copied'; setTimeout(() => { copy.textContent = 'Copy'; }, 1200); },
      () => toast('Copy failed', true)
    );
  });

  const wrap = document.createElement('button');
  wrap.type = 'button';
  wrap.textContent = 'Wrap';
  wrap.setAttribute('aria-pressed', 'false');
  wrap.title = 'Toggle line wrapping';
  wrap.addEventListener('click', () => {
    const on = pre.classList.toggle('wrap');
    wrap.setAttribute('aria-pressed', String(on));
    wrap.textContent = on ? 'Unwrap' : 'Wrap';
  });

  head.appendChild(langEl);
  head.appendChild(copy);
  head.appendChild(wrap);
  pre.appendChild(head);
}

function detectLang(block) {
  const cls = (block.className || '') + ' ' + ((block.parentElement && block.parentElement.className) || '');
  const m = /(?:^|\s)language-([a-z0-9_+-]+)/i.exec(cls);
  if (m) return m[1];
  const m2 = /(?:^|\s)lang-([a-z0-9_+-]+)/i.exec(cls);
  if (m2) return m2[1];
  return null;
}
