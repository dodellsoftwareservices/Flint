/* ============================================================
   Flint Chat — reusable in-app confirm / prompt dialog.

   confirmDialog(message, { title, danger, confirmLabel, cancelLabel })
     -> Promise<boolean>  (resolves false on cancel / Esc / backdrop)
   promptDialog(message, { title, value, placeholder, confirmLabel })
     -> Promise<string|null>  (null on cancel; trimmed value otherwise)

   Both return focus to the opener, close on Esc / outside click and
   are keyboard accessible (Enter confirms, Esc cancels). The markup is
   created each time so the dialog works anywhere and never conflicts
   with pre-existing modal markup.
   ============================================================ */
import { $ } from './util.js';

/** create (once) a shared backdrop used by both dialog flavours */
function ensureBackdrop() {
  let bd = $('flint-dialog-backdrop');
  if (bd) return bd;
  bd = document.createElement('div');
  bd.id = 'flint-dialog-backdrop';
  bd.className = 'modal-backdrop hidden';
  bd.setAttribute('role', 'presentation');
  document.body.appendChild(bd);
  return bd;
}

function buildBox(opts) {
  const box = document.createElement('div');
  box.className = 'modal flint-dialog';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  const title = document.createElement('h2');
  title.id = 'flint-dialog-title';
  title.textContent = opts.title || 'Confirm';
  box.appendChild(title);
  const msg = document.createElement('p');
  msg.className = 'flint-dialog-msg';
  msg.textContent = opts.message || '';
  box.appendChild(msg);
  return { box, title, msg };
}

function focusTrap(box) {
  const focusables = () => Array.from(box.querySelectorAll('button, input, [tabindex]:not([tabindex="-1"])'))
    .filter((n) => !n.disabled && n.offsetParent !== null);
  box.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const items = focusables();
    if (!items.length) { e.preventDefault(); return; }
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
}

/**
 * confirmDialog(message, opts) -> Promise<boolean>
 */
export function confirmDialog(message, opts = {}) {
  return new Promise((resolve) => {
    const opener = document.activeElement;
    const backdrop = ensureBackdrop();
    const { box } = buildBox(opts);
    const actions = document.createElement('div');
    actions.className = 'modal-actions';

    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      backdrop.classList.add('hidden');
      backdrop.textContent = '';
      if (opener && opener.focus) opener.focus();
      resolve(val);
    };

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'small-btn';
    cancelBtn.textContent = opts.cancelLabel || 'Cancel';
    cancelBtn.addEventListener('click', () => finish(false));
    actions.appendChild(cancelBtn);

    const okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.className = opts.danger ? 'danger-btn' : 'primary-btn';
    okBtn.textContent = opts.confirmLabel || 'OK';
    okBtn.addEventListener('click', () => finish(true));
    actions.appendChild(okBtn);

    box.appendChild(actions);
    backdrop.appendChild(box);
    backdrop.classList.remove('hidden');
    focusTrap(box);
    okBtn.focus();
    if (opts.danger) cancelBtn.focus(); // keep the safe default on the safe button

    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); finish(false); }
      else if (e.key === 'Enter' && e.target === box.querySelector('p')) { e.preventDefault(); finish(true); }
    };
    backdrop.addEventListener('keydown', onKey);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) finish(false);
    });
  });
}

/**
 * promptDialog(message, opts) -> Promise<string|null>
 */
export function promptDialog(message, opts = {}) {
  return new Promise((resolve) => {
    const opener = document.activeElement;
    const backdrop = ensureBackdrop();
    const { box } = buildBox(opts);
    const input = document.createElement('input');
    input.type = 'text';
    input.id = 'flint-dialog-input';
    input.value = opts.value != null ? String(opts.value) : '';
    if (opts.placeholder) input.placeholder = opts.placeholder;
    input.autocomplete = 'off';
    box.appendChild(input);

    const actions = document.createElement('div');
    actions.className = 'modal-actions';

    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      backdrop.classList.add('hidden');
      backdrop.textContent = '';
      if (opener && opener.focus) opener.focus();
      resolve(val);
    };

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'small-btn';
    cancelBtn.textContent = opts.cancelLabel || 'Cancel';
    cancelBtn.addEventListener('click', () => finish(null));
    actions.appendChild(cancelBtn);

    const okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.className = 'primary-btn';
    okBtn.textContent = opts.confirmLabel || 'OK';
    okBtn.addEventListener('click', () => {
      const v = input.value.trim();
      if (opts.required && !v) { input.focus(); return; }
      finish(v);
    });
    actions.appendChild(okBtn);

    box.appendChild(actions);
    backdrop.appendChild(box);
    backdrop.classList.remove('hidden');
    focusTrap(box);
    input.focus();
    input.select();

    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); finish(null); }
      else if (e.key === 'Enter') {
        e.preventDefault();
        const v = input.value.trim();
        if (opts.required && !v) { input.focus(); return; }
        finish(v);
      }
    };
    backdrop.addEventListener('keydown', onKey);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) finish(null);
    });
  });
}

/** Replace window.confirm / window.prompt app-wide. */
export function setupDialogs() {
  window.confirm = (msg) => confirmDialog(msg, { confirmLabel: 'OK', cancelLabel: 'Cancel' });
  window.prompt = (msg, def) => promptDialog(msg, { value: def });
  window.confirmDialog = confirmDialog;
  window.promptDialog = promptDialog;
}
