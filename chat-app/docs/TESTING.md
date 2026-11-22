# Testing

Flint Chat is tested at three levels: offline unit tests (Node's built-in
`node:test`), API tests against a mock OpenRouter, and an Electron end-to-end
driver. Everything is offline — no test ever touches the real network.

## How the tests are organised

```
test/
├── *.test.js            unit + API tests (node:test; Node 24 built-ins)
├── helpers.js           mock OpenRouter server, app-server lifecycle, SSE parsing, temp flint root
├── helpers-usage.js     mock for /api/account's /key and /credits fetches
├── helpers-connectors.js  mock MCP servers (JSON and SSE modes) + mock OpenAI-compatible server
└── e2e/
    ├── run.js           harness: starts mock + app, spawns Electron driver, reports result.json
    └── driver.js        runs inside Electron: offscreen BrowserWindow, scenario steps, PNG per step
```

- **Unit/API tests** (`test/*.test.js`) run without Electron. They exercise
  `lib/` directly and the whole HTTP server through `test/helpers.js`
  `startApp()`, which starts the real `server.js` `createServer` against a
  temp data dir, a temp flint root, and the **mock OpenRouter** (never the
  real network). A fake key (`test-key-123`) is saved through the API where
  needed. The mock lists a text-only free model, a vision+tools model, a
  PDF-capable model, a tool-loop model, a loop-cap model, a bad-args model, an
  MCP-echo model and a mid-stream error model (`test/helpers.js` `MODELS` /
  `startMockOpenRouter`).
- **Mock MCP servers** live in `test/helpers-connectors.js`: Streamable HTTP
  in JSON and SSE response modes, optional bearer auth, session ids, and two
  tools (`echo`, `fail`); plus a mock OpenAI-compatible server.
- **Electron end-to-end** (`test/e2e/`) starts the mock + app the same way,
  then spawns `node_modules/.bin/electron test/e2e/driver.js` with
  `ELECTRON_RUN_AS_NODE` removed and `FLINT_E2E_URL`/`FLINT_E2E_OUT` set. The
  driver opens an offscreen window (`show:false`, `webPreferences:
  { offscreen: true }`), runs the scenario through
  `webContents.executeJavaScript` (using the `window.FlintTest` hook from
  `public/js/main.js`), saves a PNG per step to `test/e2e/out/`, and writes
  `result.json`. `run.js` prints the step list and exits non-zero on any
  failure or page console error (Electron's own "Electron Security Warning"
  lines are ignored).

## How to run each

```sh
# unit + API tests (offline, no Electron)
node --test --test-force-exit --test-timeout=15000 "test/*.test.js"

# same, via npm (no force-exit/timeout flags)
npm test

# Electron end-to-end (starts a real offscreen Electron window)
npm run e2e
```

Run the unit tests with the exact flags used for reporting:

```sh
node --test --test-force-exit --test-timeout=15000 "test/*.test.js" 2>&1 | grep -E "^ℹ (tests|pass|fail)"
```

As of this writing that reports:

```
ℹ tests 217
ℹ pass 217
ℹ fail 0
```

The suite also exits on its own without `--test-force-exit`: every mock
server, timer and child process is closed in teardown.

The Electron e2e is not run in CI (it needs a display-capable Electron and is
slow); run it locally with `npm run e2e`.

## What each test file covers

Current test counts from the run above (tests per file):

