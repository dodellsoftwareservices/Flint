/* ============================================================
   Flint Chat — Connectors (C3): connectors page, add/edit form,
   stdio MCP, .mcp.json import, Griffin preset, tool policy,
   test/check handling, graceful 404.
   ============================================================ */
import { api, jsonOpts } from './api.js';
import { state } from './state.js';
import { $, el, toast, relativeTime, pageHeader } from './util.js';
import { confirmDialog } from './dialog.js';

/* ---------------- cached connectors ---------------- */
let connectorsCache = [];        // latest /api/connectors payload
let connectorsLoaded = false;    // true once GET /api/connectors succeeded
let connectorsUnavailable = false; // true if /api/connectors 404
let connectorsListener = [];
export function onConnectorsChanged(fn) { connectorsListener.push(fn); return () => { connectorsListener = connectorsListener.filter((f) => f !== fn); }; }
function emitConnectorsChanged() { connectorsListener.slice().forEach((fn) => fn()); }

export function connectorsAvailable() { return connectorsLoaded; }
export function getConnectors() { return connectorsCache.slice(); }
export function getConnectorById(id) { return connectorsCache.find((c) => c.id === id) || null; }
export function getConnectorsUnavailable() { return connectorsUnavailable; }

/** Fetch /api/connectors. Graceful: 404 -> unavailable, others -> empty. */
export async function loadConnectors({ silent } = {}) {
  try {
    const data = await api('/api/connectors');
    connectorsCache = Array.isArray(data.connectors) ? data.connectors : [];
    connectorsLoaded = true;
    connectorsUnavailable = false;
  } catch (e) {
    connectorsLoaded = false;
    connectorsUnavailable = e.status === 404;
    connectorsCache = [];
    if (!silent && e.status !== 404) toast('Could not load connectors: ' + e.message, true);
  }
  emitConnectorsChanged();
  return connectorsCache;
}

/* ---------------- status helpers (shared with context / projects) ---------------- */
export function checkStatus(c) {
  const last = c && c.lastCheck;
  if (!last) return 'none';
  return last.ok ? 'ok' : 'failed';
}
export function statusDot(c) {
  const st = checkStatus(c);
  const d = el('span', { class: 'status-dot' + (st === 'ok' ? ' ok' : st === 'failed' ? ' failed' : '') });
  d.title = st === 'ok' ? 'Last check passed' : st === 'failed' ? 'Last check failed' : 'Never checked';
  return d;
}

export function connectorTransport(c) {
  if (c && c.kind === 'mcp' && c.transport === 'stdio') return 'Local command';
  if (c && c.kind === 'mcp') return 'MCP · HTTP';
  if (c && c.kind === 'openai') return 'OpenAI-compatible';
  if (c && c.kind === 'http') return 'Health check';
  return c ? c.kind : '';
}

export function lastCheckMs(c) {
  const at = c && c.lastCheck && c.lastCheck.at;
  return at ? relativeTime(at) : '';
}

/* ============================================================
   CONNECTORS PAGE
   ============================================================ */
let formState = null;        // { mode:'add'|'edit', data: model } mutable model
let importOpen = false;
let griffinOpen = false;
let toolsCache = {};

export async function openConnectorsPage() {
  document.dispatchEvent(new Event('flint:close-popovers'));
  $('pane-connectors').classList.remove('hidden');
  $('pane-chat').classList.add('hidden');
  $('pane-project').classList.add('hidden');
  $('pane-skills').classList.add('hidden');
  setPageView('connectors', 'Connectors');
  formState = null;
  importOpen = false;
  griffinOpen = false;
  await loadConnectors();
  // auto-check: run test-all if newest lastCheck is older than 5 minutes
  const newest = connectorsCache.reduce((acc, c) => {
    const t = c.lastCheck && c.lastCheck.at ? new Date(c.lastCheck.at).getTime() : null;
    return (t != null && (acc === null || t > acc)) ? t : acc;
  }, null);
  if (connectorsLoaded && newest != null && (Date.now() - newest) > 5 * 60 * 1000) {
    runTestAll({ background: true });
  }
  renderConnectorsPage();
}

export function closeConnectorsPage() {
  if ($('pane-connectors').classList.contains('hidden')) return;
  $('pane-connectors').classList.add('hidden');
  clearPageView('connectors');
  if (!$('pane-project').classList.contains('hidden')) return;
  $('pane-chat').classList.remove('hidden');
}

const PLUS_ICON = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M8 3v10M3 8h10"/></svg>';

function addConnectorBtn() {
  const b = el('button', {
    type: 'button', class: 'primary-btn',
    onclick: () => { formState = { mode: 'add', data: emptyModel() }; importOpen = false; griffinOpen = false; renderConnectorsPage(); }
  });
  const span = el('span', { class: 'btn-label' });
  span.innerHTML = PLUS_ICON;
  span.appendChild(document.createTextNode(' Add connector'));
  b.appendChild(span);
  return b;
}

