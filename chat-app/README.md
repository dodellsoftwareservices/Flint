# Flint Chat

A standalone macOS chat app for any model on OpenRouter, with projects that carry reusable
context, plus a panel over the Flint swarm.

The pill at the top of the sidebar switches between the two modes:

- **Chat Mode** (speech-bubble icon, the default) — pick a model, chat with streaming
  replies, group chats into projects.
- **Swarm Mode** (`</>` icon) — watch a swarm repo and queue tasks for it.

## Run it

```sh
cd chat-app
npm install
npm start            # opens the app window
```

To get a double-clickable app:

```sh
npm run package      # → dist/Flint Chat-darwin-arm64/Flint Chat.app
```

Drag `Flint Chat.app` to `/Applications` if you like. It remembers where this Flint checkout
is, so re-run `npm run package` if you move the checkout.

`npm run serve` runs the same thing without Electron at <http://127.0.0.1:4517>.

## API key

The app uses the first key it finds:

1. a key saved in **Settings** (stored in `~/Library/Application Support/FlintChat/settings.json`, readable only by you),
2. the `OPENROUTER_API_KEY` environment variable,
3. `OPENROUTER_API_KEY=` in the Flint checkout's `.env`.

If `./setup.sh` has already been run for Flint, there is nothing to do. The key stays in the
local server process and is never sent to the page.

## Chat Mode

- **Model picker** (top right): every model OpenRouter lists, with context size and price per
  million tokens. Type to filter, tick "Free only", arrow keys and Enter to choose.
- **Projects**: a name, standing instructions, an optional default model, and text files.
  The instructions and files are sent as the system message of every chat in that project.
  Click a project to work inside it; the gear opens its settings; drop files onto that page.
- Each reply shows the model, token count and cost. **Stop** keeps the text received so far.
  **Regenerate** re-answers the last message, with a different model if you switch first.

Chats and projects are plain JSON under `~/Library/Application Support/FlintChat/`.

## Swarm Mode

Lists the repos that have a tuned config in `swarm/configs/`. For the selected repo it shows
daemon state, queue, today's request budget, spend and pacing, with Queue / Landed / Parked /
Activity tabs and a form to preview or queue a task.

It only calls `swarm/bridge.py` (`status`, `landed`, `parked`, `activity`, `task`). It does
not start or stop a daemon and does not write anything under `swarm/` itself — run
`swarm grind` / `swarm stop` from the terminal as before.

## Development

```sh
npm test             # offline; uses a mock OpenRouter
```

| Path | What it is |
| --- | --- |
| `server.js` | local HTTP server: static files + JSON API, bound to 127.0.0.1 |
| `lib/store.js` | JSON-file storage |
| `lib/openrouter.js` | model list and streaming completions |
| `lib/swarm.js` | runs `swarm/bridge.py` |
| `public/` | the UI — plain HTML/CSS/JS, no build step |
| `electron/main.js` | starts the server and opens the window |
| `SPEC.md` | the contract the code was written against |

Environment overrides: `FLINT_CHAT_DATA`, `FLINT_CHAT_PORT`, `FLINT_ROOT`, `OPENROUTER_BASE_URL`.
