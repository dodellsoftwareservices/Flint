'use strict';

// Persists the window's size / position / maximised state to
// <userData>/window-state.json so the window reappears where the user left it.
// Writes are debounced; saved bounds are validated against connected displays.

const fs = require('node:fs');
const path = require('node:path');
const { screen } = require('electron');

const FILE_NAME = 'window-state.json';

function file(userDataPath) {
  return path.join(userDataPath, FILE_NAME);
}

// Does the given bounds overlap a display that is currently connected?
function isVisibleOnScreen(bounds) {
  const displays = screen.getAllDisplays();
  return displays.some((display) => {
    const a = display.workArea;
    return (
      bounds.x < a.x + a.width &&
      bounds.x + bounds.width > a.x &&
      bounds.y < a.y + a.height &&
      bounds.y + bounds.height > a.y
    );
  });
}

function saneBounds(b) {
  return (
    b && typeof b === 'object' &&
    Number.isFinite(b.x) && Number.isFinite(b.y) &&
    Number.isFinite(b.width) && Number.isFinite(b.height) &&
    b.width > 0 && b.height > 0
  );
}

function read(userDataPath) {
  try {
    const data = JSON.parse(fs.readFileSync(file(userDataPath), 'utf8'));
    if (!data || !saneBounds(data.bounds)) return {};
    if (!isVisibleOnScreen(data.bounds)) return {};
    return {
      bounds: data.bounds,
      isMaximized: typeof data.isMaximized === 'boolean' ? data.isMaximized : false,
    };
  } catch {
    return {}; // missing or unreadable file → use defaults
  }
}

function create(win, userDataPath) {
  const state = read(userDataPath);
  let timer = null;
  let lastSave = 0;
  let disposed = false;

  function capture() {
    if (disposed || win.isDestroyed()) return null;
    const isMaximized = win.isMaximized();
    if (!isMaximized) {
      return { bounds: win.getBounds(), isMaximized: false };
    }
    // Keep the maximised flag; stash the last non-maximised bounds so the
    // window restores to a sensible size if it was closed while maximised.
    return { bounds: win.getNormalBounds(), isMaximized: true };
  }

  function persist() {
    if (disposed) return;
    const value = capture();
    if (!value) return;
    try {
      fs.mkdirSync(userDataPath, { recursive: true });
      fs.writeFileSync(file(userDataPath), JSON.stringify(value));
      lastSave = Date.now();
    } catch (err) {
      // Never fatal; the window simply loses its position next launch.
      console.error('windowState: failed to save', err);
    }
  }

  function schedule() {
    if (disposed) return;
    if (timer) clearTimeout(timer);
    const delay = Date.now() - lastSave > 1000 ? 300 : 1000;
    timer = setTimeout(() => {
      timer = null;
      persist();
    }, delay);
  }

  const onChange = () => schedule();

  win.on('resize', onChange);
  win.on('move', onChange);
  win.on('maximize', onChange);
  win.on('unmaximize', onChange);
  win.on('close', () => {
    // Flush a final value synchronously on close, then stop tracking.
    if (timer) clearTimeout(timer);
    timer = null;
    persist();
    disposed = true;
  });

  return state;
}

module.exports = { create, read, file };