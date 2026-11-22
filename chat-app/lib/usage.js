'use strict';

// E1: metering / usage ledger.
//
// Every model call is appended as one JSON line to dataDir/usage/YYYY-MM.jsonl
// (append-only; a write failure never fails the chat). This module also owns
// aggregation (summary/events/export), budget math, and one-shot backfill from
// existing saved messages.

const fs = require('node:fs');
const path = require('node:path');

// ---------------------------------------------------------------------------
// date helpers (all local-time)
// ---------------------------------------------------------------------------

function numOr(v, def) {
  const n = Number(v);
  return Number.isFinite(n) ? n : (def != null ? def : 0);
}

function localMonthKey(iso) {
  const d = iso instanceof Date ? iso : new Date(iso);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function localDayKey(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// "YYYY-MM-DD" -> Date at local midnight. Returns null on invalid.
function parseDay(str) {
  if (typeof str !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str.trim());
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (d.getFullYear() !== Number(m[1]) || d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) {
    return null;
  }
  return d;
}

function addDays(d, n) {
  const out = new Date(d);
  out.setDate(out.getDate() + n);
  return out;
}

function *eachDay(fromD, toD) {
  let d = new Date(fromD);
  while (d <= toD) {
    yield new Date(d);
    d = addDays(d, 1);
  }
}

function totalsFor(rows) {
  let requests = 0, promptTokens = 0, completionTokens = 0, totalTokens = 0, cost = 0, errors = 0;
  let msSum = 0, msCount = 0, ttftSum = 0, ttftCount = 0;
  for (const r of rows) {
    requests++;
    promptTokens += numOr(r.promptTokens, 0);
    completionTokens += numOr(r.completionTokens, 0);
    totalTokens += numOr(r.totalTokens, 0);
    cost += numOr(r.cost, 0);
    if (r.ok === false || (r.error != null && r.error !== '')) errors++;
    if (r.ms != null) { msSum += numOr(r.ms); msCount++; }
    if (r.ttftMs != null) { ttftSum += numOr(r.ttftMs); ttftCount++; }
  }
  return {
    requests,
    promptTokens,
    completionTokens,
    totalTokens,
    cost,
    errors,
    avgMs: msCount ? msSum / msCount : 0,
    avgTtftMs: ttftCount ? ttftSum / ttftCount : 0,
  };
}

function nameForProject(id, projects) {
  if (id == null) return 'No project';
  if (!Array.isArray(projects)) return id;
  const p = projects.find((x) => x && x.id === id);
  return (p && p.name) ? p.name : id;
}

function titleForChat(id, chats) {
  if (id == null) return '(deleted chat)';
  if (!Array.isArray(chats)) return id;
  const c = chats.find((x) => x && x.id === id);
  return (c && c.title) ? c.title : id;
}

// ---------------------------------------------------------------------------
// the ledger
// ---------------------------------------------------------------------------

class UsageLedger {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.dir = path.join(dataDir, 'usage');
    try {
      fs.mkdirSync(this.dir, { recursive: true });
    } catch {
      // ignored — never throws
    }
  }

  marker() {
    return path.join(this.dir, '.backfilled');
  }

  monthFile(at) {
    return path.join(this.dir, `${localMonthKey(at)}.jsonl`);
  }

  // Normalize one event into a ledger row (stable column set).
  lineFor(ev) {
    const at = ev.at || new Date().toISOString();
    const promptTokens = numOr(ev.promptTokens, 0);
    const completionTokens = numOr(ev.completionTokens, 0);
    const reasoningTokens = numOr(ev.reasoningTokens, 0);
    const totalTokens = ev.totalTokens != null
      ? numOr(ev.totalTokens)
      : promptTokens + completionTokens + reasoningTokens;
    const hasCost = ev.cost != null;
    return {
      at,
      kind: ev.kind || 'chat',
      chatId: ev.chatId != null ? String(ev.chatId) : null,
      projectId: ev.projectId != null ? String(ev.projectId) : null,
      model: ev.model != null ? String(ev.model) : null,
      provider: ev.provider != null ? String(ev.provider) : null,
      promptTokens,
      completionTokens,
      reasoningTokens,
      totalTokens,
      cost: hasCost ? numOr(ev.cost) : 0,
      costSource: ev.costSource || 'free',
      ms: ev.ms != null ? numOr(ev.ms) : null,
      ttftMs: ev.ttftMs != null ? numOr(ev.ttftMs) : null,
      toolCalls: numOr(ev.toolCalls, 0),
      ok: ev.ok !== false,
      error: typeof ev.error === 'string' ? ev.error : undefined,
      backfilled: ev.backfilled === true ? true : undefined,
    };
  }

  record(event) {
    try {
      const at = event.at || new Date().toISOString();
      const file = this.monthFile(at);
      const row = this.lineFor(event);
      fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
      return row;
    } catch {
      // A write failure never fails the chat.
      return null;
    }
  }

  readRows() {
    const rows = [];
    let names;
    try {
      names = fs.readdirSync(this.dir).filter((n) => /^\d{4}-\d{2}\.jsonl$/.test(n)).sort();
    } catch {
      return rows;
    }
    for (const name of names) {
      const full = path.join(this.dir, name);
      let raw;
      try {
        raw = fs.readFileSync(full, 'utf8');
      } catch {
        continue;
      }
      for (const line of raw.split('\n')) {
        if (!line.trim()) continue;
        try {
          rows.push(JSON.parse(line));
        } catch {
          // skip corrupt line
        }
      }
    }
    return rows;
  }

  backfillOnce(listChatsFn) {
    if (fs.existsSync(this.marker())) return { backfilled: false };
    let wrote = 0;
    try {
      const chats = listChatsFn ? listChatsFn() : [];
      for (const chat of Array.isArray(chats) ? chats : []) {
        const messages = chat.messages || [];
        for (const msg of messages) {
          if (!msg || !msg.usage || typeof msg.usage !== 'object') continue;
          const u = msg.usage;
          const at = msg.createdAt || chat.createdAt || new Date().toISOString();
          this.record({
            at,
            kind: 'chat',
            chatId: chat.id != null ? chat.id : null,
            projectId: chat.projectId != null ? chat.projectId : null,
            model: msg.model || chat.model || null,
            provider: chat.provider || null,
            promptTokens: numOr(u.prompt_tokens, 0),
            completionTokens: numOr(u.completion_tokens, 0),
            reasoningTokens: numOr(u.reasoning_tokens, 0),
            totalTokens: u.total_tokens != null ? numOr(u.total_tokens) : undefined,
            cost: u.cost != null ? numOr(u.cost) : 0,
            costSource: u.cost != null ? 'provider' : 'free',
            ok: !msg.error,
            error: typeof msg.error === 'string' ? msg.error : undefined,
            backfilled: true,
          });
          wrote++;
        }
      }
      fs.writeFileSync(this.marker(), new Date().toISOString());
    } catch {
      // best effort on first run
    }
    return { backfilled: true, wrote };
  }

  clear() {
    let names = [];
    try {
      names = fs.readdirSync(this.dir).filter((n) => /^\d{4}-\d{2}\.jsonl$/.test(n));
    } catch {
      return;
    }
    for (const name of names) {
      try {
        fs.unlinkSync(path.join(this.dir, name));
      } catch {
        // best effort
      }
    }
  }

  // cost in a local calendar month (optionally one project). Used for budget.
  monthSpend(date, projectId) {
    const d = date instanceof Date ? date : (parseDaySafe(date) || new Date());
    const prefix = `${localMonthKey(d)}-`;
    let cost = 0;
    for (const r of this.readRows()) {
      if (typeof r.at !== 'string' || !r.at.startsWith(prefix)) continue;
      if (projectId != null && r.projectId !== projectId) continue;
      cost += numOr(r.cost, 0);
    }
    return cost;
  }

  // -------------------------------------------------------------------
  // aggregation (instance methods so they see this.readRows / this.monthSpend)
  // -------------------------------------------------------------------

  estimateCost(model, promptTokens, completionTokens) {
    const p = numOr(promptTokens, 0);
    const c = numOr(completionTokens, 0);
    // Connector/local models and unknown models are free.
    if (!model || model.free === true || !Number.isFinite(numOr(model.promptPrice, 0))) {
      return { cost: 0, costSource: 'free' };
    }
    const pp = numOr(model.promptPrice, 0);
    const cp = numOr(model.completionPrice, 0);
    if (pp === 0 && cp === 0) return { cost: 0, costSource: 'free' };
    const cost = (p / 1e6) * pp + (c / 1e6) * cp;
    return { cost, costSource: 'estimated' };
  }

  checkBudget({ settings, project, modelEntry, now }) {
    const at = now instanceof Date ? now : (now ? new Date(now) : new Date());
    const isFree = !modelEntry || modelEntry.free === true;
    if (isFree) return null;

    const doBlock = (budgetUsd, label) => {
      if (budgetUsd == null || budgetUsd <= 0) return null;
      const spent = label === 'project'
        ? this.monthSpend(at, project ? project.id : undefined)
        : this.monthSpend(at);
      if (spent >= budgetUsd) {
        const X = Number(budgetUsd).toFixed(2);
        const msg = label === 'project'
          ? `Monthly budget of $${X} reached for this project — raise it in Settings → Usage, or pick a free model`
          : `Monthly budget of $${X} reached — raise it in Settings → Usage, or pick a free model`;
        return { status: 402, error: msg };
      }
      return null;
    };

    const budget = (settings && settings.budget) || {};
    if (budget.hardStop === true) {
      const b = doBlock(budget.monthlyUsd, 'global');
      if (b) return b;
    }
    if (project && project.budgetUsd != null) {
      const b = doBlock(project.budgetUsd, 'project');
      if (b) return b;
    }
    return null;
  }

  summary({ from, to, projectId, model, projects, chats, budget }) {
    const fromD = parseDay(from);
    const toD = parseDay(to);
    if (!fromD || !toD) {
      throw Object.assign(new Error('invalid date range'), { status: 400 });
    }
    if (toD < fromD) {
      throw Object.assign(new Error('invalid date range'), { status: 400 });
    }

    const all = this.readRows();
    const rangeDays = Math.round((toD - fromD) / 86400000) + 1;
    if (rangeDays > 366) {
      throw Object.assign(new Error('range too long'), { status: 400 });
    }
    const fromKey = localDayKey(fromD);
    const toKey = localDayKey(toD);
    const filter = (r) => {
      if (typeof r.at !== 'string') return false;
      const k = localDayKey(new Date(r.at));
      if (k < fromKey || k > toKey) return false;
      if (projectId != null && r.projectId !== projectId) return false;
      if (model != null && r.model !== model) return false;
      return true;
    };
    const rangeRows = all.filter(filter);

    // previous period: same length, ending the day before `from`
    const prevFrom = addDays(fromD, -rangeDays);
    const prevTo = addDays(fromD, -1);
    const pkFrom = localDayKey(prevFrom);
    const pkTo = localDayKey(prevTo);
    const prevRows = all.filter((r) => {
      if (typeof r.at !== 'string') return false;
      const k = localDayKey(new Date(r.at));
      if (k < pkFrom || k > pkTo) return false;
      if (projectId != null && r.projectId !== projectId) return false;
      if (model != null && r.model !== model) return false;
      return true;
    });

    // byDay zero-filled (every local day in range)
    const dayMap = new Map();
    for (const d of eachDay(fromD, toD)) {
      dayMap.set(localDayKey(d), { date: localDayKey(d), requests: 0, totalTokens: 0, cost: 0 });
    }
    for (const r of rangeRows) {
      const cell = dayMap.get(localDayKey(new Date(r.at)));
      if (cell) {
        cell.requests++;
        cell.totalTokens += numOr(r.totalTokens, 0);
        cell.cost += numOr(r.cost, 0);
      }
    }
    const byDay = Array.from(dayMap.values());

    // byModel (cost desc, then model asc)
    const modelMap = new Map();
    for (const r of rangeRows) {
      const key = r.model || '(none)';
      let m = modelMap.get(key);
      if (!m) {
        m = { model: key, provider: r.provider || '', requests: 0, totalTokens: 0, cost: 0, _count: 0, _errs: 0, _msSum: 0, _msCount: 0 };
        modelMap.set(key, m);
      }
      m.requests++;
      m.totalTokens += numOr(r.totalTokens, 0);
      m.cost += numOr(r.cost, 0);
      m._count++;
      if (r.ok === false || (r.error != null && r.error !== '')) m._errs++;
      if (r.ms != null) { m._msSum += numOr(r.ms); m._msCount++; }
    }
    const byModel = Array.from(modelMap.values()).map((m) => ({
      model: m.model,
      provider: m.provider,
      requests: m.requests,
      totalTokens: m.totalTokens,
      cost: Math.round(m.cost * 1e6) / 1e6,
      avgMs: m._msCount ? m._msSum / m._msCount : 0,
      errorRate: m._count ? m._errs / m._count : 0,
    })).sort((a, b) => b.cost - a.cost || String(a.model).localeCompare(String(b.model)));

    // byProject
    const projectMap = new Map();
    for (const r of rangeRows) {
      const pid = r.projectId || null;
      let p = projectMap.get(pid);
      if (!p) {
        p = { projectId: pid, name: nameForProject(pid, projects), requests: 0, totalTokens: 0, cost: 0 };
        projectMap.set(pid, p);
      }
      p.requests++;
      p.totalTokens += numOr(r.totalTokens, 0);
      p.cost += numOr(r.cost, 0);
    }
    const byProject = Array.from(projectMap.values()).map((p) => ({
      projectId: p.projectId,
      name: p.name,
      requests: p.requests,
      totalTokens: p.totalTokens,
      cost: Math.round(p.cost * 1e6) / 1e6,
    })).sort((a, b) => b.cost - a.cost);

    // byKind
    const kindMap = new Map();
    for (const r of rangeRows) {
      const k = r.kind || 'chat';
      let g = kindMap.get(k);
      if (!g) { g = { kind: k, requests: 0, cost: 0 }; kindMap.set(k, g); }
      g.requests++;
      g.cost += numOr(r.cost, 0);
    }
    const byKind = Array.from(kindMap.values()).sort((a, b) => b.cost - a.cost);

    // topChats (top 10 by cost)
    const chatMap = new Map();
    for (const r of rangeRows) {
      const cid = r.chatId || null;
      let c = chatMap.get(cid);
      if (!c) { c = { chatId: cid, title: titleForChat(cid, chats), requests: 0, totalTokens: 0, cost: 0 }; chatMap.set(cid, c); }
      c.requests++;
      c.totalTokens += numOr(r.totalTokens, 0);
      c.cost += numOr(r.cost, 0);
    }
    const topChats = Array.from(chatMap.values())
      .map((c) => ({ chatId: c.chatId, title: c.title, requests: c.requests, totalTokens: c.totalTokens, cost: Math.round(c.cost * 1e6) / 1e6 }))
      .sort((a, b) => b.cost - a.cost)
      .slice(0, 10);

    const total = totalsFor(rangeRows);
    const prevTotal = totalsFor(prevRows);

    const now = new Date();
    const budgetSet = (budget && budget.monthlyUsd != null) ? budget.monthlyUsd : null;
    const spentThisMonth = this.monthSpend(now);
    let fraction = null;
    let state = 'ok';
    if (budgetSet != null && budgetSet > 0) {
      fraction = spentThisMonth / budgetSet;
      const warnAt = (budget && budget.warnAt != null) ? budget.warnAt : 0.8;
      if (spentThisMonth >= budgetSet) state = 'over';
      else if (fraction >= warnAt) state = 'warn';
      else state = 'ok';
    }

    return {
      range: { from: fromKey, to: toKey },
      totals: total,
      previous: prevTotal,
      byDay,
      byModel,
      byProject,
      byKind,
      topChats,
      budget: {
        monthlyUsd: budgetSet,
        spentThisMonth: Math.round(spentThisMonth * 1e6) / 1e6,
        fraction: fraction != null ? Math.round(fraction * 1e6) / 1e6 : null,
        state,
      },
    };
  }

  events({ limit, before }) {
    const n = (Number.isFinite(Number(limit)) && Number(limit) >= 1) ? Math.min(Math.floor(Number(limit)), 1000) : 100;
    const rows = this.readRows().sort((a, b) => String(a.at) < String(b.at) ? 1 : (String(a.at) > String(b.at) ? -1 : 0));
    const out = [];
    for (const r of rows) {
      if (before != null && r.at >= before) continue;
      out.push(r);
      if (out.length >= n) break;
    }
    const nextBefore = out.length ? out[out.length - 1].at : null;
    return { events: out, nextBefore };
  }

  exportRows({ from, to }) {
    const fromD = from ? parseDay(from) : null;
    const toD = to ? parseDay(to) : null;
    const rows = this.readRows();
    let out = rows;
    if (fromD) {
      const k = localDayKey(fromD);
      out = out.filter((r) => typeof r.at === 'string' && localDayKey(new Date(r.at)) >= k);
    }
    if (toD) {
      const k = localDayKey(toD);
      out = out.filter((r) => typeof r.at === 'string' && localDayKey(new Date(r.at)) <= k);
    }
    return out.sort((a, b) => String(a.at) < String(b.at) ? -1 : (String(a.at) > String(b.at) ? 1 : 0));
  }

  toCsv(rows) {
    const list = rows ? rows : this.exportRows({});
    const lines = [CSV_COLS.map(csvField).join(',')];
    for (const r of list) {
      lines.push(CSV_COLS.map((c) => csvField(r[c])).join(','));
    }
    return lines.join('\n');
  }
}

const CSV_COLS = [
  'at', 'kind', 'chatId', 'projectId', 'model', 'provider',
  'promptTokens', 'completionTokens', 'reasoningTokens', 'totalTokens',
  'cost', 'costSource', 'ms', 'ttftMs', 'toolCalls', 'ok', 'error', 'backfilled',
];

// RFC-4180-style quoting.
function csvField(v) {
  const s = v == null ? '' : String(v);
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function parseDaySafe(str) {
  if (str instanceof Date) return str;
  if (typeof str !== 'string') return null;
  const m = /^(\d{4})-(\d{2})/.exec(str.trim());
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, 1);
}

function createUsageLedger(dataDir) {
  return new UsageLedger(dataDir);
}

module.exports = { createUsageLedger, UsageLedger, CSV_COLS };