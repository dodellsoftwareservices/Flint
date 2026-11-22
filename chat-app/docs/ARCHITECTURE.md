# Architecture

Flint Chat is a Chromium window (Electron) plus a single-process HTTP server
that speaks JSON and SSE. The UI is plain browser JavaScript with no framework,
no bundler and no build step. This document describes the system as it is
right now in the code; sections that describe code that exists but is not yet
wired into the running server say so with "Status: in progress."

## Process model

```mermaid
flowchart LR
    subgraph MainProcess["Electron main process"]
        MAIN["electron/main.js"]
        SEC["electron/security.js"]
        IPC["electron/ipc.js"]
        MENU["electron/menu.js"]
        MAIN --> SEC
        MAIN --> IPC
        MAIN --> MENU
    end

    subgraph ServerProcess["Same process — Node HTTP server"]
        SVR["server.js<br/>(createServer)"]
        DISP["lib/routes/index.js<br/>JSON dispatcher"]
        CHAT["lib/routes/chat.js<br/>streaming + approvals"]
        TOOL["lib/toolloop.js<br/>the tool loop"]
        SKILL["lib/skills.js<br/>skill tools"]
        MCP["lib/mcp.js<br/>MCP client (http + stdio)"]
        CONN["lib/connectors.js<br/>connector store + checks"]
        USAGE["lib/usage.js<br/>ledger (not yet wired)"]
        SVR --> DISP
        SVR --> CHAT
        CHAT --> TOOL
        TOOL --> SKILL
        TOOL --> MCP
        SVR --> CONN
        DISP --> CHAT
    end

    WIN["BrowserWindow<br/>contextIsolation, sandbox<br/>(offscreen in tests)"]
    PRE["electron/preload.js<br/>contextBridge surface"]
    UI["public/index.html + public/js/*<br/>ES modules, no build"]

    MAIN -- "http://127.0.0.1:<port>" --> WIN
    WIN --> PRE
    PRE -- "window.flintNative" --> UI
    UI -- "fetch /api/* (JSON + SSE)" --> SVR

    SVR -- "https://openrouter.ai/api/v1" --> OR["OpenRouter"]
    SVR -- "connector URLs" --> EXT["connector servers"]
    SVR -- "spawn (shell:false)" --> STDIO["stdio MCP children"]
    SVR -- "execFile" --> BRIDGE["<flintRoot>/.venv/bin/python bridge.py"]
```

Everything runs in one Node process: Electron main, the HTTP server, and the
tools that shell out. The renderer is the only separate process, and it is
sandboxed (`sandbox: true` in `electron/main.js`), has `contextIsolation` on
and `nodeIntegration` off, and talks to the app only over HTTP plus a
three-function preload bridge.

### Why a local HTTP server instead of IPC-everything

The window could call the main process over IPC for everything, but the app
deliberately uses a local HTTP server on `127.0.0.1`:

- The UI is plain HTTP: `fetch`, `EventSource`-style streaming (the app reads
  `res.body`), static files, downloads with `Content-Disposition`. No IPC
  wrapper is needed around any of that.
- `npm run serve` runs the same server in a plain browser, which is how the
  unit/API tests drive the whole backend without Electron.
- Streaming long responses over IPC would need a message protocol with
  backpressure handling; HTTP SSE is a standard, testable byte stream.
- The API is documented and stable enough to be a contract (`docs/API.md`) and
  can be exercised by `curl`.

The Electron layer only adds what a web page cannot do: opening a window,
revealing paths in Finder, opening external URLs, the native menu, and
mic permission. Those are exactly the three functions in `preload.js`.

## Module map

### Server side (`lib/`, `lib/routes/`, `server.js`)

