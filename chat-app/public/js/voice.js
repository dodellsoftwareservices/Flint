/* ============================================================
   Flint Chat — Voice input (D3).

   The mic button + chevron live in the composer. The chevron
   opens a menu of input devices (navigator.mediaDevices
   .enumerateDevices) and a "Transcription model" list (models
   with supportsAudio; the choice is remembered in localStorage).

   Clicking the mic records with MediaRecorder (button turns
   var(--red) with a mm:ss timer; click again stops; Esc
   cancels). The recording is converted to a 16 kHz mono 16-bit
   WAV in the browser (AudioContext.decodeAudioData → resample
   with OfflineAudioContext → PCM16 + RIFF header) and sent to
   POST /api/transcribe { audioBase64, format: "wav", model }
   (≤ 25 MB, 60 s timeout). The returned { text } is inserted at
   the cursor in the composer.

   Disabling: if no audio-capable model exists, getUserMedia is
   unavailable, or permission is denied, the mic is disabled with
   the reason as its title. When the backend hasn't shipped
   (404), the menu shows a calm note and the mic stays disabled.
   ============================================================ */
import { state } from './state.js';
import { $, toast, el } from './util.js';

const MODEL_KEY = 'flint.transcribeModel';
const DEVICE_KEY = 'flint.transcribeDevice';
const MAX_BYTES = 25 * 1024 * 1024; // 25 MB
const TIMEOUT_MS = 60000;

let recorder = null;
let chunks = [];
let timerHandle = null;
let recordStart = 0;
let recording = false;
let hardBlock = null; // permanent disable reason (mic permission/device errors)

let devices = [];
let deviceId = null;
let modelId = null;

/* ------------------------------------------------------------
   Setup
   ------------------------------------------------------------ */

export function setupVoice() {
  const mic = $('btn-mic');
  const chevron = $('btn-mic-chevron');
  if (!mic || !chevron) return;

  try { modelId = localStorage.getItem(MODEL_KEY) || null; } catch (e) { /* ignore */ }
  try { deviceId = localStorage.getItem(DEVICE_KEY) || null; } catch (e) { /* ignore */ }

  // models load async; refresh capability state once they arrive
  import('./models.js').then((modelsMod) => {
    modelsMod.onModelsChanged(() => {
      renderModels();
      updateEnabled();
      if (!$('mic-menu').classList.contains('hidden')) updateMenuNote();
    });
  }).catch(() => {});

  mic.addEventListener('click', () => {
    if (recording) { stopRecording(); return; }
    if (!canUseMic()) { toast(mic.title || 'Microphone unavailable', true); return; }
    startRecording();
  });
  chevron.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleMenu();
  });
  mic.addEventListener('click', (e) => { e.stopPropagation(); });

  // outside click closes the menu
  document.addEventListener('click', (e) => {
    const menu = $('mic-menu');
    if (menu && !menu.classList.contains('hidden') && !menu.contains(e.target) &&
        e.target.id !== 'btn-mic-chevron' && e.target.id !== 'btn-mic') {
      menu.classList.add('hidden');
    }
  });

  // Esc cancels an active recording
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && recording) {
      cancelRecording();
    }
  });

  // menu content
  refreshDevices();
  renderDevices();
  renderModels();
  updateEnabled();

  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
    navigator.mediaDevices.addEventListener('devicechange', () => {
      refreshDevices();
      renderDevices();
    });
  }
}

/* ------------------------------------------------------------
   Menu
   ------------------------------------------------------------ */

function toggleMenu() {
  const menu = $('mic-menu');
  const show = menu.classList.contains('hidden');
  menu.classList.toggle('hidden', !show);
  if (show) {
    refreshDevices();
    renderDevices();
    renderModels();
    updateMenuNote();
  }
}

function refreshDevices() {
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== 'function') {
    devices = [];
    return;
  }
  navigator.mediaDevices.enumerateDevices()
    .then((list) => {
      devices = (list || []).filter((d) => d.kind === 'audioinput');
      renderDevices();
    })
    .catch(() => { devices = []; renderDevices(); });
}

function renderDevices() {
  const box = $('mic-devices');
  if (!box) return;
  box.textContent = '';
  const list = devices.length ? devices : [{ deviceId: 'default', label: 'Default microphone' }];
  const current = deviceId || 'default';
  list.forEach((d) => {
    const id = d.deviceId || 'default';
    const btn = el('button', {
      type: 'button', class: 'mm-item' + (id === current ? ' active' : ''),
      text: d.label || (d.deviceId === 'default' ? 'Default microphone' : 'Microphone ' + (id.slice(0, 4))),
      onclick: () => {
        deviceId = id;
        try { localStorage.setItem(DEVICE_KEY, id); } catch (e) { /* ignore */ }
        renderDevices();
      }
    });
    if (id === current) btn.appendChild(el('span', { class: 'mm-check', text: '✓' }));
    box.appendChild(btn);
  });
}

