# Round E — Settings boards, account, and the usage / metering dashboard

Builds on rounds A–D. This is what a reviewer opens first after the chat itself, so it has
to look finished: consistent cards, real numbers, empty states, no dead buttons.

## E1. Metering backend (`lib/usage.js`, routes `lib/routes/usage.js`)

Every model call is appended to a ledger, one JSON object per line, in
`dataDir/usage/YYYY-MM.jsonl` (append-only; a write failure never fails the chat):

```
{ at, kind: "chat"|"regenerate"|"edit"|"compare"|"title"|"transcribe", chatId, projectId, model, provider,
  promptTokens, completionTokens, reasoningTokens, totalTokens, cost (USD, number), costSource: "provider"|"estimated"|"free",
  ms (wall time), ttftMs (time to first token), toolCalls: number, ok: bool, error?: string }
```
When upstream sends no `usage.cost`, estimate it from the model's per-million prices
(`costSource:"estimated"`); connector (local) models are `cost: 0, costSource: "free"`.
On first run, backfill the ledger once from existing saved messages that have `usage`
(mark with `backfilled: true`), then write `dataDir/usage/.backfilled`.

```
GET /api/usage/summary?from=YYYY-MM-DD&to=YYYY-MM-DD[&projectId=][&model=]
  → { range, totals: { requests, promptTokens, completionTokens, totalTokens, cost, errors, avgMs, avgTtftMs },
      previous: { …same totals for the equally long period just before… },
      byDay:    [ { date, requests, totalTokens, cost } ]            // every day in range, zero-filled
      byModel:  [ { model, provider, requests, totalTokens, cost, avgMs, errorRate } ]   // by cost desc
      byProject:[ { projectId, name, requests, totalTokens, cost } ]
      byKind:   [ { kind, requests, cost } ]
      topChats: [ { chatId, title, requests, totalTokens, cost } ]  // top 10 by cost }
GET /api/usage/events?limit=100&before=ISO     → { events: [ledger rows, newest first], nextBefore }
GET /api/usage/export?from=&to=&format=csv|json → a download
GET /api/account                                 → OpenRouter account, fetched live with the key and cached 60 s:
     { ok, label, isFreeTier, limit, limitRemaining, usage, usageDaily, usageWeekly, usageMonthly,   // from GET <base>/key  (field names: data.label, data.is_free_tier, data.limit, data.limit_remaining, data.usage, data.usage_daily, data.usage_weekly, data.usage_monthly — tolerate any being absent)
       credits: { total, used, remaining } | null,                                                     // from GET <base>/credits (data.total_credits, data.total_usage); null if that call fails or is forbidden
       rateLimit: { requests, interval } | null, fetchedAt, error? }
```
Default range = the last 30 days. Dates are local-time days. Invalid ranges → 400; a range
longer than 366 days → 400.

**Budgets**: settings `budget: { monthlyUsd: number|null, warnAt: 0.8, hardStop: bool }`.
`GET /api/usage/summary` adds `budget: { monthlyUsd, spentThisMonth, fraction, state: "ok"|"warn"|"over" }`.
When `hardStop` is true and the month is over budget, chat/compare/transcribe requests
with a paid model answer 402 `{ error: "Monthly budget of $X reached — raise it in Settings → Usage, or pick a free model" }`
(free and local models still work). Per-project `Project.budgetUsd` works the same way for that project's chats.

## E2. Usage dashboard (frontend, sidebar nav "Usage")

One scrolling page. Read the numbers from E1 only — no invented data; every card has a
proper empty state ("No usage in this period yet").

1. **Header row**: title, a range control (7d · 30d · 90d · This month · Custom…), filters
   (project, model), Export (CSV / JSON), Refresh.
2. **KPI tiles** (4 across, wrapping): Spend · Requests · Tokens (in/out split underneath) ·
   Avg response time (with time-to-first-token underneath). Each shows the value, and a small
   delta vs the previous period (`▲ 12%` / `▼ 4%`; for spend and latency down is good).
   Deltas use text + arrow, never colour alone.
3. **Budget card** (only when a monthly budget is set): a horizontal meter — spent / budget,
   projected month-end spend (linear), state label. Otherwise a quiet "Set a monthly budget" link.
4. **OpenRouter account card** from `/api/account`: key label, tier (Free tier / Paid),
   credits remaining of total as a meter, usage today / this week / this month, rate limit;
   an error state that says exactly what failed ("No API key set", "OpenRouter returned 401").
