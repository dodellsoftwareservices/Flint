# Round B — Skills (loadable, per project) and the tool loop

Builds on `SPEC.md` and `specs/A-composer-attachments.md`.

## B1. What a skill is

A skill is a folder containing `SKILL.md`: YAML-ish frontmatter with `name` and
`description` (single-line `key: value` pairs between `---` lines; parse by hand, no YAML
library), then a Markdown body. The folder may hold more files (`references/…`) that the
body links to with relative links. This is the format already used by the MIT corpus at
`<corpusRoot>/MIT OCW Courses/agent-skills/<skill>/SKILL.md` (32 of them on this machine).

Skills come from **skill sources** — directories whose immediate children are skill folders:
- the built-in **Library**: `dataDir/skills/` (skills the user writes or imports in the app; always present, writable);
- extra **folders** listed in settings `skillFolders: [absolutePath]` (read-only to the app).
  On first run, if `settings.skillFolders` is undefined, auto-add
  `<corpusRoot>/MIT OCW Courses/agent-skills` when that directory exists, where `corpusRoot` =
  env `FLINT_CORPUS_ROOT` or `~/Documents/flint-training`.

Skill id = `<sourceIndex>:<folderName>` is fragile; instead use
`id = sha256(realpath of the skill folder).slice(0,16)` (hex). The server keeps an in-memory
map id → folder, rebuilt on each list call (cheap: one `readdir` per source + reading only
the first 4 KB of each SKILL.md for frontmatter).

## B2. API (`lib/skills.js`, routes in `lib/routes/skills.js`)

```
Skill = { id, name, description, source: "library"|"folder", sourceLabel, folder, editable: bool,
          bytes (SKILL.md size), fileCount (files under the folder, capped count at 2000) }

GET    /api/skills                         → { skills: [Skill], sources: [ { path, label, kind, count, exists } ] }
GET    /api/skills/:id                     → { skill: Skill + { body (Markdown after frontmatter), files: [relative paths, max 500, sorted] } }
POST   /api/skills   { name, description, body }      → 201 { skill }   creates dataDir/skills/<slug>/SKILL.md
PUT    /api/skills/:id   { name?, description?, body? } → { skill }      library skills only (403 for folder skills)
DELETE /api/skills/:id                     → { ok:true }                 library skills only (403 otherwise)
POST   /api/skills/import   { path }       → 201 { skill }   copies an existing skill folder (must contain SKILL.md;
                                              total ≤ 20 MB, ≤ 2000 files, no symlinks followed) into the library
GET    /api/skills/:id/file?path=REL       → { path, content }   text file inside the skill folder, ≤ 512 KB (413 beyond);
                                              REL must resolve (after realpath) inside the skill folder → else 403
PUT    /api/settings   { skillFolders: [paths] }      → each must be an existing absolute directory (400 otherwise)
```
`name`: 1–64 chars; slug = lowercase, non `[a-z0-9]` → `-`, collapsed; 409 if the slug exists.

## B3. Attaching skills

- `Project` gains `skills: [skillId]`; `PUT /api/projects/:id { skills }` (unknown ids → 400).
- `Chat` gains `skills: [skillId]` for chats without a project or for extra per-chat skills;
  `PUT /api/chats/:id { skills }`.
- Effective skills of a chat = project.skills ∪ chat.skills, de-duplicated, ignoring ids that
  no longer resolve (list them in the `start` SSE event as `missingSkills: [id]`).

## B4. How skills reach the model

System message order: project instructions → project files → **skills block** → tools hint.

Skills block, per effective skill:
```
<skill name="NAME" id="ID">
DESCRIPTION

BODY                      ← full SKILL.md body
</skill>
```
Budget: the skills block is capped at 60 000 characters in total; when over, later skills
are included as name + description only, with the line
`(body not loaded — call read_skill_file to read it)` / or `(body omitted for size)` when the model has no tools.

**Tools** (only when the answering model has `supportsTools`): the request carries OpenAI-style
`tools` and the server runs a **tool loop** (B5). Skill tools:

```
list_skill_files({ skill })                 → up to 300 relative paths of that skill
read_skill_file({ skill, path, offset?, limit? })   → text, default limit 12 000 chars, hard cap 30 000; says "…truncated, N more chars" when cut
search_corpus({ query, k? })                → only offered when <flintRoot>/swarm/mit_corpus.py exists AND at least one effective
                                              skill lives under a corpus folder (its folder path contains "/agent-skills/").
                                              Runs  <flintRoot>/.venv/bin/python <flintRoot>/swarm/mit_corpus.py QUERY -k K --json
                                              (execFile, 30 s timeout, k clamped 1..8) and returns for each hit:
                                              course, lecture, heading, path, and text (cut to 1 400 chars).
```
`skill` accepts the skill's id or its exact name (among the chat's effective skills only).
`read_skill_file` also accepts an absolute `path` if — after realpath — it lies inside one of
the effective skills' folders (corpus search hits return absolute paths). Anything else is
refused with a tool result `{"error":"path is outside this chat's skills"}` (never a thrown 500).
Relative Markdown links in a SKILL.md resolve against its folder, so the tools hint appended to
the system message says:
`Skills may link to files with relative paths. Use read_skill_file to open them when needed; do not guess their contents.`

