# Flint Chat — build spec (the contract)

A standalone desktop AI chat app for macOS. Pick any OpenRouter model, chat with it with
streaming replies, organise chats into **projects** that carry reusable context. Two modes
in one window: **Chat Mode** (default) and **Swarm Mode** (a panel over the existing Flint
swarm CLI in the parent directory).

## Layout (all paths relative to `chat-app/`)

```
package.json          scripts: start = "electron .", serve = "node server.js", test = "node --test \"test/*.test.js\""
server.js             HTTP server: static files + JSON API. Exports createServer(opts). Runs when main module.
lib/store.js          JSON-file persistence (projects, chats, settings)
lib/openrouter.js     model list + streaming chat completions
lib/swarm.js          wrapper that spawns ../swarm/bridge.py
electron/main.js      starts the server on a free port, opens one BrowserWindow on it
public/index.html     single page
public/app.js         all UI logic, plain browser JS (ES modules allowed), NO framework, NO build step
public/styles.css
test/*.test.js        node:test, uses a mock OpenRouter server, never the real network
```

Rules: CommonJS in Node files. Node 24 built-ins only on the server (`node:http`, `node:fs`,
`node:path`, `node:crypto`, `node:child_process`, global `fetch`). The only npm packages
allowed are `electron` (devDependency) and, for the browser, `marked`, `dompurify`,
`@highlightjs/cdn-assets` (dependencies, already in package.json, served under `/vendor/`). No TypeScript, no bundler.

## Server

`createServer({ dataDir, port, flintRoot, openrouterBase })` returns
`{ server, listen(): Promise<{port}>, close(): Promise<void> }`.

Defaults, each overridable by env var:
- `dataDir`: `FLINT_CHAT_DATA` or `~/Library/Application Support/FlintChat`
- `port`: `FLINT_CHAT_PORT` or `4517` (0 = pick a free port)
- `flintRoot`: `FLINT_ROOT` or the parent directory of `chat-app/`
- `openrouterBase`: `OPENROUTER_BASE_URL` or `https://openrouter.ai/api/v1`

Always bind `127.0.0.1`. Reject (403) any request whose `Host` header hostname is not
`127.0.0.1` or `localhost`, and any request that has an `Origin` header whose host differs
from the `Host` header. JSON bodies are limited to 5 MB (413 beyond).
Errors are always `{ "error": "message" }` with a 4xx/5xx status. Unknown `/api/*` → 404 JSON.

Static: `GET /` → `public/index.html`; other paths from `public/`. `/vendor/marked.js` →
`node_modules/marked/lib/marked.umd.js`, `/vendor/purify.js` →
`node_modules/dompurify/dist/purify.min.js`, `/vendor/highlight.js` →
`node_modules/@highlightjs/cdn-assets/highlight.min.js`, `/vendor/highlight.css` →
`node_modules/@highlightjs/cdn-assets/styles/github-dark.min.css` (404 if the file is absent).
Never serve files outside those roots (no `..` traversal).

### API key

Resolution order: `settings.json` `apiKey` → env `OPENROUTER_API_KEY` → `OPENROUTER_API_KEY=`
line in `<flintRoot>/.env`. The key is NEVER sent to the browser and never logged.
`settings.json` is written with mode 0600.

### Endpoints

```
GET  /api/health                         → { ok: true }
GET  /api/settings                       → { hasKey: bool, keySource: "settings"|"env"|"dotenv"|null, defaultModel: string, flintRoot: string }
PUT  /api/settings   { apiKey?, defaultModel?, flintRoot? }   → same shape as GET. apiKey "" clears the stored key.
GET  /api/models[?refresh=1]             → { models: [ { id, name, description, context_length, promptPrice, completionPrice, free, modalities } ] }
```
`/api/models` fetches `<openrouterBase>/models` (no auth needed), maps each entry
(`promptPrice`/`completionPrice` = USD per **million** tokens as numbers from
`pricing.prompt`/`pricing.completion` × 1e6; `free` = both are 0; `modalities` =
`architecture.input_modalities` or `[]`), sorts by `name`, caches in memory for 10 minutes
and on disk in `models-cache.json` (used as a fallback if the fetch fails).
Default `defaultModel` when unset: `"openrouter/auto"`.

