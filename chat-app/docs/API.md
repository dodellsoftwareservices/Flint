# HTTP API reference

This reference is generated from the route code in `lib/routes/*.js` and
`server.js`. Every route listed here exists in the code.

Conventions:

- Base URL: `http://127.0.0.1:<port>`. The server binds 127.0.0.1 only.
- JSON errors: always `{ "error": "message" }` with a 4xx/5xx status.
- Unknown `/api/*` → `404 { "error": "not found" }`; wrong method on a known
  path → `405 { "error": "method not allowed" }`.
- Bodies over 5 MB → `413` (message route with attachments: 60 MB).
- Every request passes `checkSecurity` (Host/Origin/Sec-Fetch-Site) first;
  violations → `403 { "error": "forbidden" }`.
- Identifiers are UUIDs. `store.isId` gates them; a malformed id 404s.

## Systems

### `GET /api/health`

No request body. Response:

```json
{ "ok": true }
```

### `GET /api/settings`

No request body. Response shape (the key itself is never returned):

```json
{
  "hasKey": true,
  "keySource": "settings" | "env" | "dotenv" | null,
  "defaultModel": "openrouter/auto",
  "flintRoot": "/Users/me/Desktop/Flint",
  "skillFolders": ["/Users/me/.../agent-skills"]
}
```

`keySource` reflects resolution order `settings → env → dotenv`. On first run,
`skillFolders` is auto-seeded with the corpus agent-skills folder when it
exists. (Implementation: `lib/routes/settings.js` `getSettings`.)

### `PUT /api/settings`

Request body (any subset):

```json
{ "apiKey": "sk-or-...", "defaultModel": "openrouter/auto", "flintRoot": "", "skillFolders": ["/abs/path"] }
```

- `apiKey` — string; `null` clears the stored key (stored as `""`).
- `defaultModel` — string; `null`/`""` resets to `openrouter/auto`.
- `flintRoot` — absolute path to a Flint checkout containing
  `swarm/bridge.py`, else `400 "Flint root must be an absolute path to a
  checkout containing swarm/bridge.py"`. `""` means "back to default".
- `skillFolders` — array of existing absolute directories, else `400`
  (`each skill folder must be an absolute path`, `skill folder does not
  exist: …`).

Response: same shape as `GET /api/settings`.

### `GET /api/models[?refresh=1]`

Fetches `<openrouterBase>/models`, maps entries (prices per million tokens,
`free`, modality/capability flags, `maxOutput`, `created`), drops models whose
output modalities exclude `text`, sorts by name. Cached in memory 10 minutes
and in `models-cache.json`; the disk cache is the fallback when the fetch
fails (`502 { "error": "model list unavailable" }` when nothing is available).
`refresh=1` forces a refetch.

When enabled `openai` connectors exist, their models are appended as:

```json
{
  "id": "conn:<connectorId>:<modelId>",
  "name": "<modelId>",
  "provider": "<connector name>",
  "free": true,
  "promptPrice": 0,
  "completionPrice": 0,
  "inputModalities": ["text"],
  "supportsTools": false
}
```

and OpenRouter models gain `provider: "OpenRouter"`. Failing connectors appear
in `connectorErrors: [{ id, name, error }]` and contribute nothing.

Response:

```json
{ "models": [ ... ], "connectorErrors": [ ... ] }
```

(Implementation: `lib/routes/models.js`, `lib/openrouter.js`.)

### Attachment download

`GET /api/chats/:chatId/attachments/:attachmentId` (handled directly by
`server.js`, before the JSON router).

- The attachment must be referenced by one of the chat's messages, else 404.
- Response: raw bytes with the stored mime if it is in the safe allow-list,
  otherwise `application/octet-stream`; `Content-Disposition: inline;
  filename="<sanitised>"`; `X-Content-Type-Options: nosniff`. Never
  `text/html` or `image/svg+xml` from the allow-list (`lib/attachments.js`
  `serveMime`).
- Non-GET → 405.

## Chats

### `GET /api/chats[?projectId=ID|none]`

List chats (newest `updatedAt` first) without messages, plus `messageCount`.
`projectId=none` → chats with no project; no param → all chats.
(`lib/routes/chat.js` `listChats`.)