| Module | One line |
| --- | --- |
| `server.js` | HTTP server: security checks, static files, streaming-route dispatch, attachment downloads, lifecycle (`createServer(opts)`) |
| `lib/routes/index.js` | `routeApi` dispatcher: `/api/*` JSON routing for settings, models, connectors, swarm, skills, projects, chats |
| `lib/routes/http.js` | Shared JSON/SSE helpers: `sendJson`, `readJsonBody`, `sse`, `checkSecurity` (Host/Origin/Sec-Fetch-Site) |
| `lib/routes/chat.js` | Chat CRUD plus the streaming message/regenerate handlers, attachment plan/persist, tool-loop setup, approvals |
| `lib/routes/projects.js` | Project CRUD and project-file add/delete (text only, 1 MB cap) |
| `lib/routes/settings.js` | `GET/PUT /api/settings`: apiKey, defaultModel, flintRoot, skillFolders, key-source resolution |
| `lib/routes/skills.js` | Thinnest skill routes: list, detail, create/update/delete, import, file read |
| `lib/routes/connectors.js` | Connector routes: CRUD, test/test-all, import-mcp-json, tools list; not registered in the dispatcher yet |
| `lib/routes/usage.js` | Usage/account/data routes: summary, events, export, DELETE, `/api/account`, `/api/data/*`; not registered yet |
| `lib/routes/models.js` | `GET /api/models`: OpenRouter models plus openai-connector models, provider grouping |
| `lib/routes/modelshelpers.js` | Connector-model lookup (`conn:…` ids) and streaming to a connector's chat/completions |
| `lib/routes/swarm.js` | Swarm route plumbing: effective flint root, `runSwarm`, JSON-or-502 responses, known-repo check |
| `lib/store.js` | JSON-file persistence: `settings.json`, `projects.json`, `chats/<id>.json`, atomic tmp+rename |
| `lib/openrouter.js` | Model list fetch + cache (in-memory 10 min + `models-cache.json`) and `streamCompletion` |
| `lib/messages.js` | Upstream message builder: system message (instructions → files → skills → hint), attachment content arrays |
| `lib/attachments.js` | Attachment validation (magic bytes, kind derivation), disk persistence, safe serving mimes |
| `lib/toolloop.js` | The generic tool loop: stream, accumulate tool calls, execute sequentially, up to 8 rounds, usage summing |
| `lib/skills.js` | Skill sources, SKILL.md parsing, stable ids, sandboxed file reads, library CRUD/import, skill tools, corpus search |
| `lib/mcp.js` | MCP client: Streamable HTTP JSON-RPC and stdio child processes, session reuse, 10-min idle kill |
| `lib/connectors.js` | Connector store: validation, secret masking, the three check kinds, `.mcp.json` import, tool name mangling |
| `lib/usage.js` | The usage ledger: `YYYY-MM.jsonl` append, aggregation, budgets, backfill-once; not wired into the server yet |
| `lib/account.js` | OpenRouter `/key` + `/credits` mapping with a 60 s cache; not wired yet |
| `lib/data.js` | Data & privacy backend: stats, export bundle (no secrets), import (no secrets), destructive helpers; not wired yet |
| `lib/settingsSchema.js` | Declarative settings schema (types/ranges) + `validateSettingsPatch`/`publicSettings`; not used by the route yet |
| `lib/swarm.js` | Bridge wrapper: `execFile` of `<flintRoot>/.venv/bin/python bridge.py`, JSON parse, truncation |

### Browser side (`public/js/`)

| Module | One line |
| --- | --- |
| `main.js` | Bootstrap: wires all modules, `window.FlintTest` test hook |
| `state.js` | Shared state object plus tiny pub/sub (`on`/`set`/`emit`) |
| `api.js` | `fetch` wrapper for JSON routes (`api`, `jsonOpts`) |
| `util.js` | DOM helper `el()`, formatters (bytes, tokens, money, time), toast, `esc` |
| `markdown.js` | Markdown rendering (marked + DOMPurify) and artifact scanning hook |
| `theme-init.js` | Sets `data-theme` immediately on load |
| `theme.js` | Theme switching (dark/light/system) and font size |
| `mode.js` | Chat/Swarm mode switch |
| `models.js` | Model list, capability helpers (`modelSupports`), picker, filters, provider grouping |
| `composer.js` | The composer card: send state, mic wiring triggers |
| `attachments.js` | Client attachment flow: capability pre-check, chips, payload building, lightbox |
| `chat.js` | Transcript render, SSE stream consumer (start/delta/reasoning/tool_*/done/error), branches |
| `messageActions.js` | Hover actions: copy, edit, retry-with, delete-from |
| `chatMenu.js` | Chat list context menu: rename/star/move/duplicate/export/archive/delete |
| `sidebar.js` | Sidebar: projects (with groups), chats (starred/archived), page-view routing |
| `projects.js` | Project page: instructions, files (toggle/delete), context meter, skills/connectors |
| `context.js` | The stack popover: project assignment, skills, connectors, badges |
| `skills.js` | Skills page: sources, search, detail, editor, import, pickers |
| `connectors.js` | Connectors page: cards, checks, editor, headers/env editing, policies |
| `usage.js` | Usage dashboard (KPI tiles, charts, events, account card) with 404 fallbacks |
| `settingsPage.js` | Settings page shell: sections registry, `saveSetting`, typed confirm |
| `settings/*.js` | One module per settings section: account, general, models, usage, skills, connectors, swarm, data, about |
| `swarm.js` | Swarm Mode pane: repos, status strip, tabs, new-task form |
| `compare.js` | Compare view: pick 2–4 models, side-by-side SSE columns, keep-one |
| `palette.js` | `⌘K` palette: search results + action list |
| `shortcuts.js` | Keyboard shortcuts and the shortcuts sheet |
| `dialog.js` | Prompt/confirm dialogs with focus trap |
| `focus.js` | Focus helpers for popovers (`openPopover`, `rememberFocus`) |
| `approvals.js` | Tool-approval cards and the "Waiting for your approval…" state |
| `artifacts.js` | Artifact side panel: code-block scan, sandboxed iframe preview |
| `voice.js` | Mic recording, WAV conversion, transcription request |
| `title.js` | Document title sync |
| `native.js` | `window.flintNative` bridge adapters and menu-command handling |
| `params.js` | Generation controls: pills, defaults, `paramsForRequest`, styles |
| `charts.js` | Bar chart, h-bar list, meter, sparkline used by the usage page |
| `tools.js` | Tool-row rendering helpers for the transcript |

