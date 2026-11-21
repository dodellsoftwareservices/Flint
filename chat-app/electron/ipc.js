'use strict';

// IPC surface for the renderer. Every inbound request is validated in main
// before it touches the filesystem or the OS. The preload only forwards
// well-typed channel names; handlers do the security checks.

const { ipcMain, shell } = require('electron');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SERVER_DATA_DIR_NAME = 'FlintChat';

// The app's data directory. Mirrors the server's default so revealPath can
// only target the data the app actually reads:
//   $FLINT_CHAT_DATA, else ~/Library/Application Support/FlintChat
// (This deliberately is not app.getPath('userData'), which Electron names
// from the application 'Flint Chat'.)
function dataDir(app) {
  if (process.env.FLINT_CHAT_DATA && process.env.FLINT_CHAT_DATA.trim() !== '') {
    return path.resolve(process.env.FLINT_CHAT_DATA);
  }
  return path.join(os.homedir(), 'Library', 'Application Support', SERVER_DATA_DIR_NAME);
}

// Root of the tree that revealPath is allowed to reveal.
let revealRoot = null;

// Resolves `p` inside revealRoot without allowing `..` to escape.
function resolveInsideRoot(p) {
  const root = revealRoot;
  const abs = path.resolve(root, p);
  const rel = path.relative(root, abs);
  if (rel === '') return abs;
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) return abs;
  return null;
}

// The page may reach any path inside the data directory.
function setRevealRoot(app) {
  revealRoot = dataDir(app);
}

function registerIpc(app) {
  setRevealRoot(app);

  ipcMain.handle('native:reveal-path', async (_event, p) => {
    if (typeof p !== 'string' || p.length === 0) return false;
    const target = resolveInsideRoot(p);
    if (!target) return false;
    if (!fs.existsSync(target)) return false;
    shell.showItemInFolder(target);
    return true;
  });

  ipcMain.handle('native:open-external', async (_event, url) => {
    if (typeof url !== 'string') return false;
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return false;
    }
    // Only allow https:, plus http://127.0.0.1 and http://localhost.
    const httpsOk = parsed.protocol === 'https:';
    const loopbackHttp =
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
    if (!httpsOk && !loopbackHttp) return false;
    await shell.openExternal(url);
    return true;
  });

  ipcMain.handle('native:get-version', async () => {
    return app.getVersion();
  });
}

// Broadcast a menu command to the focused window's web contents (a no-op if
// the window is gone). The renderer subscribes via flintNative.onMenuCommand.
function sendMenuCommand(window, command) {
  if (window && !window.isDestroyed() && window.webContents) {
    window.webContents.send('menu-command', command);
  }
}

module.exports = { registerIpc, sendMenuCommand, dataDir };