```json
{ "chats": [ { "id": "...", "projectId": null, "title": "New chat", "model": "", "createdAt": "...", "updatedAt": "...", "messageCount": 0, "skills": [], "connectors": [] } ] }
```

### `POST /api/chats`

Body: `{ projectId?, model?, title? }`. `projectId` must exist (else
`400 "unknown project"`); `title` defaults to `"New chat"`.

Response `201`:

```json
{ "chat": { "id": "...", "projectId": null, "title": "New chat", "model": "", "messages": [], "createdAt": "...", "updatedAt": "..." } }
```

### `GET /api/chats/:id`

```json
{ "chat": { "...": "...", "messages": [ { "id": "...", "role": "user"|"assistant", "content": "...", "model": "...", "createdAt": "...", "attachments": [ { "id", "kind", "name", "mime", "bytes", "dataFile" } ], "usage": { "prompt_tokens", "completion_tokens", "total_tokens", "cost" }, "toolCalls": [ { "id", "name", "arguments", "ok", "summary", "ms", "denied?" } ] } ] } }
```

404 `chat not found`.

### `PUT /api/chats/:id`

Body (any subset): `{ title?, model?, projectId?, skills?, connectors? }`.

- `title` — non-empty string, else `400 "title is required"`.
- `projectId` — null or an existing project, else `400 "unknown project"`.
- `skills` — array of skill ids that resolve in the registry, else
  `400 "unknown skill: <id>"`.
- `connectors` — array of connector ids, else
  `400 "unknown connector: <id>"` (disabled/deleted still validate).

Response: `{ "chat": <updated chat> }`.

### `DELETE /api/chats/:id`

Deletes the chat and its `attachments/<chatId>/` directory.

```json
{ "ok": true }
```

### `POST /api/chats/:id/messages`

Streams a reply. Body:

```json
{
  "content": "hello",
  "model": "openai/gpt-4o",
  "attachments": [ { "name": "photo.png", "mime": "image/png", "dataBase64": "..." } ],
  "params": { "temperature": 0.7 }
}
```

- `content` empty and no attachments → `400`; no chat → `404`; no key and not
  a connector model → `400 "No OpenRouter API key set"`.
- At most 10 attachments, each ≤ 10 MB decoded; the JSON body limit for this
  route is 60 MB. `kind` is derived server-side from magic bytes (see
  Attachment download / `lib/attachments.js`); violations → 400 with
  `Unsupported file type: NAME`, `Attachment too large (max 10 MB): NAME`,
  `Too many attachments (max 10)`, `Invalid file data: NAME`,
  `Missing data for attachment: NAME`.
- Capability check: image/PDF attachments require the answering model's
  `supportsImages`/`supportsFiles`, else `400 "<model> cannot read images` /
  `"<model> cannot read PDF files"`. Unknown models are allowed.
- `model` may be omitted: resolution is
  `body.model → chat.model → project.model → settings.defaultModel →
  openrouter/auto`. A body `model` is stored as `chat.model`.
- Generation parameters come from `chat.params`, then `project.params`, then
  settings `defaultParams`. Only values that are set are added to the upstream
  request.
- A `"New chat"` title is replaced by the first 60 characters of the content.
- Chatting with a `conn:...` model sends the request to the connector's
  `<resolvedBase>/chat/completions` with the connector's headers; no
  OpenRouter key is required.

Response `200 text/event-stream` — see the SSE catalogue in
ARCHITECTURE.md. Order: `start`, then `delta`/`reasoning`/`tool_call`/
`tool_result`/`tool_approval` as they happen, then `done { message, chat }`
or `error { message }`. Partial text is persisted when the client
disconnects.

### `POST /api/chats/:id/regenerate`

Body: `{ model? }`. Drops the trailing assistant message (deleting its
attachment files) and answers the last user message again. Same SSE stream as
above. `400 "no user message to regenerate"` when the last message isn't a
user message.

### `DELETE /api/chats/:id/messages/:messageId`

Deletes that message and everything after it (including their attachment
files). Response: `{ "chat": <updated chat> }`. 404 `message not found`.

### Tool approvals

`POST /api/chats/:id/tool-approvals/:callId`