## Request lifecycle of a chat message

The numbered sequence below is the path of one user message. Steps that are
behind a "Status: in progress" feature are marked; everything else is wired in
`server.js` / `lib/routes/chat.js` today.

```mermaid
sequenceDiagram
    participant UI as Browser UI (public/js/chat.js)
    participant SRV as server.js
    participant CHAT as lib/routes/chat.js
    participant LOOP as lib/toolloop.js
    participant SK as lib/skills.js
    participant MCP as lib/mcp.js
    participant OR as OpenRouter / connector

    UI->>SRV: POST /api/chats/:id/messages {content, model?, attachments?, params?}
    SRV->>CHAT: handleStream(...)
    CHAT->>CHAT: resolve key (settings → env → .env); 400 if none and not a connector model
    CHAT->>CHAT: model = body.model || chat.model || project.model || settings.defaultModel
    CHAT->>CHAT: planAttachments (validate bytes, derive kinds) — reject before persisting on any violation
    CHAT->>CHAT: persist user message + attachment bytes; set title from first 60 chars if "New chat"
    CHAT->>CHAT: effective skills (project ∪ chat) + effective connectors (enabled only)
    CHAT->>CHAT: capability check (images/PDF) against the answering model
    CHAT->>SK: buildSkillTools (list_skill_files, read_skill_file, maybe search_corpus)
    CHAT->>MCP: buildConnectorTools (tools/list per MCP connector; errors → start.connectorErrors)
    CHAT->>CHAT: buildUpstream (system: instructions → files → skills block → hint)
    CHAT-->>UI: SSE start {userMessage, model, missingSkills?, connectorErrors?, droppedTools?}
    CHAT->>LOOP: runToolLoop({model, messages, tools, executeTool, signal, emit})
    LOOP->>OR: POST chat/completions (stream:true, tools, usage.include) — or connector URL
    OR-->>LOOP: SSE delta / reasoning / tool_calls fragments
    LOOP-->>UI: SSE delta {text} / reasoning {text}
    alt turn ends with tool calls (≤ 8 rounds)
        LOOP-->>UI: SSE tool_call {id, name, arguments}
        LOOP->>CHAT: executeTool(name, args)
        CHAT->>SK: skill tool (read-only, never asks)
        CHAT->>MCP: connector tool (tools/call)
        alt policy === ask (or allow-read on a non-read-only tool)
            CHAT-->>UI: SSE tool_approval {id, name, connector, tool, arguments, readOnly}
            UI->>CHAT: POST /api/chats/:id/tool-approvals/:callId {decision: allow|deny|always}
            CHAT-->>CHAT: registerApproval resolves; "always" records chat.allowedTools
        end
        MCP-->>CHAT: tool result (text items; isError → ok:false)
        CHAT-->>LOOP: {ok, content}
        LOOP-->>UI: SSE tool_result {id, name, ok, summary, ms}
        LOOP->>OR: next round (9th round forces tool_choice:"none")
    end
    LOOP-->>CHAT: {content, usage, toolCalls, errorMessage}
    CHAT->>CHAT: finish(): persist assistant message (usage, toolCalls, error/stopped)
    CHAT-->>UI: SSE done {message, chat}  (or error {message})
    UI->>UI: reload chat list; reset streaming state
```

Notes on the loop: tool calls arrive as fragments keyed by `index`; the loop
concatenates `id`, `function.name` and `function.arguments`. Bad JSON arguments
become a tool result `{"error":"invalid arguments: …"}` without failing the
chat. A tool that throws becomes `{"error": …}`. Tool results are capped at
30,000 characters, the summary at 300. Denied approvals return the tool result
`{"error":"The user declined this tool call."}` and are saved with
`ok:false, denied:true`. If the client disconnects, the loop aborts and the
partial text is saved once. Usage is summed across rounds.

