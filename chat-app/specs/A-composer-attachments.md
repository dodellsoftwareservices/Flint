# Round A — new composer, attachments, capability-aware models

Builds on `SPEC.md` (still the contract for everything not changed here).

## A1. Model capabilities (backend)

`/api/models` entries gain, mapped from the OpenRouter entry:

```
inputModalities:  architecture.input_modalities  || ["text"]     (keep `modalities` as an alias of this)
outputModalities: architecture.output_modalities || ["text"]
supportsImages:   inputModalities includes "image"
supportsFiles:    inputModalities includes "file"                 (PDF input)
supportsAudio:    inputModalities includes "audio"
supportsTools:    supported_parameters includes "tools"
supportsReasoning: supported_parameters includes "reasoning"
maxOutput:        top_provider.max_completion_tokens || null
created:          created || null
```
Models whose `outputModalities` does not include `"text"` are dropped from the list.
`lib/openrouter.js` exports `getModel(id, {openrouterBase, dataDir})` → the mapped entry or
`null` (uses the same cache as the list; never throws).

## A2. Attachments on messages (backend)

`Message` gains `attachments: [Attachment]` (omitted when empty).

```
Attachment = { id, kind: "image"|"text"|"pdf", name, mime, bytes, dataFile }   // as stored and as returned
```
The bytes live on disk, not in the chat JSON: `dataDir/attachments/<chatId>/<attachmentId>`
(raw bytes). `dataFile` is that file's basename. Deleting a chat deletes its attachment
directory; deleting messages deletes their attachment files.

```
POST /api/chats/:id/messages   { content, model?, attachments?: [ { name, mime, dataBase64 } ] }
GET  /api/chats/:id/attachments/:attachmentId    → the raw bytes with the stored mime as Content-Type,
        `Content-Disposition: inline; filename="..."` (filename sanitised), `X-Content-Type-Options: nosniff`.
        Never serve as text/html or image/svg+xml: any mime not in the allow-list below is sent as application/octet-stream.
```
Rules (each violation → 400 with a clear `error`, nothing persisted):
- At most 10 attachments per message; each ≤ 10 MB decoded; the JSON body limit for this
  one route is raised to 60 MB.
- `kind` is derived by the server, never trusted from the client:
  - `image`: mime is `image/png`, `image/jpeg`, `image/webp` or `image/gif` AND the bytes
    start with the matching magic number.
  - `pdf`: mime `application/pdf` and bytes start with `%PDF-`.
  - `text`: anything else whose bytes are valid UTF-8 with no NUL byte, ≤ 1 MB.
  - otherwise 400 `Unsupported file type: NAME`.
- `content` may be empty when there is at least one attachment.
- Capability check against the model that will answer (A1): images require
  `supportsImages`, pdf requires `supportsFiles`; else 400
  `MODEL cannot read images` / `MODEL cannot read PDF files`. If the model is unknown to the
  list (e.g. list unavailable), allow it.

Upstream message building — a user message with attachments becomes a content array:
```
[ { type:"text", text: CONTENT + for each text attachment "\n\n<attachment name=\"NAME\">\nTEXT\n</attachment>" },
  { type:"image_url", image_url:{ url:"data:MIME;base64,..." } },          // one per image
  { type:"file", file:{ filename: NAME, file_data:"data:application/pdf;base64,..." } } ]   // one per pdf
```
Messages without attachments stay plain strings. When replaying history to a model that
lacks the capability (the user switched models mid-chat), image/pdf parts are replaced by a
text part `[image omitted: NAME — this model cannot read images]` instead of failing.
The `start` SSE event's `userMessage` includes `attachments` (metadata only).

Project files (`POST /api/projects/:id/files`) are unchanged (text only) in this round.

## A3. The composer (frontend) — copy the template exactly

The composer is one rounded card, centred in the 780px column, pinned to the bottom:

```
┌──────────────────────────────────────────────────────────────┐
│ [attachment chips, only when there are attachments]           │
│ I need you to…                    (auto-growing textarea)     │
│                                                              │
│ [+]                                        [mic][⌄]   [ ↑ ]  │
└──────────────────────────────────────────────────────────────┘
  [stack icon]                                     Model name ⌄
```

- Card: `background:#30302e; border:1px solid #3d3d3a; border-radius:16px; padding:14px 14px 10px`.
  On focus-within the border becomes `#55554f`. No outline on the textarea; textarea is
  transparent, 15px, line-height 1.5, min-height 48px, max-height 40vh, placeholder
  `How can I help?` in `#8a8984`.
- Bottom row inside the card, 32px tall:
  - left: **`+` button** (28×28, round, transparent, icon `#c9c7c0`, hover background `#3d3d3a`).
  - right group: **mic button** (same style) immediately followed by a tiny **chevron** button
    (16px wide), then 10px gap, then the **send button**: 32×32, `border-radius:9px`,
    `background:#8f8e89` with a dark `#262624` up-arrow when the composer is empty/disabled,
    `background:#f2f1ee` when there is something to send, and a square "stop" glyph while streaming.
