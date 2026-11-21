# Round C — Connectors (extensions / plugins) with connection checks

Builds on `SPEC.md`, rounds A and B (the tool loop in `lib/toolloop.js`).

A **connector** is a saved connection to another server. Three kinds:

| kind | what it is | what "Test connection" does | what it adds to chat |
| --- | --- | --- | --- |
| `mcp` | a Model Context Protocol server over Streamable HTTP | `initialize` → `notifications/initialized` → `tools/list` | its tools, for models with `supportsTools` |
| `openai` | any OpenAI-compatible API (Ollama, LM Studio, vLLM, a private gateway…) | `GET {baseUrl}/models` | its models appear in the model picker |
| `http` | any HTTP endpoint you just want to watch | one request, compare status | nothing — status only |

## C1. Storage and API (`lib/connectors.js`, `lib/mcp.js`, routes in `lib/routes/connectors.js`)

`dataDir/connectors.json`, written 0600 (it holds secrets).

```
Connector = { id, name, kind, url, enabled: bool,
              headers: { NAME: VALUE },          // extra request headers, e.g. Authorization
              http: { method: "GET"|"HEAD"|"POST", expectStatus: number|null, expectText: string|null },   // kind http only
              lastCheck: Check|null, createdAt, updatedAt }
Check     = { ok, at, ms, status (HTTP status or null), summary (one line), detail: {…kind-specific…}, error: string|null }
```
**Secrets never go to the browser.** Every response replaces each header value with
`{ set: true, preview: "Bear…9f2c" }` (first 4 + last 4 chars; values shorter than 12 chars →
`"••••"`). On `PUT`, a header whose value is `null` keeps the stored value, a string
replaces it, and a header missing from the object is deleted.

```
GET    /api/connectors                 → { connectors: [Connector (masked)] }
POST   /api/connectors   { name, kind, url, headers?, http?, enabled? }   → 201 { connector }
PUT    /api/connectors/:id   { …same fields… }                           → { connector }
DELETE /api/connectors/:id             → { ok: true }
POST   /api/connectors/:id/test        → { check: Check, connector }     (also stored as lastCheck)
POST   /api/connectors/test   { kind, url, headers?, http? }             → { check }   test before saving
POST   /api/connectors/test-all        → { results: [ { id, check } ] }  (in parallel, enabled connectors only)
GET    /api/connectors/:id/tools       → { tools: [ { name, description, inputSchema } ] }   mcp only (400 otherwise); cached 60 s
```
Validation (400): `name` 1–60 chars, unique case-insensitively; `kind` one of the three;
`url` must parse with protocol `http:` or `https:`; header names match `/^[A-Za-z0-9-]{1,64}$/`
and may not be `Host`, `Content-Length`, `Connection` or `Transfer-Encoding`; at most 20 headers.

### Checks — every check has a 10 s total timeout (AbortController) and never throws

- **http**: one request with the configured method. `ok` = status equals `expectStatus` when
  set, otherwise status is 2xx; and, when `expectText` is set, the first 64 KB of the body
  contains it. `detail: { status, contentType, bytesRead, redirectedTo }`. Redirects are
  followed at most 3 times and reported.
- **openai**: `GET <url>/models` (strip a trailing slash from `url`; if `url` does not end in
  `/v1` and the first attempt is 404, retry `<url>/v1/models`). `ok` = 2xx and the JSON has a
  `data` array (or a top-level array). `detail: { modelCount, models: first 50 ids, resolvedBase }`.
  401/403 → `error: "Authentication failed (HTTP 401)"`.
- **mcp** (Streamable HTTP, JSON-RPC 2.0): POST to `url` with headers
  `Content-Type: application/json`, `Accept: application/json, text/event-stream`:
  1. `initialize` `{ protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "flint-chat", version } }`
  2. remember the `Mcp-Session-Id` response header if present and send it on every later request,
     plus `MCP-Protocol-Version: <negotiated version>`;
  3. notification `notifications/initialized`;
  4. `tools/list`.
  A response may be `application/json` OR `text/event-stream` (then read SSE `data:` lines
  until the JSON-RPC message whose `id` matches). `detail: { serverName, serverVersion,
  protocolVersion, toolCount, tools: [names, max 100], sessionId: bool }`.
  Report precisely: connection refused / DNS failure / TLS error / timeout / HTTP status /
  `JSON-RPC error CODE: MESSAGE` / "responded, but not with MCP (got text/html)".

`summary` examples: `OK · 212 ms · 14 tools · griffin-mcp 1.3.0`, `OK · 41 ms · 27 models`,
`OK · 200 · 88 ms`, `Failed · connection refused (127.0.0.1:8811)`, `Failed · HTTP 401`.