5. **Spend over time**: a bar chart, one bar per day (weekly bars when the range > 60 days),
   with a segmented toggle Spend · Tokens · Requests. Hover/focus a bar → tooltip with the
   date and exact value. Axis: 3–4 horizontal gridlines with labels, first/last date labels.
6. **By model**: a table sorted by spend — model, provider, requests, tokens, spend, share
   (an inline bar), avg time, error rate. Click a header to sort. Top 8 + "Show all".
7. **By project** and **By kind**: two compact horizontal-bar lists side by side.
8. **Top chats**: list of the 10 most expensive chats (click opens the chat).
9. **Recent requests**: a paged table from `/api/usage/events` — time, model, kind, tokens,
   cost, duration, status (a failed row shows the error on hover/expand).

Charts are hand-written inline SVG (no chart library): bars in `--accent`, hover
`--accent-hover`, gridlines `--border`, labels `--fg-muted`, 11px tabular numerals; a single
series needs no legend; never rely on colour alone (labels + values are always shown);
`role="img"` with an `aria-label` summary, and the same data available in the adjacent
table. Money: `$0.00` style with up to 4 decimals under one cent; tokens: `12.4k`, `1.2M`.
Charts resize with the pane (viewBox + `preserveAspectRatio="none"` for bars is fine).

## E3. Settings as boards

Settings becomes a full page with a left sub-nav; each section is a set of cards with a
title, a one-line description, controls, and inline "Saved" feedback (no global Save button
— save on change, debounced 400 ms, with an error toast + revert on failure):

- **Account** — profile (display name, "what should the assistant know about you", preferred
  response style), an avatar made of the initials; the OpenRouter account card (same as E2);
  API key management: source of the key in use (Settings / environment / Flint `.env`), masked
  preview, Replace, Remove, **Verify key** (calls `/api/account` and reports); a link-style
  button "Get a key" that opens `https://openrouter.ai/keys` in the browser.
- **General** — theme (Dark / Light / Match system), default model, auto-title + title
  model, send with Enter vs ⌘Enter, font size (S / M / L), start page (New chat / Last chat).
- **Models** — defaults for temperature, top-p, max tokens, reasoning effort; "Pinned
  models" (a reorderable short list shown first in the picker); "Hide models from providers…".
- **Usage & budget** — monthly budget, warn threshold, hard stop toggle, per-project
  budgets table; a mini month-to-date tile and a link to the Usage dashboard.
- **Skills** — skill folders (add / remove, counts), link to the Skills page.
- **Connectors** — summary list with status dots, link to the Connectors page.
- **Swarm** — Flint root path (validated), detected repos, python path, a "Check" button
  that runs `/api/swarm/info` and shows key facts (model pool size, sandbox, api key present).
- **Data & privacy** — where data lives (path, with "Reveal in Finder" via an Electron IPC
  bridge and a copy-path fallback in the browser), sizes (chats, attachments, usage ledger),
  Export everything (one `.zip`-less JSON bundle: settings without secrets, projects,
  chats, skills index, connectors without secrets), Import bundle, Delete all chats,
  Clear usage ledger — each destructive action behind a typed-confirmation dialog.
  A plain statement of what leaves the machine: prompts and attachments go to OpenRouter (or
  the chosen connector) and nowhere else; no telemetry.
- **Shortcuts** — the shortcut list.
- **About** — version, licence, links to the README/GUIDE, "Open logs", build info.

Backend support needed: `GET /api/data/stats`, `GET /api/data/export`, `POST /api/data/import`
(validates shape; merges by id; never imports secrets), `DELETE /api/data/chats`,
`DELETE /api/usage` — each destructive route requires body `{ confirm: "DELETE" }` (400 otherwise).
Settings gain the fields above; unknown keys in `PUT /api/settings` are rejected (400) and
every field is type/range validated.

Electron: a minimal `preload.js` exposing `window.flintNative = { revealPath(p), openExternal(url), platform }`
via `contextBridge` (`contextIsolation` stays on, `nodeIntegration` off, `sandbox: true`);
`revealPath` only accepts paths inside the data directory; `openExternal` only `https:` URLs.

## E4. Tests

Ledger append + backfill-once; summary maths on a fixed fixture (totals, zero-filled days,
previous period, byModel order, filters); cost estimation; local-time day bucketing; CSV
export escaping; budget states and the 402 hard stop (paid blocked, free allowed);
`/api/account` mapping, caching and error states against the mock (`/key`, `/credits`);
settings validation (unknown key, out-of-range); data export contains no secrets; import
merge; destructive routes require the confirm phrase. E2E: Usage page renders KPI tiles and
a chart with ≥1 bar after one mock chat; Settings sections all open without console errors;
setting a budget shows the meter.
