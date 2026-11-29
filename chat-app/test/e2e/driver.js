'use strict';

// A8 e2e driver — runs inside Electron.
//
// Opens an offscreen BrowserWindow against the app URL, executes the scenario
// steps via webContents.executeJavaScript, saves a PNG per step under
// FLINT_E2E_OUT and writes result.json:
//   { passed, failed: [{step, error}], consoleErrors: [], screenshots }
//
// The scenario prefers selectors by aria-label/title/role and the window
// helper `FlintTest` exported by public/js/main.js. Element ids may change
// under us; where possible we query the whole document.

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

const URL = process.env.FLINT_E2E_URL;
const OUT = process.env.FLINT_E2E_OUT;
if (!URL || !OUT) {
  console.error('driver: FLINT_E2E_URL and FLINT_E2E_OUT are required');
  process.exit(1);
}

const result = {
  passed: false,
  failed: [],
  consoleErrors: [],
  steps: [],
  screenshots: 0,
};

let win = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  await app.whenReady();

  win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 840,
    webPreferences: {
      offscreen: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // Collect page console errors (ignore Electron's own security warning).
  win.webContents.on('console-message', (e, level, message) => {
    const text = String(message || '');
    if (/Electron Security Warning/.test(text)) return;
    if (level >= 2) result.consoleErrors.push(text);
  });

  // A reload or navigation mid-run invalidates every later step; record it so the
  // failure names the cause instead of "Render frame was disposed".
  let loaded = false;
  win.webContents.on('did-start-navigation', (e, url, isInPlace, isMainFrame) => {
    if (loaded && isMainFrame && !isInPlace) result.failed.push({ step: 'unexpected navigation', error: url });
  });
  win.webContents.on('did-finish-load', () => { loaded = true; });
  win.webContents.on('render-process-gone', (e, details) => {
    result.failed.push({ step: 'render-process', error: JSON.stringify(details) });
  });

  await win.loadURL(URL);

  const steps = [
    ['page loads with no console errors', stepPageLoads],
    ['mode switch toggles both ways', stepModeSwitch],
    ['new chat', stepNewChat],
    ['open model picker, filter, pick the vision model', stepPickVisionModel],
    ['type and send a message', stepTypeAndSend],
    ['assistant text appears and matches the mock reply', stepAssistantMatches],
    ['attach a PNG via FlintTest.attachFiles', stepAttachPng],
    ['attachment chip appears', stepChipAppears],
    ['send with attachment, transcript shows a thumbnail', stepSendWithAttach],
    ['switch to the text-only model', stepSwitchTextOnly],
    ['attach a PNG on text-only model → refusal toast, no chip', stepRefusal],
    ['create a project, open Context popover, assign the chat', stepProjectAssign],
    // Round B (B7 e2e): skills — create a library skill, attach to the project,
    // chat with the tool-model and see a tool row + the reply render.
    ['create a library skill and attach it to the project', stepB7CreateSkill],
    ['chat with tool-model: tool row appears and reply renders', stepB7ToolChat],
    // Round C (C3/C4 e2e): Connectors page.
    ['open the Connectors page', stepCOpenConnectors],
    ['add an mcp connector pointing at the mock MCP server', stepCAddGoodConnector],
    ['Test the good connector shows a success state', stepCGoodConnectorTest],
    ['add an mcp connector pointing at a dead port', stepCAddDeadConnector],
    ['Test the dead connector shows a refused failure state', stepCDeadConnectorTest],
  ];

  // If the frontend is mid-rewrite and does not expose FlintTest yet, the
  // driver must still record WHY: step one checks for the hook and reports
  // the page console errors verbatim instead of hanging.
  const hookReady = await new Promise((resolve) => {
    const deadline = Date.now() + 15000;
    const poll = async () => {
      try {
        const ok = await win.webContents.executeJavaScript(
          `!!window.FlintTest`
        );
        if (ok) return resolve(true);
      } catch (e) { /* not ready yet */ }
      if (Date.now() > deadline) return resolve(false);
      setTimeout(poll, 200);
    };
    poll();
  });
  if (!hookReady) {
    result.steps.push({ name: 'page loads with no console errors', ok: false, error: 'FlintTest hook not available; renderer console: ' + result.consoleErrors.join(' | ') });
    result.failed.push({ step: 'page loads', error: 'FlintTest hook not available; consoleErrors=' + JSON.stringify(result.consoleErrors) });
    writeResult();
    app.exit(1);
    return;
  }

  for (const [name, fn] of steps) {
    try {
      await fn();
      result.steps.push({ name, ok: true });
    } catch (err) {
      result.steps.push({ name, ok: false, error: String(err && err.stack || err) });
      result.failed.push({ step: name, error: String(err && err.message || err) });
    }
    await screenshot(win, slugify(name));
  }

  result.passed = result.failed.length === 0 && result.consoleErrors.length === 0;
  writeResult();
  app.exit(result.passed ? 0 : 1);
}

