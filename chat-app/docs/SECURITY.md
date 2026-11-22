# Security

Flint Chat is a localhost app: a sandboxed Chromium window talking to a Node
HTTP server bound to `127.0.0.1`. This document is the threat model for that
setup — what an attacker-controlled web page could try, the exact checks that
stop each attack (with function and file), how secrets are handled, how file
access is contained, and what is honestly not covered yet.

## Threat model

The server listens on `127.0.0.1` with no authentication. Anyone who can make
an HTTP request to that port from the user's machine is a potential caller:
most realistically, a malicious web page in the user's browser, or a malicious
page loaded inside the app's own window. The app window is sandboxed, but the
threat model assumes the renderer may be compromised too: an XSS in the app
must not become arbitrary file read, key exfiltration, or write access to the
data directory.

Attacker capabilities assumed:

- Can load a page and run JavaScript in a normal browser (Safari/Chrome/Firefox).
- Can make cross-origin requests to `http://127.0.0.1:<port>`.
- Can submit forms with GET/POST, and can make `<img>` requests, from any page.
- Cannot read the victim's filesystem directly.

Attacker goals:

1. Read the API key or connector secrets.
2. Read/write arbitrary files on disk (the data directory holds chats, the key,
   connector secrets, attachments; skill folders can point anywhere the user
   configured).
3. Run the model and spend the user's money.
4. Execute code on the machine (via stdio MCP spawn or the swarm bridge).
5. Steal chat content.

## DNS rebinding and the Host check

An attacker page cannot reach the server except by making requests to
`127.0.0.1` or `localhost`. DNS rebinding works by pointing an attacker domain
at `127.0.0.1` after the browser has resolved it, so the request arrives with a
`Host` header the attacker controls.

Check: every request is filtered by `checkSecurity(req)` in
`lib/routes/http.js`, called first thing in `createServer` in `server.js`:

```
Host hostname must be 127.0.0.1 or localhost  → else 403 { error: "forbidden" }
```

`hostnameOf()` strips userinfo (`@`), brackets and port, so
`evil.com:4517` fails and `127.0.0.1:4517` passes. A rebinding attack sends
`Host: attacker.com`, which fails this check.

## Cross-site requests (CORS-less reads)

A normal cross-origin `fetch()` from an attacker page cannot read the
response because the server sends no `Access-Control-Allow-Origin`. But two
classes of requests still arrive and must not do anything dangerous:

- **`<img src="http://127.0.0.1:PORT/api/...">`** — a GET that the browser
  sends with no `Origin` (image loads), `Sec-Fetch-Site: cross-site` and
  `Sec-Fetch-Dest: image`.
- **Form GETs** — `Sec-Fetch-Site: cross-site`, `Sec-Fetch-Mode: navigate`.

Checks (all in `checkSecurity`, `lib/routes/http.js`):

- `Origin` header, when present, must equal the request's `Host` host
  (case-insensitive): a cross-site fetch carries `Origin: https://evil.com`,
  which is 403. Same-origin requests from the app carry no Origin or an Origin
  matching `127.0.0.1:<port>`.
- `Sec-Fetch-Site` must be `same-origin` or `none`; everything else
  (`cross-site`, `same-site`) is 403. Browsers that send `Sec-Fetch-Site`
  (all modern ones) therefore block `<img>` and form-GET exfiltration at the
  server, even though the browser would not let the page read the response
  anyway. The `none` value is allowed for direct navigation and curl, which
  keeps `npm run serve` usable from a normal browser tab on the same origin.
- Any request that fails is answered `403 { "error": "forbidden" }` before any
  routing, body reading, or side effect happens.

## Request size limits

`readBody()` in `lib/routes/http.js` rejects bodies over 5 MB with 413
(`body too large`); the one exception is the message route with attachments,
whose limit is raised to 60 MB (`MAX_ATTACH_BODY`). Attachments themselves are
capped per file (10 MB decoded) and per message (10 files) in
`lib/attachments.js`.

## Secret handling

### OpenRouter API key

- Resolution order (server-side): `settings.json` `apiKey` →
  `OPENROUTER_API_KEY` env → `OPENROUTER_API_KEY=` line in
  `<flintRoot>/.env` (`resolveApiKey` in `lib/routes/chat.js`).
- Storage: `settings.json` is written with mode `0600` (`Store.saveSettings`,
  `lib/store.js`).
- Never returned: `GET /api/settings` returns `{ hasKey, keySource,
  defaultModel, flintRoot, skillFolders }` — no key, no preview.
  `lib/settingsSchema.js` `publicSettings` strips `apiKey` by construction;
  the settings route simply never sends it.
