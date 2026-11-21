/* ============================================================
   Flint Chat — Electron shell (main)
   Owns the app lifecycle, server startup, the window, single
   instance and window-state handling. Small concerns live in
   sibling modules: security.js, ipc.js, menu.js, windowState.js.
   ============================================================ */
'use strict';

const { app, BrowserWindow, dialog } = require('electron');

const fs = require('node:fs');
const path = require('node:path');
const createServer = require('../server.js').createServer;

const security = require('./security.js');
const { registerIpc, sendMenuCommand } = require('./ipc.js');
const { buildMenu } = require('./menu.js');
const windowState = require('./windowState.js');

app.setName('Flint Chat');

// A packaged .app no longer sits inside the Flint checkout, so `npm run
// package` records where the checkout is. In development the server's own
// default (the parent directory) is right and this file does not exist.
function recordedFlintRoot() {
  try {
    const root = fs.readFileSync(path.join(__dirname, 'flint-root.txt'), 'utf8').trim();
    return root || undefined;
  } catch {
    return undefined;
  }
}

let mainWindow = null;
let serverHandle = null; // { close(): Promise<void> }
let appUrl = null;       // http://127.0.0.1:PORT
let quitting = false;
let crashReloaded = false;

const PREFERRED_PORT = 45170;

// Differences between userData (Electron) and the server's data default.
// By default they coincide (~/Library/Application Support/FlintChat), unless
// FLINT_CHAT_DATA points the server elsewhere. revealPath always targets
// whatever FLINT_CHAT_DATA/the default resolves to, so both stay consistent.

/* ---------------- server + window ---------------- */

async function startServer() {
  // A fixed port keeps the page's origin — and so its localStorage (mode,
  // selected repo) — stable between launches. Fall back to any free port.
  const flintRoot = process.env.FLINT_ROOT || recordedFlintRoot();
  let handle = createServer({ port: PREFERRED_PORT, flintRoot });
  let port;
  try {
    ({ port } = await handle.listen());
  } catch (err) {
    if (err.code !== 'EADDRINUSE') throw err;
    handle = createServer({ port: 0, flintRoot });
    ({ port } = await handle.listen());
  }
  serverHandle = { close: handle.close };
  appUrl = 'http://127.0.0.1:' + port;
  createWindow();
}

function createWindow() {
  if (!appUrl) return;

  const prev = windowState.read(app.getPath('userData'));

  const win = new BrowserWindow({
    x: prev.bounds ? prev.bounds.x : undefined,
    y: prev.bounds ? prev.bounds.y : undefined,
    width: prev.bounds ? prev.bounds.width : 1280,
    height: prev.bounds ? prev.bounds.height : 840,
    minWidth: 820,
    minHeight: 560,
    backgroundColor: '#272822',
    show: false,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 15 },
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  });
  mainWindow = win;

  windowState.create(win, app.getPath('userData'));
  if (prev.isMaximized) win.maximize();

  security.installNavigationHardening(win, appUrl);
  security.installPermissionHandlers(win.webContents.session, new URL(appUrl).port);

  // White-flash avoidance: only paint once the page has rendered.
  win.once('ready-to-show', () => {
    win.show();
  });

  win.webContents.on('render-process-gone', (event, details) => {
    if (crashReloaded) {
      crashReloaded = false;
      dialog.showErrorBox(
        'Flint Chat',
        'The app window crashed again. Please relaunch Flint Chat.'
      );
      win.reload();
      return;
    }
    crashReloaded = true;
    win.reload();
  });

  win.on('closed', () => {
    mainWindow = null;
  });

  win.loadURL(appUrl);
}

/* ---------------- app lifecycle ---------------- */

// Only one instance: a second launch focuses the existing window.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    registerIpc(app);
    buildMenu({ send: (command) => sendMenuCommand(mainWindow, command) });

    try {
      await startServer();
    } catch (err) {
      console.error('Failed to start Flint Chat server:', err);
      dialog.showErrorBox(
        'Flint Chat',
        'The local server failed to start:\n\n' + (err && err.message ? err.message : String(err))
      );
      app.quit();
      return;
    }

    // macOS: re-create a window when the dock icon is clicked and none open.
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  // Quit when all windows are closed, except on macOS (standard behaviour).
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  // Shut the HTTP server down when the app quits (3 s cap).
  app.on('before-quit', (event) => {
    if (quitting || !serverHandle) return;
    event.preventDefault();
    quitting = true;
    Promise.race([
      serverHandle.close(),
      new Promise((resolve) => setTimeout(resolve, 3000)),
    ]).catch(() => {}).then(() => {
      serverHandle = null;
      app.quit();
    });
  });
}

// About panel metadata (applicationName / version / copyright).
app.setAboutPanelOptions({
  applicationName: 'Flint Chat',
  applicationVersion: app.getVersion(),
  copyright: 'MIT License',
  version: app.getVersion(),
});