Body: `{ "decision": "allow" | "deny" | "always" }` — anything else →
`400 "decision must be allow, deny or always"`. Unknown call id →
`404 "no pending approval with that id"`. `always` records the tool's full
name in `chat.allowedTools`. Response: `{ "ok": true }`.

(Implementation: `server.js` regex dispatch → `handleApproval` in
`lib/routes/chat.js`, backed by the per-instance `approvalRegistry`.)

### Conversation tools

| Method | Path | Notes |
| --- | --- | --- |
| `POST` | `/api/chats/:id/messages/:messageId/edit` | Body `{ content, model? }`. SSE stream. `messageId` must be a user message: the chat is truncated there, the text replaced, and the model answers again. 404 for an assistant message, 400 for empty text. |
| `POST` | `/api/chats/:id/duplicate` | 201 `{ chat }`. Copies the messages under new ids and the attachment files on disk. |
| `GET` | `/api/chats/:id/export?format=md\|json` | A download (`Content-Disposition: attachment`). 400 for any other format. |
| `GET` | `/api/search?q=TEXT[&projectId=]` | `{ results: [{ chatId, title, projectId, messageId, role, snippet, at }] }`, newest first, at most 50. 400 when `q` is empty. |
| `PUT` | `/api/chats/:id` | Also accepts `starred`, `archived` (booleans) and `params`. `GET /api/chats` lists starred chats first and hides archived ones unless `?archived=1`. |

## Projects

### `GET /api/projects`

```json
{ "projects": [ { "id", "name", "instructions", "model", "files": [], "group": "", "skills": [], "connectors": [], "createdAt", "updatedAt", "fileCount": 0, "chatCount": 0 } ] }
```

(`fileCount`/`chatCount` added by `projectSummary`.)

### `POST /api/projects`

Body: `{ name, instructions?, model? }`. `name` required non-empty →
`400 "name is required"`. Response `201`:

```json
{ "project": { "id": "...", "name": "...", "instructions": "", "model": "", "files": [], "createdAt": "...", "updatedAt": "..." } }
```

### `GET /api/projects/:id`

```json
{ "project": { "...": "..." } }
```

404 `project not found`.

### `PUT /api/projects/:id`

Body (any subset): `{ name?, instructions?, model?, group?, skills?,
connectors? }`. Same validation as chats: name non-empty, skills/connectors
resolve, else 400. Response `{ "project": <updated> }`.

### `DELETE /api/projects/:id`

Deletes the project and all of its chats (and their attachments).

```json
{ "ok": true }
```

### `POST /api/projects/:id/files`

Body: `{ name, content }` (text only). `name` required → 400; `content` must
be a string → 400 `content is required`; > 1 MB → 413 `file too large (max 1
MB)`. Response `201`:

```json
{ "file": { "id": "...", "name": "...", "content": "...", "bytes": 5, "addedAt": "..." } }
```

### `DELETE /api/projects/:id/files/:fileId`

```json
{ "ok": true }
```

404 `file not found` if the file wasn't there.

`PUT /api/projects/:id/files/:fileId { enabled }` switches a file in or out of
the project context without deleting it. Disabled files are left out of the
system message.

## Skills

### `GET /api/skills`

```json
{
  "skills": [ { "id", "name", "description", "source": "library"|"folder", "sourceLabel", "folder", "editable": true, "bytes": 42, "fileCount": 1 } ],
  "sources": [ { "path", "label", "kind", "count", "exists" } ]
}
```

Ids are `sha256(realpath(folder)).slice(0,16)`, stable across renames.

### `GET /api/skills/:id`

```json
{ "skill": { "id", "name", "description", "source", "sourceLabel", "folder", "editable", "bytes", "fileCount", "body": "<markdown after frontmatter>", "files": ["refs/a.md", "SKILL.md"] } }
```

404 `skill not found`; a corrupt SKILL.md also 404s.

### `POST /api/skills`

Body: `{ name, description?, body? }`. `name` 1–64 chars → else 400
(`name is required`, `name must be 1-64 characters`); slug collision →
`409 a skill named "<slug>" already exists`. Creates
`dataDir/skills/<slug>/SKILL.md`. Response `201`:

```json
{ "skill": { "id", "name", "description", "source": "library", "sourceLabel": "Library", "folder": "...", "editable": true, "bytes": 42, "fileCount": 1 } }
```

