# Changelog

All notable changes to Flint Chat are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to Semantic Versioning (as declared in
`package.json`, version `0.1.0`).

## [0.1.0] — Unreleased

First public release of the standalone app.

### Added

- **Chatting**
  - Streaming chat completions against any OpenRouter model, with
    `delta`/`reasoning`/`done`/`error` SSE events and partial-text persistence
    on disconnect.
  - Model picker with search, filters, capability badges (image / file / audio
    / tools / reasoning), per-million prices, `free` badges, and provider
    grouping with a `local` badge for connector models.
  - Attachments: images (PNG/JPEG/WebP/GIF by magic number), PDFs, and text
    files, with server-side kind derivation, 10-per-message and 10 MB caps,
    capability gating, thumbnails, and safe (nosniffed) serving.
  - Regenerate, edit-and-resend, delete-from-here, branches with restore, and
    the `⌘K` command palette with chat/message search and quick actions.
  - Auto-title from the first message (first 60 characters).
- **Projects**
  - Projects with instructions, text files (toggleable in/out of context),
    free-text groups, a context meter vs the model's context length, and
    per-project model, skills and connectors.
- **Skills**
  - Skill sources: the built-in Library (`dataDir/skills/`) and read-only
    extra folders (auto-seeded from the MIT OCW agent-skills corpus on first
    run when present).
  - Stable content-hashed ids, `SKILL.md` frontmatter parsing, library
    create/edit/delete/import (cap 20 MB / 2000 files, no symlinks),
    sandboxed file reads, and project/chat attachment with a 60k-char skills
    budget.
  - A tool loop for tool-capable models (`list_skill_files`,
    `read_skill_file`, `search_corpus`), up to 8 rounds, with transcript tool
    rows; text-only models get the full skills block as text.
- **Connectors**
  - Three kinds: MCP (Streamable HTTP and stdio), OpenAI-compatible, and HTTP
    watch; CRUD with masked secrets, `connectors.json` at mode 0600,
    `.mcp.json` import, per-connector tool policies (`ask` default,
    `allow-read`, `allow-all`), tool approval cards, and
    test / test-all / auto-check-on-open.
- **Swarm Mode**
  - Read-only panel over the Flint swarm bridge: repos, status strip (daemon,
    queue, requests, spend, landed/parked, pacing), tabs (Queue / Landed /
    Parked / Activity), and a task form with preview. Never starts/stops
    daemons and never edits swarm state.
- **Usage and budgets**
  - A metering ledger (`usage/YYYY-MM.jsonl`, append-only, one-shot backfill,
    cost estimation) with summary/events/export routes, budget states
    (`ok`/`warn`/`over`), a 402 hard stop for paid models, and per-project
    budgets. Frontend dashboard reads only real ledger data and shows calm
    "Not available yet" states until the backend is wired.
- **Settings**
  - Full settings page with sections (Account, General, Models, Usage &
    budget, Skills, Connectors, Swarm, Data & privacy, About), save-on-change
    with inline feedback, API key management with source badge, account card,
    and typed-confirmation destructive actions.
- **Data and privacy**
  - Data directory stats, one-JSON export bundle (settings and connectors
    without secrets), import that merges by id and never restores secrets,
    delete-all-chats and clear-ledger with `{ confirm: "DELETE" }`.
- **Artifacts**
  - Side panel for fenced code blocks (html/svg previewable) with a sandboxed
    iframe preview (no `allow-same-origin`, strict CSP), code tab, copy,
    download, and per-chat version list.
- **Voice**
  - Mic recording, in-browser WAV conversion, and transcription via
    `POST /api/transcribe` (frontend flow; backend pending).
- **Compare**
  - Compare view streaming 2–4 models side by side with "Keep this one"
    (frontend flow; backend pending).
- **Electron**
  - Single-instance lock, window-state restore, hiddenInset title bar, native
    menu, crash-reload, permission handler (mic yes, camera no),
    navigation hardening, sandboxed preload bridge, and snapshot packaging via
    `scripts/package.sh` / `scripts/install.sh`.
- **Docs and tooling**
  - `GUIDE.md`, `docs/ARCHITECTURE.md`, `docs/SECURITY.md`, `docs/API.md`,
    `docs/TESTING.md`, `CONTRIBUTING.md`, this changelog, a GitHub Actions
    workflow (unit tests + `public/js` syntax check; no Electron e2e in CI),
    and a screenshot capture harness (`scripts/screenshots/`).

### Status: in progress

- Generation params (temperature, top-p, max tokens, seed, reasoning, web
  search, system prompt, style) are collected client-side but not yet applied
  to upstream requests.
- Usage/account/data routes and the settings schema exist and are unit-tested
  but are not yet registered in the route dispatcher; the ledger does not yet
  record rows from model calls.
- Connector routes exist and are tested but are not yet registered in the
  dispatcher.
- Compare, transcription, styles, search, chat export, duplicate, edit and
  branch-restore endpoints are called by the frontend but have no backend
  routes yet.
- The `title` SSE event (auto-title via a title model) is specified but not
  emitted.