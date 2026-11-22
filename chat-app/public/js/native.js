/* ============================================================
   Flint Chat — desktop native bridge (menu commands + external
   links). window.flintNative is exposed by the Electron preload
   (or undefined in a plain browser); every call degrades
   gracefully to the in-page equivalent.
   ============================================================ */

/**
 * Open a URL in the OS default browser when the desktop shell is
 * present, otherwise fall back to a new tab (noopener).
 */
export function openExternal(url) {
  const n = window.flintNative;
  if (n && typeof n.openExternal === 'function') {
    try { n.openExternal(url); return; } catch (e) { /* fall through */ }
  }
  window.open(url, '_blank', 'noopener');
}

/**
 * Subscribe to desktop menu commands. Returns an unsubscribe fn.
 * Actions are wired on demand (dynamic imports) so a plain-browser
 * session that never receives a command pays nothing.
 */
export function setupNativeMenu() {
  const n = window.flintNative;
  if (!n || typeof n.onMenuCommand !== 'function') return () => {};
  return n.onMenuCommand((command) => {
    switch (command) {
      case 'new-chat':
        import('./sidebar.js').then((m) => m.newChat()).catch(() => {});
        break;
      case 'new-project':
        import('./projects.js').then((m) => m.createProjectModal()).catch(() => {});
        break;
      case 'settings':
        import('./settingsPage.js').then((m) => m.openSettingsPage()).catch(() => {});
        break;
      case 'toggle-sidebar':
        import('./sidebar.js').then((m) => m.toggleSidebar()).catch(() => {});
        break;
      case 'palette':
        import('./palette.js').then((m) => m.openPalette()).catch(() => {});
        break;
      case 'mode-chat':
        import('./mode.js').then((m) => m.setMode('chat', true)).catch(() => {});
        break;
      case 'mode-swarm':
        import('./mode.js').then((m) => m.setMode('swarm', true)).catch(() => {});
        break;
      case 'shortcuts':
        import('./shortcuts.js').then((m) => m.openShortcutsSheet()).catch(() => {});
        break;
      default:
        // unknown command — ignore
        break;
    }
  });
}