Projects — a project is reusable context:
```
Project = { id, name, instructions, model, files: [ { id, name, content, bytes, addedAt } ], createdAt, updatedAt }
GET    /api/projects                     → { projects: [Project without file content, plus fileCount and chatCount] }
POST   /api/projects   { name, instructions?, model? }        → 201 { project }
GET    /api/projects/:id                 → { project }   (files include content)
PUT    /api/projects/:id   { name?, instructions?, model? }   → { project }
DELETE /api/projects/:id                 → { ok: true }  (also deletes the project's chats)
POST   /api/projects/:id/files   { name, content }            → 201 { file }   (text only; 1 MB max per file → 413)
DELETE /api/projects/:id/files/:fileId   → { ok: true }
```
`name` is required and non-empty (400 otherwise). `model` may be `""` = use chat/default model.

Chats:
```
Message = { id, role: "user"|"assistant", content, model?, createdAt, usage?, error? }
Chat    = { id, projectId: string|null, title, model, messages: [Message], createdAt, updatedAt }
GET    /api/chats[?projectId=ID|none]    → { chats: [Chat without messages, plus messageCount] } newest updatedAt first.
                                            projectId=none → only chats with no project. No param → all chats.
POST   /api/chats   { projectId?, model?, title? }            → 201 { chat }   title default "New chat"
GET    /api/chats/:id                    → { chat }
PUT    /api/chats/:id   { title?, model?, projectId? }        → { chat }
DELETE /api/chats/:id                    → { ok: true }
POST   /api/chats/:id/messages   { content, model? }          → text/event-stream (below)
POST   /api/chats/:id/regenerate   { model? }                 → text/event-stream; drops the trailing assistant
                                            message (if any) and answers the last user message again
DELETE /api/chats/:id/messages/:messageId → { chat }  deletes that message and every message after it
```

#### Streaming a reply

`POST /api/chats/:id/messages`:
1. 400 if `content` is empty; 404 if no chat; 400 `{error:"No OpenRouter API key set"}` if no key.
2. Append the user message and save. If the chat title is still `"New chat"`, set it to the
   first 60 characters of the content (single line, trimmed).
3. Model used = body `model` || chat.model || project.model || settings.defaultModel. If body
   `model` is given, store it as `chat.model`.
4. Build the upstream `messages`:
   - If the chat has a project and the project has instructions or files, one `system`
     message: the instructions, then for each file
     `\n\n<file name="NAME">\nCONTENT\n</file>`.
   - Then every chat message as `{ role, content }` (skip assistant messages that have `error`
     and empty content).
5. `POST <openrouterBase>/chat/completions` with
   `{ model, messages, stream: true, usage: { include: true } }`, headers
   `Authorization: Bearer KEY`, `Content-Type: application/json`, `X-Title: Flint Chat`.
