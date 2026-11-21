'use strict';

// Swarm routes (Swarm Mode). All of them shell out to the bridge; the
// server never starts/stops a daemon and never edits swarm/.

const { runBridge, readRepos } = require('../swarm');

function effectiveFlintRoot(store, opts) {
  const stored = store.getSettings().flintRoot;
  return stored ? stored : opts.flintRoot;
}

function runSwarm(flintRoot, args) {
  return runBridge({ flintRoot, args });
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

module.exports = {
  effectiveFlintRoot,
  runSwarm,
  swarmResponse,
  reposJson,
  knownRepo,
};