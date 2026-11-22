# Flint Chat — user guide

Flint Chat is a standalone macOS desktop app for chatting with any model that
OpenRouter serves, plus a read-only panel over the Flint swarm CLI that lives in
the parent repository. This guide explains what the app does today. Where a
feature is specified but not wired into the running server yet, the section says
so explicitly.

## Install and first run

Requirements: macOS, Node.js 24, and an OpenRouter API key. The app has no build
step; `npm install` only fetches `electron` plus three browser libraries
(`marked`, `dompurify`, `@highlightjs/cdn-assets`).

```sh
cd chat-app
npm install
npm start
```

`npm start` launches the Electron shell, which starts the local HTTP server on
`http://127.0.0.1:<port>` and opens the app window. The server prefers port
45170 and falls back to a free port if that one is taken. To run only the
server, without the window:

```sh
npm run serve
```

To install the app into `/Applications` and pin it to the Dock:

```sh
npm run install-app
```

That runs `scripts/install.sh`, which packages the app, copies it to
`/Applications`, and adds it to the Dock once. Your data lives in
`~/Library/Application Support/FlintChat` (see
[Data and privacy](#data-and-privacy)), so re-running install keeps your chats.

The server binds `127.0.0.1` only. It is not reachable from other machines.

### API key resolution order

The key is never shown to the browser. The server resolves it in this order:

1. `apiKey` stored in `<dataDir>/settings.json` (written with mode `0600`).
2. The `OPENROUTER_API_KEY` environment variable.
3. An `OPENROUTER_API_KEY=` line in `<flintRoot>/.env` (the parent checkout's
   `.env` by default).

The first match wins. If none exists, sending a message fails with
`No OpenRouter API key set`. In Settings → Account you can replace or remove the
stored key, and "Verify key" checks it against OpenRouter. Connector models
(see [Connectors](#connectors)) do not need the OpenRouter key.

## The two modes and the mode switch

Two tiles at the top of the sidebar switch between modes; `⌘1` and `⌘2` do the
same, and the choice is remembered in `localStorage` for your next launch.

- **Chat Mode** is everything in this guide except the last section: projects,
  chats, skills, connectors, compare, usage and settings.
- **Swarm Mode** is a panel over the Flint swarm CLI in the parent directory.
  See [Swarm Mode](#swarm-mode).

## Chatting

Type into the composer at the bottom of the window and press Enter (or `⌘Enter`
if you switched "Send with" in Settings → General). The button above the
composer, if you pick a model that can see attachments, is where images and
files are attached.

### The model picker and capability badges

Click the current model name to open the picker. It shows OpenRouter models
sorted by name, with search, filters, and — when you have any `openai`-kind
connector — a provider grouping with a `local` badge on connector models
(connector models are always treated as free and text-only). Each row shows
capability badges for the things the model can do, derived from the model's
`architecture.input_modalities` and `supported_parameters`:

- **image** (`supportsImages`), **file/PDF** (`supportsFiles`),
  **audio** (`supportsAudio`), **tools** (`supportsTools`),
  **reasoning** (`supportsReasoning`), plus context length and per-million
  prices. A green `free` badge appears when both prices are zero.

Models that cannot output text are dropped from the list by the server.

### Attachments

Use `window.FlintTest` — no wait — use the paperclip button in the composer, or
drag files in, or paste an image. The kind of an attachment is derived
server-side from its bytes:

- **image** — PNG, JPEG, WebP or GIF with a matching magic number;
- **pdf** — `%PDF-` magic bytes;
- **text** — any other valid UTF-8 text up to 1 MB.

Limits: at most 10 attachments per message, each up to 10 MB decoded. The
composer refuses an attachment client-side when the selected model cannot read
it, and the server enforces the same rule: an image on a text-only model returns
`<model> cannot read images` and nothing is saved.

### Why images are disabled for some models

A model only receives image parts when its entry in the model list has
`supportsImages`. Otherwise the app refuses the attachment before sending
(no chip is added, and a toast explains the model can't read images). If you
send a message containing images with a given model and later switch models
mid-chat, the history is replayed with `[image omitted: NAME — this model
cannot read images]` instead of failing — the model still sees the text.

### Stop, regenerate, edit, branches

- **Esc** stops the current stream. Whatever text arrived is saved.
- **Regenerate** (from the message hover actions, or `Retry with…` for a
  specific model) drops the trailing assistant message and answers the last
  user message again.
- **Edit** on a user message turns the bubble into a textarea; saving truncates
  the chat at that message, keeps its attachments, and sends a new answer.
- Before truncation the removed tail is stored as a **branch**. A `‹ 2 / 3 ›`
  switcher appears under messages that have alternates, and restoring a branch
  swaps the tail back.
- **Delete from here** removes a message and everything after it.

### Search and shortcuts

`⌘K` opens the command palette. Typing searches chats and messages
(`GET /api/search`); with an empty input it lists actions such as New chat,
New project, Switch mode, Settings. `↑↓` + `Enter` opens the matched chat
scrolled to the hit. The full shortcut list is in
[Keyboard shortcuts](#keyboard-shortcuts) and in the app's Help menu.

## Projects

A project carries reusable context for a set of chats. Create one with the +
button next to "Projects" in the sidebar. Each project has:

- **Instructions** — a system-message paragraph sent before project files.
- **Files** — text files (up to 1 MB each) included in the context as
  `<file name="...">…</file>` blocks. A file can be toggled off so it stays in
  the project but out of context.
- **Group** — a free-text group name; the sidebar groups projects by it.
- **Skills and connectors** — chips with pickers; see the next sections.
- **Model** — the project default; a chat's model falls back to
  `chat.model → project.model → settings.defaultModel`.

The **context meter** on the project page estimates tokens as characters ÷ 4
and compares against the current model's `context_length`, turning red above
90%. Attached skills add their combined size to the same meter.

A chat belongs to a project (assign it from the stack popover or the context
menu). When a chat runs, the server builds one system message:
instructions, then project files, then the skills block, then the tools hint.

## Skills

A **skill** is a folder containing `SKILL.md` — YAML-ish frontmatter
(`name:` and `description:` between `---` lines) and a Markdown body. The
folder may hold more files that the body links to with relative links.

### The Library and skill folders

Skills come from two kinds of **sources**:

- The built-in **Library**: `<dataDir>/skills/` — skills you create or import
  in the app. These are writable: New skill, Edit, Delete.
- Extra **folders** listed in Settings → Skills (an absolute path whose
  immediate children are skill folders). The app treats these as read-only;
  folder skills get a "Copy to library" button instead of Edit/Delete.

On first run, if `skillFolders` is not set yet, the app auto-adds
`<FLINT_CORPUS_ROOT or ~/Documents/flint-training>/MIT OCW Courses/agent-skills`
when that directory exists. You can add any other directory of skill folders —
for example an `agent-skills` directory you keep in your own dotfiles.

Each skill gets a stable id: `sha256(realpath(folder)).slice(0,16)`.

### Attaching skills

Skills attach at two levels:

- **Project → Skills** — attached skills apply to every chat in the project.
- **Chat → Skills** — per-chat extras, for chats without a project or for
  skills you only want in one conversation.

The effective set is `project.skills ∪ chat.skills`, de-duplicated. Ids that no
longer resolve are reported in the stream's `start` event as `missingSkills`.
The stack icon in the composer shows a badge counting effective skills and
connectors; the popover next to it shows the locked "from project" chips plus
per-chat checkboxes.

### How tool-capable models read skill files on demand

For a model with `supportsTools`, the request carries OpenAI-style tool
definitions:

- `list_skill_files` — list files inside a skill folder;
- `read_skill_file` — read a file by relative path or by an absolute path
  inside one of the chat's skills;
- `search_corpus` — only offered when `<flintRoot>/swarm/mit_corpus.py` exists
  and at least one effective skill lives under an `agent-skills` folder.

The skills block (name, description, body) is capped at 60,000 characters; when
over, later skills are included as name + description only, with the line
`(body not loaded — call read_skill_file to read it)`. Tool runs show in the
transcript as compact collapsible rows: `▸ Used read_skill_file ·
references/teachings.md · 120 ms`, red when the call failed. The intermediate
tool messages are not stored in the chat history — only the final answer.

For a model **without** tools, the whole skills block is sent as text (bodies
omitted for size are marked `(body omitted for size)`), and a dim note under
the composer says the current model can't read skill files on demand.

## Connectors

A connector is a saved connection to another server. There are three kinds:

| Kind | What it is | "Test connection" does | Adds to chat |
| --- | --- | --- | --- |
| `mcp` | A Model Context Protocol server over Streamable HTTP or stdio | `initialize` → `notifications/initialized` → `tools/list` | Its tools, for models with `supportsTools` |
| `openai` | Any OpenAI-compatible API (Ollama, LM Studio, vLLM, a gateway) | `GET <url>/models` | Its models appear in the picker as `conn:…` with a `local` badge |
| `http` | Any HTTP endpoint you want to watch | One request, compare status | Nothing — status only |

Connectors are stored in `<dataDir>/connectors.json` (mode `0600`, it holds
secrets). Header and environment values are masked in every response
(first 4 + last 4 characters, or `••••` under 12 chars) and are never returned
to the browser. On edit, a value of `null` keeps the stored value.

### Local stdio MCP servers

An `mcp`-kind connector can use `transport: stdio` — a `command`, `args` and
optional `cwd`/`env`. The server spawns one child per connector with
`spawn(..., { shell: false })`, speaks newline-delimited JSON-RPC over stdin and
stdout, and kills the child after 10 minutes idle or on app quit.

### Importing a .mcp.json

On the Connectors page, "Import .mcp.json" reads a Claude-desktop style file
(`{ "mcpServers": { … } }`) and returns every entry with `url` (HTTP) or
`command` (stdio) as a candidate connector. You review and save them one at a
time.

### Testing a connection and reading the result

Each connector card has **Test** (a single check) plus a **Test all** button at
the top. Every check has a 10-second timeout and never throws. The result is a
`check` object with `ok`, `at`, `ms`, `status`, a one-line `summary`, and a
kind-specific `detail` — for MCP it lists the discovered tool names; for
OpenAI-compatible, the model count and first 50 ids; for HTTP, the status,
content-type and bytes read. Expand a card to see the detail and the raw JSON.
The card's status dot is green (`ok`), red (`failed`) or grey (never checked).
Opening the page auto-runs `test-all` if the newest check is older than 5
minutes.

### Tool approval policies

For MCP connectors, a **tool policy** controls whether the model may call a
tool:

- **Ask** (default) — every call pauses the stream and shows an approval card
  in the transcript with "Allow once", "Always allow in this chat", and
  "Deny". The composer shows "Waiting for your approval…" meanwhile.
- **Allow read-only** — calls whose MCP annotations mark them `readOnlyHint`
  run without asking; everything else asks.
- **Allow all** — no confirmation. The form shows a warning that a model could
  act on a trading system unasked.

"Ask" is the default because connector tools can have real side effects, and a
denied call is returned to the model as
`{"error":"The user declined this tool call."}`. A pending approval that times
out (five minutes) or a stream that closes while waiting counts as a deny.
Skill tools (`read_skill_file` etc.) are read-only and never ask. "Always allow
in this chat" records the full tool name in `chat.allowedTools`.

## Generation controls and Compare

Under the composer, pills open the generation options:

- **Temperature** (0–2), **top-p** (0–1), **max tokens** (1–200000), **seed** —
  chat overrides project overrides the defaults in Settings → Models.
- **Thinking** — `reasoning` effort low/medium/high, only offered to models
  with `supportsReasoning`.
- **Web search** — OpenRouter models only.
- **Style** — Normal, Concise, Explanatory, Formal (built-in) plus any custom
  styles.
- **System prompt** — an extra system paragraph.

Status: in progress. The frontend collects these values (`paramsForRequest()`
in `public/js/params.js`) and sends them in the message body, but the server
route does not yet apply them to the upstream request; the settings page does
not yet persist them. Reasoning text streams as `reasoning` events and is
displayed in a collapsible "Thinking" block, but is not saved on the message
yet.

**Compare** (sidebar → Compare models) asks 2–4 models the same prompt and
streams their answers side by side, then "Keep this one" saves the winner into
a normal chat.

Status: in progress. The UI for Compare exists and calls
`POST /api/compare` and `POST /api/compare/keep`, but the server endpoints
have not landed yet, so Run shows an error until they do.

## Usage and budgets

The **Usage** dashboard (sidebar → Usage) shows only data from the metering
ledger:

- KPI tiles: spend, requests, tokens (in/out split), average response time
  with time-to-first-token; each with a delta vs the equally long previous
  period.
- A range control (7d / 30d / 90d / month / custom), project and model
  filters, Export (CSV/JSON), Refresh.
- A budget card: monthly USD, warn threshold (default 80%), hard-stop toggle,
  and per-project budgets. The ledger also feeds `topChats`, per-model,
  per-project and per-kind tables.

Status: in progress. `lib/usage.js`, `lib/routes/usage.js` (summary/events/
export/delete and `/api/account`), `lib/account.js` and `lib/data.js` are
written and unit-tested, but the dispatcher (`lib/routes/index.js`) does not
register these routes yet, and no model call records ledger rows yet. Until
the routes are wired, the dashboard pages show their
"Not available yet" empty states.

Everything on the dashboard is real numbers from the ledger — nothing is
invented client-side.

## Settings

Settings is a full page with a left sub-nav: Account, General, Models,
Usage & budget, Skills, Connectors, Swarm, Data & privacy, About. Each control
saves on change (debounced 400 ms) with inline "Saved" feedback and an error
toast on failure.

- **Account** — display name, "what should the assistant know about you",
  preferred response style, the live OpenRouter account card, and API key
  management: source badge (Settings / Environment / Flint .env), masked
  preview, Replace, Remove, Verify key, and a link to openrouter.ai/keys.
- **General** — theme (Dark / Light / Match system), default model,
  auto-title + title model, Enter vs `⌘Enter`, font size, start page.
- **Models** — default temperature/top-p/max tokens/reasoning, pinned models,
  hidden providers.
- **Usage & budget** — monthly budget, warn threshold, hard stop, per-project
  budgets table.
- **Skills** — extra skill folders with counts.
- **Connectors** — summary list with status dots.
- **Swarm** — Flint root path (validated against `swarm/bridge.py`), the
  detected repos and python path, and a "Check" button that runs
  `/api/swarm/info`.
- **Data & privacy** — see below.
- **About** — version, licence, links.

Status: in progress. The setting controls exist and save through
`PUT /api/settings`, but the backend currently accepts and persists only
`apiKey`, `defaultModel`, `flintRoot` and `skillFolders`. The rest — theme,
font size, profile, budgets, pinned models, auto-title and the rest of the
schema in `lib/settingsSchema.js` — are sent but not yet stored, so they apply
for the session and reset on reload. The Data & privacy destructive actions
call routes that are not registered in the dispatcher yet.

## Swarm Mode

Swarm Mode (`⌘2` or the sidebar tile) is a read-only panel over the Flint
swarm CLI. It reads repositories from `<flintRoot>/swarm/configs/*.json`, then
for a selected repo shows: daemon running state, queue length, requests
remaining today, spend, landed/parked counts, pacing, an auto-generated
overview, and tabs for Queue, Landed, Parked and Activity. The "New task"
form queues a task through the bridge, with a **Preview** button that returns
the bridge's response without queuing.

Every Swarm Mode request shells out — via `child_process.execFile`, never a
shell string — to `<flintRoot>/.venv/bin/python <flintRoot>/swarm/bridge.py`
with a 60-second timeout, and parses stdout as JSON.

What Swarm Mode **will never do**: it never starts or stops daemons, never
edits anything under `swarm/`, and never writes to the swarm's state. The
server code states this in `lib/swarm.js` and `lib/routes/swarm.js`, and it has
no code path that would do any of those things. It only calls the bridge's
read commands (`info`, `status`, `landed`, `parked`, `activity`) and queues
tasks (`task`, which the bridge itself handles).

## Data and privacy

Everything is stored locally:

```
~/Library/Application Support/FlintChat/   (or $FLINT_CHAT_DATA)
├── settings.json        API key + settings (mode 0600)
├── projects.json        all projects, in one file
├── connectors.json      connectors incl. headers/env secrets (mode 0600)
├── chats/<id>.json      one file per chat
├── attachments/<chat>/<attachmentId>   raw attachment bytes
├── skills/<slug>/       the built-in skill Library
├── usage/YYYY-MM.jsonl  the metering ledger, one JSON line per model call
└── models-cache.json    cached model list (fallback when offline)
```

What leaves the machine: the prompts you send and the attachments you attach go
to OpenRouter (or to the server you configured — an `openai` connector or MCP
endpoint) and nowhere else. The app sends no telemetry, makes no analytics
calls, and only contacts the network when you ask it to. Swarm Mode talks only
to the local bridge process in the parent checkout. `GET /api/account` and the
model list are the only other outbound calls, both to OpenRouter.

What stays secret: the OpenRouter key is never sent to the browser, never
logged, and connector headers/env are masked in every response. Settings →
Data & privacy exports a bundle with settings and connectors stripped of
secrets, imports never restore secrets, and the destructive actions
(Delete all chats, Clear usage ledger) ask you to type a confirmation phrase.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| Sending a message fails with `No OpenRouter API key set` | No key in settings, env, or the flint `.env` | Add a key in Settings → Account, export `OPENROUTER_API_KEY`, or add the line to `<flintRoot>/.env` |
| Message fails with `No OpenRouter API key set` even though the key is set | The key lives in a `.env` under a different root than `FLINT_ROOT` | Check Settings → Swarm's Flint root, or set `FLINT_ROOT` |
| Uploading an image fails with `<model> cannot read images` | The selected model's input modalities don't include `image` | Pick a model with the image badge |
| Uploading a PDF fails with `<model> cannot read PDF files` | The model's input modalities don't include `file` | Pick a model with the file badge |
| Attachment rejected with `Attachment too large (max 10 MB): NAME` | Decoded file over 10 MB | Compress or split the file |
| `Too many attachments (max 10)` | More than 10 files in one message | Send in several messages |
| `Unsupported file type: NAME` | Bytes don't match any allowed kind | Use PNG/JPEG/WebP/GIF, a real PDF, or plain text |
| Chat fails with `The model returned an empty reply.` | Upstream streamed no content | Retry or pick another model |
| Tool call denied with `The user declined this tool call.` | The approval card was denied (or the stream closed while waiting) | Re-run the message and click "Allow once" or "Always allow" |
| Connector check shows `Failed · not speaking MCP` | The URL responded but not with MCP JSON-RPC | Confirm the URL is a Streamable HTTP MCP endpoint |
| Connector check shows `Failed · command not found: NAME` | The stdio `command` isn't on PATH for the child | Use an absolute path, or install the command |
| Connector check shows `Failed · timed out` | No response within 10 s | Confirm the server is up and reachable from this machine |
| Connector check 401/403: `Authentication failed (HTTP 401)` | Bad or missing Authorization header | Edit the connector's headers and test again |
| Skills page says `Skills are not available yet` | `/api/skills` failed (e.g. stale server) | Restart the app; skill listing is served by the app server itself |
| Usage page shows the "Not available yet" empty state | The metering routes are not registered in this build | The backend is still landing; see the Status: in progress notes |
| `Monthly budget of $X reached — raise it in Settings → Usage, or pick a free model` (HTTP 402) | Hard stop enabled and the month's spend hit the cap | Raise the budget, disable the hard stop, or use a free/local model |
| `swarm bridge returned non-JSON output` or `swarm bridge failed: …` | The bridge crashed or timed out | Check the flint checkout is complete and `.venv` exists; read the `stderr` in the response |
| Window opens but nothing loads | The local server failed to start | Look at the error dialog's message; make sure port 45170 is free or let the app fall back |
| `search is not available yet` in the palette | `GET /api/search` is not registered in this build | Status: in progress — search ships with the conversation-tools backend |

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `⌘N` | New chat |
| `⌘K` | Command palette (search + actions) |
| `⌘,` | Settings |
| `⌘⇧S` | Toggle sidebar |
| `⌘/` | Focus composer |
| `⌘1` / `⌘2` | Chat Mode / Swarm Mode |
| `Esc` | Stop streaming, close popovers, cancel a recording |
| `↑` | In an empty composer, edit your last user message |
| `?` | Keyboard shortcuts sheet |
| `⌘R` / `⌘⇧I` | Reload / DevTools (View menu, macOS roles) |