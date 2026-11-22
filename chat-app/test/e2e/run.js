'use strict';

// A8 end-to-end UI test harness.
//
//   npm run e2e  →  node test/e2e/run.js
//
// 1. Starts the mock OpenRouter (test/helpers.js) + the app server on a free
//    port with a temp dataDir/flintRoot and a fake key via PUT /api/settings.
// 2. Spawns Electron (node_modules/.bin/electron test/e2e/driver.js) with
//    ELECTRON_RUN_AS_NODE removed, passing FLINT_E2E_URL and FLINT_E2E_OUT.
//    The driver opens an offscreen BrowserWindow, runs the scenario steps
//    with webContents.executeJavaScript, saves a PNG per step under
//    test/e2e/out/ and writes result.json.
// 3. Prints a summary and exits non-zero on failure or page console errors.

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const { startApp, API_KEY } = require('../helpers');
const {
  listen, close, createMcpServer,
} = require('../helpers-connectors');

const E2E_OUT = path.join(__dirname, 'out');

async function main() {
  fs.mkdirSync(E2E_OUT, { recursive: true });
  // Wipe previous screenshots/results so stale files never mask a failure.
  for (const f of fs.readdirSync(E2E_OUT)) {
    try { fs.unlinkSync(path.join(E2E_OUT, f)); } catch { /* ignore */ }
  }

  // Round C e2e: a live mock MCP server for the Connectors page Test flow.
  const mcpSrv = createMcpServer({ mode: 'json' });
  const mcpUrl = await listen(mcpSrv);

  const ctx = await startApp();
  // The e2e scenario drives the real UI, which talks to the real API. Give it
  // a valid key so streaming works, plus a default model for the empty state.
  await ctx.api('PUT', '/api/settings', { apiKey: API_KEY, defaultModel: 'openrouter/auto' });

  const electronBin = path.resolve(__dirname, '..', '..', 'node_modules', '.bin', 'electron');
  if (!fs.existsSync(electronBin)) {
    console.error('Electron binary not found — cannot run e2e.');
    await ctx.close();
    process.exit(1);
  }

  const driver = path.join(__dirname, 'driver.js');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE; // the driver must run as a normal Electron app
  env.FLINT_E2E_URL = `http://127.0.0.1:${ctx.port}`;
  env.FLINT_E2E_OUT = E2E_OUT;
  env.FLINT_E2E_MCP_URL = mcpUrl;

  const child = spawn(electronBin, [driver], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (c) => { out += c; });
  child.stderr.on('data', (c) => { err += c; });

  const code = await new Promise((resolve) => {
    child.on('close', resolve);
    child.on('error', (e) => {
      console.error('Failed to spawn Electron:', e.message);
      resolve(1);
    });
  });

  // The driver writes result.json when it finishes.
  let result = null;
  const resultFile = path.join(E2E_OUT, 'result.json');
  if (fs.existsSync(resultFile)) {
    try { result = JSON.parse(fs.readFileSync(resultFile, 'utf8')); } catch { result = null; }
  }

  console.log('');
  console.log('--------------------------- e2e result ---------------------------');
  if (result) {
    for (const step of result.steps || []) {
      console.log(`  ${step.ok ? 'PASS' : 'FAIL'}  ${step.name}`);
      if (!step.ok && step.error) console.log(`       ${String(step.error).split('\n')[0]}`);
    }
    const blocked = (result.consoleErrors || []).filter(
      (m) => !/Electron Security Warning/.test(m)
    );
    if (blocked.length) console.log(`  console errors: ${blocked.length}`);
    console.log(`  passed: ${result.passed}  failed: ${(result.failed || []).length}  console errors: ${blocked.length}`);
    console.log(`  screenshots: ${result.screenshots || 0} PNG(s) in test/e2e/out/`);
  } else {
    console.log('  driver produced no result.json');
  }
  if (err && !/Electron Security Warning/.test(err)) {
    console.error('--- driver stderr ---\n' + err.slice(0, 4000));
  }

  await close(mcpSrv);
  await ctx.close();

  const failed = result ? (result.failed || []).length + (result.consoleErrors || []).filter(
    (m) => !/Electron Security Warning/.test(m)
  ).length : 1;
  if (code !== 0 || failed > 0) {
    console.log('E2E FAILED');
    process.exit(1);
  }
  console.log('E2E PASSED');
  process.exit(0);
}

main().catch((err) => {
  console.error('e2e run.js error:', err);
  process.exit(1);
});