- Row under the card (outside it, 8px below, same width, 28px tall):
  - left: **stack icon button** (two stacked rounded rectangles, outline, 16px) — opens the
    **Context popover** (A5).
  - right: the **model name** as plain text button (`#c9c7c0`, 13px, small chevron) — this IS
    the model picker now; its popover opens **upward**, right-aligned. Remove the model
    picker from the top header.
- All icons inline SVG, stroke 1.6, 16px, `currentColor`. Every button has `title` and `aria-label`.
- The empty state (no messages) centres the composer vertically in the pane with a greeting
  line above it (`Flint Chat`, 28px, weight 500) — like Claude's new-chat screen. Once there
  are messages the composer sits at the bottom.

## A4. Attaching (frontend)

- `+` opens a small menu: **Add files or photos** (hidden `<input type=file multiple>`),
  **Add project file…** only when the chat is in a project (jumps to the project page).
- Also: paste images/files into the textarea, and drag-and-drop anywhere on the chat pane
  (show a dashed full-pane drop overlay while dragging).
- Each pending attachment is a chip above the textarea: images show a 56×56 thumbnail
  (object URL), other files show a file icon + name + size; each has an × to remove.
- **Capability gating** using the current model's flags from `/api/models`:
  - If the model lacks `supportsImages`: the file input's `accept` excludes images; pasted /
    dropped images are refused with a toast `MODEL NAME can't read images — pick a vision
    model`; an already-attached image chip turns red with that tooltip and Send is disabled
    until it is removed or the model is changed. The `+` menu shows a dim line
    `Images: not supported by this model` / `Images: supported`. Same idea for PDF with `supportsFiles`.
  - The model picker rows show small capability badges: `vision`, `files`, `tools`,
    `reasoning`; and the picker has a filter row of toggle chips: `Free` · `Vision` · `Tools` · `Reasoning`.
- Sending posts `attachments` as base64. In the transcript, user messages show image
  attachments as thumbnails (max 240px, click → full-size lightbox overlay; `src` is the
  `/api/chats/:id/attachments/:aid` URL) and other files as chips.
- The CSP `img-src` must allow `'self' data: blob:`.

## A5. Context popover (stack icon)

A popover opening upward, 320px wide, three sections (later rounds add to it):
- **Project** — a select: `No project` + all projects. Changing it does
  `PUT /api/chats/:id {projectId}` (or sets it for the next new chat). Under it a dim summary
  `N files · ~T tokens` for the chosen project and a link-style button `Open project`.
- **Skills** — placeholder text `No skills yet` (Round B fills this).
- **Connectors** — placeholder text `No connectors yet` (Round C fills this).
When the chat has a project, the stack icon shows a small accent dot.

## A6. Mic

The mic button and its chevron are present and styled, but in this round both are
`disabled` with `title="Voice input — coming soon"`. Do not request microphone permission.

## A7. Code structure (do this FIRST, before A3–A6)

`public/app.js` is too big to keep growing. Split it into plain ES modules under
`public/js/` loaded by a single `<script type="module" src="/js/main.js">`:
`state.js` (shared state + tiny pub/sub), `api.js`, `util.js` (formatters, `el()` DOM helper,
toast), `markdown.js`, `models.js` (list, capabilities, picker), `chat.js` (messages,
streaming), `composer.js`, `attachments.js`, `sidebar.js`, `projects.js`, `settings.js`,
`swarm.js`, `mode.js`, `main.js`. Vendor scripts stay classic `<script>` tags before it.
Behaviour must be unchanged by the split. Delete `public/app.js` afterwards.
The server must serve `.js` under `/js/` (it already serves any file in `public/`).

Similarly the backend moves attachment logic into `lib/attachments.js` and the upstream
message builder into `lib/messages.js`; `server.js` should get smaller, not bigger.

## A8. End-to-end UI test harness

`npm run e2e` → `node test/e2e/run.js`:
1. starts the mock OpenRouter from `test/helpers.js` and the app server (`port: 0`, temp
   `dataDir`, temp `flintRoot`, `openrouterBase` → mock, and a fake key saved via `PUT /api/settings`);
2. spawns Electron (`node_modules/.bin/electron test/e2e/driver.js`) with
   `ELECTRON_RUN_AS_NODE` removed from the environment, passing the URL and an output dir
   in env vars; the driver opens an offscreen `BrowserWindow` (`show:false`,
   `webPreferences:{offscreen:true}`), sets its own temp `userData` dir, runs the scenario
   steps with `webContents.executeJavaScript`, saves a PNG per step to
   `test/e2e/out/` (git-ignored) and writes `result.json` `{ passed, failed:[{step,error}], consoleErrors:[] }`;
3. `run.js` prints a summary and exits non-zero if any step failed or the page logged any
   console error (ignore Electron's own "Electron Security Warning" lines).

The mock must list at least: a text-only free model, a vision+tools model, a files model.
Scenario for this round: page loads with no console errors → mode switch toggles both ways
→ new chat → open model picker, filter, pick the vision model → type and send → assistant
text appears and matches the mock's reply → attach a PNG (inject a `File` through the
attach module's public function) → chip appears → send → transcript shows a thumbnail →
switch to the text-only model, attach a PNG → refusal toast appears and no chip is added →
create a project, open the Context popover, assign the chat to it.
`npm test` stays offline unit/API tests only and must not launch Electron.
