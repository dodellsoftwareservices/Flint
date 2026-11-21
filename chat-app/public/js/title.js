/* ============================================================
   Flint Chat — document.title sync (D3 polish).

   The window title follows the open chat / page:
   - chat open      → "<chat title> · Flint Chat"
   - page view      → "<page label> · Flint Chat"
   - otherwise      → "Flint Chat"
   ============================================================ */
import { state } from './state.js';

export function setupTitleSync() {
  const update = () => {
    let label = null;
    if (state.currentChat && state.currentChat.title) {
      label = state.currentChat.title;
    } else if (state.editingProject && state.editingProject.name) {
      label = state.editingProject.name;
    } else if (state.currentChat) {
      label = 'New chat';
    }
    // page views set the header label via sidebar's currentPageView;
    // read the DOM element that mirrors it for simplicity
    const pageTitle = document.getElementById('page-title');
    const headerTitle = document.getElementById('header-title');
    if (label == null && headerTitle && !headerTitle.classList.contains('hidden')) {
      label = headerTitle.textContent;
    }
    if (label == null && pageTitle && !pageTitle.classList.contains('hidden')) {
      label = pageTitle.textContent;
    }
    document.title = label ? label + ' · Flint Chat' : 'Flint Chat';
  };

  // re-run whenever the chat / page changes
  const re = () => setTimeout(update, 0);
  document.addEventListener('flint:viewchange', re);
  // cheap interval fallback: also cover header re-renders that don't emit
  setInterval(() => {
    const t = document.title;
    update();
    if (document.title !== t) { /* title changed */ }
  }, 1200);

  update();
}

/** Emit a view-change event (called by sidebar when pages switch). */
export function notifyViewChange() {
  document.dispatchEvent(new CustomEvent('flint:viewchange'));
}