### `PUT /api/skills/:id`

Body: `{ name?, description?, body? }`. Library skills only → folder skills
return `403 "folder skills are read-only"`. Renaming renames the folder.
Response: `{ "skill": <updated> }`.

### `DELETE /api/skills/:id`

Library only (403 for folders). Response: `{ "ok": true }`.

### `POST /api/skills/import`

Body: `{ "path": "/abs/path/to/skill-folder" }`. Copies the folder into the
library. Errors: `400 "path is required"`, `400 "folder does not exist"`,
`400 "folder does not contain SKILL.md"`, `400 "too many files (max 2000)"`,
`400 "import refused: symlinks are not allowed"`, `400 "import too large (max
20 MB)"`, `409` slug exists. Response `201`:

```json
{ "skill": { "id", "name", "description", "source": "library", "folder": "<library path>", "editable": true, "bytes", "fileCount" } }
```

### `GET /api/skills/:id/file?path=REL`

Reads a text file inside the skill folder (containment-checked; ≤ 512 KB).
Response:

```json
{ "path": "refs/data.md", "content": "..." }
```

Errors: `400 "path is required"`, `403 "file not found inside skill folder"`,
`404 "file not found"`, `413 "file too large (max 524288 bytes)"`.

(Implementation: `lib/routes/skills.js` → `lib/skills.js`.)

## Connectors

A connector:

```json
{
  "id": "...", "name": "Ollama", "kind": "http"|"openai"|"mcp",
  "url": "http://localhost:11434/v1", "enabled": true,
  "headers": { "Authorization": { "set": true, "preview": "Bear…9f2c" } },
  "toolPolicy": "ask"|"allow-read"|"allow-all",
  "transport": "http"|"stdio", "stdio": { "command": "...", "args": [], "cwd": null, "env": { "KEY": { "set": true, "preview": "••••" } } },
  "http": { "method": "GET", "expectStatus": 200, "expectText": null },
  "lastCheck": { "ok": true, "at": "...", "ms": 8, "status": null, "summary": "OK · 8 ms · 2 tools", "detail": { ... }, "error": null },
  "createdAt": "...", "updatedAt": "..."
}
```

Header and stdio-env values are always masked. Validation (400): `name` 1–60
chars and unique case-insensitively (`name already in use`); `kind` one of the
three (`kind must be http, openai or mcp`); `url` must parse with `http:`/
`https:` (`url must use http: or https:`); header names match
`/^[A-Za-z0-9-]{1,64}$/` and are not `host`, `content-length`, `connection`,
`transfer-encoding` (`invalid header name: …`, `header not allowed: …`); at
most 20 headers; `toolPolicy` one of the three; stdio requires
`stdio.command`.

### `GET /api/connectors`

```json
{ "connectors": [ <masked Connector> ] }
```

### `POST /api/connectors`

Body: `{ name, kind, url, headers?, toolPolicy?, enabled?, transport?,
stdio?, http? }`. Response `201`:

```json
{ "connector": <masked Connector> }
```

### `GET /api/connectors/:id`

`{ "connector": <masked> }` or 404 `connector not found`.

### `PUT /api/connectors/:id`

Partial update; header values: `null` keeps stored, string replaces, object
(the masked preview) is ignored, missing key deletes. Response:
`{ "connector": <masked> }`.

### `DELETE /api/connectors/:id`

Disposes any live MCP session. `{ "ok": true }`.

### `POST /api/connectors/:id/test[?timeoutMs=N]`

Runs the check (default 10 s timeout, overridable via `timeoutMs` for tests).
Stores the result as `lastCheck`. Response:

```json
{ "check": { "ok", "at", "ms", "status", "summary", "detail", "error" }, "connector": <masked> }
```

### `POST /api/connectors/test`

Body: `{ kind, url, headers?, http?, transport?, stdio? }` — test before
saving. Response: `{ "check": ... }`.

### `POST /api/connectors/test-all`

Runs checks for all enabled connectors in parallel, saves `lastCheck` each.

```json
{ "results": [ { "id": "...", "check": { ... } } ] }
```

### `GET /api/connectors/:id/tools`

MCP only (400 `tools only available for mcp connectors`); cached 60 s.