function renderConnectorsPage() {
  const body = $('connectors-body');
  body.textContent = '';

  // shared page header: title + one-line description, actions on the right
  body.appendChild(pageHeader('Connectors', 'MCP servers the assistant can call as tools — connected locally, no cloud.', [addConnectorBtn()]));

  const toolbar = el('div', { class: 'connectors-toolbar' });
  toolbar.appendChild(el('button', {
    type: 'button', class: 'small-btn', text: 'Test all',
    onclick: () => runTestAll({ background: false })
  }));
  toolbar.appendChild(el('button', {
    type: 'button', class: 'small-btn', text: 'Import .mcp.json',
    onclick: () => { importOpen = !importOpen; griffinOpen = false; if (importOpen) formState = null; renderConnectorsPage(); }
  }));
  body.appendChild(toolbar);

  if (connectorsUnavailable) {
    import('./usage.js').then((m) => {
      body.appendChild(m.emptyStateEl({
        icon: 'plug',
        text: 'Connectors aren\'t available right now — the MCP service may be starting up.',
        onRetry: () => openConnectorsPage()
      }));
    });
    return;
  }

  if (importOpen) renderImportPanel(body);
  if (griffinOpen) renderGriffinPanel(body);
  if (formState) renderConnectorForm(body);

  const listWrap = el('div', { class: 'connectors-list', style: { display: 'flex', flexDirection: 'column', gap: '10px' } });
  if (!connectorsCache.length) {
    listWrap.appendChild(el('div', { class: 'empty-hint' }, [
      el('p', { text: 'No connectors yet — add one to give the assistant access to an MCP server.' }),
      addConnectorBtn()
    ]));
  } else {
    connectorsCache.forEach((c) => listWrap.appendChild(renderConnectorCard(c)));
  }
  body.appendChild(listWrap);
}

/* ---------------- connector card ---------------- */
function isStdio(c) {
  return !!(c && c.kind === 'mcp' && c.transport === 'stdio');
}

/** The "address" line for a connector: command line (monospace) + working
    folder for stdio, or the URL for everything else. */
function connectorAddress(c) {
  if (isStdio(c)) {
    const cmd = (c.stdio && c.stdio.command) || '';
    const args = getArgsStr(c.stdio && c.stdio.args);
    const line = (cmd + (args ? ' ' + args : '')).trim();
    return { line: line || 'local stdio command', sub: (c.stdio && c.stdio.cwd) || '' };
  }
  return { line: c.url || '', sub: '' };
}

function renderConnectorCard(c) {
  const card = el('div', { class: 'connector-card' });
  const head = el('div', { class: 'connector-card-head' });
  head.appendChild(statusDot(c));
  head.appendChild(el('span', { class: 'connector-name', text: c.name || c.id, title: c.name || c.id }));
  head.appendChild(el('span', { class: 'connector-kind', text: c.kind === 'mcp' ? connectorTransport(c) : c.kind }));
  card.appendChild(head);

  const addr = connectorAddress(c);
  if (addr.line || addr.sub) {
    const addrBox = el('div', { class: 'connector-addr' });
    const lineEl = el('div', { class: 'connector-url' + (isStdio(c) ? ' mono' : ''), text: addr.line, title: addr.line });
    addrBox.appendChild(lineEl);
    if (addr.sub) addrBox.appendChild(el('div', { class: 'connector-url-sub dim', text: addr.sub, title: addr.sub }));
    card.appendChild(addrBox);
  }

  const check = el('div', { class: 'connector-check' });
  const ck = c.lastCheck;
  if (ck) {
    const summary = ck.summary && /null/.test(String(ck.summary)) ? '' : (ck.summary || '');
    // The server's summary already starts with "OK · …" or "Failed · …"; don't say it twice.
    const detailText = summary.replace(/^(OK|Failed)\s*·\s*/i, '');
    check.appendChild(el('span', { text: (ck.ok ? 'Connected' : 'Failed') + (detailText ? ' · ' + detailText : '') }));
    if (ck.ms != null) check.appendChild(el('span', { class: 'dim', text: Math.round(ck.ms) + ' ms' }));
    const t = lastCheckMs(c);
    if (t) check.appendChild(el('span', { class: 'dim', text: '· ' + t }));
  } else {
    check.appendChild(el('span', { class: 'dim', text: 'Never checked' }));
  }
  card.appendChild(check);

  // actions: enable toggle, policy, Test / Edit / Delete
  const actions = el('div', { class: 'connector-actions' });
  const en = el('label', { class: 'connector-enable' });
  const cb = el('input', { type: 'checkbox', checked: c.enabled !== false });
  cb.addEventListener('change', () => setEnabled(c.id, cb.checked));
  en.appendChild(cb);
  en.appendChild(el('span', { text: 'Enabled' }));
  actions.appendChild(en);

  actions.appendChild(el('label', { class: 'dim', style: { display: 'inline-flex', alignItems: 'center', gap: '4px' }, children: [el('span', { text: 'Policy' }), policySelect(c)] }));

  actions.appendChild(el('button', { type: 'button', class: 'small-btn', text: 'Test', onclick: () => testConnector(c.id) }));
  actions.appendChild(el('button', {
    type: 'button', class: 'small-btn', text: 'Edit',
    onclick: () => { formState = { mode: 'edit', editId: c.id, data: modelFromConnector(c) }; importOpen = false; griffinOpen = false; renderConnectorsPage(); }
  }));
  actions.appendChild(el('button', {
    type: 'button', class: 'small-btn', text: 'Delete',
    onclick: async () => { if (await confirmDialog('Delete connector "' + (c.name || c.id) + '"?', { confirmLabel: 'Delete', danger: true })) await deleteConnector(c.id); }
  }));
  card.appendChild(actions);

  const det = el('details', { class: 'connector-detail' });
  det.appendChild(el('summary', { text: 'Details' }));
  det.appendChild(renderConnectorDetail(c));
  card.appendChild(det);
  return card;
}

function policySelect(c) {
  const s = el('select', { class: 'connector-policy' });
  [['ask', 'Ask'], ['allow-read', 'Allow read-only'], ['allow-all', 'Allow all']].forEach(([v, label]) => {
    const o = el('option', { value: v, text: label });
    o.selected = (c.toolPolicy || 'ask') === v;
    s.appendChild(o);
  });
  s.addEventListener('change', () => setPolicy(c.id, s.value));
  return s;
}

function getArgsStr(args) {
  return Array.isArray(args) ? args.join(' ') : String(args || '');
}

/** Key used in check-detail maps for a tool (slug or raw name). */
function toolKey(t) {
  const name = (t && t.name) || t || '';
  return String(name).toLowerCase().replace(/[^a-z0-9]+/g, '_');
}