- Never logged: the key only ever appears in the `Authorization: Bearer`
  header of outbound upstream calls (`lib/openrouter.js`
  `streamCompletion`) and `lib/account.js` fetches.

### Connector headers and stdio env

- Storage: `connectors.json`, written mode `0600` and atomically
  (`lib/connectors.js`).
- Masking: every response runs values through `maskValue` — values under 12
  chars become `••••`, longer ones show `first4…last4`
  (`maskConnector` / `safeList` in `lib/connectors.js`). On `PUT`, a value of
  `null` keeps the stored secret, a string replaces it, an object (the masked
  preview) is ignored, a missing key deletes it (`applyHeadersUpdate`).
- Never returned raw: the browser only ever sees `{ set: true, preview }`.
- The export bundle deletes header/env values entirely
  (`stripConnector` in `lib/data.js`), and import never restores them.

### Outbound secrets

Connector headers are forwarded as-is to the configured connector only
(`headersToFetch`, `streamConnCompletion`, `lib/mcp.js` `_rpc`). Stdio env is
merged into the spawned child's environment (`lib/mcp.js` `_env()`).

## Path containment

Every route that reads a file by a user-supplied or model-supplied path must
prove the path stays inside its root, after symlink resolution.

### Skill files (`lib/skills.js`)

- `safeJoin(folder, rel)`: resolve against the realpath of the folder, then
  `realpath` the candidate, then require `real === root ||
  real.startsWith(root + path.sep)`, and refuse symlinks. Violations return
  null → the route 403s (`file not found inside skill folder`).
- `readSkillFile` enforces the 512 KB cap (413 `file too large …`).
- The skill tool `read_skill_file` accepts an absolute path only if — after
  realpath — it lies inside one of the chat's effective skill folders; else the
  tool result is `{"error":"path is outside this chat's skills"}` (`buildSkillTools`
  in `lib/skills.js`).
- `GET /api/skills/:id/file?path=REL` uses the same `readSkillFile`; the route
  lives in `lib/routes/skills.js`.
- Import (`importSkill`) walks the source without following symlinks, refuses
  any symlink outright, and enforces `≤ 2000 files` and `≤ 20 MB`.

### Attachments (`lib/attachments.js`)

- Bytes live in `dataDir/attachments/<chatId>/<uuid>`; ids are server-generated
  UUIDs, so `attachmentPath` cannot escape with `..`.
- Serving (`handleAttachmentDownload` in `server.js`): the attachment must be
  referenced by one of the chat's own messages (else 404), the stored mime is
  checked against an allow-list, the filename is sanitised (`sanitiseFilename`
  strips quotes/control chars/path separators), and every response carries
  `X-Content-Type-Options: nosniff`.

### Static files (`serveStatic` in `server.js`)

`/` and `/vendor/*` map to fixed roots; everything else resolves under
`public/` and the resolved path must stay inside its root (traversal guard).
Unknown `/vendor/*` paths are 404 rather than falling through to `public/`.

## Attachment type sniffing and safe serving

`deriveKind` in `lib/attachments.js` never trusts the client's declared type:

- `image`: mime in `{image/png, image/jpeg, image/webp, image/gif}` AND the
  bytes match the magic number.
- `pdf`: mime `application/pdf` AND bytes start `%PDF-`.
- `text`: anything else valid UTF-8 without NUL bytes, ≤ 1 MB.
- Otherwise 400 `Unsupported file type: NAME`.

Serving is mime-allow-listed: `serveMime` returns a mime from the safe set or
downgrades to `application/octet-stream`. `text/html` and `image/svg+xml` are
never served from attachments, so an uploaded "image" can never become a
script-carrying page on the app origin. `Content-Disposition: inline` plus
nosniff prevents mime sniffing.

## The sandboxed artifact preview

Assistant answers may contain HTML/SVG code blocks. The artifact panel renders
previews in `<iframe sandbox="allow-scripts" srcdoc=…>` with **no
`allow-same-origin`** and an injected strict CSP:
`default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline';
img-src data: blob:` (`CSP_META`/`srcdocFor` in `public/js/artifacts.js`).
Without `allow-same-origin`, the preview is an opaque origin: it cannot read
`localStorage` or issue credentialed requests against the app origin, and the
CSP blocks all network (including any fetch to the local API). Previews are
client-side only — there is no `/api/artifacts` route.

## Electron hardening