```json
{ "tools": [ { "name": "...", "description": "...", "inputSchema": { "type": "object", "properties": {} } } ] }
```

### `POST /api/connectors/import-mcp-json`

Body: `{ "path": "/abs/path/.mcp.json" }`. Parses `mcpServers`; each entry
with a `url` becomes an HTTP candidate, each with `command` a stdio candidate.
Errors: `400 "cannot read mcp json: <path>"`, `400 "invalid JSON in mcp json
file"`, `400 "no mcpServers map found"`. Response:

```json
{ "found": [ { "name": "...", "transport": "http"|"stdio", "url"?: "...", "command"?: "...", "args"?: [], "cwd"?: "..." } ] }
```

### Check kinds

- **http**: one request with the configured method; `ok` = status equals
  `expectStatus` when set else 2xx, and `expectText` (if set) found in the
  first 64 KB. `detail: { status, contentType, bytesRead, redirectedTo }`.
  Redirects followed ≤ 3.
- **openai**: `GET <url>/models` (retries `<url>/v1/models` on a 404 when
  `url` doesn't end in `/v1`); `ok` = 2xx with a `data` array (or top-level
  array). 401/403 → `error: "Authentication failed (HTTP 401)"`.
  `detail: { modelCount, models: [first 50 ids], resolvedBase }`.
- **mcp**: `initialize` (protocol `2025-06-18`) → `notifications/initialized`
  → `tools/list`, remembering `Mcp-Session-Id` and the negotiated
  `MCP-Protocol-Version`. Failure summaries include `Failed · command not
  found: …`, `Failed · not speaking MCP`, `Failed · timed out`,
  `Failed · HTTP <code>`, `Failed · MCP server exited before answering`.
  `detail` includes `serverName`, `serverVersion`, `protocolVersion`,
  `toolCount`, `tools` (first 100), `sessionId` (bool); stdio checks add
  `stderr` tail.

## Swarm

All swarm routes shell out to
`<flintRoot>/.venv/bin/python <flintRoot>/swarm/bridge.py` via
`child_process.execFile` (60 s timeout, cwd = flintRoot), parse stdout as
JSON, and return it. Non-JSON stdout → `502 { error, stdout, stderr }`
(truncated to 4000 chars each). `flintRoot` is the stored settings value or
the server default. The server never starts/stops daemons and never edits
`swarm/`.

### `GET /api/swarm/repos`

Reads `<flintRoot>/swarm/configs/*.json`.

```json
{ "repos": [ { "slug": "acme", "repo": "/path/to/repo", "test_cmd": "npm test" } ] }
```

### `GET /api/swarm/info`

`{ ...bridge stdout for `info` }` — 502 on failures.

### `GET /api/swarm/status|landed|parked|activity?repo=REPO`

`repo` required and must be a known repo → else
`400 "repo is required"` / `400 "unknown repo"`. `landed`/`parked` pass
`--limit 20`. Response: the bridge's JSON.

### `POST /api/swarm/task`

Body: `{ repo, title, detail?, kind?, priority?, preview? }`. Validation:
`400 "repo is required"`, `400 "unknown repo"`, `400 "title is required"`.
`kind` defaults to `feature` (one of `feature|bugfix|test|refactor`);
`priority` defaults to 1; `preview` adds `--preview` (does not queue).
Response: the bridge's JSON.

(Implementation: `lib/routes/swarm.js`, `lib/swarm.js`.)

## Usage, account, data

### `GET /api/account`

Fetches OpenRouter `/key` and `/credits` with the resolved key (8 s timeout,
cached 60 s keyed by a hash of the key). Response:

```json
{
  "ok": true, "label": "...", "isFreeTier": false,
  "limit": 1000, "limitRemaining": 900, "usage": 1.2,
  "usageDaily": 1.2, "usageWeekly": 3.4, "usageMonthly": 12.3,
  "credits": { "total": 10, "used": 2.5, "remaining": 7.5 },
  "rateLimit": { "requests": 1000, "interval": "1d" },
  "fetchedAt": "..."
}
```

Errors surface as `{ ok: false, error: "No API key set" | "OpenRouter
returned 401" | "Could not reach OpenRouter: ..." , credits: null, ... }`.

### `GET /api/usage/summary?from=YYYY-MM-DD&to=YYYY-MM-DD[&projectId=][&model=]`

