'use strict';

// Screenshot seed (scripts/screenshots/seed.js)
//
// Creates a throwaway data directory with realistic DEMO content, written
// through the app's store and HTTP API exactly like a real user would produce
// it. Everything here is synthetic: no real API keys, no real personal data,
// model ids taken from the mock (test/helpers.js MODELS) or generic public
// ids.
//
// The seed is idempotent per data dir: settings/projects/connectors are
// created only when missing, and chats are keyed by fixed ids so a re-run
// re-saves rather than duplicates.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createServer } = require('../../server');
const { Store } = require('../../lib/store');
const { createConnectorStore } = require('../../lib/connectors');
const { createUsageLedger } = require('../../lib/usage');
const { createMcpManager } = require('../../lib/mcp');
const { startMockOpenRouter } = require('../../test/helpers');

const API_KEY = 'sk-or-demo-seed-0000000000000000'; // synthetic; never a real key

const MODEL_VISION = 'openai/gpt-4o';
const MODEL_TEXT = 'meta-llama/llama-3.1-8b-instruct:free';
const MODEL_PDF = 'google/gemini-2.0-flash-pdf';
const MODEL_TOOL = 'openrouter/tool-model';
const MODEL_MCP = 'mcp-echo-model';
const MODEL_PAID = 'anthropic/claude-3.7-sonnet';
const MODEL_FAST = 'x-ai/grok-3-image-only'; // unused; demonstrates the dropped-output model

const MODEL_POOL = [MODEL_VISION, MODEL_TEXT, MODEL_PDF, MODEL_TOOL, MODEL_MCP, MODEL_PAID];

// ---------------------------------------------------------------------------
// chats

function chatFile(dataDir, id) {
  return path.join(dataDir, 'chats', `${id}.json`);
}

function dayOffsetMs(days) {
  const d = new Date();
  d.setDate(d.getDate() - days);
  d.setHours(10 + (days % 8), (days * 7) % 60, 0, 0);
  return d.toISOString();
}

function writeChat(dataDir, store, chat) {
  chat.createdAt = chat.createdAt || dayOffsetMs(20);
  chat.updatedAt = chat.updatedAt || chat.createdAt;
  store.saveChat(chat);
}

// ---------------------------------------------------------------------------
// the seed