Status: in progress — the `params` body field is sent by the frontend but not
applied upstream yet, and no ledger record is written per call yet (the ledger
exists in `lib/usage.js` but is not hooked into `handleStream`).

## Storage layout on disk

```
<dataDir>                                   $FLINT_CHAT_DATA or ~/Library/Application Support/FlintChat
├── settings.json                           one object; mode 0600 (holds the API key)
├── projects.json                           array of Project (instructions, files, skills, connectors, …)
├── connectors.json                         array of Connector (headers/env secrets); mode 0600
├── chats/
│   └── <uuid>.json                         one Chat per file (messages, branches, skills, connectors, …)
├── attachments/
│   └── <chatId>/
│       └── <uuid>                          raw attachment bytes; never inside the chat JSON
├── skills/
│   └── <slug>/SKILL.md                     the built-in skill Library (+ reference files)
├── usage/
│   ├── YYYY-MM.jsonl                       metering ledger, one JSON line per model call
│   └── .backfilled                         marker: at most one backfill from saved usage
└── models-cache.json                       cached model list (offline fallback)
```

All writes are atomic: the store writes `<file>.tmp` and renames over the
target (`lib/store.js`). Deleting a chat removes `attachments/<chatId>/`;
deleting messages removes their attachment files. Deleting a project deletes
its chats.

## SSE event catalogue

Emitted by the streaming message endpoints (`POST /api/chats/:id/messages`,
`/regenerate`) and the compare endpoint (compare itself is not implemented yet;
the event names below are the ones this code emits today).

| Event | Payload fields | Emitted by |
| --- | --- | --- |
| `start` | `userMessage` (the saved user Message incl. `attachments` metadata), `model`; optionally `missingSkills: [id]`, `connectorErrors: [{id,name,error}]`, `droppedTools: number` | `lib/routes/chat.js` before the loop starts |
| `delta` | `text` | `lib/toolloop.js` per content chunk |
| `reasoning` | `text` | `lib/toolloop.js` per reasoning chunk |
| `tool_call` | `id`, `name`, `arguments` (parsed object or raw string) | `lib/toolloop.js` before executing a call |
| `tool_result` | `id`, `name`, `ok: bool`, `summary` (≤300 chars), `ms` | `lib/toolloop.js` after a call |
| `tool_approval` | `id` (callId), `name` (full tool name), `connector`, `tool` (original name), `arguments`, `readOnly: bool` | `lib/routes/chat.js` when a connector tool needs approval |
| `done` | `message` (saved assistant Message with `usage`, `toolCalls`, maybe `error`/`stopped`), `chat` (Chat summary without messages) | `lib/routes/chat.js` finish path |
| `error` | `message` | `lib/routes/chat.js` — upstream error text (e.g. `boom`), `Connection to OpenRouter was lost.`, `Connection to <connector> was lost.`, or `The model returned an empty reply.` |

The wire format is standard SSE: `event: NAME\ndata: JSON\n\n`
(`sse()` in `lib/routes/http.js`). Upstream SSE comment lines (`:`), `data:
[DONE]`, and mid-stream `error` objects are handled inside
`lib/toolloop.js`'s `readUpstream`.

## Model-capability gating flow

1. `GET /api/models` maps each OpenRouter entry: `supportsImages` /
   `supportsFiles` / `supportsAudio` from `architecture.input_modalities`,
   `supportsTools` / `supportsReasoning` from `supported_parameters`,
   `maxOutput` from `top_provider.max_completion_tokens`. Models whose
   output modalities omit `text` are dropped
   (`lib/openrouter.js` `mapModel`/`fetchModels`).
2. The frontend renders badges from those flags and refuses attachments in the
   composer when the current model lacks the capability
   (`public/js/models.js` `modelSupports`, `public/js/attachments.js`
   `attachFiles`).
3. The server re-derives attachment kinds from bytes and independently checks
   the answering model before persisting anything (`lib/routes/chat.js`:
   `modelInfo.supportsImages` / `supportsFiles`). Unknown models (list
   unavailable) are allowed through.
4. When replaying history to a model that lacks the capability, `lib/messages.js`
   replaces image/PDF parts with `[image omitted: NAME — this model cannot read
   images]` / `[PDF omitted: …]` instead of failing.
5. Tools are only offered when the answering model has `supportsTools`
   (`supportsTools = !modelInfo || modelInfo.supportsTools !== false`);
   skills without tools degrade to the full text block, and connectors without
   tools contribute nothing to the request.