function renderConnectorDetail(c) {
  const wrap = el('div');
  const detail = c.lastCheck && c.lastCheck.detail;
  if (c.kind === 'mcp') {
    const addr = connectorAddress(c);
    const meta = el('div', { class: 'connector-meta-row' });
    meta.appendChild(el('span', { text: c.id + ' · ' + connectorTransport(c) }));
    const addrLine = el('div', { class: 'mono', text: addr.line || '' });
    if (addr.sub) addrLine.title = addr.sub;
    meta.appendChild(addrLine);
    wrap.appendChild(meta);
    const toolsEl = el('div', { class: 'connector-chips' });
    toolsEl.appendChild(el('span', { class: 'connector-meta-row', text: 'Tools:' }));
    wrap.appendChild(toolsEl);
    if (c.enabled !== false) {
      getConnectorTools(c.id).then((tools) => {
        const list = Array.isArray(tools) ? tools : [];
        if (!list.length) { toolsEl.appendChild(el('span', { class: 'connector-chip', text: '—' })); return; }
        const toolsBox = el('div', { class: 'connector-chips' });
        const MAX = 12;
        const visible = list.slice(0, MAX);
        const extra = list.length - visible.length;
        const toolIsReadOnly = (t) => {
          const chk = c.lastCheck && c.lastCheck.detail;
          if (!chk || typeof chk !== 'object') return false;
          const rec = chk[t.name || t] || chk[toolKey(t)];
          if (!rec || typeof rec !== 'object') return false;
          return rec.readOnly === true || rec.readonly === true || rec.read_only === true || rec.access === 'read' || rec.mode === 'read';
        };
        visible.forEach((t) => {
          const name = (t && t.name) || t;
          const chip = el('span', { class: 'connector-chip tool-chip' });
          chip.appendChild(el('span', { class: 'tool-chip-name', text: name, title: name }));
          if (toolIsReadOnly(t)) chip.appendChild(el('span', { class: 'tool-chip-read', text: 'read' }));
          toolsBox.appendChild(chip);
        });
        toolsEl.appendChild(toolsBox);
        if (extra > 0) {
          const moreWrap = el('span', { class: 'connector-more' });
          const moreBtn = el('button', { type: 'button', class: 'cf-tiny connector-more-btn', text: '+' + extra + ' more' });
          const extraBox = el('span', { class: 'connector-chips hidden' });
          list.slice(MAX).forEach((t) => {
            const name = (t && t.name) || t;
            const chip = el('span', { class: 'connector-chip tool-chip' });
            chip.appendChild(el('span', { class: 'tool-chip-name', text: name, title: name }));
            if (toolIsReadOnly(t)) chip.appendChild(el('span', { class: 'tool-chip-read', text: 'read' }));
            extraBox.appendChild(chip);
          });
          moreBtn.addEventListener('click', () => {
            const isOpen = !extraBox.classList.contains('hidden');
            if (isOpen) {
              extraBox.classList.add('hidden');
              moreBtn.textContent = '+' + extra + ' more';
            } else {
              extraBox.classList.remove('hidden');
              moreBtn.textContent = 'show less';
            }
          });
          moreWrap.appendChild(moreBtn);
          toolsEl.appendChild(moreWrap);
          toolsEl.appendChild(extraBox);
        }
      }).catch(() => { toolsEl.appendChild(el('span', { class: 'connector-chip', text: 'unavailable' })); });
    }
  } else if (detail) {
    const rows = el('div', { class: 'connector-chips' });
    Object.keys(detail).forEach((k) => {
      let val = detail[k];
      if (val == null) return;              // never render "null"
      if (Array.isArray(val)) val = val.slice(0, 50).join(', ');
      else if (typeof val === 'object') val = JSON.stringify(val);
      rows.appendChild(el('span', { class: 'connector-chip', text: k + ': ' + val }));
    });
    wrap.appendChild(rows);
  } else {
    wrap.appendChild(el('div', { class: 'connector-meta-row' }, 'No check detail yet.'));
  }
  const raw = el('details', { class: 'connector-meta-row' });
  raw.appendChild(el('summary', { text: 'Raw JSON' }));
  const pre = el('pre', { class: 'tool-args' });
  pre.textContent = JSON.stringify(c, null, 2);
  raw.appendChild(pre);
  wrap.appendChild(raw);
  return wrap;
}

export async function getConnectorTools(id, { silent } = {}) {
  if (toolsCache[id]) return toolsCache[id];
  try {
    const data = await api('/api/connectors/' + id + '/tools');
    const tools = Array.isArray(data.tools) ? data.tools : [];
    toolsCache[id] = tools;
    return tools;
  } catch (e) {
    // The card already shows a failed connector's error; a toast per card is noise.
    void silent;
    return [];
  }
}

async function setEnabled(id, enabled) {
  try {
    const data = await api('/api/connectors/' + id, jsonOpts('PUT', { enabled }));
    upsertConnector(data.connector);
  } catch (e) { toast('Could not update connector: ' + e.message, true); }
}

async function setPolicy(id, toolPolicy) {
  try {
    const data = await api('/api/connectors/' + id, jsonOpts('PUT', { toolPolicy }));
    upsertConnector(data.connector);
  } catch (e) { toast('Could not update policy: ' + e.message, true); }
}

function upsertConnector(c) {
  if (!c) return;
  const i = connectorsCache.findIndex((x) => x.id === c.id);
  if (i >= 0) connectorsCache[i] = c; else connectorsCache.push(c);
  emitConnectorsChanged();
  renderConnectorsPage();
}

async function deleteConnector(id) {
  try {
    await api('/api/connectors/' + id, { method: 'DELETE' });
    delete toolsCache[id];
    connectorsCache = connectorsCache.filter((c) => c.id !== id);
    emitConnectorsChanged();
    renderConnectorsPage();
    toast('Connector deleted');
  } catch (e) { toast('Could not delete connector: ' + e.message, true); }
}

