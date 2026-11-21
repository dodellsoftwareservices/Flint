/* ============================================================
   Flint Chat — focus management helpers (D3 polish).

   - trapFocus(root): returns a cleanup that restores focus to the
     element that was focused before the trap was installed.
   - For popovers: rememberFocus()/restoreFocus() are convenience
     wrappers so "return focus on close" is one line.
   ============================================================ */

const FOCUSABLE = 'button, input, select, textarea, [href], [tabindex]:not([tabindex="-1"])';

function focusableIn(root) {
  return Array.from(root.querySelectorAll(FOCUSABLE)).filter((n) => !n.disabled && n.offsetParent !== null);
}

/**
 * Trap Tab inside root while it is open.
 * rootKeydown should be called from a keydown listener on the root
 * (or the document while open). Returns a function that stops the trap.
 */
export function trapFocus(root, rootKeydown) {
  const onKey = (e) => {
    if (e.key !== 'Tab') return;
    const items = focusableIn(root);
    if (!items.length) { e.preventDefault(); return; }
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && (document.activeElement === first || !root.contains(document.activeElement))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (document.activeElement === last || !root.contains(document.activeElement))) {
      e.preventDefault();
      first.focus();
    }
  };
  (rootKeydown || root).addEventListener('keydown', onKey);
  return () => (rootKeydown || root).removeEventListener('keydown', onKey);
}

/** Record the currently focused element (for return-on-close). */
export function rememberFocus() {
  const el = document.activeElement;
  return () => {
    if (el && el.focus && el.isConnected) el.focus();
  };
}

/** Convenience: rememberFocus when a popover opens. */
export function openPopover(root, focusFirst) {
  const restore = rememberFocus();
  root.classList.remove('hidden');
  if (focusFirst) {
    const items = focusableIn(root);
    if (items.length) setTimeout(() => items[0].focus(), 10);
  }
  return restore;
}