6. Respond `200 text/event-stream` and relay as SSE events (each `event: NAME\ndata: JSON\n\n`):
   - `start`     `{ userMessage, model }`
   - `delta`     `{ text }`            for each `choices[0].delta.content` chunk
   - `reasoning` `{ text }`            for each `choices[0].delta.reasoning` chunk (if present)
   - `done`      `{ message, chat }`   message = the saved assistant Message (with `usage` if upstream sent one:
                                       `{ prompt_tokens, completion_tokens, total_tokens, cost }`); chat = Chat without messages
   - `error`     `{ message }`         upstream non-2xx (include upstream's `error.message` if it is JSON) or network failure
   Upstream SSE lines that start with `:` (comments/keep-alives) are ignored; `data: [DONE]` ends the stream.
   A mid-stream chunk containing `error` → emit `error`.
7. Persist the assistant message when the stream ends. If the browser disconnects mid-stream,
   abort the upstream request and persist whatever text arrived so far (if non-empty).
   On error with no text, persist nothing for the assistant (the user message stays).

### Swarm endpoints (Swarm Mode)

All of them shell out — with `child_process.execFile`, never a shell string — to
`<flintRoot>/.venv/bin/python <flintRoot>/swarm/bridge.py ...` (cwd = flintRoot, 60 s
timeout), parse stdout as JSON and return it. If stdout is not JSON, return
`502 { error, stdout, stderr }` (truncate each to 4000 chars).

```
GET  /api/swarm/repos                    → { repos: [ { slug, repo, test_cmd } ] }   read from <flintRoot>/swarm/configs/*.json
                                            (only files ending exactly in ".json"; skip unreadable ones; [] if the dir is missing)
GET  /api/swarm/info                     → bridge.py info
GET  /api/swarm/status?repo=PATH         → bridge.py status --repo PATH
GET  /api/swarm/landed?repo=PATH         → bridge.py landed --repo PATH --limit 20
GET  /api/swarm/parked?repo=PATH         → bridge.py parked --repo PATH --limit 20
GET  /api/swarm/activity?repo=PATH       → bridge.py activity --repo PATH
POST /api/swarm/task   { repo, title, detail?, kind?, priority?, preview? }
                                         → bridge.py task --repo R --title T --detail D --kind K --priority N [--preview]
```
`repo` is required and must equal the `repo` of one of the configs from `/api/swarm/repos`
(400 otherwise). `kind` ∈ feature|bugfix|test|refactor (default feature). `title` required.
The server never starts or stops a daemon and never edits anything under `swarm/`.

## Storage (`lib/store.js`)

`dataDir/settings.json`, `dataDir/projects.json` (array), `dataDir/chats/<id>.json` (one file
per chat). IDs: `crypto.randomUUID()`. Timestamps: ISO strings. Writes are atomic (write
`file.tmp` then `rename`). Chat/project ids taken from URLs must match `/^[0-9a-f-]{36}$/`
before touching the filesystem (404 otherwise).

## Tests (`test/`)

`node --test test/` must pass offline. A helper starts a mock OpenRouter (`node:http`) that
serves `/models` (2 models, one free) and `/chat/completions` (streams 3 content chunks, a
keep-alive comment line, a usage chunk, then `[DONE]`; returns 401 JSON
`{error:{message:"bad key"}}` when the bearer token is `bad`), and starts the app server with
`port: 0`, a temp `dataDir`, a temp `flintRoot` and `openrouterBase` pointed at the mock.
Cover at least: health; settings never leak the key; models mapping + `free`; project CRUD +
file add/remove + 1 MB limit; chat CRUD + `projectId=none` filter; streaming a message
(events in order, assistant message persisted with usage, title auto-set, system message
contains instructions and `<file name=` — assert on what the mock received); upstream 401 →
`error` event and no assistant message saved; regenerate replaces the last assistant message;
Host/Origin rejection; path traversal on static files → 404/403; swarm `repos` reads a config
from the temp flintRoot and `task` rejects an unknown repo with 400.

## Frontend (`public/`)

Dark theme, looks like the Claude / ChatGPT desktop apps. System font stack. Window is
frameless-titlebar on macOS (`titleBarStyle: "hiddenInset"`), so the top 44px strip of the
sidebar and header is a drag region (`-webkit-app-region: drag`; buttons inside it `no-drag`)
and the sidebar's top row leaves 78px on the left for the traffic lights.

### The mode switch (copy this exactly)

One segmented control, top of the sidebar, right-aligned in the top strip:
- Container: `display:inline-flex; gap:2px; padding:3px; border-radius:10px; background:#1f1f1e; border:1px solid #2e2e2c`.
- Two buttons, each 34×28px, `border-radius:7px`, no border, transparent background, icon colour `#9b9a97`.
- Active button: `background:#3a3a38`, icon colour `#f2f1ee`, `box-shadow: 0 1px 2px rgba(0,0,0,.4)`.
- Left button = **Chat Mode**: 16px outline icon of a rounded speech bubble with a small tail
  at bottom-left (inline SVG, stroke 1.6, no fill). `title="Chat Mode"`, `aria-label="Chat Mode"`.
- Right button = **Swarm Mode**: 16px outline `</>` code icon (inline SVG: a left chevron, a
  slash, a right chevron; stroke 1.6). `title="Swarm Mode"`, `aria-label="Swarm Mode"`.
- `role="tablist"` on the container, `role="tab"` + `aria-selected` on the buttons. Icons only, no text.
- The current mode is remembered in `localStorage` (`flint.mode`), default `chat`. The header
  of the main pane shows the words `Chat Mode` or `Swarm Mode`.

### Chat Mode

- **Sidebar** (280px): "New chat" button; a **Projects** section (list, `+` to create; click
  a project to select it — the chat list then shows only that project's chats, and "New chat"
  creates the chat inside it; a "All chats" entry clears the selection); a **Chats** section
  (title, relative time; hover shows rename and delete; delete asks `confirm()`); a Settings
  button at the bottom.
- **Main pane header**: chat title (double-click to rename) and the **model picker**.
- **Model picker**: a button showing the current model name that opens a popover with a
  search input (filters on id + name as you type, focus on open), a "Free only" checkbox,
  and a scrollable list of every model from `/api/models` — each row: name, id (dim, mono),
  context length (e.g. `128k`), price (`$0.15 / $0.60 per M` or a `free` badge). Arrow keys +
  Enter select, Esc closes. Picking a model does `PUT /api/chats/:id {model}` (or sets the
  model for the next new chat when none is open). Render the list efficiently for ~500 rows.
- **Messages**: user messages right-aligned bubbles, assistant messages full-width with
  Markdown rendered by `marked` then sanitised with `DOMPurify`, code blocks highlighted with
  `hljs` and given a Copy button. Under each assistant message, dim text: model id, tokens,
  cost when `usage` exists, plus Copy and (last message only) Regenerate. If `window.marked`
  or `window.DOMPurify` is missing, render the text with `textContent` — never unsanitised `innerHTML`.
- **Composer**: auto-growing textarea, Enter sends, Shift+Enter newline, Send button turns
  into Stop while streaming (Stop aborts the fetch). Streaming: read the `fetch` response
  body, parse SSE events, append `delta` text live (re-render Markdown at most every 80ms),
  show `reasoning` text in a collapsed "Thinking" `<details>`, show `error` events as a red
  inline notice. Auto-scroll only while the user is at the bottom. Sending with no chat open
  creates one first.
- **Empty state**: centred "Flint Chat" + the current model + a hint. If `hasKey` is false,
  show a banner with a button that opens Settings.
- **Project view** (click the gear on a project): edit name, instructions (textarea), default
  model; a file list with sizes and remove buttons; add files via file picker (multiple) or
  drag-and-drop onto the panel — read as text with `File.text()`, skip files > 1 MB or that
  contain a NUL character with a visible notice. Show an approximate token count for the
  project context (chars / 4). Delete project (with `confirm()`).
- **Settings dialog**: API key field (password input; placeholder shows "Key is set (source)"
  when `hasKey`), default model, Flint root path. Save → `PUT /api/settings`.

### Swarm Mode

Uses only `/api/swarm/*`. Sidebar: the repos from `/api/swarm/repos` (slug + path); pick one
(remembered in `localStorage`). Main pane for the selected repo:
- A status strip from `/api/swarm/status`: daemon running or not, queue length, budget
  remaining, pacing — read fields defensively (the JSON shape is not guaranteed: show `—`
  for anything missing) and include a collapsible "Raw status" `<pre>` with the full JSON.
- Tabs: **Queue** (tasks from status, if present), **Landed**, **Parked**, **Activity** —
  each renders its endpoint's JSON as a readable list where the shape is an array of objects
  (title/id/reason/time fields if present) and otherwise as pretty-printed JSON.
- **New task** form: title, detail (textarea), kind select, priority number, and two buttons:
  "Preview" (`preview:true`) and "Queue task"; show the JSON result below.
- A Refresh button and auto-refresh of status every 15 s while Swarm Mode is visible.
- If there are no repos, explain: run `swarm init <repo>` in the terminal first.
- Never offer start/stop-daemon controls.

All text inserted from API data uses `textContent` or sanitised HTML — never raw `innerHTML`.