Models without `supportsTools` just get the skills block (no tools, no hint).

## B5. The tool loop (`lib/toolloop.js`) — generic, Round C plugs connector tools into it

`handleStream` becomes: build messages → `runToolLoop({ model, messages, tools, executeTool, signal, emit })`.

- Call upstream with `stream:true` and `tools`. Accumulate streamed `delta.tool_calls`
  (they arrive in fragments keyed by `index`: `id`, `function.name`, `function.arguments` pieces — concatenate).
- When a turn finishes with tool calls (`finish_reason: "tool_calls"` or any accumulated calls):
  append the assistant message `{ role:"assistant", content: text||null, tool_calls:[…] }`,
  execute each call (sequentially), append `{ role:"tool", tool_call_id, content: JSON or text result (cut to 30 000 chars) }`,
  and call upstream again. At most **8** rounds; on the 9th, call once more with `tool_choice:"none"`.
- Bad JSON arguments → tool result `{"error":"invalid arguments: …"}` (the loop continues).
- A tool that throws → tool result `{"error": message}`.
- SSE events added: `tool_call` `{ id, name, arguments (parsed object or raw string) }` when a call
  starts executing, `tool_result` `{ id, name, ok: bool, summary (first 300 chars), ms }` when it ends.
  `delta` text from every round is concatenated into the one assistant message.
- The saved assistant `Message` gains `toolCalls: [ { id, name, arguments, ok, summary, ms } ]`
  (omitted when empty). The intermediate tool messages are NOT stored in the chat; on later
  turns history is just user/assistant text (keeps history portable across models).
- `usage` is summed across rounds (tokens and cost).
- Client abort stops the loop between and during rounds; partial text is saved (existing rule).

## B6. Frontend

- **Skills page** (new sidebar entry "Skills" under Projects, opens in the main pane): the
  sources with counts (and an "Add folder…" text field for a path + Remove buttons for extra
  folders), a search box, and the skill list grouped by source — name, description (2 lines),
  size. Click a skill → detail: description, rendered body, file list (click a file → view
  its text in a side panel via `/api/skills/:id/file`). Library skills have Edit / Delete;
  folder skills have "Copy to library" (uses `/api/skills/import`). "New skill" opens a form
  (name, description, body textarea with a starter template).
- **Project page**: a **Skills** section — chips of attached skills with ×, and an "Add
  skill" picker (searchable list with checkboxes). Shows the combined size as tokens
  (chars/4) next to the existing context-size line, and a warning when over the 60k budget.
- **Context popover → Skills** (replaces the placeholder): the project's skills listed as
  locked chips ("from project"), plus per-chat skills with checkboxes from a searchable list.
  The stack icon shows a count badge of effective skills.
- **Transcript**: tool activity renders as a compact collapsible row above the assistant
  text: `▸ Used read_skill_file · references/teachings.md · 120 ms` (one row per call, a
  spinner while running, red when `ok:false`; expanding shows arguments and the summary).
  Rows come from the live `tool_call`/`tool_result` events and from `message.toolCalls` on reload.
- If the model lacks `supportsTools` and the chat has skills, show a dim one-line note under
  the composer: `This model can't call tools — skills are loaded as text only.`

## B7. Tests

Unit/API (offline): frontmatter parsing (quotes, colons in values, missing frontmatter →
name = folder name); list from two sources; id stability; CRUD on library skills; 403 on
editing folder skills; import copies and refuses a folder without SKILL.md; file read path
traversal (`../`, absolute outside, symlink escaping) → 403; attach to project/chat +
unknown id 400; system message contains the skills block in the right order and respects
the 60k budget; tool loop against the mock (mock model `tool-model` first streams a
fragmented `read_skill_file` tool call, then, when it sees a `tool` message, streams text):
assert events order `start, tool_call, tool_result, delta…, done`, the saved `toolCalls`,
that the mock's second request contained the tool result with the file text, the 8-round
cap (mock model `loop-model` always calls a tool), invalid-arguments handling, and that a
model without `supportsTools` gets no `tools` in its request.
E2E scenario additions: create a library skill → attach it to a project → chat in that
project with `tool-model` → a tool row appears and the reply renders.
