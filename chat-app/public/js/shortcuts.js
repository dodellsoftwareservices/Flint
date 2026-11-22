/* ============================================================
   Flint Chat — keyboard shortcuts (D1):
   ⌘N new chat · ⌘K palette · ⌘, settings · ⌘⇧S sidebar ·
   ⌘/ composer · ⌘⇧C compare · Esc stop/close · ? shortcuts ·
   ↑ in an empty composer edits your last message.
   ============================================================ */
import { state } from './state.js';
import { $ } from './util.js';
import { rememberFocus, trapFocus } from './focus.js';

function mod(e) {
  return e.metaKey || e.ctrlKey;
}

export function setupShortcuts() {
  // Esc: stop streaming / close popovers / menus
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !e.defaultPrevented) {
      // streaming stop is handled by composer's send button logic; keep it here
      if (state.isStreaming) {
        if (state.streamAbort) state.streamAbort.abort();
        e.preventDefault();
        return;
      }
      closeAllPopovers();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (mod(e) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      import('./palette.js').then((m) => m.openPalette());
    } else if (mod(e) && e.key === ',') {
      e.preventDefault();
      import('./settingsPage.js').then((m) => m.openSettingsPage());
    } else if (mod(e) && e.shiftKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      import('./sidebar.js').then((m) => m.toggleSidebar());
    } else if (mod(e) && e.key === '/') {
      e.preventDefault();
      focusComposer();
    } else if (mod(e) && e.shiftKey && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      import('./compare.js').then((m) => { m.openCompareView(); });
    } else if (mod(e) && e.key.toLowerCase() === 'n') {
      e.preventDefault();
      import('./sidebar.js').then((m) => m.newChat());
    } else if (e.key === '?') {
      e.preventDefault();
      openShortcutsSheet();
    }
  });

  // ↑ in an empty composer edits your last user message
  const composer = $('composer');
  composer.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowUp' && !e.shiftKey) {
      if (composer.value.trim() === '' && !state.isStreaming && state.currentChat) {
        const msgs = state.currentChat.messages || [];
        for (let i = msgs.length - 1; i >= 0; i--) {
          if (msgs[i].role === 'user') {
            e.preventDefault();
            import('./chat.js').then((m) => m.editLastUserMessage(msgs[i]));
            return;
          }
        }
      }
    }
  });

  // ? on non-editable targets only
  document.addEventListener('keydown', (e) => {
    const t = e.target;
    const editable = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
    if (e.key === '?' && !editable) openShortcutsSheet();
  });
}

function focusComposer() {
  const ta = $('composer');
  if (!ta) return;
  const pane = $('pane-chat');
  if (pane.classList.contains('hidden')) {
    import('./sidebar.js').then((m) => m.closePageView());
  }
  ta.focus();
}

export function closeAllPopovers() {
  const hidden = ['model-popover', 'attach-menu', 'context-popover', 'params-popover'];
  hidden.forEach((id) => {
    const el = $(id);
    if (el) el.classList.add('hidden');
  });
  const retry = document.getElementById('retry-menu');
  if (retry) retry.remove();
  import('./chatMenu.js').then((m) => m.closeChatMenu()).catch(() => {});
}

/* listen for a page/mode switch anywhere in the app: when a view opens or
   the mode changes, popovers from the previous view must not linger. */
document.addEventListener('flint:close-popovers', closeAllPopovers);

/* ---------------- shortcuts sheet ---------------- */

let shortcutsRestore = null;
let shortcutsUntrap = null;

export function openShortcutsSheet() {
  $('shortcuts-backdrop').classList.remove('hidden');
  shortcutsRestore = rememberFocus();
  shortcutsUntrap = trapFocus($('shortcuts-backdrop'));
  $('shortcuts-close').focus();
}

export function setupShortcutsSheet() {
  const b = $('btn-shortcuts');
  if (b) b.addEventListener('click', () => openShortcutsSheet());
  $('shortcuts-close').addEventListener('click', () => closeShortcutsSheet());
  $('shortcuts-backdrop').addEventListener('click', (e) => {
    if (e.target === $('shortcuts-backdrop')) closeShortcutsSheet();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('shortcuts-backdrop').classList.contains('hidden')) {
      closeShortcutsSheet();
    }
  });
}

function closeShortcutsSheet() {
  $('shortcuts-backdrop').classList.add('hidden');
  if (shortcutsUntrap) { try { shortcutsUntrap(); } catch (e) { /* ignore */ } shortcutsUntrap = null; }
  if (shortcutsRestore) { try { shortcutsRestore(); } catch (e) { /* ignore */ } shortcutsRestore = null; }
}
