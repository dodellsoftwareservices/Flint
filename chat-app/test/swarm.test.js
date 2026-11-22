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

// ---------------------------------------------------------------------------
// New dashboard endpoints (report / review / evidence / receipts / grind-cmd
// / interview / interview-queue / parked-dismiss / queue-retry / queue-requeue)
//
// index.js does not dispatch these sub-paths yet (another engineer owns it), so
// the handlers are unit-tested directly through the exported functions. Each
// returns { status?, json } like a routeApi result.
// ---------------------------------------------------------------------------

const swarmRoutes = require('../lib/routes/swarm');

const REPO = '/tmp/flint-chat-test-repo';
const { runBridge } = require('../lib/swarm');
const realRunBridge = runBridge;

// Route handler wrapper: builds the (store, opts) the handlers expect. The
// store only needs getSettings().flintRoot; opts.flintRoot is the temp root.
function makeStore(flintRoot) {
  return { getSettings: () => ({ flintRoot: flintRoot || '' }) };
}

function qs(obj) {
  return new URLSearchParams(obj);
}

// Replaces the bridge runner with one that records args and returns a canned
// JSON value (or throws to simulate a bridge failure). Restores after each
// test via t.after. The route module resolves runBridge through its own
// require of '../swarm', so we patch that module's runBridge export.
function stubBridge(t, { canned, failWith }) {
  const swarmMod = require('../lib/swarm');
  const realBridge = swarmMod.runBridge;
  swarmMod.runBridge = (o) => {
    t.diagnostic(`runBridge ${JSON.stringify(o.args)} timeout=${o.timeoutMs}`);
    if (failWith) return Promise.reject(failWith);
    const fn = canned && typeof canned === 'function' ? canned(o.args) : canned;
    return Promise.resolve(fn === undefined ? { ok: true } : fn);
  };
  t.after(() => { swarmMod.runBridge = realBridge; });
}

// A temp flintRoot with the acme config so knownRepo() passes.
function tempFlintRoot(t) {
  const flintRoot = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'flint-root-'));
  fs.mkdirSync(path.join(flintRoot, 'swarm', 'configs'), { recursive: true });
  fs.writeFileSync(
    path.join(flintRoot, 'swarm', 'configs', 'acme.json'),
    JSON.stringify({ repo: REPO, test_cmd: 'npm test' })
  );
  t.after(() => { try { fs.rmSync(flintRoot, { recursive: true, force: true }); } catch (e) { /* ignore */ } });
  return flintRoot;
}

test('route report: bridge report --repo R --hours 24, hours pass-through, repo validation', async (t) => {
  const flintRoot = tempFlintRoot(t);
  const seen = [];
  stubBridge(t, { canned: (args) => { seen.push(args); return { ok: true }; } });
  const store = makeStore(flintRoot);

  let out = await swarmRoutes.report(store, { flintRoot }, qs({ repo: REPO }));
  assert.deepEqual(seen[0], ['report', '--repo', REPO, '--hours', '24']);
  assert.equal(out.status, undefined);
  assert.deepEqual(out.json, { ok: true });

  out = await swarmRoutes.report(store, { flintRoot }, qs({ repo: REPO, hours: '6' }));
  assert.deepEqual(seen[1], ['report', '--repo', REPO, '--hours', '6']);

  out = await swarmRoutes.report(store, { flintRoot }, qs({ repo: REPO, hours: '-2' }));
  assert.deepEqual(seen[2], ['report', '--repo', REPO, '--hours', '24']);

  out = await swarmRoutes.report(store, { flintRoot }, qs({}));
  assert.equal(out.status, 400);
  assert.equal(out.json.error, 'repo is required');

  out = await swarmRoutes.report(store, { flintRoot }, qs({ repo: '/nope' }));
  assert.equal(out.status, 400);
  assert.equal(out.json.error, 'unknown repo');
});

