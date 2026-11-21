'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { startApp } = require('./helpers');

let ctx;

before(async () => {
  ctx = await startApp();
});

after(async () => {
  if (ctx) await ctx.close();
});

test('GET /api/swarm/repos reads configs from flintRoot/swarm/configs/*.json', async () => {
  const res = await ctx.api('GET', '/api/swarm/repos');
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.json.repos));
  assert.equal(res.json.repos.length, 1);
  const repo = res.json.repos[0];
  assert.equal(repo.slug, 'acme');
  assert.equal(repo.repo, '/tmp/flint-chat-test-repo');
  assert.equal(repo.test_cmd, 'npm test');
});

test('GET /api/swarm/repos returns [] when configs dir is missing', async () => {
  const { createServer } = require('../server');
  const flintRoot = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'flint-empty-root-'));
  const app = createServer({
    dataDir: fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'flint-data-')),
    flintRoot,
    openrouterBase: ctx.mock.baseUrl,
    port: 0,
  });
  const { port } = await app.listen();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/swarm/repos`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { repos: [] });
  } finally {
    await app.close();
  }
});

test('GET /api/swarm/repos skips non-.json and unreadable configs', async () => {
  const { createServer } = require('../server');
  const flintRoot = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'flint-root-'));
  const configs = path.join(flintRoot, 'swarm', 'configs');
  fs.mkdirSync(configs, { recursive: true });
  fs.writeFileSync(path.join(configs, 'good.json'), JSON.stringify({ repo: '/r/good', test_cmd: 'x' }));
  fs.writeFileSync(path.join(configs, 'bad.json'), '{not json');
  fs.writeFileSync(path.join(configs, 'notjson.txt'), JSON.stringify({ repo: '/r/nope' }));
  const app = createServer({
    dataDir: fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'flint-data-')),
    flintRoot,
    openrouterBase: ctx.mock.baseUrl,
    port: 0,
  });
  const { port } = await app.listen();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/swarm/repos`);
    const repos = (await res.json()).repos;
    assert.equal(repos.length, 1);
    assert.equal(repos[0].slug, 'good');
  } finally {
    await app.close();
  }
});

test('swarm endpoints invoke bridge.py via execFile with the right args', async () => {
  // status
  const status = await ctx.api('GET', `/api/swarm/status?repo=${encodeURIComponent('/tmp/flint-chat-test-repo')}`);
  assert.equal(status.status, 200);
  assert.equal(status.json.command, 'status');
  assert.deepEqual(status.json.args, ['--repo', '/tmp/flint-chat-test-repo']);

  // landed / parked pass --limit 20
  const landed = await ctx.api('GET', `/api/swarm/landed?repo=${encodeURIComponent('/tmp/flint-chat-test-repo')}`);
  assert.deepEqual(landed.json.args, ['--repo', '/tmp/flint-chat-test-repo', '--limit', '20']);
  const parked = await ctx.api('GET', `/api/swarm/parked?repo=${encodeURIComponent('/tmp/flint-chat-test-repo')}`);
  assert.deepEqual(parked.json.args, ['--repo', '/tmp/flint-chat-test-repo', '--limit', '20']);

  // activity
  const activity = await ctx.api('GET', `/api/swarm/activity?repo=${encodeURIComponent('/tmp/flint-chat-test-repo')}`);
  assert.deepEqual(activity.json.args, ['--repo', '/tmp/flint-chat-test-repo']);

  // info
  const info = await ctx.api('GET', '/api/swarm/info');
  assert.equal(info.status, 200);
  assert.equal(info.json.command, 'info');

  // cwd must be the flint root (execFile with cwd option)
  assert.equal(status.json.cwd, fs.realpathSync(ctx.flint.flintRoot));
});

test('POST /api/swarm/task builds the bridge args and validates repo/kind/title', async () => {
  const repo = '/tmp/flint-chat-test-repo';

  const ok = await ctx.api('POST', '/api/swarm/task', {
    repo,
    title: 'Fix the bug',
    detail: 'It is broken',
    kind: 'bugfix',
    priority: 2,
    preview: true,
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.command, 'task');
  assert.deepEqual(ok.json.args, [
    '--repo', repo,
    '--title', 'Fix the bug',
    '--detail', 'It is broken',
    '--kind', 'bugfix',
    '--priority', '2',
    '--preview',
  ]);

  // defaults: kind feature, priority 1, no preview
  const defaults = await ctx.api('POST', '/api/swarm/task', {
    repo,
    title: 'Just a title',
  });
  assert.deepEqual(defaults.json.args, [
    '--repo', repo,
    '--title', 'Just a title',
    '--kind', 'feature',
    '--priority', '1',
  ]);

  // unknown repo → 400
  const unknown = await ctx.api('POST', '/api/swarm/task', {
    repo: '/somewhere/else',
    title: 'nope',
  });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.json.error, 'unknown repo');

  // missing title → 400
  const noTitle = await ctx.api('POST', '/api/swarm/task', { repo, title: '' });
  assert.equal(noTitle.status, 400);

  // missing repo → 400
  const noRepo = await ctx.api('POST', '/api/swarm/task', { title: 'x' });
  assert.equal(noRepo.status, 400);
});

test('swarm bridge non-JSON stdout → 502 with stdout/stderr truncated to 4000', async () => {
  const { createServer } = require('../server');
  const flintRoot = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'flint-root-'));
  const bin = path.join(flintRoot, '.venv', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(path.join(flintRoot, 'swarm'), { recursive: true });
  // python stub that writes garbage to stdout and an error to stderr
  fs.writeFileSync(
    path.join(bin, 'python'),
    '#!/usr/bin/env node\nprocess.stdout.write("this is not json\\n");process.stderr.write("E".repeat(5000)+"\\n");\n',
    { mode: 0o755 }
  );
  fs.writeFileSync(path.join(flintRoot, 'swarm', 'bridge.py'), '#!/usr/bin/env node\nconsole.log("{}");\n');

  const app = createServer({
    dataDir: fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'flint-data-')),
    flintRoot,
    openrouterBase: ctx.mock.baseUrl,
    port: 0,
  });
  const { port } = await app.listen();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/swarm/info`);
    assert.equal(res.status, 502);
    const body = await res.json();
    assert.ok(body.error);
    assert.equal(body.stdout, 'this is not json\n');
    assert.equal(body.stderr.length, 4000, 'stderr must be truncated to 4000');
  } finally {
    await app.close();
  }
});
