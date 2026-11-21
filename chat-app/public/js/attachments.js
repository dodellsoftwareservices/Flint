/* ============================================================
   Flint Chat — attachments (A4)
   ============================================================ */
import { state, emit } from './state.js';
import { $, toast, el, fmtBytes, updateSendState } from './util.js';
import { modelById, modelSupports } from './models.js';

export const pendingAttachments = []; // [{ id, file, kind ('image'|'file'), name, mime, size, objectUrl, bad }]

function mirrorCount() {
  try { window.__flintPendingAttachments = pendingAttachments.length; } catch (e) { /* ignore */ }
}

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

function isImageType(file) {
  return IMAGE_TYPES.includes(file.type) || /\.(png|jpe?g|webp|gif)$/i.test(file.name || '');
}

/** determine the kind the server would derive (best effort, for client UX) */
function guessKind(file) {
  if (isImageType(file)) return 'image';
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '')) return 'pdf';
  return 'text';
}

function currentModelInfo() {
  return modelById(state.currentModel || state.settings.defaultModel);
}

/** The capability gating message for a kind, or null if allowed. */
function capabilityBlock(kind) {
  const model = currentModelInfo();
  if (!model) return null; // unknown model: allow (backend decides)
  if (kind === 'image' && !modelSupports(model, 'image')) {
    return (model.name || model.id) + " can't read images — pick a vision model";
  }
  if (kind === 'pdf' && !modelSupports(model, 'file')) {
    return (model.name || model.id) + " can't read PDF files — pick a model with file support";
  }
  return null;
}

function revokeObjectUrl(a) {
  if (a.objectUrl) { try { URL.revokeObjectURL(a.objectUrl); } catch (e) { /* ignore */ } a.objectUrl = null; }
}

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error || new Error('read failed'));
    r.readAsDataURL(file);
  });
}

/** Validate + attach files. Returns number actually attached. */
export async function attachFiles(files) {
  const list = Array.from(files || []);
  if (!list.length) return 0;
  let attached = 0;
  const errors = [];
  for (const file of list) {
    const kind = guessKind(file);
    const block = capabilityBlock(kind === 'pdf' ? 'pdf' : kind === 'image' ? 'image' : null);
    if (kind === 'image' && block) {
      toast(block, true);
      errors.push(block);
      continue;
    }
    if (kind === 'pdf' && block) {
      toast(block, true);
      errors.push(block);
      continue;
    }
    if (file.size > 10 * 1024 * 1024) {
      toast('"' + file.name + '" is larger than 10 MB', true);
      continue;
    }
    if (pendingAttachments.length >= 10) {
      toast('At most 10 attachments per message', true);
      break;
    }
    const a = {
      id: 'att-' + crypto.randomUUID(),
      file,
      kind, // 'image' | 'pdf' | 'text'
      name: file.name || 'file',
      mime: file.type || 'application/octet-stream',
      size: file.size,
      objectUrl: null,
      bad: null
    };
    if (kind === 'image') {
      a.objectUrl = URL.createObjectURL(file);
    }
    pendingAttachments.push(a);
    attached++;
  }
  renderPendingChips();
  updateSendState();
  mirrorCount();
  mirrorBlocked();
  emit('pending-attachments', pendingAttachments.length);
  return attached;
}

export function removePendingAttachment(id) {
  const idx = pendingAttachments.findIndex((a) => a.id === id);
  if (idx < 0) return;
  revokeObjectUrl(pendingAttachments[idx]);
  pendingAttachments.splice(idx, 1);
  renderPendingChips();
  updateSendState();
  mirrorCount();
  mirrorBlocked();
  emit('pending-attachments', pendingAttachments.length);
}

export function clearPendingAttachments() {
  pendingAttachments.slice().forEach((a) => revokeObjectUrl(a));
  pendingAttachments.length = 0;
  renderPendingChips();
  mirrorCount();
  mirrorBlocked();
  emit('pending-attachments', 0);
}

export function renderPendingChips() {
  const box = $('attachment-chips');
  box.textContent = '';
  if (!pendingAttachments.length) {
    box.classList.add('hidden');
    return;
  }
  box.classList.remove('hidden');
  pendingAttachments.forEach((a) => {
    const chip = el('div', { class: 'att-chip' + (a.bad ? ' bad' : ''), title: a.bad || '' });
    if (a.kind === 'image' && a.objectUrl) {
      chip.appendChild(el('img', { class: 'att-thumb', src: a.objectUrl, alt: a.name }));
    } else {
      const icon = el('span', {
        class: 'att-icon',
        html: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 1.5h4l3 3V14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V2.5a1 1 0 0 1 1-1Z"/><path d="M9.5 1.5v3.2h3"/></svg>'
      });
      chip.appendChild(icon);
    }
    const info = el('div', { class: 'att-info' });
    info.appendChild(el('div', { class: 'att-name', text: a.name }));
    info.appendChild(el('div', { class: 'att-size', text: fmtBytes(a.size) }));
    chip.appendChild(info);
    const rm = el('button', {
      class: 'att-remove',
      type: 'button',
      title: 'Remove',
      'aria-label': 'Remove ' + a.name,
      onclick: () => removePendingAttachment(a.id),
      html: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>'
    });
    chip.appendChild(rm);
    box.appendChild(chip);
  });
}

