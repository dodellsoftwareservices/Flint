# Contributing

Flint Chat is a standalone macOS desktop chat app for OpenRouter models, with
projects, skills, connectors (MCP / OpenAI-compatible / HTTP), a usage
dashboard, and a read-only panel over the Flint swarm CLI. The repository is a
public portfolio piece, so the code must stay accurate to the docs and the
docs must stay accurate to the code.

## Setup

```sh
cd chat-app
npm install
npm start        # run the app
npm run serve    # run only the HTTP server (no window)
npm test         # offline unit/API tests
npm run e2e      # Electron end-to-end (slow; run locally, not in CI)
```

Node 24 is required. Everything is offline — tests never touch the real
network; they use the mock OpenRouter in `test/helpers.js`.

## The no-build-step, no-dependency rules

- **No build step.** `public/js/*` are plain ES modules served as-is. No
  TypeScript, no bundler, no transpilation. If you add a module, it must run
  unmodified in the browser.
- **No new npm dependencies.** The only packages allowed are `electron`
  (devDependency) and, for the browser, `marked`, `dompurify`,
  `@highlightjs/cdn-assets` (served under `/vendor/`). The server uses Node 24
  built-ins only (`node:http`, `node:fs`, `node:path`, `node:crypto`,
  `node:child_process`, global `fetch`).
- **CommonJS** in Node files (`require`/`module.exports`), ES modules in
  `public/js/`.

## The colour rule

The app's palette comes from `specs/PALETTE.md`. **No yellow, amber or
orange anywhere** — not in chrome, badges, or syntax highlighting. All colours
are CSS variables on `:root` in `public/styles.css`; no other hex literals
outside that block. The accent is BMW Zandvoort Blue (`--accent: #6aa9de`),
signals are the Monokai family minus yellow/orange (`--pink`, `--green`,
`--cyan`, `--purple`, `--red`). `--red` (never a warm colour) is for errors
and warnings; deltas in the usage page use text + arrow, never colour alone.

When you add a colour in JS or CSS, derive it from the tokens — do not invent
a hex.

## Code style

- 2-space indent, single quotes, `'use strict';` at the top of Node files.
- Sentence-case headings and comments; plain declarative prose; no emoji in
  user-visible strings or docs.
- Errors: server side, throw `Object.assign(new Error(msg), { status })` or
  return `{ status, json: { error } }`; the JSON API always answers
  `{ "error": "message" }`.
- Every claim in the docs must be checkable against the code. If a feature is
  specified but not wired, mark the section with a line
  `Status: in progress.` instead of describing it as working.

## How to add a route

1. Put the handler in a module under `lib/routes/` (or extend the matching
   one). Return `{ status?, json }` (or `undefined`/`null` when the path
   isn't yours); streaming endpoints write to `res` directly.
2. Register it in `lib/routes/index.js` (the dispatcher) — this is also where
   the "not wired yet" status lives for routes whose modules exist.
3. Add API tests through `test/helpers.js` `startApp()`; keep them offline.
4. Update `docs/API.md` (route table with body/response/errors) and
   `docs/ARCHITECTURE.md` (module map + SSE catalogue if you emit events).
5. Run the suite:

   ```sh
   node --test --test-force-exit --test-timeout=15000 "test/*.test.js"
   ```

## How to add a module (frontend)

1. Add `public/js/<name>.js` as an ES module, exporting functions; import it
   from `public/js/main.js` or lazily with `import('./<name>.js')`.
2. Keep the HTML in `public/index.html` under a `pane-*` section; wire the
   sidebar nav row if it's a page (see `public/js/sidebar.js` `setPageView` /
   the `FlintTest` openers).
3. For anything the e2e or the screenshot capture must drive, export a public
   open/close function and consider adding it to `window.FlintTest` in
   `public/js/main.js`.
4. Grey-out/fallback behaviour is required when a backend endpoint isn't wired
   yet: never let a missing API break the page (see `public/js/usage.js`'s
   "Not available yet" pattern and `public/js/palette.js`'s search fallback).

## How to add a page (settings)

Settings sections are one module per section under `public/js/settings/`
(`account.js`, `general.js`, ...), registered in the `sectionModules` map in
`public/js/settingsPage.js` (plus a `SETTINGS_SECTIONS` entry and a
`settings-nav-btn` in `index.html`). Each exports
`renderSection(ctx)` where `ctx` provides `state`, `api`, `jsonOpts`, `el`,
`toast`, `saveSetting`, `typedConfirm`, `openSettingsPage`. Save on change
(debounced 400 ms) with inline "Saved" feedback — no global Save button.

## The spec-first workflow

- `SPEC.md` is the contract; `specs/A`–`specs/E` and `specs/PALETTE.md` are
  the rounds. Implement against the spec, then mark the docs with
  `Status: in progress` exactly until the code both exists **and** is wired
  into the running server.
- For each feature, check that BOTH the frontend module and the backend route
  exist before documenting it as working. Route handlers that exist but are
  not registered in `lib/routes/index.js` are "Status: in progress".
- When a spec round lands, update: `docs/API.md`, `docs/ARCHITECTURE.md`
  (module map + SSE catalogue + the Status summary), `GUIDE.md` (feature
  sections), `docs/TESTING.md` (test counts — run the suite and record the
  real numbers), and `CHANGELOG.md` (Keep a Changelog, under the Unreleased
  entry).
- Never invent numbers in the docs. Test counts come from actually running:

  ```sh
  node --test --test-force-exit --test-timeout=15000 "test/*.test.js" 2>&1 | grep -E "^ℹ (tests|pass|fail)"
  ```