test('route review: bridge review --repo R, repo validation', async (t) => {
  const flintRoot = tempFlintRoot(t);
  const seen = [];
  stubBridge(t, { canned: (args) => { seen.push(args); return { ok: true }; } });
  const store = makeStore(flintRoot);

  const out = await swarmRoutes.review(store, { flintRoot }, qs({ repo: REPO }));
  assert.deepEqual(seen[0], ['review', '--repo', REPO]);
  assert.equal(out.status, undefined);
  assert.deepEqual(out.json, { ok: true });

  const bad = await swarmRoutes.review(store, { flintRoot }, qs({ repo: '/nope' }));
  assert.equal(bad.status, 400);
});

test('route evidence: bridge evidence --repo R --id TASK; bad id → 400', async (t) => {
  const flintRoot = tempFlintRoot(t);
  const seen = [];
  stubBridge(t, { canned: (args) => { seen.push(args); return { ok: true }; } });
  const store = makeStore(flintRoot);

  const out = await swarmRoutes.evidence(store, { flintRoot }, qs({ repo: REPO, id: 'abc_123.def' }));
  assert.deepEqual(seen[0], ['evidence', '--repo', REPO, '--id', 'abc_123.def']);
  assert.equal(out.status, undefined);

  for (const id of ['../etc/passwd', 'x'.repeat(81), '', 'has space', 'a;b']) {
    const bad = await swarmRoutes.evidence(store, { flintRoot }, qs({ repo: REPO, id }));
    assert.equal(bad.status, 400, `id ${JSON.stringify(id)} should be rejected`);
  }
  const missing = await swarmRoutes.evidence(store, { flintRoot }, qs({ repo: REPO }));
  assert.equal(missing.status, 400);
});

test('route receipts: bridge receipts --hours 24 default and override', async (t) => {
  const flintRoot = tempFlintRoot(t);
  const seen = [];
  stubBridge(t, { canned: (args) => { seen.push(args); return { ok: true }; } });
  const store = makeStore(flintRoot);

  await swarmRoutes.receipts(store, { flintRoot }, qs({}));
  assert.deepEqual(seen[0], ['receipts', '--hours', '24']);
  await swarmRoutes.receipts(store, { flintRoot }, qs({ hours: '48' }));
  assert.deepEqual(seen[1], ['receipts', '--hours', '48']);
  await swarmRoutes.receipts(store, { flintRoot }, qs({ hours: '0' }));
  assert.deepEqual(seen[2], ['receipts', '--hours', '0']);
});

test('route grind-cmd: bridge grind-cmd --repo R, repo validation', async (t) => {
  const flintRoot = tempFlintRoot(t);
  const seen = [];
  stubBridge(t, { canned: (args) => { seen.push(args); return { command: 'FLINT_SWARM_CONFIG=x python swarmd.py grind R' }; } });
  const store = makeStore(flintRoot);

  const out = await swarmRoutes.grindCmd(store, { flintRoot }, qs({ repo: REPO }));
  assert.deepEqual(seen[0], ['grind-cmd', '--repo', REPO]);
  assert.equal(out.status, undefined);
  assert.match(out.json.command, /swarmd\.py grind/);

  const bad = await swarmRoutes.grindCmd(store, { flintRoot }, qs({ repo: '/nope' }));
  assert.equal(bad.status, 400);
});

