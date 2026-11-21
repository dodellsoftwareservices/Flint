# Round D — the rest of what a Claude-style app does

Builds on `SPEC.md` and rounds A–C. Split into three independent packets.

## D1. Conversation tools

Backend:
- **Edit & resend**: `POST /api/chats/:id/messages/:messageId/edit { content, model? }` →
  SSE stream. `messageId` must be a user message; the server truncates the chat at that
  message, replaces its content (attachments are kept) and answers again.
- **Branching without losing history**: before truncating (edit, regenerate, delete-from),
  the removed tail is saved to `chat.branches: [ { id, at, fromMessageId, messages:[…] } ]`
  (keep the newest 20). `POST /api/chats/:id/branches/:branchId/restore` swaps the current
  tail with that branch.
- **Star / archive**: `Chat.starred: bool`, `Chat.archived: bool` via `PUT /api/chats/:id`.
  `GET /api/chats` hides archived unless `?archived=1`; starred sort first.
- **Search**: `GET /api/search?q=TEXT[&projectId=]` → `{ results: [ { chatId, title, projectId,
  messageId, role, snippet (±60 chars around the match), at } ] }`, case-insensitive substring over titles
  and message text, newest first, max 50. Empty `q` → 400.
- **Export**: `GET /api/chats/:id/export?format=md|json` → a download
  (`Content-Disposition: attachment`). Markdown: title, model, then `## You` / `## Assistant
  (model)` sections, attachments listed by name, tool calls as a bullet list.