async function testConnector(id) {
  const c = connectorsCache.find((x) => x.id === id);
  if (!c) return;
  const card = findCardFor(c.name);
  const dot = card ? card.querySelector('.status-dot') : null;
  if (dot) dot.classList.add('pulsing');
  try {
    const data = await api('/api/connectors/' + id + '/test', jsonOpts('POST', {}));
    upsertConnector(data.connector);
  } catch (e) {
    toast('Test failed: ' + e.message, true);
  } finally {
    if (dot) dot.classList.remove('pulsing');
  }
}
function findCardFor(name) {
  const cards = document.querySelectorAll('.connector-card .connector-name');
  for (const n of cards) if (n.textContent === name) return n.closest('.connector-card');
  return null;
}

async function runTestAll({ background }) {
  try {
    const data = await api('/api/connectors/test-all', jsonOpts('POST', {}));
    const results = Array.isArray(data.results) ? data.results : [];
    results.forEach((r) => {
      const c = connectorsCache.find((x) => x.id === r.id);
      if (c && r.check) c.lastCheck = r.check;
    });
    emitConnectorsChanged();
    if (!background) renderConnectorsPage();
  } catch (e) {
    if (!background) toast('Test all failed: ' + e.message, true);
  }
}

/* ============================================================
   FORM MODEL
   ============================================================ */
function emptyModel() {
  return { name: '', kind: 'mcp', url: '', transport: 'http', stdio: { command: '', args: [], argsStr: '', cwd: '', env: {} }, headers: [], http: null, toolPolicy: 'ask' };
}

function modelFromConnector(c) {
  const m = emptyModel();
  m.name = c.name || '';
  m.kind = c.kind || 'mcp';
  m.url = c.url || '';
  m.transport = c.transport || 'http';
  m.http = c.http ? { method: c.http.method || 'GET', expectStatus: c.http.expectStatus != null ? c.http.expectStatus : '', expectText: c.http.expectText || '' } : { method: 'GET', expectStatus: '', expectText: '' };
  m.toolPolicy = c.toolPolicy || 'ask';
  m.headers = headerEntriesToEditor(c.headers);
  if (c.kind === 'mcp' && c.transport === 'stdio') {
    m.stdio = {
      command: (c.stdio && c.stdio.command) || '',
      args: (c.stdio && c.stdio.args) || [],
      argsStr: getArgsStr((c.stdio && c.stdio.args) || []),
      cwd: (c.stdio && c.stdio.cwd) || '',
      env: editorEnvFromRaw((c.stdio && c.stdio.env) || {})
    };
  }
  return m;
}

/* header/env editor entries: stored secrets come as { set:true, preview }. */
function headerEntriesToEditor(headers) {
  const out = [];
  Object.keys(headers || {}).forEach((k) => {
    const v = headers[k];
    if (v && typeof v === 'object' && (v.set === true || v.preview != null)) {
      out.push({ name: k, value: v, __masked: true });
    } else {
      out.push({ name: k, value: typeof v === 'string' ? v : '' });
    }
  });
  return out;
}
function editorEnvFromRaw(env) {
  const out = {};
  Object.keys(env || {}).forEach((k) => {
    const v = env[k];
    if (v && typeof v === 'object' && (v.set === true || v.preview != null)) out[k] = v;
    else out[k] = typeof v === 'string' ? v : '';
  });
  return out;
}

/* ============================================================
   ADD / EDIT FORM
   ============================================================ */
const KIND_INFO = {
  mcp: 'A Model Context Protocol server (Streamable HTTP or a local stdio command). Its tools appear in chat.',
  openai: 'Any OpenAI-compatible API (Ollama, LM Studio, vLLM…). Its models appear in the model picker.',
  http: 'Any HTTP endpoint you just want to watch. Status only — nothing is added to chat.'
};
const PRESETS = [
  { label: 'Ollama', kind: 'openai', url: 'http://localhost:11434/v1' },
  { label: 'LM Studio', kind: 'openai', url: 'http://localhost:1234/v1' },
  { label: 'MCP server', kind: 'mcp', url: 'http://localhost:8000/mcp' },
  { label: 'Health check', kind: 'http', url: 'http://localhost/', http: { method: 'GET', expectStatus: 200, expectText: '' } }
];