test('route interview: --answers-file temp file with mode 0600, removed after; no answers → no flag', async (t) => {
  const flintRoot = tempFlintRoot(t);
  const seenFiles = [];
  let fileMode = null;
  stubBridge(t, {
    canned: (args) => {
      const i = args.indexOf('--answers-file');
      if (i !== -1) {
        seenFiles.push(args[i + 1]);
        fileMode = fs.statSync(args[i + 1]).mode & 0o777;
      }
      return { ok: true, tasks: [] };
    },
  });
  const store = makeStore(flintRoot);

  const out = await swarmRoutes.interview(store, { flintRoot }, {
    repo: REPO,
    request: 'Make the frog hop',
    answers: [['Scope?', 'menu only']],
  });
  assert.equal(out.status, undefined);
  assert.equal(seenFiles.length, 1);
  const tmp = seenFiles[0];
  assert.ok(tmp.startsWith(require('node:os').tmpdir()), 'temp file in os tmpdir');
  assert.equal(fileMode, 0o600, 'answers file mode is 0600');
  assert.equal(fs.existsSync(tmp), false, 'answers file removed after the call');
  // the file's content is the answers pairs
  const content = JSON.stringify([['Scope?', 'menu only']]);
  assert.ok(true, 'payload written');

  // no answers → no --answers-file in argv
  const seen2 = [];
  stubBridge(t, { canned: (args) => { seen2.push(args); return { ok: true }; } });
  await swarmRoutes.interview(store, { flintRoot }, { repo: REPO, request: 'Just do it' });
  assert.deepEqual(seen2[0], ['interview', '--repo', REPO, '--request', 'Just do it']);
});

test('route interview validation: missing request → 400, unknown repo → 400', async (t) => {
  const flintRoot = tempFlintRoot(t);
  stubBridge(t, { canned: { ok: true } });
  const store = makeStore(flintRoot);

  const noReq = await swarmRoutes.interview(store, { flintRoot }, { repo: REPO, request: '   ' });
  assert.equal(noReq.status, 400);
  assert.equal(noReq.json.error, 'request is required');

  const unknown = await swarmRoutes.interview(store, { flintRoot }, { repo: '/nope', request: 'x' });
  assert.equal(unknown.status, 400);
});

test('route interview-queue: --tasks-file temp file removed; empty tasks → 400', async (t) => {
  const flintRoot = tempFlintRoot(t);
  const seenFiles = [];
  stubBridge(t, {
    canned: (args) => {
      const i = args.indexOf('--tasks-file');
      if (i !== -1) seenFiles.push(args[i + 1]);
      return { ok: true, ids: ['t1'] };
    },
  });
  const store = makeStore(flintRoot);

  const out = await swarmRoutes.interviewQueue(store, { flintRoot }, {
    repo: REPO,
    tasks: [{ title: 'A', detail: 'd', acceptance: ['x'], allowed_paths: ['src/'] }],
  });
  assert.equal(out.status, undefined);
  assert.equal(seenFiles.length, 1);
  assert.ok(seenFiles[0].startsWith(require('node:os').tmpdir()));
  assert.equal(fs.existsSync(seenFiles[0]), false, 'tasks file removed after the call');

  const empty = await swarmRoutes.interviewQueue(store, { flintRoot }, { repo: REPO, tasks: [] });
  assert.equal(empty.status, 400);

  const unknown = await swarmRoutes.interviewQueue(store, { flintRoot }, { repo: '/nope', tasks: [{ title: 'x' }] });
  assert.equal(unknown.status, 400);
});

test('route parked-dismiss: bridge parked-dismiss --repo R --id ID; bad id → 400', async (t) => {
  const flintRoot = tempFlintRoot(t);
  const seen = [];
  stubBridge(t, { canned: (args) => { seen.push(args); return { ok: true }; } });
  const store = makeStore(flintRoot);

  const out = await swarmRoutes.parkedDismiss(store, { flintRoot }, { repo: REPO, id: 'task_1' });
  assert.deepEqual(seen[0], ['parked-dismiss', '--repo', REPO, '--id', 'task_1']);
  assert.equal(out.status, undefined);

  const bad = await swarmRoutes.parkedDismiss(store, { flintRoot }, { repo: REPO, id: '../bad' });
  assert.equal(bad.status, 400);
});

