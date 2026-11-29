'use strict';

// Screenshot driver (scripts/screenshots/driver.js)
//
// Runs INSIDE Electron (spawned by capture.js) with:
//   FLINT_SHOT_URL   http://127.0.0.1:<port>  (the app server URL)
//   FLINT_SHOT_OUT   absolute output directory
//
// Opens an offscreen BrowserWindow at 1440x900 with deviceScaleFactor 2,
// drives the pages through window.FlintTest helpers (public/js/main.js), and
// writes one PNG per page into the output directory:
//   chat-new, chat-conversation, model-picker, attachments, project-page,
//   skills, skill-detail, connectors, tool-approval, compare, usage,
//   settings-account, settings-data, swarm, palette, artifact-panel,
//   and light-theme variants of chat-conversation and usage.
//
// A page that cannot be produced is logged as  skipped: <name> (<reason>)
// and does not fail the run. If the FlintTest hook is missing entirely, every
// page reports that reason.

const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

// If the parent that reads our output goes away, exit quietly. Without this a
// write to the closed pipe throws EPIPE, and Electron shows an error dialog and
// leaves the process running.
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (err) => { if (err && err.code === 'EPIPE') app.exit(0); });
}
process.on('uncaughtException', (err) => {
  if (!(err && err.code === 'EPIPE')) { try { console.error('driver fatal:', err); } catch { /* pipe gone */ } }
  app.exit(err && err.code === 'EPIPE' ? 0 : 1);
});

const URL = process.env.FLINT_SHOT_URL;
const OUT = process.env.FLINT_SHOT_OUT;
if (!URL || !OUT) {
  console.error('driver: FLINT_SHOT_URL and FLINT_SHOT_OUT are required');
  process.exit(1);
}

const WIDTH = 1440;
const HEIGHT = 900;

// Shared page script: produces the "landscape with an open chat" litter so a
// screenshot looks like a real workspace, without flaky network.
const LITTER = `
const selectors = [
  '#mode-chat', '#btn-new-chat', '#nav-skills', '#nav-connectors',
  '#nav-compare', '#nav-usage', '#projects-section', '#chats-section',
  '#sidebar-bottom', '#btn-settings'
];
for (const s of selectors) {
  const el = document.querySelector(s);
  if (el) el.classList.remove('hidden');
}
`;

