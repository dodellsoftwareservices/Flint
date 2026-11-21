'use strict';

// Preload bridge. Runs in an isolated context with sandbox enabled; exposes a
// minimal, tightly-typed surface to the page via contextBridge. Nothing else
// is leaked into the renderer's world.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('flintNative', {
  platform: process.platform,

  // Resolve a path (inside the app's data dir) in the OS file manager.
  revealPath: (p) => ipcRenderer.invoke('native:reveal-path', p),

  // Open a URL in the default browser (https / loopback http only).
  openExternal: (url) => ipcRenderer.invoke('native:open-external', url),

  // Application version from package.json.
  getVersion: () => ipcRenderer.invoke('native:get-version'),

  // Subscribe to menu commands (e.g. 'new-chat', 'settings'). Returns an
  // unsubscribe function.
  onMenuCommand: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const listener = (_event, command) => cb(command);
    ipcRenderer.on('menu-command', listener);
    return () => ipcRenderer.removeListener('menu-command', listener);
  },
});