'use strict';

// Application menu (macOS conventions). Custom items dispatch a command string
// to the page over IPC via the provided `click` callback. No global shortcuts
// are registered — accelerators are the AppKit-style menu shortcuts only.

const { Menu, shell, app, dialog } = require('electron');

function openDataFolder() {
  const { dataDir } = require('./ipc.js');
  const dir = dataDir(app);
  shell.openPath(dir).then((err) => {
    if (err && err !== '') {
      dialog.showErrorBox('Open Data Folder', err);
    }
  });
}

// The OS owns Start Dictation / Emoji & Symbols, so leave them off — the
// system inserts them into the system Edit menu automatically.
function buildMenu({ send }) {
  const isMac = process.platform === 'darwin';
  const command = (id) => () => send(id);

  const template = [
    // ---- App menu (macOS only) ----
    ...(isMac ? [{
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: command('settings') },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    }] : []),

    // ---- File ----
    {
      label: 'File',
      submenu: [
        { label: 'New Chat', accelerator: 'CmdOrCtrl+N', click: command('new-chat') },
        { label: 'New Project', click: command('new-project') },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },

    // ---- Edit (OS roles) ----
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'pasteAndMatchStyle' },
        { role: 'delete' },
        { role: 'selectAll' },
      ],
    },

    // ---- View ----
    {
      label: 'View',
      submenu: [
        { label: 'Toggle Sidebar', accelerator: 'CmdOrCtrl+Shift+S', click: command('toggle-sidebar') },
        { label: 'Command Palette', accelerator: 'CmdOrCtrl+K', click: command('palette') },
        { type: 'separator' },
        { label: 'Chat Mode', accelerator: 'CmdOrCtrl+1', click: command('mode-chat') },
        { label: 'Swarm Mode', accelerator: 'CmdOrCtrl+2', click: command('mode-swarm') },
        { type: 'separator' },
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },

    // ---- Window ----
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        ...(isMac ? [{ type: 'separator' }, { role: 'front' }] : [{ role: 'close' }]),
      ],
    },

    // ---- Help ----
    {
      role: 'help',
      submenu: [
        { label: 'Keyboard Shortcuts', click: command('shortcuts') },
        { label: 'Open Data Folder', click: () => openDataFolder() },
        { type: 'separator' },
        {
          label: 'Flint on GitHub',
          click: () => shell.openExternal('https://github.com/dodellsoftwareservices/Flint'),
        },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

module.exports = { buildMenu };