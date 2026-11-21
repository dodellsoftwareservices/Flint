/* ============================================================
   Flint Chat — settings bootstrap (kept for loadSettings() +
   banner state; the UI itself is the full Settings page, E3).
   ============================================================ */
import { api } from './api.js';
import { state } from './state.js';
import { $ } from './util.js';
import { updateModelLabel, refreshModels } from './models.js';

/** Fetch /api/settings into shared state; graceful on failure/404. */
export async function loadSettings() {
  try {
    const data = await api('/api/settings');
    state.settings = (data && typeof data === 'object') ? data : { hasKey: false, keySource: null, defaultModel: 'openrouter/auto', flintRoot: '' };
  } catch (e) {
    state.settings = { hasKey: false, keySource: null, defaultModel: 'openrouter/auto', flintRoot: '' };
  }
  if (!state.settings.defaultModel) state.settings.defaultModel = 'openrouter/auto';
  // D3: apply the saved theme + font size from the server settings
  import('./theme.js').then((t) => {
    if (state.settings.theme) t.setTheme(state.settings.theme);
    if (state.settings.fontSize) {
      const v = String(state.settings.fontSize).toUpperCase();
      const root = document.documentElement;
      if (v === 'M') root.removeAttribute('data-font-size');
      else root.setAttribute('data-font-size', v.toLowerCase());
    }
  }).catch(() => {});
  const banner = $('banner-no-key');
  if (banner) banner.classList.toggle('hidden', !!state.settings.hasKey);
  const em1 = $('empty-model');
  if (em1) em1.textContent = state.currentModel || state.settings.defaultModel;
}

/** Kept for compatibility: the old dialog is gone; open the full page. */
export function openSettings() {
  return import('./settingsPage.js').then((m) => m.openSettingsPage());
}

/** No-op setup (the page binds its own controls when mounted). */
export function setupSettings() {
  void api; void updateModelLabel; void refreshModels;
}