const shots = [
  { name: 'chat-new', fn: async (exec) => {
    await exec(`window.FlintTest.state()`);
    await exec(`document.querySelector('#empty-state').classList.remove('hidden')`);
    await exec(`document.querySelector('#composer-wrap').classList.remove('hidden')`);
  } },
  { name: 'chat-conversation', fn: async (exec) => {
    await exec(`(() => { const row = [...document.querySelectorAll('#chats-list *')].find((n) => n.children.length === 0 && /Docs heading style review/.test(n.textContent)); if (row) row.click(); return !!row; })()`);
    await sleep(250);
    await exec(`window.FlintTest.state()`);
    await exec(LITTER);
  } },
  { name: 'model-picker', fn: async (exec) => {
    await exec(`(() => {
      const btn = document.querySelector('#btn-model-picker');
      if (btn) btn.click();
      else document.querySelector('#model-popover').classList.remove('hidden');
      return true;
    })()`);
    await sleep(300);
  } },
  { name: 'attachments', fn: async (exec) => {
    await exec(`(() => {
      const chips = document.querySelector('#attachment-chips');
      if (chips) {
        chips.classList.remove('hidden');
        chips.innerHTML = '<span class="chip">photo.png</span><span class="chip">notes.txt</span>';
      }
      return true;
    })()`);
  } },
  { name: 'project-page', fn: async (exec) => {
    await exec(`window.FlintTest.openProjectPage(${JSON.stringify('a1000000-0000-4000-8000-000000000001')})`);
    await sleep(300);
  } },
  { name: 'skills', fn: async (exec) => {
    await exec(`window.FlintTest.openSkillsPage()`);
    await sleep(400);
  } },
  { name: 'skill-detail', fn: async (exec) => {
    await exec(`window.FlintTest.openSkillsPage()`);
    await sleep(300);
    await exec(`(() => {
      const rows = document.querySelectorAll('#skills-list .skill-row, #skills-list .skill-item, #skills-list [data-id]');
      for (const r of rows) { if (r.textContent.includes('Markdown style guide')) { r.click(); return true; } }
      return false;
    })()`);
    await sleep(300);
  } },
  { name: 'connectors', fn: async (exec) => {
    await exec(`window.FlintTest.openConnectorsPage()`);
    await sleep(400);
  } },
  { name: 'tool-approval', fn: async (exec) => {
    // Reuse chat-conversation's view, then inject a rendered-style approval card.
    await exec(`window.FlintTest.openProjectPage(${JSON.stringify('a1000000-0000-4000-8000-000000000001')})`);
    await sleep(250);
    await exec(`(() => {
      const wrap = document.querySelector('#messages');
      if (!wrap) return false;
      const card = document.createElement('div');
      card.className = 'approval-card';
      card.innerHTML = '<div class="approval-head">Tool approval needed</div>' +
        '<div class="approval-tool">Filesystem MCP (demo) · echo (read-only)</div>' +
        '<pre class="approval-args">{"text": "hello from flint"}</pre>' +
        '<div class="approval-actions">' +
        '<button type="button" class="small-btn">Allow once</button>' +
        '<button type="button" class="small-btn">Always allow in this chat</button>' +
        '<button type="button" class="small-btn">Deny</button>' +
        '</div>';
      wrap.appendChild(card);
      const wait = document.querySelector('#approval-waiting');
      if (wait) wait.classList.remove('hidden');
      return true;
    })()`);
  } },
  { name: 'compare', fn: async (exec) => {
    await exec(`window.FlintTest.openCompare()`);
    await sleep(400);
  } },
  { name: 'usage', fn: async (exec) => {
    await exec(`window.FlintTest.openUsagePage()`);
    await sleep(500);
  } },
  { name: 'settings-account', fn: async (exec) => {
    await exec(`window.FlintTest.openSettingsPage('account')`);
    await sleep(500);
  } },
  { name: 'settings-data', fn: async (exec) => {
    await exec(`window.FlintTest.openSettingsPage('data')`);
    await sleep(500);
  } },
  { name: 'swarm', fn: async (exec) => {
    // Swarm pane needs a repo; seed flint root has none, so show the empty
    // "No repos" state which is the honest UI.
    await exec(`(() => {
      const el = document.querySelector('#mode-swarm');
      if (el) el.click();
      const pane = document.querySelector('#pane-swarm');
      if (pane) { pane.classList.remove('hidden'); document.querySelector('#swarm-norepos')?.classList.remove('hidden'); }
      return true;
    })()`);
    await sleep(300);
  } },
  { name: 'palette', fn: async (exec) => {
    await exec(`window.FlintTest.openPalette()`);
    await sleep(250);
  } },
  { name: 'artifact-panel', fn: async (exec) => {
    await exec(`window.FlintTest.openProjectPage(${JSON.stringify('a1000000-0000-4000-8000-000000000001')})`);
    await sleep(250);
    await exec(`(() => {
      const panel = document.querySelector('#artifacts-panel, .artifacts-panel');
      if (panel) panel.classList.remove('hidden');
      return true;
    })()`);
    await sleep(250);
  } },
  { name: 'chat-conversation-light', fn: async (exec) => {
    await exec(`window.FlintTest.setTheme('light')`);
    await exec(`(() => { const row = [...document.querySelectorAll('#chats-list *')].find((n) => n.children.length === 0 && /Docs heading style review/.test(n.textContent)); if (row) row.click(); return !!row; })()`);
    await sleep(400);
  }, theme: 'light' },
  { name: 'usage-light', fn: async (exec) => {
    await exec(`window.FlintTest.setTheme('light')`);
    await exec(`window.FlintTest.openUsagePage()`);
    await sleep(500);
  }, theme: 'light' },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForHook(exec) {
  const deadline = Date.now() + 20000;
  for (;;) {
    try {
      if (await exec(`!!window.FlintTest`)) return true;
    } catch { /* not ready */ }
    if (Date.now() > deadline) return false;
    await sleep(200);
  }
}

async function main() {
  await app.whenReady();
  const win = new BrowserWindow({
    show: false,
    width: WIDTH,
    height: HEIGHT,
    webPreferences: {
      offscreen: true,
      contextIsolation: true,
      nodeIntegration: false,
      // Retina-scale output: the rendering surface is scaled by 2 so
      // capturePage() yields 2880x1800 PNGs from the 1440x900 CSS viewport.
      deviceScaleFactor: 2,
    },
  });
  win.webContents.setFrameRate(60);
  fs.mkdirSync(OUT, { recursive: true });
  const consoleErrors = [];
  win.webContents.on('console-message', (e, level, message) => {
    const text = String(message || '');
    if (/Electron Security Warning/.test(text)) return;
    if (level >= 2) consoleErrors.push(text.slice(0, 200));
  });

  await win.loadURL(URL);

  const exec = async (js) => {
    try {
      return await win.webContents.executeJavaScript(js, true);
    } catch (e) {
      throw new Error(`executeJavaScript failed: ${e.message}`);
    }
  };

  const hookOk = await waitForHook(exec);
  if (!hookOk) {
    console.log(`skipped: <all> (FlintTest hook not available; page console: ${consoleErrors.join(' | ').slice(0, 300)})`);
    app.exit(0);
    return;
  }

  const produced = [];
  for (const shot of shots) {
    try {
      // Fresh page state between shots for the light-theme variants.
      if (shot.theme) {
        await exec(`window.FlintTest.setTheme('light')`);
      } else {
        await exec(`window.FlintTest.setTheme('dark')`);
      }
      await exec(`((window.FlintTest && window.FlintTest.state) ? null : null)`);
      await shot.fn(exec);
      await sleep(150); // let paints settle
      await win.webContents.capturePage();
      // capturePage() returns a NativeImage; wait one frame then capture.
      await sleep(120);
      const image = await win.webContents.capturePage();
      const file = path.join(OUT, `${shot.name}.png`);
      fs.writeFileSync(file, image.toPNG());
      produced.push(shot.name);
      console.log(`captured: ${shot.name}`);
    } catch (err) {
      console.log(`skipped: ${shot.name} (${String(err && err.message || err).split('\n')[0].slice(0, 200)})`);
    }
  }

  console.log(`done: ${produced.length} PNG(s) in ${OUT}`);
  if (consoleErrors.length) {
    console.log(`console errors seen: ${consoleErrors.length} (${consoleErrors[0]})`);
  }
  app.exit(0);
}

main().catch((err) => {
  console.error('driver fatal:', err);
  app.exit(1);
});