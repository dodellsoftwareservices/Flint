'use strict';

// Security hardening for the app window: a locked-down permission model and
// navigation confinement to the app's own local origin.

const { shell, systemPreferences } = require('electron');

// http://127.0.0.1:<port> — the port is filled in once the server is up.
let expectedPort = '';

// The page's requestingUrl (or origin) must be the app's own loopback origin.
function isAppRequest(url) {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'http:'
      && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')
      && u.port === expectedPort;
  } catch {
    return false;
  }
}

// Lazy macOS microphone grant, called the first time the app's page asks.
let micAsked = false;
function ensureMicrophoneAccess() {
  if (process.platform !== 'darwin') return Promise.resolve(true);
  if (micAsked) return Promise.resolve(true);
  micAsked = true;
  return systemPreferences
    .askForMediaAccess('microphone')
    .catch(() => false);
}

// ---------------------------------------------------------------------------
// Permissions. Allowed:
//   * 'media'  — microphone only; rejects camera ('media' details === 'video').
//   * 'clipboard-sanitized-write' — sanitised clipboard writes.
// Both only for the app's own origin; every other permission is denied.
// ---------------------------------------------------------------------------
function installPermissionHandlers(session, port) {
  expectedPort = String(port);

  session.setPermissionRequestHandler(
    (webContents, permission, callback, details) => {
      const allowed =
        (permission === 'media' || permission === 'clipboard-sanitized-write') &&
        isAppRequest(details.requestingUrl || webContents.getURL());

      if (!allowed) {
        callback(false);
        return;
      }

      if (permission === 'media') {
        // details.mediaType: 'video' (camera) or 'audio' (microphone).
        const mediaType = details.mediaType;
        ensureMicrophoneAccess().then((granted) => {
          if (!granted) {
            callback(false);
            return;
          }
          callback(mediaType !== 'video');
        });
        return;
      }

      callback(true);
    }
  );

  session.setPermissionCheckHandler(
    (webContents, permission, requestingOrigin, details) => {
      if (permission === 'clipboard-sanitized-write') {
        return isAppRequest(requestingOrigin || webContents.getURL());
      }
      if (permission === 'media') {
        const mediaType = details.mediaType;
        if (mediaType === 'video') return false;
        return isAppRequest(requestingOrigin || webContents.getURL());
      }
      return false;
    }
  );
}

// Paths that may never be navigated to / opened in-app.
function isBlockedScheme(url) {
  return /^file:/i.test(url) || /^data:/i.test(url);
}

// ---------------------------------------------------------------------------
// Navigation hardening for one window.
// ---------------------------------------------------------------------------
function installNavigationHardening(browserWindow, appOrigin) {
  const wc = browserWindow.webContents;

  // Links with target/_blank → open external http(s) in the default browser.
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url) && !isBlockedScheme(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  // In-window navigation stays on the app origin; anything else is passed to
  // the default browser; file:/data: are never navigated to.
  wc.on('will-navigate', (event, url) => {
    if (isBlockedScheme(url)) {
      event.preventDefault();
      return;
    }
    if (url.startsWith(appOrigin)) return; // same app origin: allow
    if (/^https?:/i.test(url)) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });

  // Never allow a <webview> to be attached.
  wc.on('will-attach-webview', (event) => {
    event.preventDefault();
  });
}

module.exports = { installPermissionHandlers, installNavigationHardening };