function audioModels() {
  return state.models.filter((m) => !!m.supportsAudio);
}

function renderModels() {
  const box = $('mic-models');
  if (!box) return;
  box.textContent = '';
  const list = audioModels();
  const current = modelId && list.some((m) => m.id === modelId) ? modelId : (list[0] ? list[0].id : null);
  list.forEach((m) => {
    const btn = el('button', {
      type: 'button', class: 'mm-item' + (m.id === current ? ' active' : ''),
      text: m.name || m.id,
      title: m.id,
      onclick: () => {
        modelId = m.id;
        try { localStorage.setItem(MODEL_KEY, m.id); } catch (e) { /* ignore */ }
        renderModels();
        updateEnabled();
      }
    });
    if (m.id === current) btn.appendChild(el('span', { class: 'mm-check', text: '✓' }));
    box.appendChild(btn);
  });
}

function updateMenuNote() {
  const note = $('mic-menu-note');
  if (!note) return;
  const m = audioModels();
  if (!m.length) {
    note.textContent = 'No model with audio support is available yet — voice input is disabled.';
  } else if (enableReason()) {
    note.textContent = enableReason();
  } else {
    note.textContent = '';
  }
}

/* ------------------------------------------------------------
   Enabled / disabled state
   ------------------------------------------------------------ */

function micStatus() {
  const mic = $('btn-mic');
  if (!mic) return null;
  if (hardBlock) return hardBlock;
  const m = audioModels();
  if (!m.length) return 'No audio-capable model is available yet.';
  if (typeof navigator.mediaDevices === 'undefined' || typeof navigator.mediaDevices.getUserMedia !== 'function') {
    return 'Voice input needs a browser with microphone support.';
  }
  return null;
}

function canUseMic() {
  return !micStatus();
}

function enableReason() {
  return micStatus();
}

function updateEnabled() {
  const mic = $('btn-mic');
  const chevron = $('btn-mic-chevron');
  if (!mic || !chevron) return;
  const reason = micStatus();
  const hasModels = audioModels().length > 0;
  // never disable while recording — the same button stops the recording
  mic.disabled = !!reason && !recording;
  chevron.disabled = !hasModels;
  mic.title = reason || (recording ? 'Stop recording' : 'Record voice input');
  chevron.title = hasModels ? 'Voice input options' : reason || 'No audio-capable model';
}

/* ------------------------------------------------------------
   Recording: MediaRecorder, timer, stop / cancel
   ------------------------------------------------------------ */

async function startRecording() {
  const reason = micStatus();
  if (reason) { toast(reason, true); return; }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: deviceId ? { deviceId: { exact: deviceId } } : true,
      video: false
    });
    const mime = pickMime();
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    chunks = [];
    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    rec.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
      chunks = [];
      if (recording) {
        recording = false;
        clearTimer();
        transcribe(blob);
      }
    };
    rec.start();
    recorder = rec;
    recording = true;
    recordStart = Date.now();
    $('btn-mic').classList.add('recording');
    $('btn-mic').title = 'Stop recording';
    $('mic-timer').classList.remove('hidden');
    $('mic-timer').textContent = '0:00';
    timerHandle = setInterval(() => {
      const s = Math.max(0, Math.floor((Date.now() - recordStart) / 1000));
      const mm = Math.floor(s / 60);
      const ss = s % 60;
      $('mic-timer').textContent = mm + ':' + String(ss).padStart(2, '0');
    }, 250);
  } catch (e) {
    const err = (e && e.name) || '';
    let msg = 'Microphone unavailable';
    if (err === 'NotAllowedError' || err === 'PermissionDeniedError') msg = 'Microphone permission denied';
    else if (err === 'NotFoundError' || err === 'DevicesNotFoundError') msg = 'No microphone found';
    else if (err === 'NotReadableError') msg = 'Microphone is in use by another app';
    else if (e && e.message) msg = 'Could not start recording: ' + e.message;
    micDisabled(msg);
  }
}

function pickMime() {
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
  for (const c of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(c)) {
      return c;
    }
  }
  return null;
}

function stopRecording() {
  if (recorder && recorder.state !== 'inactive') {
    recorder.stop();
  }
}

function cancelRecording() {
  if (!recording) return;
  recording = false;
  clearTimer();
  if (recorder && recorder.state !== 'inactive') {
    recorder.onstop = null;
    try { recorder.stop(); } catch (e) { /* ignore */ }
    if (recorder.stream) recorder.stream.getTracks().forEach((t) => t.stop());
  }
  recorder = null;
  $('btn-mic').classList.remove('recording');
  $('mic-timer').classList.add('hidden');
  $('btn-mic').title = 'Record voice input';
  toast('Recording cancelled');
}

function clearTimer() {
  if (timerHandle) { clearInterval(timerHandle); timerHandle = null; }
  $('mic-timer').classList.add('hidden');
  $('btn-mic').classList.remove('recording');
  if (!recording) $('btn-mic').title = 'Record voice input';
}