- **Auto title**: after the first assistant reply of a chat whose title was auto-set from
  the first message, ask the settings `titleModel` (default: the chat's model) for a ≤6-word
  title (non-streaming, `max_tokens: 20`, 15 s timeout; strip quotes/punctuation; on any failure keep the
  existing title). Emit SSE `title` `{ title }` before `done`. Setting `autoTitle: bool` (default true).
- **Move**: `PUT /api/chats/:id { projectId }` already exists; add `POST /api/chats/:id/duplicate`.

Frontend:
- Hover actions on messages: Copy · Edit (user) · Retry with… (assistant: a small model menu) · Delete from here.
  Editing turns the bubble into a textarea with Save & send / Cancel.
- A `‹ 2 / 3 ›` branch switcher under a message that has alternates.
- Chat list: right-click / `⋯` menu — Rename, Star, Move to project ▸, Duplicate, Export ▸, Archive, Delete.
  Starred section on top; an "Archived" link at the bottom of the list.
- **Search**: `⌘K` opens a centred command palette: type to search chats/messages
  (debounced 150 ms), ↑↓ + Enter opens the chat scrolled to the match (flash-highlight it).
  With empty input it lists actions: New chat, New project, Switch mode, Settings, Skills, Connectors.
- Shortcuts: `⌘N` new chat, `⌘K` palette, `⌘,` settings, `⌘⇧S` toggle sidebar, `⌘/` focus
  composer, `Esc` stop streaming / close popovers, `↑` in an empty composer edits your last message.
  A "Keyboard shortcuts" sheet from the Help menu / `?` button lists them.
- Collapsible sidebar (state remembered).

## D2. Generation controls ("lab")

Backend: `Chat.params` and `Project.params` (chat overrides project overrides settings
`defaultParams`): `{ temperature?, top_p?, max_tokens?, seed?, reasoning?: "off"|"low"|"medium"|"high",
webSearch?: bool, systemPrompt?: string, style?: styleId }`. Only defined values are sent
upstream. `reasoning` → `reasoning: { effort }` (omitted when "off" or when the model lacks
`supportsReasoning`). `webSearch` → `plugins: [ { id: "web" } ]` (OpenRouter models only);
URL citations in the upstream `annotations` are collected into `message.citations: [ { url, title } ]`
and sent in `done`. Validation: temperature 0–2, top_p 0–1, max_tokens 1–200000, seed integer.
- **Profile**: settings `profile: { name, about, responseStyle }` — when non-empty, a first
  system paragraph `About the user: …`.
- **Styles**: `GET/POST/PUT/DELETE /api/styles`; built-ins (read-only): Normal, Concise,
  Explanatory, Formal; custom `{ id, name, prompt }`. The chosen style's prompt is appended
  to the system message.
- **Reasoning text** is saved on the message as `reasoning` (cut to 100 000 chars).
- **Compare**: `POST /api/compare { content, models: [2..4 ids], projectId?, params? }` → one SSE
  stream multiplexing events tagged with `model` (`start`, `delta`, `reasoning`, `done`, `error` per model, then a final
  `all_done`), calling the models in parallel; nothing is persisted. `POST /api/compare/keep
  { content, model, text, projectId? }` creates a normal chat from one column.
- **Usage**: `GET /api/usage?days=30` → totals and per-day / per-model tokens and cost
  summed from saved messages.

Frontend:
- Composer `+` menu gains toggles: **Web search**, **Extended thinking** (a level submenu,
  disabled with a reason when the model lacks `supportsReasoning`), **Style ▸**. Active
  toggles show as small pills in the composer's bottom row next to `+`, each removable.
- Context popover gains **Parameters**: sliders/inputs for temperature, top-p, max tokens,
  seed, and a per-chat system prompt box; "Reset to defaults".
- "Thinking" block: shows a live elapsed timer while reasoning streams, collapses to
  `Thought for 12 s` afterwards; persisted reasoning is shown on reload.
- Citations render as numbered source chips under the reply (open in the browser).
- **Compare view** (sidebar entry "Compare", also `⌘⇧C`): pick 2–4 models (chips with the
  picker), one shared composer, columns streaming side by side with per-column time to
  first token, total time, tokens, cost; "Keep this one" turns a column into a chat.
- **Settings** becomes a full page with sections: General (profile, default model, auto
  title, title model), API key, Defaults (params), Styles (editor), Skills folders, Data
  (open data folder, export everything as one JSON, usage summary table), About.

## D3. Artifacts, voice, polish

- **Artifacts**: fenced code blocks tagged `html`, `svg`, `mermaid` (skip mermaid unless a
  local copy is vendored), or any code block over 25 lines get an "Open" button → a right-hand
  side panel (resizable, 45% width) with tabs **Preview** (html/svg only) and **Code**, plus
  Copy / Download / close; a version dropdown when the same chat produced several artifacts.
  Preview runs in `<iframe sandbox="allow-scripts" srcdoc=…>` with **no**
  `allow-same-origin`, and a CSP meta injected into the srcdoc:
  `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:`
  so previews cannot call the local API or the network. The app page's own CSP gains `frame-src 'self' data: blob:` as needed.
- **Voice input** (the mic): the chevron opens a menu of input devices (`enumerateDevices`)
  and "Transcription model" (models with `supportsAudio`; remembered). Clicking the mic
  records (button turns red with a timer; click again to stop; `Esc` cancels); the recording
  is converted to 16 kHz mono WAV in the browser (`AudioContext.decodeAudioData` → PCM16) and
  sent to `POST /api/transcribe { audioBase64, format: "wav", model }`, which asks that model
  (content parts: a text part `Transcribe this audio verbatim. Output only the transcript.` and
  `{ type:"input_audio", input_audio:{ data, format } }`), 60 s timeout, ≤ 25 MB. The
  transcript is inserted at the cursor. If no audio-capable model exists or the mic is
  denied, the button is disabled with the reason as its tooltip. Electron: grant only the
  `media` permission and only to the app's own origin
  (`session.setPermissionRequestHandler`); the packaged app needs
  `NSMicrophoneUsageDescription` (packager `--usage-description`/`extendInfo`).
- **Project knowledge, richer**: project files accept images and PDFs too (stored like
  attachments; sent as content parts on the first user turn only when the model supports
  them, otherwise listed as omitted); a per-file enable toggle; a context meter bar on the
  project page (project context tokens vs the model's `context_length`), turning blue-grey > 50%
  and soft red > 90%; project "folders": `Project.group: string` — the sidebar groups projects under
  collapsible group headers, with drag-and-drop to move a project between groups and chats
  between projects.
- **Polish**: light theme + "match system" (CSS variables; setting in General); message
  timestamps on hover; smooth streaming cursor; code blocks show the language label and a
  wrap toggle; LaTeX rendering only if a local KaTeX is vendored (otherwise leave as text);
  empty states with a one-line hint everywhere; all destructive actions use an in-app
  confirm dialog instead of `confirm()`; toasts for every failed request with the server's
  `error` text; window title = chat title; app icon for the packaged app.

## Colour rule (applies to every round)

The owner does not want **yellow, amber or orange** anywhere in the UI. The accent is
neutral (the template's off-white `#f2f1ee` on dark; primary buttons are off-white with dark
text), links and focus rings are a light blue `#8ab4f8`, success is green `#5fb37c`, and
errors / warnings / destructive actions are a readable soft red `#e5736b`. Remove the
existing amber accent (`--accent` and any orange/yellow literals) from `public/styles.css`.