All in `electron/main.js` and `electron/security.js`:

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`,
  `webSecurity: true`; the preload exposes only `revealPath`, `openExternal`,
  `getVersion`, `onMenuCommand` via `contextBridge` (`electron/preload.js`,
  `electron/ipc.js`).
- Permission request handler (`installPermissionHandlers`): only `media`
  (mic, never camera — `details.mediaType === 'video'` is rejected) and
  `clipboard-sanitized-write` are ever granted, and only when the requesting
  URL is the app's own loopback origin. Everything else is denied.
- Navigation hardening (`installNavigationHardening`): `file:` and `data:`
  URLs are always blocked; in-window navigation is confined to the app origin;
  other `http(s)` URLs open in the default browser; `<webview>` attachment is
  prevented; `window.open` is denied and external URLs go through
  `shell.openExternal`.
- IPC validation (`electron/ipc.js`): `revealPath` only accepts paths that
  resolve inside the data directory (and only if they exist);
  `openExternal` only accepts `https:` plus loopback `http://127.0.0.1` /
  `http://localhost`.
- Single instance lock, render-process crash reload, and a bounded
  server shutdown (3 s cap) on quit.

## Tool-approval defaults

Connector tools default to policy `ask`: every call from a connector tool that
isn't already in `chat.allowedTools` pauses the stream and waits for an
explicit Allow/Deny/Always-allow (5-minute timeout; denial, timeout, and
stream-close all count as deny). `allow-read` only skips the prompt for tools
whose MCP annotations include `readOnlyHint: true`. `allow-all` exists but is
opt-in with a visible warning. Skill tools (`read_skill_file`,
`list_skill_files`, `search_corpus`) are read-only and never prompt. The
approval registry lives server-side per instance (`approvalRegistry` in
`lib/routes/chat.js`); the browser only ever posts a decision for a call id it
was shown in an SSE event.

## Data export and import

`exportBundle` (`lib/data.js`) strips `apiKey` from settings and header/env
values from connectors; import validates the bundle shape (`format:
flint-chat-bundle`, projects/chats arrays) and runs `stripSecrets` over every
imported record (keys matching `apiKey|token|secret|authorization|headers|…`
are dropped recursively). Destructive routes require body
`{ confirm: "DELETE" }` (400 `confirmation required: ...` otherwise).

## Known limitations

- **No authentication on the loopback port.** Any process running as the same
  user can talk to `127.0.0.1:<port>` directly (curl, another app). The
  Host/Origin/Sec-Fetch-Site checks stop browsers; they do not stop local
  processes. If you run other untrusted code on this machine, it can, at most,
  reach what the unauthenticated API exposes.
- **No TLS and no token handshake.** Traffic between the renderer and the
  server is plain HTTP on loopback. A local eavesdropper with root could read
  it; macOS loopback is otherwise not sniffable by other users.
- **`Sec-Fetch-Site` is advisory.** Old or exotic clients omit it. The
  `Host` and `Origin` checks remain the hard guarantees; robots and scripts
  that don't send those headers cannot pass `Host`, and browsers always send
  `Origin` for state-changing cross-site requests (except form GETs, which are
  blocked by `Sec-Fetch-Site` when present and are GET-only anyway).
- **The settings schema is not enforced end-to-end yet.** `lib/settingsSchema.js`
  validates the full settings surface and guarantees `publicSettings` has no
  key, but `lib/routes/settings.js` only writes `apiKey`, `defaultModel`,
  `flintRoot` and `skillFolders` today (see Status: in progress in
  ARCHITECTURE.md). Once the full schema is wired, unknown-key and range
  rejection will apply server-side.
- **Usage/account/data routes are not registered yet.** `lib/routes/usage.js`
  (incl. `/api/account` and `/api/data/*`) is written and tested but not wired
  into `lib/routes/index.js`. Applying the confirm-phrase rule and the
  no-secrets export therefore depends on that wiring landing.
- **XSS in rendered markdown is mitigated but renderer-side.** Markdown goes
  through `marked` + DOMPurify (`public/js/markdown.js`) and attachment bytes
  are served nosniffed as non-HTML, but the strongest guarantee — that a
  compromised renderer cannot do more than the local API allows — rests on the
  server-side checks above, not on the sanitizer.
- **Stdio MCP children run the user's configured command.** A connector's
  `command` is spawned with the user's environment plus the connector's env.
  The user chooses the command, but a malicious project or chat cannot change
  an existing connector's command: connectors are only written through the
  validated API, and their env values are secrets masked from the browser.
  Still, an `allow-all` connector policy plus a low-quality server is a
  meaningful risk surface; the default is `ask`.
- **The swarm bridge is a local child process.** Swarm Mode runs
  `<flintRoot>/.venv/bin/python bridge.py` via `execFile` (no shell), but the
  parent checkout's code is the user's own. The app never starts/stops daemons
  or edits `swarm/`, but a compromised page could *queue tasks* through the
  authenticated-as-nobody local API.
- **`models-cache.json` and chat JSON are unencrypted at rest** (mode 0600 via
  the store for settings/connectors only; chats and projects are written with
  default modes). FileVault is the protection for at-rest data.