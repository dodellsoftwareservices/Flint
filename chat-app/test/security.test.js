'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { startApp, makeTempDir } = require('./helpers');

let ctx;

before(async () => {
  ctx = await startApp();
});

after(async () => {
  if (ctx) await ctx.close();
});

// Raw HTTP helper so tests can send arbitrary Host headers / raw paths
// (undici/fetch normalizes both, which would defeat the test).
function rawRequest(port, opts) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, ...opts }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, text: data }));
    });
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

test('Host header must be 127.0.0.1 or localhost', async () => {
  const res = await rawRequest(ctx.port, {
    path: '/api/health',
    headers: { Host: 'evil.example.com' },
  });
  assert.equal(res.status, 403);
  assert.equal(JSON.parse(res.text).error, 'forbidden');

  // localhost is allowed
  const ok = await rawRequest(ctx.port, {
    path: '/api/health',
    headers: { Host: 'localhost' },
  });
  assert.equal(ok.status, 200);
});

test('Origin header differing from Host is rejected', async () => {
  const res = await fetch(`http://127.0.0.1:${ctx.port}/api/health`, {
    headers: { Origin: 'http://evil.example.com' },
  });
  assert.equal(res.status, 403);
  const body = await res.json();
  assert.equal(body.error, 'forbidden');
});

test('same-host Origin is allowed', async () => {
  const res = await fetch(`http://127.0.0.1:${ctx.port}/api/health`, {
    headers: { Origin: `http://127.0.0.1:${ctx.port}` },
  });
  assert.equal(res.status, 200);
});

test('JSON bodies over 5 MB are rejected with 413', async () => {
  const res = await fetch(`http://127.0.0.1:${ctx.port}/api/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'big', instructions: 'x'.repeat(5 * 1024 * 1024 + 10) }),
  });
  assert.equal(res.status, 413);
});

test('invalid JSON body → 400', async () => {
  const res = await fetch(`http://127.0.0.1:${ctx.port}/api/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{not json',
  });
  assert.equal(res.status, 400);
});

test('static files: / serves index.html from publicDir', async () => {
  const publicDir = makeTempDir('flint-public-');
  fs.writeFileSync(path.join(publicDir, 'index.html'), '<html>hello</html>');
  fs.writeFileSync(path.join(publicDir, 'app.js'), 'console.log("hi")');
  fs.mkdirSync(path.join(publicDir, 'sub'));
  fs.writeFileSync(path.join(publicDir, 'sub', 'x.txt'), 'text');

  const { createServer } = require('../server');
  const app = createServer({
    dataDir: makeTempDir('flint-data-'),
    flintRoot: ctx.flint.flintRoot,
    openrouterBase: ctx.mock.baseUrl,
    publicDir,
    port: 0,
  });
  const { port } = await app.listen();
  try {
    const root = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(root.status, 200);
    assert.equal(await root.text(), '<html>hello</html>');

    const js = await fetch(`http://127.0.0.1:${port}/app.js`);
    assert.equal(js.status, 200);
    assert.match(js.headers.get('content-type'), /javascript/);

    const sub = await fetch(`http://127.0.0.1:${port}/sub/x.txt`);
    assert.equal(sub.status, 200);
    assert.equal(await sub.text(), 'text');

    const missing = await fetch(`http://127.0.0.1:${port}/nope.txt`);
    assert.equal(missing.status, 404);
  } finally {
    await app.close();
  }
});

test('path traversal on static files is blocked (403/404, never serves outside)', async () => {
  const publicDir = makeTempDir('flint-public-');
  fs.writeFileSync(path.join(publicDir, 'index.html'), 'x');
  const secret = makeTempDir('flint-secret-');
  fs.writeFileSync(path.join(secret, 'secret.txt'), 'TOP SECRET');

  const { createServer } = require('../server');
  const app = createServer({
    dataDir: makeTempDir('flint-data-'),
    flintRoot: ctx.flint.flintRoot,
    openrouterBase: ctx.mock.baseUrl,
    publicDir,
    port: 0,
  });
  const { port } = await app.listen();
  try {
    // encoded traversal
    const encoded = await rawRequest(port, {
      path: `/%2e%2e/%2e%2e/${path.basename(secret)}/secret.txt`,
    });
    assert.ok([403, 404, 400].includes(encoded.status), `got ${encoded.status}`);
    assert.ok(!encoded.text.includes('TOP SECRET'));

    // raw traversal
    const raw = await rawRequest(port, {
      path: `/../${path.basename(secret)}/secret.txt`,
    });
    assert.ok([403, 404, 400].includes(raw.status), `got ${raw.status}`);
    assert.ok(!raw.text.includes('TOP SECRET'));

    // absolute-path style traversal
    const abs = await rawRequest(port, {
      path: `//${path.basename(secret)}/secret.txt`,
    });
    assert.ok([403, 404, 400].includes(abs.status), `got ${abs.status}`);
    assert.ok(!abs.text.includes('TOP SECRET'));

    // /vendor/ with no file → 404
    const vendor = await fetch(`http://127.0.0.1:${port}/vendor/nope.js`);
    assert.equal(vendor.status, 404);
  } finally {
    await app.close();
  }
});

test('vendor endpoints serve the packaged libs when present', async () => {
  const root = path.resolve(__dirname, '..');
  const marked = path.join(root, 'node_modules', 'marked', 'lib', 'marked.umd.js');
  if (fs.existsSync(marked)) {
    const res = await fetch(`http://127.0.0.1:${ctx.port}/vendor/marked.js`);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /marked/i);
  } else {
    const res = await fetch(`http://127.0.0.1:${ctx.port}/vendor/marked.js`);
    assert.equal(res.status, 404);
  }
});
