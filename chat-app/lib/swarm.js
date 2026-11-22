'use strict';

// Wrapper around the Flint swarm CLI: <flintRoot>/.venv/bin/python
// <flintRoot>/swarm/bridge.py <command> [args...].
//
// Always invoked via child_process.execFile with an argument array — never a
// shell string. cwd = flintRoot, 60 s timeout. stdout is parsed as JSON and
// returned. The server never starts/stops daemons and never edits swarm/.

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TIMEOUT_MS = 60 * 1000;
const INTERVIEW_TIMEOUT_MS = 180 * 1000;
const TRUNCATE = 4000;

function truncate(s, n = TRUNCATE) {
  const str = String(s == null ? '' : s);
  return str.length > n ? str.slice(0, n) : str;
}

function readRepos(flintRoot) {
  const dir = path.join(flintRoot, 'swarm', 'configs');
  let entries;
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return []; // directory missing → []
  }
  const repos = [];
  for (const entry of entries) {
    if (!entry.endsWith('.json')) continue; // exactly ".json"
    try {
      const cfg = JSON.parse(fs.readFileSync(path.join(dir, entry), 'utf8'));
      if (cfg && typeof cfg.repo === 'string' && cfg.repo) {
        repos.push({
          slug: entry.slice(0, -'.json'.length),
          repo: cfg.repo,
          test_cmd: typeof cfg.test_cmd === 'string' ? cfg.test_cmd : '',
        });
      }
    } catch {
      // skip unreadable configs
    }
  }
  return repos;
}

function runBridge({ flintRoot, args, timeoutMs = TIMEOUT_MS }) {
  const python = path.join(flintRoot, '.venv', 'bin', 'python');
  const bridge = path.join(flintRoot, 'swarm', 'bridge.py');
  return new Promise((resolve, reject) => {
    execFile(
      python,
      [bridge, ...args],
      { cwd: flintRoot, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const msg = err.killed
            ? 'swarm bridge timed out'
            : `swarm bridge failed: ${err.message}`;
          reject(Object.assign(new Error(msg), {
            code: err.code || 'SWARM',
            killed: !!err.killed,
            stdout: String(stdout || ''),
            stderr: String(stderr || ''),
          }));
          return;
        }
        try {
          resolve(JSON.parse(String(stdout)));
        } catch {
          reject(Object.assign(new Error('swarm bridge returned non-JSON output'), {
            code: 'BAD_JSON',
            stdout: truncate(stdout),
            stderr: truncate(stderr),
          }));
        }
      }
    );
  });
}

// Write `data` to a temp file (mode 0600), run `fn(tmpPath)`, then always
// delete the temp file. Used for --answers-file / --tasks-file so the
// person's words never ride the process argv or linger on disk.
async function withTempFile(data, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flint-swarm-'));
  const file = path.join(dir, 'payload.json');
  let fd = null;
  try {
    fd = fs.openSync(file, 'w', 0o600);
    fs.writeSync(fd, data);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    return await fn(file);
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch (e) { /* ignore */ }
    }
    try { fs.unlinkSync(file); } catch (e) { /* ignore */ }
    try { fs.rmdirSync(dir); } catch (e) { /* ignore */ }
  }
}

module.exports = { runBridge, readRepos, truncate, TIMEOUT_MS, INTERVIEW_TIMEOUT_MS, withTempFile };