6. Connector models (`conn:…`) are always treated as text-only, tool-less and
   free (`lib/routes/models.js` `mapConnModel`).

## Design decisions and trade-offs

### Zero-dependency server (Node 24 built-ins only)

`server.js` and everything under `lib/` use `node:http`, `node:fs`,
`node:path`, `node:crypto`, `node:child_process` and global `fetch`. The only
npm packages are `electron` (dev) and the three browser libraries served under
`/vendor/`.

Trade-off: no framework conveniences (routing, body parsing, validation), so
the server hand-rolls those in ~400 lines. In exchange, `npm install` is small,
there is no supply-chain surface for the backend, and the server runs on any
Node 24 without build tooling.

### No build step

`public/js/*` are plain ES modules loaded by `<script type="module"
src="/js/main.js">` via a small set of static routes; `styles.css` is a single
hand-written stylesheet. No TypeScript, no bundler, no transpilation.

Trade-off: the UI cannot use JSX/TS or tree-shaken libraries; `marked` and
`dompurify` are full UMD builds. In exchange, the exact bytes that run are the
bytes in the repo — no source maps to distrust, no build drift — and anyone
can edit a module and hit reload.

### JSON files instead of a database

Projects live in `projects.json`, chats one file each in `chats/`, settings in
`settings.json`; every write is atomic (tmp + rename).

Trade-off: no indexes, no transactions, whole-file rewrites for projects (fine
at personal scale, not at multi-user scale). In exchange, the store is
inspectable by hand, trivially backup-able, and has zero operational surface.
The one append-only exception is the usage ledger, which stays one JSON object
per line in `usage/YYYY-MM.jsonl` so it never rewrites history.

### Secrets stay server-side

The OpenRouter key is resolved in the server, never serialized to the
browser, and `settings.json` is mode `0600`. Connector header/env values are
masked in every response (first 4 + last 4, or `••••` under 12 chars) and the
export bundle strips them entirely.

Trade-off: the UI can't show you your full key (by design) and editing a
connector header requires "Replace" rather than seeing the value. In exchange,
an XSS or a malicious page on the same origin gets masked values at most, and
the data directory is private to the user's account.

### Snapshot-packaged app

`npm run package` uses `@electron/packager` to build a double-clickable
`dist/Flint Chat.app`; `scripts/package.sh` records the parent checkout's path
into `flint-root.txt` inside the bundle so Swarm Mode and the `.env` key lookup
keep working after the app is moved to `/Applications`.

Trade-off: the packaged app is tied to a checkout path for swarm features (a
stale path makes Swarm Mode 502), and there is no code signing or auto-update
pipeline yet. In exchange, distribution is a single drag to /Applications with
no installer, and the data directory is untouched by reinstalls.

### Swarm access through a bridge process only

Every Swarm Mode request runs `execFile(python, [bridge.py, ...args])` with a
60-second timeout and JSON-parse of stdout. The server has no code path that
starts or stops daemons or edits `swarm/`.

Trade-off: an extra process hop and a Python dependency for the parent
checkout; a crashy bridge shows up as `swarm bridge failed: …` with stdout and
stderr truncated to 4000 chars. In exchange, the app's blast radius over the
swarm is bounded: it can only ask questions and queue tasks through the same
CLI a human would run.

## Status: in progress — summary

- Generation params (`temperature`, `top_p`, `max_tokens`, `seed`, `reasoning`,
  `webSearch`, `systemPrompt`, `style`) are collected client-side but not yet
  applied to upstream requests (`lib/routes/chat.js` ignores `body.params`).
- The metering ledger (`lib/usage.js`), the usage/account/data routes
  (`lib/routes/usage.js`, `lib/account.js`, `lib/data.js`) exist and are unit-
  tested, but are not registered in `lib/routes/index.js` and no model call
  records a row yet.
- The settings schema (`lib/settingsSchema.js`) exists, but
  `lib/routes/settings.js` only persists `apiKey`, `defaultModel`, `flintRoot`
  and `skillFolders`.
- Connector routes (`lib/routes/connectors.js`) are written but not registered
  in the dispatcher.
- Compare (`POST /api/compare`, `/api/compare/keep`) and transcription
  (`POST /api/transcribe`) are called by the frontend but have no backend
  route yet.
- Conversation tools (`/api/chats/:id/messages/:messageId/edit`,
  `/api/chats/:id/branches/:branchId/restore`, `/api/chats/:id/duplicate`,
  `/api/chats/:id/export`, `GET /api/search`) are called by the frontend but
  have no backend route yet; the `title` SSE event is specified but not
  emitted.