function renderConnectorForm(body) {
  const d = formState.data;
  if (!d.headers) d.headers = [];
  const form = el('div', { class: 'connector-form' });
  form.appendChild(el('h3', { text: formState.mode === 'edit' ? 'Edit connector' : 'Add connector' }));

  if (formState.mode === 'add') {
    form.appendChild(el('button', {
      type: 'button', class: 'small-btn', text: 'Quick-add: Griffin preset…',
      onclick: () => { formState = null; griffinOpen = true; importOpen = false; renderConnectorsPage(); }
    }));
  }

  // name
  const nameRow = el('div', { class: 'cf-row' });
  nameRow.appendChild(el('label', { text: 'Name' }));
  const nameInput = el('input', { id: 'cf-name', type: 'text', value: d.name, autocomplete: 'off', placeholder: 'e.g. Local Ollama' });
  nameInput.addEventListener('input', () => { d.name = nameInput.value; });
  nameRow.appendChild(nameInput);
  form.appendChild(nameRow);

  // kind segmented
  const kindRow = el('div', { class: 'cf-row' });
  kindRow.appendChild(el('label', { text: 'Kind' }));
  const seg = el('div', { class: 'cf-kind-seg' });
  ['mcp', 'openai', 'http'].forEach((k) => {
    const b = el('button', { type: 'button', text: k.toUpperCase(), class: d.kind === k ? 'active' : '' });
    b.addEventListener('click', () => { d.kind = k; renderConnectorsPage(); });
    seg.appendChild(b);
  });
  kindRow.appendChild(seg);
  kindRow.appendChild(el('div', { class: 'cf-kind-explain', text: KIND_INFO[d.kind] || '' }));
  form.appendChild(kindRow);

  // presets
  if (formState.mode === 'add') {
    const presets = el('div', { class: 'cf-presets' });
    presets.appendChild(el('span', { class: 'dim', text: 'Presets: ' }));
    PRESETS.forEach((p) => presets.appendChild(el('button', {
      type: 'button', class: 'small-btn', text: p.label,
      onclick: () => { d.kind = p.kind; d.url = p.url || ''; d.http = p.http ? { method: p.http.method, expectStatus: p.http.expectStatus != null ? p.http.expectStatus : '', expectText: p.http.expectText || '' } : d.http; renderConnectorsPage(); }
    })));
    form.appendChild(presets);
  }

  // mcp transport
  if (d.kind === 'mcp') {
    const tRow = el('div', { class: 'cf-row' });
    tRow.appendChild(el('label', { text: 'Transport' }));
    const tseg = el('div', { class: 'cf-kind-seg' });
    [['http', 'HTTP'], ['stdio', 'Local command']].forEach(([v, label]) => {
      const b = el('button', { type: 'button', text: label, class: (d.transport || 'http') === v ? 'active' : '' });
      b.addEventListener('click', () => { d.transport = v; renderConnectorsPage(); });
      tseg.appendChild(b);
    });
    tRow.appendChild(tseg);
    form.appendChild(tRow);
  }

  if (!(d.kind === 'mcp' && d.transport === 'stdio')) {
    const urlRow = el('div', { class: 'cf-row' });
    urlRow.appendChild(el('label', { text: 'URL' }));
    const urlInput = el('input', { id: 'cf-url', type: 'text', value: d.url || '', autocomplete: 'off', placeholder: 'http://localhost:8000/mcp' });
    urlInput.addEventListener('input', () => { d.url = urlInput.value; });
    urlRow.appendChild(urlInput);
    form.appendChild(urlRow);
  }

  // stdio fields
  if (d.kind === 'mcp' && d.transport === 'stdio') {
    d.stdio = d.stdio || { command: '', args: [], argsStr: '', cwd: '', env: {} };
    const cmdRow = el('div', { class: 'cf-row' });
    cmdRow.appendChild(el('label', { text: 'Command' }));
    const cmdInput = el('input', { type: 'text', value: d.stdio.command, autocomplete: 'off', placeholder: 'uv' });
    cmdInput.addEventListener('input', () => { d.stdio.command = cmdInput.value; });
    cmdRow.appendChild(cmdInput);
    form.appendChild(cmdRow);

    const argsRow = el('div', { class: 'cf-row' });
    argsRow.appendChild(el('label', { text: 'Arguments (space-separated, quotes respected)' }));
    const argsInput = el('input', { type: 'text', value: d.stdio.argsStr || '', autocomplete: 'off' });
    argsInput.addEventListener('input', () => { d.stdio.argsStr = argsInput.value; });
    argsRow.appendChild(argsInput);
    form.appendChild(argsRow);

    const cwdRow = el('div', { class: 'cf-row' });
    cwdRow.appendChild(el('label', { text: 'Working folder' }));
    const cwdInput = el('input', { type: 'text', value: d.stdio.cwd, autocomplete: 'off', placeholder: '/absolute/path' });
    cwdInput.addEventListener('input', () => { d.stdio.cwd = cwdInput.value; });
    cwdRow.appendChild(cwdInput);
    form.appendChild(cwdRow);

    const envRow = el('div', { class: 'cf-row' });
    envRow.appendChild(el('label', { text: 'Environment (secrets — masked after save)' }));
    const envBox = el('div', { class: 'env-editor' });
    renderEnvEditor(envBox, d.stdio.env, (env) => { d.stdio.env = env; });
    envRow.appendChild(envBox);
    form.appendChild(envRow);
  }

  // http specifics
  if (d.kind === 'http') {
    d.http = d.http || { method: 'GET', expectStatus: '', expectText: '' };
    const mRow = el('div', { class: 'cf-row cf-inline' });
    mRow.appendChild(el('label', { text: 'Method' }));
    const mSel = el('select');
    ['GET', 'HEAD', 'POST'].forEach((mth) => {
      const o = el('option', { value: mth, text: mth });
      o.selected = (d.http.method || 'GET') === mth;
      mSel.appendChild(o);
    });
    mSel.addEventListener('change', () => { d.http.method = mSel.value; });
    mRow.appendChild(mSel);
    form.appendChild(mRow);

    const stRow = el('div', { class: 'cf-row cf-inline' });
    stRow.appendChild(el('label', { text: 'Expect status' }));
    const stInput = el('input', { type: 'number', value: d.http.expectStatus, placeholder: 'e.g. 200' });
    stInput.addEventListener('input', () => { d.http.expectStatus = stInput.value; });
    stRow.appendChild(stInput);
    form.appendChild(stRow);

    const txRow = el('div', { class: 'cf-row' });
    txRow.appendChild(el('label', { text: 'Expected text (optional)' }));
    const txInput = el('input', { type: 'text', value: d.http.expectText, autocomplete: 'off' });
    txInput.addEventListener('input', () => { d.http.expectText = txInput.value; });
    txRow.appendChild(txInput);
    form.appendChild(txRow);
  }

  // headers
  const hRow = el('div', { class: 'cf-row' });
  hRow.appendChild(el('label', { text: 'Headers' }));
  const hBox = el('div', { class: 'header-editor' });
  renderHeaderEditor(hBox, d.headers, (h) => { d.headers = h; });
  hRow.appendChild(hBox);
  form.appendChild(hRow);

  // tool policy
  const tpRow = el('div', { class: 'cf-row' });
  tpRow.appendChild(el('label', { text: 'Tool policy' }));
  const tpSel = el('select', { class: 'cf-policy' });
  [['ask', 'Ask before every tool call'], ['allow-read', 'Allow read-only, ask for the rest'], ['allow-all', 'Allow all (no confirmation)']].forEach(([v, label]) => {
    const o = el('option', { value: v, text: label });
    o.selected = (d.toolPolicy || 'ask') === v;
    tpSel.appendChild(o);
  });
  tpRow.appendChild(tpSel);
  form.appendChild(tpRow);
  if ((d.toolPolicy || 'ask') === 'allow-all') {
    form.appendChild(el('div', { class: 'tool-policy-warning', text: 'WARNING: allow-all runs every tool from this connector with no confirmation. A model could act on a trading system unasked.' }));
  }
  tpSel.addEventListener('change', () => { d.toolPolicy = tpSel.value; renderConnectorsPage(); });

  // actions
  const act = el('div', { class: 'cf-actions' });
  const testBtn = el('button', { type: 'button', class: 'small-btn', text: 'Test' });
  testBtn.addEventListener('click', async () => {
    testBtn.disabled = true;
    testBtn.textContent = 'Testing…';
    try {
      const payload = collectConnectorData(d);
      const r = await api('/api/connectors/test', jsonOpts('POST', payload));
      toast((r.check && r.check.ok ? 'Connection OK' : 'Connection failed') + (r.check && r.check.summary ? ' — ' + r.check.summary : ''));
    } catch (e) {
      toast('Test failed: ' + e.message, true);
    } finally {
      testBtn.disabled = false;
      testBtn.textContent = 'Test';
    }
  });
  act.appendChild(testBtn);
  act.appendChild(el('button', { type: 'button', class: 'small-btn', text: 'Save', onclick: () => saveConnector(d) }));
  act.appendChild(el('button', {
    type: 'button', class: 'small-btn', text: 'Cancel',
    onclick: () => { formState = null; renderConnectorsPage(); }
  }));
  form.appendChild(act);
  body.prepend(form);
}