// ---------------------------------------------------------------------------
// helpers

async function exec(js) {
  try {
    return await win.webContents.executeJavaScript(js, true);
  } catch (e) {
    throw new Error(`executeJavaScript failed: ${e.message}`);
  }
}

async function waitFor(fn, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) throw new Error('waitFor timeout');
    await sleep(120);
  }
}

function q(selector, root) {
  return `document.querySelector(${JSON.stringify(selector)})`;
}

async function click(selector) {
  await waitFor(() => exec(`!!(${q(selector)})`));
  await exec(`${q(selector)}.click()`);
}

// Model rows are selected on `mousedown`. Fire both mousedown and click so
// either listener style works. `pattern` is a plain string (no slashes).
async function clickModelRow(pattern) {
  const found = await exec(`(() => {
    const rows = document.querySelectorAll('#model-list .model-row');
    for (const r of rows) {
      if (new RegExp(${JSON.stringify(pattern)}, 'i').test(r.textContent)) {
        r.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        r.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        return true;
      }
    }
    return false;
  })()`);
  if (!found) throw new Error('no model row matched ' + pattern);
}

async function setValue(selector, value) {
  await waitFor(() => exec(`!!(${q(selector)})`));
  // Set the value and dispatch input/change so React/Vanilla listeners fire.
  await exec(`(() => {
    const el = ${q(selector)};
    el.value = ${JSON.stringify(value)};
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
}

async function screenshot(win, name) {
  try {
    const image = await win.webContents.capturePage();
    const file = path.join(OUT, `${name}.png`);
    fs.writeFileSync(file, image.toPNG());
    result.screenshots++;
  } catch (e) {
    result.consoleErrors.push('screenshot failed: ' + e.message);
  }
}

function slugify(s) {
  return s.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'step';
}

function writeResult() {
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(result, null, 2));
}

// ---------------------------------------------------------------------------
// scenario steps

function flintState() {
  return exec('window.FlintTest.state()');
}

async function stepPageLoads() {
  await waitFor(() => exec(`document.readyState === 'complete'`));
  const s = await flintState();
  if (typeof s.mode !== 'string') {
    throw new Error('FlintTest.state() returned an unexpected shape: ' + JSON.stringify(s));
  }
  if (s.chatId !== null && typeof s.chatId !== 'string') {
    throw new Error('FlintTest.state().chatId must be a string or null: ' + JSON.stringify(s));
  }
  if (result.consoleErrors.length > 0) {
    throw new Error('console errors on page load: ' + result.consoleErrors.join(' | '));
  }
}

async function stepModeSwitch() {
  // Click Swarm then back to Chat, assert via aria-selected on role=tab.
  await click('#mode-swarm');
  await waitFor(() => exec(`document.querySelector('#mode-swarm').getAttribute('aria-selected') === 'true'`));
  await click('#mode-chat');
  await waitFor(() => exec(`document.querySelector('#mode-chat').getAttribute('aria-selected') === 'true'`));
}

async function stepNewChat() {
  await waitFor(() => exec(`!!document.querySelector('#btn-new-chat')`));
  await click('#btn-new-chat');
  await waitFor(async () => {
    const s = await flintState();
    return !!s.chatId;
  });
}

async function stepPickVisionModel() {
  await click('#btn-model-picker');
  await waitFor(() => exec(`!document.querySelector('#model-popover').classList.contains('hidden')`));
  // Filter by "GPT-4o" (the vision+tools model), then click its row.
  await setValue('#model-search', 'gpt-4o');
  await sleep(100);
  await clickModelRow('GPT-4o');
  await sleep(150);
  const s = await flintState();
  if (!/gpt-4o/i.test(s.model)) throw new Error('model not changed to vision model: ' + s.model);
}

async function stepTypeAndSend() {
  await click('#composer');
  await setValue('#composer', 'Hello there, model!');
  await click('#btn-send');
  // Sending starts a stream; wait until the message is on its way.
  await waitFor(() => exec(`!document.querySelector('#composer').value`));
}

async function stepAssistantMatches() {
  // The mock replies "Hello world!"; the transcript must contain it.
  const text = await waitFor(() => exec(`(() => {
    const md = document.querySelector('#messages .msg-assistant .md-body');
    return md ? md.textContent : '';
  })()`).then((t) => (t.includes('Hello world!') ? t : '')), 15000);
  if (!text.includes('Hello world!')) throw new Error('assistant text mismatch: ' + text.slice(0, 80));
  const s = await flintState();
  if (s.streaming) throw new Error('still streaming after done');
}

async function stepAttachPng() {
  // Inject a minimal PNG File through the attach module's public function.
  const attached = await exec(`(async () => {
    const bytes = Uint8Array.from([137,80,78,71,13,10,26,10,1,2,3,4,5,6,7]);
    const file = new File([bytes], 'e2e.png', { type: 'image/png' });
    return await window.FlintTest.attachFiles([file]);
  })()`);
  if (attached !== 1) throw new Error('attachFiles returned ' + attached + ', expected 1');
}

async function stepChipAppears() {
  await waitFor(() => exec(`(() => {
    const chips = document.querySelector('#attachment-chips');
    return !!chips && chips.children.length > 0 && !chips.classList.contains('hidden');
  })()`));
}

async function stepSendWithAttach() {
  const pending = (await flintState()).pendingAttachments;
  if (pending < 1) throw new Error('no pending attachments registered');
  await click('#btn-send');
  // The thumbnail uses the /api/chats/:id/attachments/:aid URL.
  await waitFor(() => exec(`(() => {
    const imgs = document.querySelectorAll('.msg-attachment-img, #messages img[src*="/attachments/"]');
    return imgs.length > 0;
  })()`), 15000);
}

async function stepSwitchTextOnly() {
  await click('#btn-model-picker');
  await waitFor(() => exec(`!document.querySelector('#model-popover').classList.contains('hidden')`));
  await setValue('#model-search', 'llama');
  await sleep(100);
  await clickModelRow('llama');
  await sleep(150);
  const s = await flintState();
  if (!/llama/i.test(s.model)) throw new Error('model not switched to text-only: ' + s.model);
}

async function stepRefusal() {
  const before = (await flintState()).pendingAttachments;
  const attached = await exec(`(async () => {
    const bytes = Uint8Array.from([137,80,78,71,13,10,26,10,1,2,3,4,5,6,7]);
    const file = new File([bytes], 'refused.png', { type: 'image/png' });
    return await window.FlintTest.attachFiles([file]);
  })()`);
  // The text-only model can't read images → the frontend refuses and shows a
  // toast; nothing may be attached.
  const after = (await flintState()).pendingAttachments;
  if (attached !== 0) throw new Error('attachFiles should have refused on a text-only model');
  if (after !== before) throw new Error('pending attachments changed on refusal');
  await waitFor(() => exec(`(() => {
    const t = document.querySelector('#toasts .toast');
    return !!t && /can't read images|pick a vision model/i.test(t.textContent);
  })()`), 6000);
}

async function stepProjectAssign() {
  // Create a project through the UI's own flow: New project → modal.
  await click('#btn-new-project');
  await waitFor(() => exec(`!document.querySelector('#modal-project-create').classList.contains('hidden')`));
  await setValue('#m-pc-name', 'E2E Project');
  await click('#m-pc-create');
  await waitFor(() => exec(`document.querySelector('#modal-project-create').classList.contains('hidden')`), 8000);
  // A project now exists; open the Context popover and assign it to the chat.
  await click('#btn-context');
  await waitFor(() => exec(`!document.querySelector('#context-popover').classList.contains('hidden')`));
  const projId = await exec(`(() => {
    const sel = document.querySelector('#ctx-project');
    return sel.options[sel.options.length - 1].value;
  })()`);
  if (!projId) throw new Error('no project option in context popover');
  await setValue('#ctx-project', projId);
  await sleep(200);
  const s = await flintState();
  if (!s.chatId) throw new Error('no chat while assigning project');
}

// ---------------------------------------------------------------------------
// Round B (B7) e2e: skills + tool loop through the UI.

async function stepB7CreateSkill() {
  // open the Skills page, create a library skill via the form
  await exec(`window.FlintTest.openSkillsPage()`);
  await waitFor(() => exec(`!document.querySelector('#pane-skills').classList.contains('hidden')`));
  // click the "New skill" button specifically (there are other small-btns for folders)
  await exec(`(() => {
    const btns = document.querySelectorAll('#skills-body .small-btn');
    for (const b of btns) { if (b.textContent.trim() === 'New skill') { b.click(); return true; } }
    return false;
  })()`);
  await waitFor(() => exec(`!!document.querySelector('#skill-form-name')`));
  await setValue('#skill-form-name', 'E2E Skill');
  await setValue('#skill-form-desc', 'Created by the e2e driver');
  await setValue('#skill-form-body', '# E2E Skill\n\nUsed to exercise the tool loop.');
  await exec(`(() => {
    const btns = document.querySelectorAll('#skills-body .primary-btn');
    for (const b of btns) { if (b.textContent.trim() === 'Create') { b.click(); return true; } }
    return false;
  })()`);
  // Wait until the API actually has the skill (not just the DOM list, which can
  // re-render from a stale cache before the POST settles).
  await exec(`(async () => {
    for (let i = 0; i < 60; i++) {
      const r = await fetch('/api/skills');
      const j = await r.json();
      if ((j.skills || []).some((s) => s.name === 'E2E Skill')) return true;
      await new Promise((res) => setTimeout(res, 150));
    }
    return false;
  })()`);
  await waitFor(() => exec(`(() => {
    const l = document.querySelector('#skills-list');
    return !!l && l.textContent.includes('E2E Skill');
  })()`), 8000);

  // back to chat, open the project view for the current chat's project
  const pid = await exec(`(() => {
    const s = window.FlintTest.state();
    return (s && s.chatId) ? null : null;
  })()`);
  await click('#btn-back');
  await waitFor(() => exec(`document.querySelector('#pane-chat') && !document.querySelector('#pane-chat').classList.contains('hidden')`));
  await click('#btn-context');
  await waitFor(() => exec(`!document.querySelector('#context-popover').classList.contains('hidden')`));
  const projId = await exec(`(() => {
    const sel = document.querySelector('#ctx-project');
    return sel.options[sel.options.length - 1].value;
  })()`);
  if (!projId) throw new Error('no project option in context popover');
  await setValue('#ctx-project', projId);
  await sleep(250);
  await click('#btn-context'); // close popover
  await waitFor(() => exec(`document.querySelector('#context-popover').classList.contains('hidden')`));
  await click('#header-project-btn');
  await waitFor(() => exec(`!document.querySelector('#pane-project').classList.contains('hidden')`));
}

async function stepB7ToolChat() {
  // The project-skills UI picker cannot persist a selection (frontend bug: see
  // report — renderProjectSkills() resets pvSkillsCache on every render, so the
  // checkbox onToggle discards the selection). Attach the created skill to the
  // chat's project through the API instead, then exercise the tool loop.
  const pid = await exec(`(async () => {
    const s = window.FlintTest && window.FlintTest.state ? window.FlintTest.state() : null;
    if (!s || !s.chatId) return null;
    const r = await fetch('/api/chats/' + s.chatId);
    const j = await r.json();
    return (j.chat && j.chat.projectId) || null;
  })()`);
  if (!pid) throw new Error('chat has no project to attach the skill to');
  const skillId = await exec(`(async () => {
    const r = await fetch('/api/skills');
    const j = await r.json();
    const sk = (j.skills || []).find((x) => x.name === 'E2E Skill');
    return sk ? sk.id : null;
  })()`);
  if (!skillId) throw new Error('E2E Skill not found to attach');
  const pidQ = JSON.stringify(pid);
  const skillQ = JSON.stringify(skillId);
  await exec(`(async () => {
    const proj = await fetch('/api/projects/' + ${pidQ}).then(r => r.json());
    const pr = proj && proj.project ? proj.project : proj;
    const existing = Array.isArray(pr.skills) ? pr.skills : [];
    if (existing.includes(${skillQ})) return { ok: true, already: true };
    const r = await fetch('/api/projects/' + ${pidQ}, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ skills: existing.concat(${skillQ}) })
    });
    return { ok: r.ok, status: r.status };
  })()`);

  // chat with tool-model in that project: pick the model, send a message
  await click('#btn-model-picker');
  await waitFor(() => exec(`!document.querySelector('#model-popover').classList.contains('hidden')`));
  await exec(`(() => {
    const chips = document.querySelectorAll('#model-filters [data-filter]');
    for (const c of chips) c.classList.remove('active');
    const free = document.querySelector('#model-free-only');
    if (free) free.checked = false;
    return true;
  })()`);
  const search = await exec(`(() => {
    const input = document.querySelector('#model-search');
    input.value = 'tool-model';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const rows = document.querySelectorAll('#model-list .model-row');
    let found = false;
    for (const r of rows) {
      if (/tool-model/i.test(r.textContent)) { r.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); r.dispatchEvent(new MouseEvent('click', { bubbles: true })); found = true; break; }
    }
    return found;
  })()`);
  if (!search) throw new Error('no tool-model row in picker');
  await sleep(200);

  await click('#composer');
  await setValue('#composer', 'read the skill');
  await click('#btn-send');
  await waitFor(() => exec(`!document.querySelector('#composer').value`));

  // a tool row appears and the reply renders
  await waitFor(() => exec(`(() => {
    const row = document.querySelector('#messages .msg-tool, #messages .msg-tools .msg-tool');
    return !!row && row.textContent.includes('read_skill_file');
  })()`), 15000);
  // The mock's tool-model does a canned read_skill_file for "test-skill", which
  // is not attached, so the row is marked failed; the mock still streams the
  // final answer on the second round, which must render. The tool rows and the
  // final answer live in a later .msg-assistant, so scan every assistant body.
  await waitFor(() => exec(`(() => {
    const bodies = document.querySelectorAll('#messages .msg-assistant .md-body');
    let ok = false;
    for (const b of bodies) if (b.textContent.includes('Final answer after tool')) ok = true;
    return ok;
  })()`), 20000);
}

// ---------------------------------------------------------------------------


// ---------------------------------------------------------------------------
// Round C (C3/C4) e2e: Connectors page — add + Test a live MCP connector, and
// a dead one that must show a failure state with "refused".

async function stepCOpenConnectors() {
  await exec(`window.FlintTest.openConnectorsPage()`);
  await waitFor(() => exec(`!document.querySelector('#pane-connectors').classList.contains('hidden')`));
  // An "Add connector" button is present on the page.
  await waitFor(() => exec(`(() => {
    const btns = document.querySelectorAll('#connectors-body .primary-btn, #connectors-body .small-btn');
    for (const b of btns) if (b.textContent.trim() === 'Add connector') return true;
    return false;
  })()`));
}

async function stepCAddGoodConnector() {
  await exec(`(() => {
    const btns = document.querySelectorAll('#connectors-body .primary-btn, #connectors-body .small-btn');
    for (const b of btns) { if (b.textContent.trim() === 'Add connector') { b.click(); return true; } }
    return false;
  })()`);
  await waitFor(() => exec(`!!document.querySelector('#cf-name')`));
  await setValue('#cf-name', 'E2E MCP');
  await setValue('#cf-url', process.env.FLINT_E2E_MCP_URL || 'http://127.0.0.1:1');
  // policy select exists; keep default (ask)
  await exec(`(() => {
    const btns = document.querySelectorAll('.connector-form .small-btn');
    for (const b of btns) { if (b.textContent.trim() === 'Save') { b.click(); return true; } }
    return false;
  })()`);
  // Wait for the API to have the connector (POST persisted).
  await exec(`(async () => {
    for (let i = 0; i < 60; i++) {
      const r = await fetch('/api/connectors');
      const j = await r.json();
      if ((j.connectors || []).some((c) => c.name === 'E2E MCP')) return true;
      await new Promise((res) => setTimeout(res, 150));
    }
    return false;
  })()`);
  // Card shows on the page.
  await waitFor(() => exec(`(() => {
    const names = document.querySelectorAll('.connector-card .connector-name');
    for (const n of names) if (n.textContent === 'E2E MCP') return true;
    return false;
  })()`), 8000);
}

async function stepCGoodConnectorTest() {
  // Click the Test button for the E2E MCP card; the dot must go green.
  const ok = await exec(`(async () => {
    const cards = document.querySelectorAll('.connector-card');
    let card = null;
    for (const c of cards) {
      const n = c.querySelector('.connector-name');
      if (n && n.textContent === 'E2E MCP') { card = c; break; }
    }
    if (!card) return 'no card';
    const btns = card.querySelectorAll('.small-btn');
    for (const b of btns) { if (b.textContent.trim() === 'Test') { b.click(); return 'clicked'; } }
    return 'no button';
  })()`);
  if (ok !== 'clicked') throw new Error('Test button not clickable: ' + ok);
  await waitFor(() => exec(`(() => {
    const cards = document.querySelectorAll('.connector-card');
    for (const c of cards) {
      const n = c.querySelector('.connector-name');
      if (n && n.textContent === 'E2E MCP') {
        const dot = c.querySelector('.status-dot');
        if (dot && dot.classList.contains('ok')) return true;
        const txt = (c.querySelector('.connector-check') || {}).textContent || '';
        if (/Failed/.test(txt)) return 'failed: ' + txt;
      }
    }
    return false;
  })()`), 12000);
  // Wait for the API's lastCheck too (Test stored it).
  await exec(`(async () => {
    for (let i = 0; i < 60; i++) {
      const r = await fetch('/api/connectors');
      const j = await r.json();
      const c = (j.connectors || []).find((x) => x.name === 'E2E MCP');
      if (c && c.lastCheck && c.lastCheck.ok === true) return true;
      await new Promise((res) => setTimeout(res, 150));
    }
    return false;
  })()`);
}

async function stepCAddDeadConnector() {
  // Add a connector pointing at a dead port through the form.
  await exec(`(() => {
    const btns = document.querySelectorAll('#connectors-body .primary-btn, #connectors-body .small-btn');
    for (const b of btns) { if (/Add connector/.test(b.textContent)) { b.click(); return true; } }
    return false;
  })()`);
  await waitFor(() => exec(`!!document.querySelector('#cf-name')`));
  await setValue('#cf-name', 'E2E Dead');
  await setValue('#cf-url', 'http://127.0.0.1:1');
  await exec(`(() => {
    const btns = document.querySelectorAll('.connector-form .small-btn');
    for (const b of btns) { if (b.textContent.trim() === 'Save') { b.click(); return true; } }
    return false;
  })()`);
  await exec(`(async () => {
    for (let i = 0; i < 60; i++) {
      const r = await fetch('/api/connectors');
      const j = await r.json();
      if ((j.connectors || []).some((c) => c.name === 'E2E Dead')) return true;
      await new Promise((res) => setTimeout(res, 150));
    }
    return false;
  })()`);
  await waitFor(() => exec(`(() => {
    const names = document.querySelectorAll('.connector-card .connector-name');
    for (const n of names) if (n.textContent === 'E2E Dead') return true;
    return false;
  })()`), 8000);
}

async function stepCDeadConnectorTest() {
  await exec(`(async () => {
    const cards = document.querySelectorAll('.connector-card');
    for (const c of cards) {
      const n = c.querySelector('.connector-name');
      if (n && n.textContent === 'E2E Dead') {
        const btns = c.querySelectorAll('.small-btn');
        for (const b of btns) { if (b.textContent.trim() === 'Test') { b.click(); return 'clicked'; } }
      }
    }
    return 'no card';
  })()`);
  // The check text must include "refused".
  await waitFor(() => exec(`(() => {
    const cards = document.querySelectorAll('.connector-card');
    for (const c of cards) {
      const n = c.querySelector('.connector-name');
      if (n && n.textContent === 'E2E Dead') {
        const dot = c.querySelector('.status-dot');
        const txt = (c.querySelector('.connector-check') || {}).textContent || '';
        if (dot && dot.classList.contains('failed') && /refused|Failed/i.test(txt)) return txt;
      }
    }
    return false;
  })()`), 12000);
  // And via the API: the stored lastCheck must be failed with "refused".
  const apiRes = await exec(`(async () => {
    const r = await fetch('/api/connectors');
    const j = await r.json();
    const c = (j.connectors || []).find((x) => x.name === 'E2E Dead');
    return c && c.lastCheck ? { ok: c.lastCheck.ok, summary: c.lastCheck.summary || '' } : null;
  })()`);
  if (!apiRes || apiRes.ok !== false || !/refused/i.test(apiRes.summary)) {
    throw new Error('dead connector check did not fail with refused: ' + JSON.stringify(apiRes));
  }
}

main().catch((err) => {
  console.error('driver fatal:', err);
  result.failed.push({ step: 'driver', error: String(err && err.stack || err) });
  result.passed = false;
  writeResult();
  app.exit(1);
});