/** Build the attachments payload for POST /api/chats/:id/messages */
export async function buildAttachmentPayload() {
  const payload = [];
  for (const a of pendingAttachments) {
    const dataUrl = await readAsDataUrl(a.file);
    const base64 = dataUrl.split(',')[1] || '';
    payload.push({ name: a.name, mime: a.mime, dataBase64: base64 });
  }
  return payload;
}

/** Re-check pending attachments against the current model (model switch). */
export function recheckPendingCapabilities() {
  let changed = false;
  pendingAttachments.forEach((a) => {
    const block = capabilityBlock(a.kind === 'pdf' ? 'pdf' : a.kind === 'image' ? 'image' : null);
    if (block && !a.bad) { a.bad = block; changed = true; }
    else if (!block && a.bad) { a.bad = null; changed = true; }
  });
  if (changed) renderPendingChips();
  mirrorBlocked();
  updateSendState();
}

/** true while any pending attachment is capability-blocked */
export function hasBlockedAttachments() {
  return pendingAttachments.some((a) => !!a.bad);
}

function mirrorBlocked() {
  try { window.__flintBlockedAttachments = hasBlockedAttachments(); } catch (e) { /* ignore */ }
}

/* ---------------- + menu, paste, drop ---------------- */
export function setupAttachments() {
  const input = $('attach-file-input');
  $('btn-attach').addEventListener('click', (e) => {
    e.stopPropagation();
    toggleAttachMenu();
  });
  $('attach-menu-files').addEventListener('click', () => input.click());
  $('attach-menu-project').addEventListener('click', () => {
    closeAttachMenu();
    const pid = state.currentChat && state.currentChat.projectId;
    if (pid) import('./projects.js').then((m) => m.openProjectView(pid));
  });
  input.addEventListener('change', () => {
    attachFiles(input.files);
    input.value = '';
  });

  // paste into the textarea
  $('composer').addEventListener('paste', (e) => {
    const items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    const files = [];
    for (const it of items) {
      if (it.kind === 'file') {
        const f = it.getAsFile();
        if (f) files.push(f);
      }
    }
    if (!files.length) return;
    e.preventDefault();
    attachFiles(files);
  });

  // drag & drop anywhere on the chat pane
  const pane = $('pane-chat');
  const overlay = $('drop-overlay');
  let dragDepth = 0;
  pane.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
    e.preventDefault();
    dragDepth++;
    overlay.classList.remove('hidden');
  });
  pane.addEventListener('dragover', (e) => {
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
    e.preventDefault();
  });
  pane.addEventListener('dragleave', (e) => {
    if (dragDepth > 0) dragDepth--;
    if (!dragDepth) overlay.classList.add('hidden');
  });
  pane.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    overlay.classList.add('hidden');
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
      attachFiles(e.dataTransfer.files);
    }
  });

  // lightbox
  $('lightbox').addEventListener('click', () => $('lightbox').classList.add('hidden'));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('lightbox').classList.contains('hidden')) $('lightbox').classList.add('hidden');
  });

  // close menus on outside click
  document.addEventListener('click', (e) => {
    const menu = $('attach-menu');
    if (!menu.classList.contains('hidden') &&
        !menu.contains(e.target) && e.target.id !== 'btn-attach') {
      closeAttachMenu();
    }
  });

  emit('pending-attachments', pendingAttachments.length);
}

export function toggleAttachMenu() {
  const menu = $('attach-menu');
  const show = menu.classList.contains('hidden');
  // "Add project file…" only when the chat is in a project
  const inProject = !!(state.currentChat && state.currentChat.projectId);
  $('attach-menu-project').classList.toggle('hidden', !inProject);
  // capability hints + file input accept
  const model = currentModelInfo();
  const lines = [];
  const input = $('attach-file-input');
  if (model) {
    const canImg = modelSupports(model, 'image');
    const canFile = modelSupports(model, 'file');
    lines.push(canImg ? 'Images: supported' : 'Images: not supported by this model');
    lines.push(canFile ? 'Files: supported' : 'Files: not supported by this model');
    // exclude images from the file input when the model can't read them
    if (!canImg && canFile) input.accept = '.pdf,.txt,.md,.json,.js,.py,.html,.css,.csv,.xml,.yml,.yaml,.log,text/*';
    else if (!canImg) input.accept = '.txt,.md,.json,.js,.py,.html,.css,.csv,.xml,.yml,.yaml,.log,text/*';
    else if (!canFile) input.accept = 'image/png,image/jpeg,image/webp,image/gif';
    else input.accept = '*';
  }
  $('attach-menu-caps').textContent = lines.join('  ·  ');
  if (show) menu.classList.remove('hidden');
  else closeAttachMenu();
}

export function closeAttachMenu() {
  $('attach-menu').classList.add('hidden');
}

/** Open the lightbox for a transcript attachment image URL. */
export function openLightbox(src, alt) {
  const img = $('lightbox-img');
  img.src = src;
  img.alt = alt || '';
  $('lightbox').classList.remove('hidden');
}