/* header editor */
function renderHeaderEditor(box, rows, onChange) {
  box.textContent = '';
  const list = rows.slice();
  function commit() {
    const clean = list.map((row) => ({ name: row.name, value: row.value, __masked: row.__masked }));
    onChange(clean);
  }
  list.forEach((row) => {
    const r = el('div', { class: 'cf-header-row' });
    const name = el('input', { type: 'text', value: row.name, autocomplete: 'off', placeholder: 'Header' });
    name.addEventListener('input', () => { row.name = name.value; commit(); });
    r.appendChild(name);
    if (row.__masked && row.value && typeof row.value === 'object') {
      const masked = el('input', { type: 'text', value: row.value.preview || '••••', disabled: true, class: 'cf-replace-input' });
      r.appendChild(masked);
      const rep = el('button', { type: 'button', class: 'cf-tiny', text: 'Replace', onclick: () => { row.__masked = false; row.value = ''; renderHeaderEditor(box, list, onChange); } });
      r.appendChild(rep);
    } else {
      const val = el('input', { type: 'text', value: typeof row.value === 'string' ? row.value : '', autocomplete: 'off', placeholder: 'Value' });
      val.addEventListener('input', () => { row.value = val.value; commit(); });
      r.appendChild(val);
      const rm = el('button', { type: 'button', class: 'cf-tiny', text: '✕', onclick: () => { const i = list.indexOf(row); if (i >= 0) list.splice(i, 1); commit(); renderHeaderEditor(box, list, onChange); } });
      r.appendChild(rm);
    }
    box.appendChild(r);
  });
  box.appendChild(el('button', { type: 'button', class: 'cf-tiny', text: '+ Add header', onclick: () => { list.push({ name: '', value: '', __masked: false }); commit(); renderHeaderEditor(box, list, onChange); } }));
}

/* env editor — values masked like headers */
function renderEnvEditor(box, env, onChange) {
  box.textContent = '';
  const rows = Object.keys(env || {}).map((k) => ({ name: k, value: env[k], __masked: !!(env[k] && typeof env[k] === 'object' && (env[k].preview != null || env[k].set === true)) }));
  function toObj() {
    const o = {};
    rows.forEach((r) => { if (r.name.trim()) o[r.name.trim()] = r.__masked ? r.value : String(r.value || ''); });
    return o;
  }
  function commit() { onChange(toObj()); }
  rows.forEach((row) => {
    const r = el('div', { class: 'cf-header-row' });
    const name = el('input', { type: 'text', value: row.name, autocomplete: 'off', placeholder: 'NAME' });
    name.addEventListener('input', () => { row.name = name.value; commit(); });
    r.appendChild(name);
    if (row.__masked && typeof row.value === 'object') {
      const masked = el('input', { type: 'text', value: row.value.preview || '••••', disabled: true, class: 'cf-replace-input' });
      r.appendChild(masked);
      const rep = el('button', { type: 'button', class: 'cf-tiny', text: 'Replace', onclick: () => { row.__masked = false; row.value = ''; renderEnvEditor(box, toObj(), onChange); } });
      r.appendChild(rep);
    } else {
      const val = el('input', { type: 'text', value: typeof row.value === 'string' ? row.value : '', autocomplete: 'off', placeholder: 'Value' });
      val.addEventListener('input', () => { row.value = val.value; commit(); });
      r.appendChild(val);
      const rm = el('button', { type: 'button', class: 'cf-tiny', text: '✕', onclick: () => { const i = rows.indexOf(row); if (i >= 0) rows.splice(i, 1); renderEnvEditor(box, toObj(), onChange); } });
      r.appendChild(rm);
    }
    box.appendChild(r);
  });
  box.appendChild(el('button', { type: 'button', class: 'cf-tiny', text: '+ Add env', onclick: () => { rows.push({ name: '', value: '', __masked: false }); renderEnvEditor(box, toObj(), onChange); } }));
}

