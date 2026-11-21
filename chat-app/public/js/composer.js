/* ============================================================
   Flint Chat — composer (card, send/stop, setup)
   ============================================================ */
import { state } from './state.js';
import { $, autoGrow, updateSendState } from './util.js';
import { sendMessage, setStreamingUI } from './chat.js';

export function setupComposer() {
  const ta = $('composer');
  ta.addEventListener('input', () => {
    autoGrow(ta);
    updateSendState();
  });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendMessage();
    }
  });
  $('btn-send').addEventListener('click', () => {
    if (state.isStreaming) {
      if (state.streamAbort) state.streamAbort.abort();
    } else {
      sendMessage();
    }
  });
  // initial UI state
  setStreamingUI(false);
  updateSendState();
}
