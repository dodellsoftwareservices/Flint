/* ============================================================
   Flint Chat — theme init (classic script, runs in <head> before
   first paint so the light theme never flashes on load).

   Reads flint.theme ('dark' | 'light' | 'match-system') and sets
   <html data-theme="..."> immediately. Also restores the font
   size preset via data-font-size. No imports, no DOMContentLoaded
   — must run synchronously. script-src is 'self' only, so this is
   an external file, not an inline script.
   ============================================================ */
(function () {
  try {
    var theme = localStorage.getItem('flint.theme');
    if (!theme) theme = 'dark';
    var root = document.documentElement;
    root.setAttribute('data-theme', theme);

    var fs = localStorage.getItem('flint.fontSize');
    if (fs && fs !== 'M') root.setAttribute('data-font-size', String(fs).toLowerCase());
    else root.removeAttribute('data-font-size');

    /* keep a copy handy for code that applies the theme on change */
    window.__flintTheme = theme;
  } catch (e) {
    /* localStorage unavailable: stay with the CSS default (dark) */
    document.documentElement.setAttribute('data-theme', 'dark');
    window.__flintTheme = 'dark';
  }
})();