function splitArgs(s) {
  const out = [];
  const re = /"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|(\S+)/g;
  let m;
  while ((m = re.exec(s))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

function collectConnectorData(d) {
  const payload = { name: d.name.trim(), kind: d.kind };
  const headers = {};
  (d.headers || []).forEach((row) => {
    const n = (row.name || '').trim();
    if (!n) return;
    if (row.__masked) headers[n] = null; // keep stored value
    else headers[n] = row.value || '';
  });
  if (Object.keys(headers).length) payload.headers = headers;

  if (d.kind === 'mcp' && d.transport === 'stdio') {
    const env = {};
    Object.keys((d.stdio && d.stdio.env) || {}).forEach((k) => {
      const v = d.stdio.env[k];
      env[k] = (v && typeof v === 'object') ? null : String(v || '');
    });
    payload.transport = 'stdio';
    payload.stdio = {
      command: (d.stdio && d.stdio.command || '').trim(),
      args: splitArgs((d.stdio && d.stdio.argsStr) || ''),
      cwd: (d.stdio && d.stdio.cwd || '').trim(),
      env
    };
  } else {
    payload.url = (d.url || '').trim();
  }
  if (d.kind === 'http' && d.http) {
    payload.http = {
      method: d.http.method || 'GET',
      expectStatus: d.http.expectStatus !== '' && d.http.expectStatus != null ? Number(d.http.expectStatus) : null,
      expectText: d.http.expectText || null
    };
  }
  payload.toolPolicy = d.toolPolicy || 'ask';
  return payload;
}

async function saveConnector(d) {
  if (!d.name.trim()) { toast('Name is required', true); return; }
  try {
    const payload = collectConnectorData(d);
    let resp;
    if (formState.mode === 'edit') {
      resp = await api('/api/connectors/' + formState.editId, jsonOpts('PUT', payload));
    } else {
      resp = await api('/api/connectors', jsonOpts('POST', payload));
    }
    upsertConnector(resp.connector);
    formState = null;
    renderConnectorsPage();
    toast('Connector saved');
  } catch (e) {
    toast('Could not save connector: ' + e.message, true);
  }
}

/* ============================================================
   IMPORT .mcp.json
   ============================================================ */
function renderImportPanel(body) {
  const box = el('div', { class: 'mcp-import' });
  box.appendChild(el('h3', { text: 'Import .mcp.json (Claude-desktop style)' }));
  const row = el('div', { class: 'mcp-import-row' });
  const pathInput = el('input', { type: 'text', placeholder: 'Path to .mcp.json', autocomplete: 'off' });
  const findBtn = el('button', { type: 'button', class: 'small-btn', text: 'Find servers' });
  row.appendChild(pathInput);
  row.appendChild(findBtn);
  box.appendChild(row);

  const listWrap = el('div', { class: 'mcp-import-list' });
  box.appendChild(listWrap);
  findBtn.addEventListener('click', async () => {
    listWrap.textContent = '';
    if (!pathInput.value.trim()) { toast('Enter a path', true); return; }
    findBtn.disabled = true;
    findBtn.textContent = 'Finding…';
    try {
      const data = await api('/api/connectors/import-mcp-json', jsonOpts('POST', { path: pathInput.value.trim() }));
      const found = Array.isArray(data.found) ? data.found : [];
      if (!found.length) { listWrap.appendChild(el('div', { class: 'dim' }, 'No MCP servers found.')); return; }
      const checked = new Set(found.map((_, i) => i));
      function renderChecks() {
        listWrap.textContent = '';
        found.forEach((f, i) => {
          const rowEl = el('label', { class: 'mcp-import-check' });
          const cb = el('input', { type: 'checkbox', checked: checked.has(i) });
          cb.addEventListener('change', () => { if (cb.checked) checked.add(i); else checked.delete(i); });
          rowEl.appendChild(cb);
          const isStdio = f.transport === 'stdio' || !!f.command;
          const src = isStdio ? (f.command + ' ' + (f.args || []).join(' ')) : (f.url || '');
          rowEl.appendChild(el('span', { text: (f.name || 'server') + (src ? ' — ' + src : '') }));
          listWrap.appendChild(rowEl);
        });
        listWrap.appendChild(el('div', { class: 'mcp-import-actions' },
          el('button', { type: 'button', class: 'small-btn', text: 'Add selected', onclick: () => addImportedConnectors(found, checked) })));
      }
      renderChecks();
    } catch (e) {
      listWrap.appendChild(el('div', { class: 'dim' }, e.message || 'Could not read file'));
    } finally {
      findBtn.disabled = false;
      findBtn.textContent = 'Find servers';
    }
  });
  body.prepend(box);
}

async function addImportedConnectors(found, checked) {
  const selected = found.filter((_, i) => checked.has(i));
  if (!selected.length) { toast('Select at least one server', true); return; }
  let added = 0;
  for (const f of selected) {
    const isStdio = f.transport === 'stdio' || !!f.command;
    const payload = { name: f.name, kind: 'mcp', toolPolicy: 'ask' };
    if (isStdio) {
      payload.transport = 'stdio';
      payload.stdio = { command: f.command || '', args: f.args || [], cwd: f.cwd || '', env: {} };
    } else {
      payload.url = f.url;
    }
    try {
      const data = await api('/api/connectors', jsonOpts('POST', payload));
      connectorsCache.push(data.connector);
      added++;
    } catch (e) { /* continue */ }
  }
  if (added) {
    emitConnectorsChanged();
    importOpen = false;
    renderConnectorsPage();
    toast('Imported ' + added + ' connector' + (added === 1 ? '' : 's'));
  } else {
    toast('No connectors could be imported', true);
  }
}

/* ============================================================
   GRIFFIN PRESET
   ============================================================ */
function renderGriffinPanel(body) {
  const DEFAULT = '~/Desktop/internetmoney/hedge-fund/hedge';
  const box = el('div', { class: 'mcp-import' });
  box.appendChild(el('h3', { text: 'Griffin quick-add' }));
  const folderRow = el('div', { class: 'mcp-import-row' });
  const folderInput = el('input', { type: 'text', value: DEFAULT, autocomplete: 'off', placeholder: 'Griffin folder' });
  folderRow.appendChild(folderInput);
  const buildBtn = el('button', { type: 'button', class: 'small-btn', text: 'Find Griffin servers' });
  folderRow.appendChild(buildBtn);
  folderInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') buildBtn.click(); });
  box.appendChild(folderRow);
  const selBox = el('div', { class: 'mcp-import-list' });
  box.appendChild(selBox);
  box.appendChild(el('button', { type: 'button', class: 'small-btn', text: 'Close', style: { alignSelf: 'flex-start' }, onclick: () => { griffinOpen = false; renderConnectorsPage(); } }));

  buildBtn.addEventListener('click', async () => {
    selBox.textContent = '';
    const folder = folderInput.value.trim() || DEFAULT;
    const opts = [
      { label: 'Griffin dashboard', idx: 0, payload: { name: 'Griffin dashboard', kind: 'http', url: 'http://127.0.0.1:8088/', http: { method: 'GET', expectStatus: 200, expectText: null } } },
      { label: 'Hummingbot API', idx: 1, payload: { name: 'Hummingbot API', kind: 'http', url: 'http://127.0.0.1:8000/', http: { method: 'GET', expectStatus: 200, expectText: 'running' } } }
    ];
    try {
      const data = await api('/api/connectors/import-mcp-json', jsonOpts('POST', { path: folder.replace(/\/$/, '') + '/condor/.mcp.json' }));
      (Array.isArray(data.found) ? data.found : []).forEach((f) => {
        const isStdio = f.transport === 'stdio' || !!f.command;
        const payload = { name: 'Griffin · ' + f.name, kind: 'mcp', toolPolicy: 'ask', transport: 'stdio' };
        if (isStdio) {
          payload.stdio = { command: f.command, args: f.args || [], cwd: (f.cwd && f.cwd.startsWith('/') ? f.cwd : (folder.replace(/\/$/, '') + '/condor')), env: {} };
        } else {
          payload.transport = 'http';
          payload.url = f.url;
        }
        opts.push({ label: 'Griffin · ' + f.name, idx: opts.length, payload });
      });
    } catch (e) {
      if (e.status !== 404) toast('Could not read condor/.mcp.json: ' + e.message, true);
    }
    const checked = new Set(opts.map((o, i) => i));
    function render() {
      selBox.textContent = '';
      opts.forEach((o, i) => {
        const rowEl = el('label', { class: 'mcp-import-check' });
        const cb = el('input', { type: 'checkbox', checked: checked.has(i) });
        cb.addEventListener('change', () => { if (cb.checked) checked.add(i); else checked.delete(i); });
        rowEl.appendChild(cb);
        rowEl.appendChild(el('span', { text: o.label }));
        selBox.appendChild(rowEl);
      });
      selBox.appendChild(el('div', { class: 'mcp-import-actions' },
        el('button', { type: 'button', class: 'small-btn', text: 'Add & test selected', onclick: () => addAndTestGriffin(opts, checked) })));
    }
    render();
  });
  body.prepend(box);
}

async function addAndTestGriffin(opts, checked) {
  const selected = opts.filter((_, i) => checked.has(i));
  if (!selected.length) { toast('Select at least one item', true); return; }
  const results = [];
  for (const o of selected) {
    let created = null;
    try {
      const d = await api('/api/connectors', jsonOpts('POST', o.payload));
      connectorsCache.push(d.connector);
      created = d.connector;
    } catch (e) {
      results.push({ label: o.label, ok: false, err: e.message });
      continue;
    }
    try {
      const tc = await api('/api/connectors/' + created.id + '/test', jsonOpts('POST', {}));
      upsertConnectorKeep(tc.connector || created);
      results.push({ label: o.label, ok: !!(tc.check && tc.check.ok), msg: tc.check ? tc.check.summary : '' });
    } catch (e) {
      results.push({ label: o.label, ok: false, err: e.message });
    }
  }
  emitConnectorsChanged();
  renderConnectorsPage();
  const body = $('connectors-body');
  const box = el('div', { class: 'mcp-import' });
  box.appendChild(el('h3', { text: 'Griffin add results' }));
  results.forEach((r) => {
    const line = r.ok ? ('OK' + (r.msg ? ' — ' + r.msg : '')) : ('failed' + (r.err ? ' — ' + r.err : ''));
    box.appendChild(el('div', { class: 'connector-check' },
      el('span', { text: r.label + ': ' + line, style: { color: r.ok ? 'var(--green)' : 'var(--red)' } })));
    if (!r.ok && String(r.label).toLowerCase().includes('dashboard')) {
      box.appendChild(el('div', { class: 'connector-meta-row' }, 'Griffin is not running — start it with: cd condor && make run'));
    }
  });
  body.prepend(box);
}

function upsertConnectorKeep(c) {
  if (!c) return;
  const i = connectorsCache.findIndex((x) => x.id === c.id);
  if (i >= 0) connectorsCache[i] = c; else connectorsCache.push(c);
}

/* ============================================================
   Page-view integration with sidebar header
   ============================================================ */
function setPageView(kind, label) {
  import('./sidebar.js').then((m) => m.setPageView(kind, label));
}
function clearPageView(kind) {
  import('./sidebar.js').then((m) => m.clearPageView(kind));
}

/* expose state for FlintsTest / shared use */
export { state };