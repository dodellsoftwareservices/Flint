'use strict';

// Swarm routes (Swarm Mode). All of them shell out to the bridge; the
// server never starts/stops a daemon and never edits swarm/.

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const swarmMod = require('../swarm');
const { readRepos, INTERVIEW_TIMEOUT_MS, withTempFile } = swarmMod;

function effectiveFlintRoot(store, opts) {
  const stored = store.getSettings().flintRoot;
  return stored ? stored : opts.flintRoot;
}

// Indirection kept so tests can stub the runner without touching lib/swarm.js.
function runSwarm(flintRoot, args, timeoutMs) {
  return swarmMod.runBridge({ flintRoot, args, timeoutMs });
}

async function swarmResponse(promise) {
  try {
    const data = await promise;
    return { json: data };
  } catch (err) {
    const stdout = err.stdout !== undefined ? err.stdout : '';
    const stderr = err.stderr !== undefined ? err.stderr : '';
    return {
      status: 502,
      json: {
        error: err.message || 'swarm bridge failed',
        stdout: String(stdout).slice(0, 4000),
        stderr: String(stderr).slice(0, 4000),
      },
    };
  }
}

function reposJson(store, opts) {
  return { repos: readRepos(effectiveFlintRoot(store, opts)) };
}

function knownRepo(store, opts, repo) {
  return readRepos(effectiveFlintRoot(store, opts)).some((r) => r.repo === repo);
}

const TASK_ID_RE = /^[A-Za-z0-9_.-]{1,80}$/;

function requireRepo(store, opts, repo) {
  if (!repo) return { status: 400, json: { error: 'repo is required' } };
  if (!knownRepo(store, opts, repo)) return { status: 400, json: { error: 'unknown repo' } };
  return null;
}

function requireTaskId(id) {
  if (typeof id !== 'string' || !TASK_ID_RE.test(id)) {
    return { status: 400, json: { error: 'id is required (letters, digits, . _ - up to 80 chars)' } };
  }
  return null;
}

// ---------------------------------------------------------------------------
// GET endpoints
// ---------------------------------------------------------------------------

function report(store, opts, query) {
  const repo = query.get('repo');
  const bad = requireRepo(store, opts, repo);
  if (bad) return bad;
  const hoursRaw = query.get('hours');
  const hours = hoursRaw !== null && hoursRaw !== '' && Number(hoursRaw) > 0 ? String(Number(hoursRaw)) : '24';
  return swarmResponse(runSwarm(effectiveFlintRoot(store, opts), ['report', '--repo', repo, '--hours', hours]));
}

function review(store, opts, query) {
  const repo = query.get('repo');
  const bad = requireRepo(store, opts, repo);
  if (bad) return bad;
  return swarmResponse(runSwarm(effectiveFlintRoot(store, opts), ['review', '--repo', repo]));
}

function evidence(store, opts, query) {
  const repo = query.get('repo');
  const bad = requireRepo(store, opts, repo);
  if (bad) return bad;
  const id = query.get('id');
  const badId = requireTaskId(id);
  if (badId) return badId;
  return swarmResponse(runSwarm(effectiveFlintRoot(store, opts), ['evidence', '--repo', repo, '--id', id]));
}

function receipts(store, opts, query) {
  const hoursRaw = query.get('hours');
  const hours = hoursRaw !== null && hoursRaw !== '' && Number(hoursRaw) >= 0 ? String(Number(hoursRaw)) : '24';
  return swarmResponse(runSwarm(effectiveFlintRoot(store, opts), ['receipts', '--hours', hours]));
}

function grindCmd(store, opts, query) {
  const repo = query.get('repo');
  const bad = requireRepo(store, opts, repo);
  if (bad) return bad;
  return swarmResponse(runSwarm(effectiveFlintRoot(store, opts), ['grind-cmd', '--repo', repo]));
}

// ---------------------------------------------------------------------------
// POST endpoints (each accepts { repo, ... } JSON)
// ---------------------------------------------------------------------------

async function interview(store, opts, body) {
  const repo = typeof body.repo === 'string' ? body.repo : '';
  const bad = requireRepo(store, opts, repo);
  if (bad) return bad;
  const request = typeof body.request === 'string' ? body.request.trim() : '';
  if (!request) return { status: 400, json: { error: 'request is required' } };
  const answers = Array.isArray(body.answers) ? body.answers : [];
  const args = ['interview', '--repo', repo, '--request', request];
  if (answers.length) {
    const pairs = answers
      .filter((p) => Array.isArray(p) && p.length === 2)
      .map((p) => [String(p[0]), String(p[1])]);
    return swarmResponse(
      withTempFile(JSON.stringify(pairs), (file) =>
        runSwarm(effectiveFlintRoot(store, opts), [...args, '--answers-file', file], INTERVIEW_TIMEOUT_MS)
      )
    );
  }
  return swarmResponse(runSwarm(effectiveFlintRoot(store, opts), args, INTERVIEW_TIMEOUT_MS));
}

async function interviewQueue(store, opts, body) {
  const repo = typeof body.repo === 'string' ? body.repo : '';
  const bad = requireRepo(store, opts, repo);
  if (bad) return bad;
  const tasks = Array.isArray(body.tasks) ? body.tasks : [];
  if (!tasks.length) return { status: 400, json: { error: 'tasks is required (non-empty array)' } };
  return swarmResponse(
    withTempFile(JSON.stringify(tasks), (file) =>
      runSwarm(effectiveFlintRoot(store, opts), ['interview-queue', '--repo', repo, '--tasks-file', file])
    )
  );
}

async function parkedDismiss(store, opts, body) {
  const repo = typeof body.repo === 'string' ? body.repo : '';
  const bad = requireRepo(store, opts, repo);
  if (bad) return bad;
  const id = typeof body.id === 'string' ? body.id : '';
  const badId = requireTaskId(id);
  if (badId) return badId;
  return swarmResponse(runSwarm(effectiveFlintRoot(store, opts), ['parked-dismiss', '--repo', repo, '--id', id]));
}

async function queueRetry(store, opts, body) {
  const repo = typeof body.repo === 'string' ? body.repo : '';
  const bad = requireRepo(store, opts, repo);
  if (bad) return bad;
  const id = typeof body.id === 'string' ? body.id : '';
  const badId = requireTaskId(id);
  if (badId) return badId;
  return swarmResponse(runSwarm(effectiveFlintRoot(store, opts), ['queue-retry', '--repo', repo, '--id', id]));
}

async function queueRequeue(store, opts, body) {
  const repo = typeof body.repo === 'string' ? body.repo : '';
  const bad = requireRepo(store, opts, repo);
  if (bad) return bad;
  const id = typeof body.id === 'string' ? body.id : '';
  const badId = requireTaskId(id);
  if (badId) return badId;
  return swarmResponse(runSwarm(effectiveFlintRoot(store, opts), ['queue-requeue', '--repo', repo, '--id', id]));
}

module.exports = {
  effectiveFlintRoot,
  runSwarm,
  swarmResponse,
  reposJson,
  knownRepo,
  report,
  review,
  evidence,
  receipts,
  grindCmd,
  interview,
  interviewQueue,
  parkedDismiss,
  queueRetry,
  queueRequeue,
  TASK_ID_RE,
};
