'use strict';

// Screenshot capture (scripts/screenshots/capture.js)
//
//   node chat-app/scripts/screenshots/capture.js
//
// 1. Starts the mock OpenRouter (test/helpers.js) and the app server on a
//    free port with a throwaway seeded data dir (scripts/screenshots/seed.js).
// 2. Spawns Electron running scripts/screenshots/driver.js with
//    ELECTRON_RUN_AS_NODE removed and FLINT_SHOT_URL/FLINT_SHOT_OUT set.
// 3. The driver opens an offscreen window at 1440x900, drives each page with
//    window.FlintTest helpers, and writes PNGs to chat-app/docs/screenshots/.
//    Pages it cannot produce are logged as  skipped: <name> (<reason>).
//
// No npm script exists for this (package.json is owned elsewhere); run the
// file directly. Under a 4-minute cap.

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { startMockOpenRouter } = require('../../test/helpers');
const { createServer } = require('../../server');
const { seedAll, makeSeedDir, API_KEY } = require('./seed');

const OUT_DIR = path.join(__dirname, '..', '..', 'docs', 'screenshots');
const TIMEOUT_MS = 4 * 60 * 1000;

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const mock = await startMockOpenRouter();
  const dataDir = makeSeedDir();
  const flintRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'flint-shot-root-'));

  // Seed directly into the store (fast, deterministic), then start the app
  // server on that same data dir with the mock as the OpenRouter base.
  const seeded = seedAll(dataDir);
  const app = createServer({
    dataDir,
    flintRoot,
    port: 0,
    openrouterBase: mock.baseUrl,
  });
  const { port } = await app.listen();

  // Confirm the seed reaches the API surface the UI will read.
  const base = async (method, p, body) => {
    const res = await fetch(`http://127.0.0.1:${port}${p}`, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let json = null;
    try { json = await res.json(); } catch { /* SSE/static */ }
    return { status: res.status, json };
  };
  await base('PUT', '/api/settings', { apiKey: API_KEY, defaultModel: 'meta-llama/llama-3.1-8b-instruct:free' });
  const health = await base('GET', '/api/health');
  const chats = await base('GET', '/api/chats');
  const projects = await base('GET', '/api/projects');
  const skills = await base('GET', '/api/skills');
  const models = await base('GET', '/api/models');
  console.log(`server ok on :${port} health=${health.status} chats=${chats.json && chats.json.chats.length} projects=${projects.json && projects.json.projects.length} skills=${skills.json && skills.json.skills.length} models=${models.json && models.json.models.length}`);
  console.log(`seeded: ${seeded.stats.chats} chats, ${seeded.stats.projects} projects, ${seeded.stats.connectors} connectors, ${seeded.stats.ledgerRows} ledger rows`);

  const electronBin = path.resolve(__dirname, '..', '..', 'node_modules', '.bin', 'electron');
  if (!fs.existsSync(electronBin)) {
    console.error('Electron binary not found — cannot capture screenshots.');
    await app.close();
    await mock.close();
    process.exit(1);
  }

  const driver = path.join(__dirname, 'driver.js');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE; // the driver must run as a normal Electron app
  env.FLINT_SHOT_URL = `http://127.0.0.1:${port}`;
  env.FLINT_SHOT_OUT = OUT_DIR;

  const child = spawn(electronBin, [driver], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (c) => { out += c; process.stdout.write(c); });
  child.stderr.on('data', (c) => { err += c; });

  const code = await new Promise((resolve) => {
    const timer = setTimeout(() => {
      console.error('capture timed out after 4 minutes; stopping driver');
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      resolve(-1);
    }, TIMEOUT_MS);
    timer.unref();
    child.on('close', (c) => { clearTimeout(timer); resolve(c); });
    child.on('error', (e) => { clearTimeout(timer); console.error('Failed to spawn Electron:', e.message); resolve(1); });
  });

  await app.close();
  await mock.close();

  const produced = fs.existsSync(OUT_DIR)
    ? fs.readdirSync(OUT_DIR).filter((f) => f.endsWith('.png')).sort()
    : [];
  console.log('');
  console.log(`screenshots produced (${produced.length}): ${produced.join(', ')}`);
  const skipped = out.split('\n').filter((l) => l.startsWith('skipped: '));
  if (skipped.length) {
    console.log('skipped:');
    for (const s of skipped) console.log('  ' + s);
  } else {
    console.log('skipped: none');
  }
  if (err && !/Electron Security Warning/.test(err)) {
    console.error('--- driver stderr (first 2000 chars) ---');
    console.error(err.slice(0, 2000));
  }
  if (code !== 0) {
    console.error(`driver exited with code ${code}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('capture failed:', err);
  process.exit(1);
});