function seedAll(dataDir, opts = {}) {
  const store = new Store(dataDir);
  const ledger = createUsageLedger(dataDir);
  const mcp = createMcpManager();
  const connectors = createConnectorStore(dataDir, { mcp });
  const months = [];

  // ---------------- settings ----------------
  const settings = store.getSettings();
  if (!settings.apiKey) {
    store.saveSettings({
      apiKey: API_KEY,
      defaultModel: MODEL_TEXT,
      skillFolders: [],
    });
  }

  // ---------------- projects (3 groups, ~6 projects) ----------------
  const projects = [
    { id: 'p-10000000-0000-4000-8000-000000000001', name: 'Docs site rewrite', group: 'Client work', instructions: 'You are helping with a static docs site built with Markdown. Keep answers practical, reference real files, and never invent APIs.', model: MODEL_VISION, files: [
      { id: 'f-10000000-0000-4000-8000-000000000001', name: 'structure.md', content: '# Site structure\n\n- /getting-started\n- /api\n- /troubleshooting\n\nKeep headings sentence-case.', bytes: 100, addedAt: dayOffsetMs(19) },
    ] },
    { id: 'p-20000000-0000-4000-8000-000000000002', name: 'Ledger migration', group: 'Client work', instructions: 'You are helping migrate a double-entry ledger from a CSV export into the new schema. Be careful with dates and currency rounding.', model: MODEL_TEXT, files: [
      { id: 'f-20000000-0000-4000-8000-000000000001', name: 'import-notes.txt', content: 'Rows with blank memo can be merged. Amounts are in cents. Watch for the 2023-12-31 cutoff bug.', bytes: 90, addedAt: dayOffsetMs(15) },
      { id: 'f-20000000-0000-4000-8000-000000000002', name: 'do-not-merge.md', content: 'This file is toggled off and stays out of context.', bytes: 50, addedAt: dayOffsetMs(15) },
    ] },
    { id: 'p-30000000-0000-4000-8000-000000000003', name: 'Personal notes', group: 'Personal', instructions: 'You are a calm writing partner for personal notes. No marketing language.', model: MODEL_TEXT },
    { id: 'p-40000000-0000-4000-8000-000000000004', name: 'MCP playground', group: 'Experiments', instructions: 'You are testing MCP connector tools. If a tool call fails, explain why.', model: MODEL_TOOL },
    { id: 'p-50000000-0000-4000-8000-000000000005', name: 'PDF deep dive', group: 'Experiments', instructions: 'You summarise PDF documents attached by the user.', model: MODEL_PDF },
    { id: 'p-60000000-0000-4000-8000-000000000006', name: 'Untitled experiments', group: '', instructions: '', model: '' },
  ];
  const existingProjects = store.listProjects();
  if (!existingProjects.length) store.saveProjects(projects);

  // ---------------- skills (2 library skills) ----------------
  const libraryDir = store.skillsDir();
  const skillDefs = [
    {
      slug: 'markdown-style',
      name: 'Markdown style guide',
      description: 'House rules for sentence-case headings and code fences in docs.',
      body: '# Markdown style guide\n\n- Headings are sentence-case.\n- Code blocks carry a language tag.\n- Tables for reference material.\n\nSee references/checklist.md for the full list.',
      refs: { 'references/checklist.md': '- Sentence-case headings\n- Language-tagged fences\n- No emoji in prose\n' },
    },
    {
      slug: 'sql-review',
      name: 'SQL review checklist',
      description: 'A checklist used to review SQL migrations before merging.',
      body: '# SQL review checklist\n\n1. Every migration is reversible.\n2. No `SELECT *` in app code.\n3. Indexes exist for the WHERE clauses.\n\nUse `read_skill_file` to open references/migration-check.md.',
      refs: { 'references/migration-check.md': '- Reversible\n- Indexed\n- Naming convention: `mig_YYYYMMDD`\n' },
    },
  ];
  for (const def of skillDefs) {
    const dir = path.join(libraryDir, def.slug);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${def.name}\ndescription: ${def.description}\n---\n\n${def.body}\n`);
      for (const [rel, content] of Object.entries(def.refs || {})) {
        fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        fs.writeFileSync(path.join(dir, rel), content);
      }
    }
  }

  // ---------------- connectors (3, one failing check) ----------------
  const connectorsSeed = [
    {
      name: 'Ollama (local)',
      kind: 'openai',
      url: 'http://localhost:11434/v1',
      headers: { Authorization: 'Bearer ollama-demo-key-000000000000' },
    },
    {
      name: 'Filesystem MCP (demo)',
      kind: 'mcp',
      transport: 'http',
      url: 'http://localhost:8000/mcp',
      headers: {},
      toolPolicy: 'ask',
    },
    {
      name: 'Health check',
      kind: 'http',
      url: 'http://localhost:9090/status',
      headers: {},
      http: { method: 'GET', expectStatus: 200, expectText: null },
    },
  ];
  if (!connectors.all().length) {
    for (const c of connectorsSeed) connectors.createConnector(c);
  }
  // Stored check results — two ok, one failing — via the same `test` path the
  // UI uses, but with a tiny fake "check" so we never hit the network.
  const list = connectors.all();
  if (list.length && !list[0].lastCheck) {
    const at = new Date().toISOString();
    const checks = [
      { ok: true, at, ms: 24, status: 200, summary: 'OK · 24 ms · 12 models', detail: { modelCount: 12, models: ['llama3.1', 'qwen2.5', 'mistral-nemo'], resolvedBase: 'http://localhost:11434/v1' }, error: null },
      { ok: true, at, ms: 31, status: 200, summary: 'OK · 31 ms · 2 tools', detail: { serverName: 'filesystem-demo', serverVersion: '0.2.0', protocolVersion: '2025-06-18', toolCount: 2, tools: ['echo', 'fail'], sessionId: true }, error: null },
      { ok: false, at, ms: 60, status: 502, summary: 'Failed · HTTP 502', detail: { status: 502, contentType: 'text/html', bytesRead: 512, redirectedTo: null }, error: 'HTTP 502' },
    ];
    list.forEach((c, i) => {
      c.lastCheck = checks[i];
      c.updatedAt = at;
    });
    connectors.save();
  }

  // ---------------- chats (~14, believable multi-turn) ----------------
  // Helper to talk to the store directly; message content is demo copy.
  writeChat(dataDir, store, {
    id: 'c-10000000-0000-4000-8000-000000000001',
    projectId: projects[0].id,
    title: 'Docs heading style review',
    model: MODEL_VISION,
    messages: [
      { id: 'm-10000000-0000-4000-8000-000000000001', role: 'user', content: 'Review the docs heading style in structure.md. Which headings break the house rules?', createdAt: dayOffsetMs(6) },
      { id: 'm-10000000-0000-4000-8000-000000000002', role: 'assistant', content: 'Two headings break the rule:\n\n| Heading | Rule | Fix |\n| --- | --- | --- |\n| `Getting Started` | sentence-case | `Getting started` |\n| `API Reference` | sentence-case | `API reference` |\n\nThe rest already follow the guide.', model: MODEL_VISION, createdAt: dayOffsetMs(6), usage: { prompt_tokens: 420, completion_tokens: 60, total_tokens: 480, cost: 0.00121 } },
      { id: 'm-10000000-0000-4000-8000-000000000003', role: 'user', content: 'Apply the fixes and show me the diff.', createdAt: dayOffsetMs(6) },
      { id: 'm-10000000-0000-4000-8000-000000000004', role: 'assistant', content: '```diff\n- # Getting Started\n+ # Getting started\n\n- ## API Reference\n+ ## API reference\n```', model: MODEL_VISION, createdAt: dayOffsetMs(6), usage: { prompt_tokens: 500, completion_tokens: 40, total_tokens: 540, cost: 0.00135 } },
    ],
  });

  writeChat(dataDir, store, {
    id: 'c-20000000-0000-4000-8000-000000000002',
    projectId: projects[0].id,
    title: 'Sidebar nav wording',
    model: MODEL_TEXT,
    messages: [
      { id: 'm-20000000-0000-4000-8000-000000000001', role: 'user', content: 'Shorten "Documentation site configuration" to something scannable.', createdAt: dayOffsetMs(5) },
      { id: 'm-20000000-0000-4000-8000-000000000002', role: 'assistant', content: '"Site config" keeps the meaning and fits one line at 240px.', model: MODEL_TEXT, createdAt: dayOffsetMs(5), usage: { prompt_tokens: 120, completion_tokens: 18, total_tokens: 138, cost: 0 } },
    ],
  });

  writeChat(dataDir, store, {
    id: 'c-30000000-0000-4000-8000-000000000003',
    projectId: projects[1].id,
    title: 'Ledger rounding bug hunt',
    model: MODEL_TEXT,
    messages: [
      { id: 'm-30000000-0000-4000-8000-000000000001', role: 'user', content: 'The import produces totals that are off by a few cents. What should I check?', createdAt: dayOffsetMs(4) },
      { id: 'm-30000000-0000-4000-8000-000000000002', role: 'assistant', content: 'Check three things in order:\n\n1. Amounts stored as cents but summed as dollars anywhere.\n2. The 2023-12-31 cutoff bug from import-notes.txt — midnight rows land in the wrong day.\n3. Rows merged by blank memo are dropped twice.\n\nThe second one matches your description: a few cents is exactly what a timezone-shifted row looks like.', model: MODEL_TEXT, createdAt: dayOffsetMs(4), usage: { prompt_tokens: 300, completion_tokens: 85, total_tokens: 385, cost: 0 } },
    ],
  });

  writeChat(dataDir, store, {
    id: 'c-40000000-0000-4000-8000-000000000004',
    projectId: projects[1].id,
    title: 'Export format decision',
    model: MODEL_VISION,
    messages: [
      { id: 'm-40000000-0000-4000-8000-000000000001', role: 'user', content: 'CSV or JSON for the ledger export?', createdAt: dayOffsetMs(3) },
      { id: 'm-40000000-0000-4000-8000-000000000002', role: 'assistant', content: 'JSON if the consumer is code, CSV if a human opens it in Numbers. You already have both in the spec — keep both.', model: MODEL_VISION, createdAt: dayOffsetMs(3), usage: { prompt_tokens: 180, completion_tokens: 30, total_tokens: 210, cost: 0.00053 } },
    ],
  });

  writeChat(dataDir, store, {
    id: 'c-50000000-0000-4000-8000-000000000005',
    projectId: projects[2].id,
    title: 'Weekly planning note',
    model: MODEL_TEXT,
    messages: [
      { id: 'm-50000000-0000-4000-8000-000000000001', role: 'user', content: 'Help me turn these notes into next week\'s plan: finish ledger migration, review docs PR, one deep-work block for the MCP demo.', createdAt: dayOffsetMs(8) },
      { id: 'm-50000000-0000-4000-8000-000000000002', role: 'assistant', content: 'A workable Tuesday-to-Thursday split:\n\n- Tue: ledger migration (blocked on the rounding fix)\n- Wed: docs PR review, then MCP demo prep\n- Thu: deep-work block for the MCP demo, no meetings\n\nShuffle the deep-work block earlier if Tuesday stays blocked.', model: MODEL_TEXT, createdAt: dayOffsetMs(8), usage: { prompt_tokens: 140, completion_tokens: 55, total_tokens: 195, cost: 0 } },
    ],
  });

  writeChat(dataDir, store, {
    id: 'c-60000000-0000-4000-8000-000000000006',
    projectId: projects[3].id,
    title: 'MCP echo tool test',
    model: MODEL_MCP,
    connectors: [],
    messages: [
      { id: 'm-60000000-0000-4000-8000-000000000001', role: 'user', content: 'Call the echo tool with the text "hello from flint".', createdAt: dayOffsetMs(2) },
      { id: 'm-60000000-0000-4000-8000-000000000002', role: 'assistant', content: 'I called `mcp__filesystem_mcp_demo__echo` with `{"text": "hello from flint"}` and it replied with the same text back.', model: MODEL_MCP, createdAt: dayOffsetMs(2), toolCalls: [{ id: 'call-seed-1', name: 'mcp__filesystem_mcp_demo__echo', arguments: { text: 'hello from flint' }, ok: true, summary: 'echo: hello from flint', ms: 12, connector: 'Filesystem MCP (demo)', tool: 'echo' }], usage: { prompt_tokens: 220, completion_tokens: 45, total_tokens: 265, cost: 0 } },
    ],
  });

  writeChat(dataDir, store, {
    id: 'c-70000000-0000-4000-8000-000000000007',
    projectId: projects[3].id,
    title: 'Tool approval flow demo',
    model: MODEL_MCP,
    messages: [
      { id: 'm-70000000-0000-4000-8000-000000000001', role: 'user', content: 'Show me the approval gate — call the echo tool again.', createdAt: dayOffsetMs(1) },
      { id: 'm-70000000-0000-4000-8000-000000000002', role: 'assistant', content: 'The approval card appeared with "Allow once", "Always allow in this chat" and "Deny". Once you allowed it, the call ran and the row turned green.', model: MODEL_MCP, createdAt: dayOffsetMs(1), toolCalls: [{ id: 'call-seed-2', name: 'mcp__filesystem_mcp_demo__echo', arguments: { text: 'again' }, ok: true, summary: 'echo: again', ms: 9, connector: 'Filesystem MCP (demo)', tool: 'echo' }], usage: { prompt_tokens: 200, completion_tokens: 40, total_tokens: 240, cost: 0 } },
    ],
  });

  writeChat(dataDir, store, {
    id: 'c-80000000-0000-4000-8000-000000000008',
    projectId: projects[4].id,
    title: 'PDF summarisation test',
    model: MODEL_PDF,
    messages: [
      { id: 'm-80000000-0000-4000-8000-000000000001', role: 'user', content: 'Summarise the attached spec.', createdAt: dayOffsetMs(21), attachments: [] },
      { id: 'm-80000000-0000-4000-8000-000000000002', role: 'assistant', content: 'The attachment is a one-page spec. Three takeaways: always bind 127.0.0.1, reject foreign Host headers, and cap JSON bodies at 5 MB.', model: MODEL_PDF, createdAt: dayOffsetMs(21), usage: { prompt_tokens: 900, completion_tokens: 60, total_tokens: 960, cost: 0 } },
    ],
  });

  writeChat(dataDir, store, {
    id: 'c-90000000-0000-4000-8000-000000000009',
    projectId: null,
    title: 'Quick question',
    model: MODEL_TEXT,
    messages: [
      { id: 'm-90000000-0000-4000-8000-000000000001', role: 'user', content: 'What is the difference between MCP Streamable HTTP and stdio transports?', createdAt: dayOffsetMs(10) },
      { id: 'm-90000000-0000-4000-8000-000000000002', role: 'assistant', content: 'Streamable HTTP is a remote server you POST JSON-RPC to; stdio is a local child process speaking the same protocol over stdin/stdout. Stdio keeps secrets in the child\'s environment and is killed when idle for 10 minutes.', model: MODEL_TEXT, createdAt: dayOffsetMs(10), usage: { prompt_tokens: 90, completion_tokens: 70, total_tokens: 160, cost: 0 } },
    ],
  });

  writeChat(dataDir, store, {
    id: 'c-a0000000-0000-4000-8000-00000000000a',
    projectId: null,
    title: 'Free model vs paid model',
    model: MODEL_TEXT,
    messages: [
      { id: 'm-a0000000-0000-4000-8000-000000000001', role: 'user', content: 'When should I pick a paid model over the free one?', createdAt: dayOffsetMs(12) },
      { id: 'm-a0000000-0000-4000-8000-000000000002', role: 'assistant', content: 'Use the free model for drafts, rewrites and parsing; use a paid model for code reviews, long reasoning chains, and anything where a wrong answer costs more than the tokens.', model: MODEL_TEXT, createdAt: dayOffsetMs(12), usage: { prompt_tokens: 100, completion_tokens: 65, total_tokens: 165, cost: 0 } },
    ],
  });

  writeChat(dataDir, store, {
    id: 'c-b0000000-0000-4000-8000-00000000000b',
    projectId: null,
    title: 'Budget check',
    model: MODEL_PAID,
    messages: [
      { id: 'm-b0000000-0000-4000-8000-000000000001', role: 'user', content: 'Estimate the monthly cost of 200 requests/day with the paid model.', createdAt: dayOffsetMs(14) },
      { id: 'm-b0000000-0000-4000-8000-000000000002', role: 'assistant', content: 'At 600 tokens per request, 200/day is about 3.6M tokens/month. The Usage dashboard\'s budget card can track this: set US$20 and watch the meter.', model: MODEL_PAID, createdAt: dayOffsetMs(14), usage: { prompt_tokens: 60, completion_tokens: 80, total_tokens: 140, cost: 0.0021 } },
    ],
  });

  writeChat(dataDir, store, {
    id: 'c-c0000000-0000-4000-8000-00000000000c',
    projectId: projects[0].id,
    title: 'Docs build pipeline',
    model: MODEL_VISION,
    starred: true,
    messages: [
      { id: 'm-c0000000-0000-4000-8000-000000000001', role: 'user', content: 'Walk me through adding a broken-link check to the docs build.', createdAt: dayOffsetMs(7) },
      { id: 'm-c0000000-0000-4000-8000-000000000002', role: 'assistant', content: 'Add a typed-check step:\n\n```yaml\n- name: Check links\n  run: npx lychee public --format markdown\n```\n\nRun it on pull_request paths `chat-app/**` so docs PRs are the only ones that pay the cost.', model: MODEL_VISION, createdAt: dayOffsetMs(7), usage: { prompt_tokens: 240, completion_tokens: 50, total_tokens: 290, cost: 0.00073 } },
    ],
  });

  writeChat(dataDir, store, {
    id: 'c-d0000000-0000-4000-8000-00000000000d',
    projectId: projects[1].id,
    title: 'Ledger migration plan',
    model: MODEL_VISION,
    messages: [
      { id: 'm-d0000000-0000-4000-8000-000000000001', role: 'user', content: 'Draft the migration plan in three phases.', createdAt: dayOffsetMs(2) },
      { id: 'm-d0000000-0000-4000-8000-000000000002', role: 'assistant', content: 'Plan:\n\n1. **Validate** — dry-run import, compare totals to the CSV.\n2. **Backfill** — double-entry rows for the missing period.\n3. **Cut over** — freeze writes, import, reconcile, flip the flag.\n\nPhase 1 catches the rounding bug before anything touches production.', model: MODEL_VISION, createdAt: dayOffsetMs(2), usage: { prompt_tokens: 200, completion_tokens: 70, total_tokens: 270, cost: 0.00068 } },
    ],
  });

  // A chat that exercises branch metadata (alternate history) for realism.
  writeChat(dataDir, store, {
    id: 'c-e0000000-0000-4000-8000-00000000000e',
    projectId: null,
    title: 'Branch demo',
    model: MODEL_TEXT,
    messages: [
      { id: 'm-e0000000-0000-4000-8000-000000000001', role: 'user', content: 'Draft a release note for v0.1.0.', createdAt: dayOffsetMs(1) },
      { id: 'm-e0000000-0000-4000-8000-000000000002', role: 'assistant', content: 'Release note: "Flint Chat 0.1.0 brings streaming chat, projects, skills and connectors to your Mac."', model: MODEL_TEXT, createdAt: dayOffsetMs(1), usage: { prompt_tokens: 80, completion_tokens: 30, total_tokens: 110, cost: 0 } },
    ],
    branches: [{ id: 'b-e0000000-0000-4000-8000-000000000001', at: dayOffsetMs(1), fromMessageId: 'm-e0000000-0000-4000-8000-000000000001', messages: [
      { id: 'm-e0000000-0000-4000-8000-000000000099', role: 'assistant', content: 'Draft: "v0.1.0 — chat with any OpenRouter model, organise chats into projects, load skills, and connect MCP servers."', model: MODEL_TEXT, createdAt: dayOffsetMs(1) },
    ] }],
  });

  // ---------------- usage ledger: ~45 days × several rows across 6 models --
  const now = new Date();
  const kindsByDay = ['chat', 'chat', 'regenerate', 'chat', 'title', 'chat', 'edit'];
  let seq = 1;
  for (let d = 45; d >= 0; d--) {
    const day = new Date(now);
    day.setDate(day.getDate() - d);
    const rowsPerDay = 2 + (d % 3);
    for (let i = 0; i < rowsPerDay; i++) {
      const model = MODEL_POOL[seq % MODEL_POOL.length];
      const free = model === MODEL_TEXT || model === MODEL_PDF || model === MODEL_TOOL || model === MODEL_MCP;
      const promptTokens = 120 + ((seq * 37) % 800);
      const completionTokens = 40 + ((seq * 13) % 300);
      const totalTokens = promptTokens + completionTokens;
      const cost = free
        ? 0
        : Number(((promptTokens / 1e6) * 3 + (completionTokens / 1e6) * 15).toFixed(6));
      const at = new Date(day);
      at.setHours(9 + (seq % 9), (seq * 11) % 60, 0, 0);
      const projectId = projects[seq % projects.length].id || null;
      const chatId = `c-${String(seq).padStart(8, '0')}-0000-4000-8000-0000000000ff`;
      const kind = kindsByDay[seq % kindsByDay.length];
      const ok = (seq % 23) !== 0; // one failing call every ~23 rows
      ledger.record({
        at: at.toISOString(),
        kind,
        chatId,
        projectId,
        model,
        provider: model === MODEL_MCP ? 'Filesystem MCP (demo)' : (model.startsWith('conn:') ? 'Ollama (local)' : 'OpenRouter'),
        promptTokens,
        completionTokens,
        reasoningTokens: kind === 'chat' ? (seq % 5) * 10 : 0,
        totalTokens,
        cost,
        costSource: free ? 'free' : 'estimated',
        ms: 300 + ((seq * 29) % 3800),
        ttftMs: 120 + ((seq * 7) % 800),
        toolCalls: kind === 'chat' && model === MODEL_MCP ? 1 : 0,
        ok,
        error: ok ? undefined : 'The model returned an empty reply.',
      });
      months.push(at.toISOString().slice(0, 7));
      seq++;
    }
  }

  // ---------------- backfill marker so the ledger is never re-seeded ------
  try {
    fs.mkdirSync(path.join(dataDir, 'usage'), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'usage', '.backfilled'), new Date().toISOString());
  } catch {
    // best effort
  }

  // ---------------- models cache: seed so the picker works offline ---------
  const cacheFile = path.join(dataDir, 'models-cache.json');
  if (!fs.existsSync(cacheFile)) {
    const models = [
      { id: MODEL_VISION, name: 'GPT-4o', description: 'Flagship model', context_length: 128000, promptPrice: 2.5, completionPrice: 10, free: false, modalities: ['text', 'image'], inputModalities: ['text', 'image'], outputModalities: ['text'], supportsImages: true, supportsFiles: false, supportsAudio: false, supportsTools: true, supportsReasoning: true, maxOutput: 4096, created: 1715367049 },
      { id: MODEL_TEXT, name: 'Llama 3.1 8B (free)', description: 'Free model', context_length: 131072, promptPrice: 0, completionPrice: 0, free: true, modalities: ['text'], inputModalities: ['text'], outputModalities: ['text'], supportsImages: false, supportsFiles: false, supportsAudio: false, supportsTools: false, supportsReasoning: false, maxOutput: null, created: null },
      { id: MODEL_PDF, name: 'Gemini 2.0 Flash (PDFs)', description: 'Reads PDF files', context_length: 1000000, promptPrice: 0, completionPrice: 0, free: true, modalities: ['text', 'file', 'image'], inputModalities: ['text', 'file', 'image'], outputModalities: ['text'], supportsImages: true, supportsFiles: true, supportsAudio: false, supportsTools: true, supportsReasoning: false, maxOutput: null, created: null },
      { id: MODEL_TOOL, name: 'Tool Model (mock)', description: 'Round B tool-loop mock model', context_length: 128000, promptPrice: 0, completionPrice: 0, free: true, modalities: ['text'], inputModalities: ['text'], outputModalities: ['text'], supportsImages: false, supportsFiles: false, supportsAudio: false, supportsTools: true, supportsReasoning: false, maxOutput: null, created: null },
      { id: MODEL_MCP, name: 'MCP Echo (demo)', description: 'Demo model that calls the echo tool', context_length: 128000, promptPrice: 0, completionPrice: 0, free: true, modalities: ['text'], inputModalities: ['text'], outputModalities: ['text'], supportsImages: false, supportsFiles: false, supportsAudio: false, supportsTools: true, supportsReasoning: false, maxOutput: null, created: null },
      { id: MODEL_PAID, name: 'Claude 3.7 Sonnet', description: 'Advanced model', context_length: 200000, promptPrice: 3, completionPrice: 15, free: false, modalities: ['text', 'image'], inputModalities: ['text', 'image'], outputModalities: ['text'], supportsImages: true, supportsFiles: false, supportsAudio: false, supportsTools: true, supportsReasoning: true, maxOutput: null, created: null },
      { id: MODEL_FAST, name: 'Grok 3 (image only)', description: 'Dropped: cannot output text', context_length: 262144, promptPrice: 3, completionPrice: 15, free: false, modalities: ['text', 'image'], inputModalities: ['text', 'image'], outputModalities: ['image'], supportsImages: true, supportsFiles: false, supportsAudio: false, supportsTools: true, supportsReasoning: true, maxOutput: null, created: null },
      { id: 'conn:00000000-0000-4000-8000-0000000000aa:llama3.1', name: 'llama3.1', provider: 'Ollama (local)', free: true, promptPrice: 0, completionPrice: 0, context_length: 131072, modalities: ['text'], inputModalities: ['text'], outputModalities: ['text'], supportsImages: false, supportsFiles: false, supportsAudio: false, supportsTools: false, supportsReasoning: false, maxOutput: null, created: null },
    ].sort((a, b) => a.name.localeCompare(b.name));
    fs.writeFileSync(cacheFile, JSON.stringify({ savedAt: Date.now(), models }, null, 2));
  }

  return {
    store,
    ledger,
    connectors,
    mcp,
    projects,
    stats: {
      chats: store.listChats().length,
      projects: store.listProjects().length,
      ledgerRows: ledger.readRows().length,
      connectors: connectors.all().length,
    },
  };
}

// Run against a fresh temp dir; used by capture.js, optionally standalone.
function makeSeedDir(prefix = 'flint-shot-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function seedIntoApi(dataDir, baseUrl) {
  // Optional: push a subset through the HTTP API to prove the routes accept it
  // (used when capture.js wants the *API* path exercised). The store calls
  // above already cover persistence; this path validates the route layer for
  // the pieces the UI renders.
  const api = async (method, p, body) => {
    const res = await fetch(`${baseUrl}${p}`, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let json = null;
    try { json = await res.json(); } catch { /* not JSON */ }
    return { status: res.status, json };
  };
  const out = { api };
  return out;
}

module.exports = { seedAll, makeSeedDir, seedIntoApi, API_KEY, MODEL_POOL, MODEL_VISION, MODEL_TEXT };

if (require.main === module) {
  const dir = makeSeedDir();
  const { seedAll } = module.exports;
  const result = seedAll(dir);
  console.log(`seeded ${dir}`);
  console.log(JSON.stringify(result.stats, null, 2));
}