function micDisabled(msg) {
  recording = false;
  clearTimer();
  hardBlock = msg;
  if (recorder) { try { recorder.stream.getTracks().forEach((t) => t.stop()); } catch (e) { /* ignore */ } recorder = null; }
  $('btn-mic').disabled = true;
  $('btn-mic').title = msg;
  toast(msg, true);
}

/* ------------------------------------------------------------
   Transcribe: WAV conversion + POST /api/transcribe
   ------------------------------------------------------------ */

async function transcribe(blob) {
  const model = (modelId && audioModels().some((m) => m.id === modelId)) ? modelId : (audioModels()[0] && audioModels()[0].id);
  if (!model) { toast('No audio-capable model is available yet', true); return; }
  const busy = $('btn-send');
  const prev = busy.innerHTML;
  busy.disabled = true;
  busy.innerHTML = '<span class="dim" style="font-size:11px">…</span>';
  try {
    let audioBase64;
    try {
      audioBase64 = await blobToWavBase64(blob);
    } catch (err) {
      toast('Could not convert recording: ' + (err && err.message ? err.message : err), true);
      return;
    }
    if (audioBase64.length > MAX_BYTES * 1.34) { // base64 ~4/3 of raw
      toast('Recording is too large (over 25 MB)', true);
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    let res;
    try {
      res = await fetch('/api/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ audioBase64, format: 'wav', model }),
        signal: ctrl.signal
      });
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      let msg = 'HTTP ' + res.status;
      try { const d = await res.json(); if (d && d.error) msg = d.error; } catch (e) { /* ignore */ }
      throw new Error(msg);
    }
    const data = await res.json().catch(() => ({}));
    const text = (data && typeof data.text === 'string') ? data.text : '';
    if (text) {
      insertAtCursor(text);
      toast('Inserted transcript');
    } else {
      toast('No speech recognised (empty transcript)', true);
    }
  } catch (e) {
    if (e && e.name === 'AbortError') toast('Transcription timed out', true);
    else toast('Transcription failed: ' + (e && e.message ? e.message : e), true);
  } finally {
    busy.disabled = false;
    busy.innerHTML = prev;
  }
}

/**
 * Convert an arbitrary recording blob to a 16 kHz mono 16-bit WAV
 * (base64). decodeAudioData → OfflineAudioContext resample → PCM16
 * + RIFF header.
 */
async function blobToWavBase64(blob) {
  const arrayBuf = await blob.arrayBuffer();
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) throw new Error('Web Audio API unavailable');
  const ctx = new AudioCtx();
  let audioBuf;
  try {
    audioBuf = await ctx.decodeAudioData(arrayBuf);
  } finally {
    try { ctx.close(); } catch (e) { /* ignore */ }
  }
  if (!audioBuf) throw new Error('Unreadable audio');
  const targetRate = 16000;
  const len = Math.ceil(audioBuf.duration * targetRate);
  const off = new OfflineAudioContext(1, Math.max(1, len), targetRate);
  const src = off.createBufferSource();
  src.buffer = audioBuf;
  src.connect(off.destination);
  src.start(0);
  const rendered = await off.startRendering();
  const ch = rendered.getChannelData(0);
  const pcm = new DataView(new ArrayBuffer(44 + ch.length * 2));
  // RIFF header
  writeStr(pcm, 0, 'RIFF');
  pcm.setUint32(4, 36 + ch.length * 2, true);
  writeStr(pcm, 8, 'WAVE');
  writeStr(pcm, 12, 'fmt ');
  pcm.setUint32(16, 16, true);
  pcm.setUint16(20, 1, true);       // PCM
  pcm.setUint16(22, 1, true);       // mono
  pcm.setUint32(24, targetRate, true);
  pcm.setUint32(28, targetRate * 2, true); // byte rate
  pcm.setUint16(32, 2, true);       // block align
  pcm.setUint16(34, 16, true);      // bits per sample
  writeStr(pcm, 36, 'data');
  pcm.setUint32(40, ch.length * 2, true);
  for (let i = 0; i < ch.length; i++) {
    const s = Math.max(-1, Math.min(1, ch[i]));
    pcm.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  // base64 without pulling the whole thing into a string twice
  const bytes = new Uint8Array(pcm.buffer);
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(bin);
}

function writeStr(view, offset, str) {
  for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
}

/** Insert text at the composer textarea cursor (replacing selection). */
function insertAtCursor(text) {
  const ta = $('composer');
  if (!ta) return;
  const start = ta.selectionStart != null ? ta.selectionStart : ta.value.length;
  const end = ta.selectionEnd != null ? ta.selectionEnd : ta.value.length;
  ta.value = ta.value.slice(0, start) + text + ta.value.slice(end);
  const pos = start + text.length;
  ta.setSelectionRange(pos, pos);
  ta.focus();
  ta.dispatchEvent(new Event('input', { bubbles: true }));
}