Default range = last 30 local days; ranges longer than 366 days or invalid →
`400 "invalid date range"` / `400 "range too long"`. Response:

```json
{
  "range": { "from": "...", "to": "..." },
  "totals": { "requests", "promptTokens", "completionTokens", "totalTokens", "cost", "errors", "avgMs", "avgTtftMs" },
  "previous": { "..." },
  "byDay": [ { "date", "requests", "totalTokens", "cost" } ],
  "byModel": [ { "model", "provider", "requests", "totalTokens", "cost", "avgMs", "errorRate" } ],
  "byProject": [ { "projectId", "name", "requests", "totalTokens", "cost" } ],
  "byKind": [ { "kind", "requests", "cost" } ],
  "topChats": [ { "chatId", "title", "requests", "totalTokens", "cost" } ],
  "budget": { "monthlyUsd": 20, "spentThisMonth": 3.5, "fraction": 0.175, "state": "ok"|"warn"|"over" }
}
```

### `GET /api/usage/events?limit=100&before=ISO`

Newest-first ledger rows. `limit` clamped to 1–1000 (default 100).

```json
{ "events": [ <ledger row> ], "nextBefore": "<ISO of last row>" }
```

A ledger row: `{ at, kind, chatId, projectId, model, provider, promptTokens,
completionTokens, reasoningTokens, totalTokens, cost, costSource,
ms, ttftMs, toolCalls, ok, error?, backfilled? }`.

### `GET /api/usage/export?from=&to=&format=csv|json`

Download: `Content-Disposition: attachment; filename="flint-chat-usage-….csv"`
(csv) or a JSON body.

### `DELETE /api/usage`

Body must be `{ "confirm": "DELETE" }` → else `400 "confirmation required:
send body { confirm: \"DELETE\" }"`. Clears the ledger. `{ "ok": true }`.

### `GET /api/data/stats`

```json
{ "chats": { "count": 3, "bytes": 1230 }, "attachments": { "count": null, "bytes": 4500 }, "usage": { "files": 1, "bytes": 900 }, "skills": { "count": 2, "bytes": 1300 } }
```

### `GET /api/data/export`

Downloads `flint-chat-bundle` JSON: `{ format, version, exportedAt, settings
(no apiKey), projects, chats, skills (library index), connectors (secrets
stripped) }`.

### `POST /api/data/import`

Body: the bundle. Validates shape (`bundle must be an object`, `not a Flint
Chat bundle`, `bundle.projects must be an array`, `bundle.chats must be an
array`), merges by id, strips secrets recursively. Response:

```json
{ "ok": true, "counts": { "projects": 2, "chats": 5, "skills": 3 } }
```

### `DELETE /api/data/chats`

Requires `{ "confirm": "DELETE" }`. Deletes every chat and its attachments.

```json
{ "ok": true, "deleted": 5 }
```

## Static files

- `GET /` → `public/index.html`.
- Other paths served from `public/` (traversal-guarded); MIME by extension,
  unknown extensions → `application/octet-stream`.
- `/vendor/marked.js`, `/vendor/purify.js`, `/vendor/highlight.js`,
  `/vendor/highlight.css` map into `node_modules`; anything else under
  `/vendor/` → 404.
- Non-GET on non-API paths → 405.

## Compare and transcription

| Method | Path | Notes |
| --- | --- | --- |
| `POST` | `/api/compare` | Body `{ content, models: [2–4 ids], projectId?, params? }`. One SSE stream; every event carries `model`: `start`, `delta`, `reasoning`, `done` (`{ text, ms, usage }`) or `error`, then a final `all_done`. Nothing is saved. OpenRouter models only. |
| `POST` | `/api/compare/keep` | Body `{ content, model, text, projectId? }`. 201 `{ chat }`: a normal chat made from one column. |
| `POST` | `/api/transcribe` | Body `{ audioBase64, format: "wav"\|"mp3", model }` → `{ text }`. 400 when the model cannot read audio, 413 above 25 MB, 60 s timeout. |

## Not implemented

- `GET /api/styles` and styles CRUD (the frontend treats the 404 as "no styles").
- `POST /api/chats/:id/branches/:branchId/restore` (branch history is not kept).
