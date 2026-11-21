/* ============================================================
   Flint Chat — theme helper (D3).

   setTheme(name) applies a theme ('dark' | 'light' |
   'match-system') instantly, persists it, and keeps the
   window.__flintTheme copy used by theme-init.js. Also used by
   the FlintTest hook.
   ============================================================ */

const VALID = ['dark', 'light', 'match-system'];

export function setTheme(name) {
  const v = String(name || 'dark').toLowerCase().replace(/\s+/g, '-');
  const root = document.documentElement;
  root.setAttribute('data-theme', VALID.includes(v) ? v : 'dark');
  try {
    localStorage.setItem('flint.theme', VALID.includes(v) ? v : 'dark');
    window.__flintTheme = root.getAttribute('data-theme');
  } catch (e) { /* ignore */ }
  return root.getAttribute('data-theme');
}

/** Set the theme from the settings object (used after loadSettings). */
export function applySettingsTheme(s) {
  if (s && s.theme) setTheme(s.theme);
}