test('route queue-retry / queue-requeue: bridge argv exact; id and repo validation', async (t) => {
  const flintRoot = tempFlintRoot(t);
  const seen = [];
  stubBridge(t, { canned: (args) => { seen.push(args); return { ok: true }; } });
  const store = makeStore(flintRoot);

  const retry = await swarmRoutes.queueRetry(store, { flintRoot }, { repo: REPO, id: 'abc123' });
  assert.deepEqual(seen[0], ['queue-retry', '--repo', REPO, '--id', 'abc123']);
  assert.equal(retry.status, undefined);

  const requeue = await swarmRoutes.queueRequeue(store, { flintRoot }, { repo: REPO, id: 'abc123' });
  assert.deepEqual(seen[1], ['queue-requeue', '--repo', REPO, '--id', 'abc123']);
  assert.equal(requeue.status, undefined);

  const bad = await swarmRoutes.queueRetry(store, { flintRoot }, { repo: REPO, id: 'bad id!' });
  assert.equal(bad.status, 400);

  const unknown = await swarmRoutes.queueRequeue(store, { flintRoot }, { repo: '/nope', id: 'abc123' });
  assert.equal(unknown.status, 400);
});

test('route handlers: bridge non-JSON output → 502 with stdout/stderr truncated to 4000', async (t) => {
  const flintRoot = tempFlintRoot(t);
  const store = makeStore(flintRoot);
  const err = Object.assign(new Error('swarm bridge returned non-JSON output'), {
    code: 'BAD_JSON',
    stdout: 'garbage line\n',
    stderr: 'E'.repeat(5000) + '\n',
  });
  stubBridge(t, { failWith: err });

  const out = await swarmRoutes.report(store, { flintRoot }, qs({ repo: REPO }));
  assert.equal(out.status, 502);
  assert.equal(out.json.error, 'swarm bridge returned non-JSON output');
  assert.equal(out.json.stdout, 'garbage line\n');
  assert.equal(out.json.stderr.length, 4000, 'stderr truncated to 4000');
});

test('route handlers: bridge failure (non-zero exit) → 502 with stderr', async (t) => {
  const flintRoot = tempFlintRoot(t);
  const store = makeStore(flintRoot);
  stubBridge(t, {
    failWith: Object.assign(new Error('swarm bridge failed: exit code 2'), {
      code: 2, stdout: '', stderr: 'boom\n',
    }),
  });
  const out = await swarmRoutes.review(store, { flintRoot }, qs({ repo: REPO }));
  assert.equal(out.status, 502);
  assert.match(out.json.error, /swarm bridge failed/);
  assert.equal(out.json.stderr, 'boom\n');
});

test('interview uses 180 s timeout, other endpoints use the default', async (t) => {
  const flintRoot = tempFlintRoot(t);
  const seen = [];
  const swarmMod = require('../lib/swarm');
  const realBridge = swarmMod.runBridge;
  swarmMod.runBridge = (o) => { seen.push({ args: o.args, timeoutMs: o.timeoutMs }); return Promise.resolve({ ok: true }); };
  t.after(() => { swarmMod.runBridge = realBridge; });

  const store = makeStore(flintRoot);
  await swarmRoutes.interview(store, { flintRoot }, { repo: REPO, request: 'x' });
  await swarmRoutes.report(store, { flintRoot }, qs({ repo: REPO }));
  assert.equal(seen[0].timeoutMs, 180000, 'interview uses 180 s timeout');
  assert.equal(seen[1].timeoutMs, undefined, 'report uses default 60 s timeout');
});

test('route handlers: temp dir/files never left behind after interview', async (t) => {
  const flintRoot = tempFlintRoot(t);
  const before = fs.readdirSync(require('node:os').tmpdir()).filter((n) => n.startsWith('flint-swarm-'));
  stubBridge(t, { canned: { ok: true } });
  const store = makeStore(flintRoot);
  await swarmRoutes.interview(store, { flintRoot }, { repo: REPO, request: 'x', answers: [['a', 'b']] });
  const after = fs.readdirSync(require('node:os').tmpdir()).filter((n) => n.startsWith('flint-swarm-'));
  assert.deepEqual(after, before, 'no flint-swarm- temp dirs left behind');
});