| File | Tests | Covers |
| --- | --- | --- |
| `account.test.js` | 9 | `/api/account` mapping of `/key` + `/credits` (missing fields, 401, network failures, cache) |
| `attachments.test.js` | 23 | Magic-number sniffing, kind derivation, size/count limits, capability gating, upload/thumbnail flow, delete cleanups, safe serving |
| `chats.test.js` | 9 | Chat CRUD, message streaming (start/delta/reasoning/done), regenerate, delete-from, project assignment, skills in system message |
| `connectors-chat.test.js` | 21 | Connectors inside a chat: MCP tools end to end over HTTP and stdio, tool approvals (allow, deny, always, timeout, stream closed), policies, the 64-tool cap, local models from OpenAI-compatible servers, no child process left after close |
| `connectors.test.js` | 23 | Connector CRUD + validation, secret masking + `null`-keeps updates, mode 0600, all three check kinds incl. timeouts/refusals/401, import-mcp-json, tool listing and namespacing, end-to-end MCP tool call in a chat |
| `data.test.js` | 4 | `/api/data/stats`, export bundle (no secrets), import shape/merge/strip, delete-all confirmation |
| `extras.test.js` | 10 | Search, Markdown/JSON export, duplicate, star and archive, edit-and-resend, generation parameters reaching upstream, the compare stream, voice transcription |
| `hardening.test.js` | 8 | `checkSecurity` (Host/Origin/Sec-Fetch-Site), settings flintRoot validation, mid-stream error handling, empty reply handling |
| `mcp.test.js` | 14 | MCP HTTP (JSON + SSE), session reuse, auth, timeouts, refuses, non-MCP responses, stdio spawn/exit/garbage/timeout/dispose |
| `models.test.js` | 7 | Model list mapping, prices/free, capability flags, text-output filter, refresh, disk-cache fallback |
| `projects.test.js` | 4 | Project CRUD, files add/list/remove with 1 MB cap, cascade delete of chats |
| `security.test.js` | 8 | Request security checks and error shapes over the wire |
| `settings.test.js` | 6 | `/api/settings` get/put for apiKey/defaultModel/flintRoot/skillFolders, key-source resolution |
| `settingsSchema.test.js` | 9 | Schema validation: types, ranges, unknown keys, nested objects, `publicSettings` never leaks the key |
| `skills.test.js` | 14 | Frontmatter parsing, slugify, stable ids, library CRUD, folder 403s, import caps/symlink refusal, file containment, attaching, skills block + budget, tool loop |
| `store.test.js` | 6 | JSON-file store: settings/projects/chats persistence, atomic writes, id validation, chat delete + attachment cleanup |
| `swarm.test.js` | 20 | Bridge invocation (execFile args, cwd), JSON parse, non-JSON → 502, repo validation, and every Swarm control-room endpoint (report, review, evidence, receipts, grind-cmd, interview, queue actions) |
| `usage.test.js` | 22 | Ledger append/read/backfill-once, summary maths (zero-filled days, previous period, byModel order, filters), budget states + 402, CSV escaping, export rows, route-level confirm phrases |

## How to add a test

1. **Unit test** — add a `test('...', ...)` to the file for the module you
   touched, or create `test/<module>.test.js`. Import the module directly and
   use temp dirs from `node:os` (`fs.mkdtempSync(path.join(os.tmpdir(),
   'flint-...'))`) — see `test/usage.test.js` for the pattern.
2. **API test** — use `test/helpers.js`:

   ```js
   const { test } = require('node:test');
   const assert = require('node:assert/strict');
   const { startApp, API_KEY, parseSSE } = require('./helpers');

   test('my route works', async () => {
     const ctx = await startApp();
     try {
       await ctx.api('PUT', '/api/settings', { apiKey: API_KEY });
       const res = await ctx.api('POST', '/api/chats', { title: 't' });
       assert.equal(res.status, 201);
     } finally {
       await ctx.close();
     }
   });
   ```

   For SSE, POST with `fetch` against `http://127.0.0.1:${ctx.port}`, read
   `res.text()` and `parseSSE(text)` (see `chats.test.js` /
   `hardening.test.js`).
3. **Never use the real network.** If your test needs an upstream, extend the
   mock in `test/helpers.js` (or add a helper module like
   `helpers-connectors.js`). Never call `openrouter.ai` or any connector URL
   from a test.
4. **Run it**:

   ```sh
   node --test --test-force-exit --test-timeout=15000 "test/<file>.test.js"
   ```

   then the full suite with the same flags.
5. **e2e step** — add a `[name, fn]` entry to the `steps` array in
   `test/e2e/driver.js`, prefer `window.FlintTest` helpers and
   `aria-label`/`title` selectors, throw an `Error` with a reason on failure,
   and test with `npm run e2e` (outdir `test/e2e/out/`, git-ignored).

## Screenshot capture (docs/screenshots)

`chat-app/scripts/screenshots/` regenerates the portfolio screenshots
referenced from these docs:

```sh
node chat-app/scripts/screenshots/capture.js
```

It seeds a throwaway data directory (see `seed.js`), starts the mock
OpenRouter and the app server on a free port, drives an offscreen Electron
window at 1440×900 (`deviceScaleFactor: 2`) with the `window.FlintTest`
helpers, and saves PNGs under `chat-app/docs/screenshots/`. Pages that cannot
be produced are logged as `skipped: <name> (<reason>)` and do not fail the
run. There is no npm script for this (package.json is owned elsewhere); run
the file directly. Expect the run to take under four minutes; it launches
Electron with `ELECTRON_RUN_AS_NODE` removed from the environment.