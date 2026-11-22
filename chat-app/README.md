# Flint Chat

A desktop chat app for macOS that talks to any model on OpenRouter, organises work into
projects with reusable context, loads skills and MCP connectors on demand, meters what you
spend, and doubles as a control room for the [Flint coding swarm](../README.md).

It is one Electron window over a small local server. The server has no runtime
dependencies, the UI has no framework and no build step, and the whole thing is covered by
217 API tests and a scripted end-to-end run of the real window.

![A conversation in Flint Chat](docs/screenshots/chat-conversation.png)

## What it does

| Area | What you get |
| --- | --- |
| **Models** | Every model OpenRouter lists, searchable, with context size, price and capability badges. Local models from any OpenAI-compatible server (Ollama, LM Studio) appear in the same picker. |
| **Chat** | Streaming replies, stop that keeps the partial answer, regenerate, edit and resend, search across chats, star, archive, duplicate, export to Markdown or JSON. |
| **Attachments** | Images, PDFs and text files on a message. The app knows which models can read what and disables what the current model cannot take. |
| **Projects** | Standing instructions, context files, a default model and a budget per project, grouped into folders. |
| **Skills** | Folders with a `SKILL.md`. Attach them to a project or a single chat. Models that support tools read a skill's reference files on demand; others get the skill as text. |
| **Connectors** | MCP servers over HTTP or as local commands, OpenAI-compatible endpoints, and plain health checks. Each has a connection test that says exactly what failed. |
| **Tool approval** | A model's call to a connector tool waits for you by default. Allow once, allow for the chat, or deny. |
| **Compare** | One prompt, two to four models, answers streaming side by side with time and cost. |
| **Usage** | A ledger of every model call, and a dashboard over it: spend, tokens, latency, by model and by project, with monthly budgets and a hard stop. |
| **Swarm Mode** | Status, queue, landed and parked work, live activity and reports for a Flint swarm repo, plus a plain-words form that drafts a work order. |

<table>
<tr>
<td><img src="docs/screenshots/usage.png" alt="Usage dashboard"></td>
<td><img src="docs/screenshots/connectors.png" alt="Connectors with connection status"></td>
</tr>
<tr>
<td><img src="docs/screenshots/model-picker.png" alt="Model picker with capability badges"></td>
<td><img src="docs/screenshots/compare.png" alt="Comparing two models"></td>
</tr>
</table>

The screenshots are generated from synthetic demo data by `scripts/screenshots/`.

## Run it

Requires macOS, Node.js 24 and an OpenRouter API key.

```sh
cd chat-app
npm install
npm start              # opens the app window
npm run install-app    # builds Flint Chat.app, copies it to /Applications, pins it to the Dock
```

The app finds your key in Settings, then the `OPENROUTER_API_KEY` environment variable, then
the Flint checkout's `.env`. The key stays in the local server process and is never sent to
the page.

[GUIDE.md](GUIDE.md) covers every screen.

## How it is built

```
Electron main ──starts──▶ local HTTP server (127.0.0.1) ◀──fetch / SSE── UI (plain ES modules)
                                │
                                ├── OpenRouter, or a local OpenAI-compatible server
                                ├── MCP servers (HTTP, or child processes over stdio)
                                ├── JSON files in ~/Library/Application Support/FlintChat
                                └── swarm/bridge.py for Swarm Mode
```

| Part | Size | Notes |
| --- | --- | --- |
| Server (`server.js`, `lib/`) | 7,900 lines | Node built-ins only: `node:http`, `fetch`, `child_process`. |
| UI (`public/`) | 12,000 lines of JS, 4,200 of CSS | Browser ES modules. Three vendored libraries: `marked`, `DOMPurify`, `highlight.js`. |
| Desktop shell (`electron/`) | 650 lines | Sandboxed renderer, a four-function preload bridge. |
| Tests (`test/`) | 6,300 lines | 217 API tests against mock OpenRouter and mock MCP servers, and a 19-step end-to-end run. |

A few decisions worth a look:

- **A local server instead of IPC for everything.** The same code runs in Electron and in a
  browser tab (`npm run serve`), and every feature is testable over HTTP without a window.
- **A localhost server is still an attack surface.** Any web page you visit can send
  requests to `127.0.0.1`. Every request is checked for `Host`, `Origin` and
  `Sec-Fetch-Site`, which stops DNS rebinding and cross-site requests, including bare image
  and form requests. See [docs/SECURITY.md](docs/SECURITY.md).
- **The server decides what a file is.** Attachment types come from the bytes, not the
  browser's claim, and are served back with a safe content type.
- **Tools ask first.** The tool loop is generic: skills and connectors register tools into
  it, and connector tools pass through an approval gate whose default is "ask".
- **One rule for one open view.** Pages and popovers are each owned by their own module; a
  single observer enforces that only one of each is visible, instead of every caller
  remembering to close the others.
- **Metering is append-only.** Each model call writes one JSON line. The dashboard, budgets
  and exports are all computed from that file.

More: [architecture](docs/ARCHITECTURE.md) · [HTTP API](docs/API.md) ·
[security](docs/SECURITY.md) · [testing](docs/TESTING.md) · [changelog](CHANGELOG.md).

## Tests

```sh
npm test       # 217 API tests, offline
npm run e2e    # drives the real window against mock servers
```

Both run without network access or an API key. CI runs the API tests and a module check on
every push (`.github/workflows/flint-chat.yml`).

## How it was written

The code was written by a low-cost model (DeepSeek, through a terminal harness) working
from written specifications, and reviewed and corrected by a stronger one (Claude). The
specifications are in [`specs/`](specs/) and [`SPEC.md`](SPEC.md). Each round had a
contract, an explicit list of files a worker could touch, and tests that had to pass
before the next round began. The review pass is where most of the security work came
from: the request-origin checks, saving a partial reply when you press Stop, and limiting
the swarm panel to known repositories all started as review findings.

## Not implemented yet

- Branch history for edited or regenerated messages.
- Titles written by a model. A chat's title is the start of its first message.
- Custom response styles.
- Images and PDFs as project files. They can be attached to messages.
- Windows and Linux builds. The app is developed and packaged for macOS.

## License

MIT, as for the rest of the repository. See [LICENSE](../LICENSE).