### SSRF note
These are user-configured URLs on the user's own machine, so private addresses are allowed
on purpose (that is the point: localhost and LAN servers). The existing Host/Origin/
Sec-Fetch-Site checks are what stop a web page from driving these endpoints — do not weaken them.
Never follow a redirect to a different protocol than http/https.

## C2. Connectors in chat

- `Project.connectors: [connectorId]` and `Chat.connectors: [connectorId]` (same union rule
  as skills; disabled or deleted connectors are skipped).
- **mcp**: for each effective mcp connector, fetch its tools (cached) and add them to the
  tool loop as `mcp__<slug>__<toolName>` (slug = connector name lowercased, non-alphanumerics →
  `_`, max 24 chars; the full tool name is cut to 64 chars and must stay unique). Description
  = the tool's description cut to 1 000 chars; `parameters` = its `inputSchema` (or
  `{type:"object",properties:{}}`). Executing = `tools/call` `{ name, arguments }` on that
  connector's session (re-initialise once on 404 / session-expired). The tool result is the
  concatenated `text` items of `result.content`; non-text items become
  `[image]` / `[resource: URI]`; `isError:true` → `ok:false`. 60 s timeout per call.
  If listing a connector's tools fails when a chat starts, the chat still proceeds without
  it and the `start` event carries `connectorErrors: [ { id, name, error } ]`.
  At most 64 tools in one request in total; extra ones are dropped and reported in `start`
  as `droppedTools: N`.
- **openai**: `GET /api/models` appends each enabled openai connector's models as
  `{ id: "conn:<connectorId>:<modelId>", name: "<modelId>", provider: "<connector name>",
  free: true, promptPrice: 0, completionPrice: 0, inputModalities: ["text"], supportsTools: false, … }`
  (fetched with a 4 s timeout per connector, cached 60 s; a failing connector contributes
  nothing and is listed in the response as `connectorErrors`). Chatting with such a model
  sends the request to `<resolvedBase>/chat/completions` with the connector's headers
  instead of OpenRouter (same streaming parser; no `usage:{include:true}` field, no
  `X-Title`). OpenRouter models gain `provider: "OpenRouter"`.
- **http**: nothing in chat.

## C3. Frontend

- **Connectors page** (sidebar entry "Connectors"): a card per connector — status dot
  (green ok / red failed / grey never checked), name, kind badge, URL, the last check's
  `summary` and relative time, an enable toggle, and buttons **Test**, Edit, Delete. A
  **Test all** button at the top; while a test runs the dot pulses. Expanding a card shows
  the check `detail` nicely (tool names as chips for mcp, model ids for openai, status /
  content-type for http) and the raw JSON in a `<details>`.
- **Add / Edit connector** form: name, kind (segmented control with a one-line explanation
  of each kind), URL, headers editor (rows of name + value; stored values show their masked
  preview and a "Replace" button), and for http: method, expected status, expected text.
  **Test** works before saving (uses `POST /api/connectors/test`). Quick-add presets:
  `Ollama (http://localhost:11434/v1)`, `LM Studio (http://localhost:1234/v1)`,
  `MCP server (http://localhost:8000/mcp)`, `Health check`.
- **Project page**: a Connectors section (chips + picker), like Skills.
- **Context popover → Connectors**: project connectors as locked chips, per-chat ones with
  checkboxes; each row shows its status dot. Stack-icon badge counts skills + connectors.
- **Model picker**: models are grouped by `provider` when any connector models exist
  (group headers), and connector models show a `local` badge instead of a price.
- **Transcript**: mcp tool rows read `Used <connector name> · <tool name> · 340 ms`.
- Auto-check: when the Connectors page opens, run `test-all` if the newest `lastCheck` is
  older than 5 minutes.

## C4. Tests

A mock MCP server in `test/helpers.js` (JSON and SSE response modes, optional required
bearer token, session id, two tools: `echo` and `fail`) and a mock OpenAI-compatible server.
Cover: CRUD + validation; secrets masked in every response and preserved on `PUT` with
`null`; file mode 0600; each check kind — success, wrong status, expectText miss, timeout
(mock that never answers; use a short timeout override in tests), connection refused,
non-MCP HTML response, 401; MCP over SSE responses; session header reuse; tools listed and
namespaced; a chat with `tool-model` calling `mcp__…__echo` end to end (events, saved
`toolCalls`, the mock MCP received the call); `isError` → `ok:false`; a dead connector does
not break the chat (`connectorErrors`); connector models appear in `/api/models` and a chat
with one hits the mock OpenAI server with the connector's header and not OpenRouter.
E2E additions: add an mcp connector pointing at the mock → Test → green dot and tool chips;
add a bad URL → red dot with "connection refused".

## C5. Local (stdio) MCP servers — required for Griffin

Griffin (`~/Desktop/internetmoney/hedge-fund/hedge`) ships its MCP servers as **stdio**
processes, declared in `hedge/condor/.mcp.json` in the standard shape:
`{ "mcpServers": { "condor": { "type":"stdio", "command":"uv", "args":["run","python","-m","mcp_servers.condor"], "env":{} }, … } }`.

So kind `mcp` has two transports. `Connector.transport: "http" | "stdio"` (default `http`), and for stdio:
```
stdio: { command: string, args: [string], cwd: absolute path, env: { NAME: VALUE } }      // env values are secrets: masked like headers
```
- Spawn with `child_process.spawn(command, args, { cwd, env: { ...process.env, ...env }, shell: false })`.
  `command` is resolved against `PATH` plus `/opt/homebrew/bin:/usr/local/bin:~/.local/bin`
  (a Finder-launched app has a minimal PATH). 400 if `cwd` is not an existing directory.
- Protocol: newline-delimited JSON-RPC on stdin/stdout (one JSON object per line); stderr is
  captured (last 4 000 chars) and included in a failed check's `detail.stderr`.
- **Check** = spawn → `initialize` → `notifications/initialized` → `tools/list` → kill (SIGTERM, then
  SIGKILL after 2 s). Timeout 30 s for stdio (first `uv run` can be slow). Failures to report
  precisely: `command not found: uv`, `exited with code N before answering` (+ stderr tail),
  `timed out waiting for initialize`, `not speaking MCP (first line was: …)`.
- **In chat**: one process per connector is started lazily on first use and kept alive;
  killed after 10 minutes idle, when the connector is edited/disabled/deleted, and on server
  shutdown (`close()` must kill all children; also on `process.on('exit')`). Never more than
  one process per connector; calls are multiplexed by JSON-RPC id.
- The server never spawns anything that is not a saved (or being-tested) connector, and a
  connector can only be created through the Origin-checked API.

`POST /api/connectors/import-mcp-json { path }` → `{ found: [ { name, transport, command, args, cwd, url } ] }`
reads a `.mcp.json` / Claude-desktop style file (`mcpServers` map; entries with `url` are
http, entries with `command` are stdio; `cwd` = the file's directory) and returns what it
found WITHOUT saving; the UI lets the user tick which to add.

### Griffin preset

The Add-connector form has a **Griffin** quick-add. It asks for the Griffin folder (default
`~/Desktop/internetmoney/hedge-fund/hedge`, validated to contain `condor/`) and offers, each with a checkbox:
1. `Griffin dashboard` — http check, `GET http://127.0.0.1:8088/`, expect 2xx.
2. `Hummingbot API` — http check, `GET http://127.0.0.1:8000/`, expect 200 and text `running`.
3. every server in `<folder>/condor/.mcp.json` (stdio, cwd `<folder>/condor`), named `Griffin · <server name>`.
After adding, it runs Test on each and shows the results. A failed dashboard check adds the
hint `Griffin is not running — start it with: cd condor && make run`.

## C6. Tool permissions — a model must not act on a trading system unasked

Every connector has `toolPolicy: "ask" | "allow-read" | "allow-all"` (default **`ask`**).
- `ask`: every tool call from this connector waits for the user.
- `allow-read`: tools whose MCP annotation `readOnlyHint === true` run immediately; all others wait.
- `allow-all`: nothing waits (the form shows a red warning when this is chosen).
Per-chat "always allow this tool in this chat" decisions are remembered in
`chat.allowedTools: [fullToolName]`.

Flow: the tool loop emits SSE `tool_approval` `{ id, name, connector, tool, arguments, readOnly: bool }`
and waits. The browser answers `POST /api/chats/:id/tool-approvals/:callId { decision: "allow"|"deny"|"always" }`.
No answer in 5 minutes, or the stream closing, counts as deny. A denied call returns the
tool result `{"error":"The user declined this tool call."}` to the model and is saved with
`ok:false, denied:true`. Skill tools (`read_skill_file` etc.) are read-only and never ask.

Frontend: an approval card in the transcript — connector + tool name, the arguments
pretty-printed, buttons **Allow once**, **Always allow in this chat**, **Deny**; the
composer shows "Waiting for your approval…". The connector card shows its policy as a select.

Tests: approval allow / deny / always / timeout (short override) / stream closed while
waiting; `allow-read` with and without `readOnlyHint`; stdio transport against a tiny mock
MCP script (node) — check success, command-not-found, exits early, garbage output; the child
process is gone after `close()`; `import-mcp-json` parsing.
