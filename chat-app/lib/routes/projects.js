'use strict';

// Project routes (JSON).
// The project files endpoints are unchanged in Round A (text only).

const crypto = require('node:crypto');
const { Store } = require('../store');
// chat.js also requires this module, so resolve validateSkills at call time
// rather than destructuring it while chat.js is still loading.
const validateSkills = (...args) => require('./chat').validateSkills(...args);
const { validateConnectors } = require('../connectors');

const MAX_FILE_BYTES = 1024 * 1024; // 1 MB per project file

function projectSummary(store, p) {
  const files = Array.isArray(p.files) ? p.files : [];
  const { files: _f, ...rest } = p;
  return {
    ...rest,
    fileCount: files.length,
    chatCount: store.listChats().filter((c) => c.projectId === p.id).length,
  };
}

function listProjects(store) {
  return { projects: store.listProjects().map((p) => projectSummary(store, p)) };
}

function createProject(store, body) {
  if (typeof body.name !== 'string' || !body.name.trim()) {
    return { status: 400, json: { error: 'name is required' } };
  }
  const now = new Date().toISOString();
  const project = {
    id: crypto.randomUUID(),
    name: body.name.trim(),
    instructions: typeof body.instructions === 'string' ? body.instructions : '',
    model: typeof body.model === 'string' ? body.model : '',
    group: typeof body.group === 'string' ? body.group.trim() : '',
    files: [],
    createdAt: now,
    updatedAt: now,
  };
  if (body.params !== undefined) {
    const params = validateParams(store, body.params);
    if (!params.ok) return { status: 400, json: { error: params.error } };
    project.params = params.value;
  }
  if (body.budgetUsd !== undefined) {
    const b = validateBudgetUsd(body.budgetUsd);
    if (!b.ok) return { status: 400, json: { error: b.error } };
    project.budgetUsd = b.value;
  }
  store.upsertProject(project);
  return { status: 201, json: { project } };
}

function getProject(store, id) {
  const p = store.getProject(id);
  if (!p) return { status: 404, json: { error: 'project not found' } };
  return { json: { project: p } };
}

function updateProject(store, id, body, connectors) {
  const p = store.getProject(id);
  if (!p) return { status: 404, json: { error: 'project not found' } };
  if (body.name !== undefined) {
    if (typeof body.name !== 'string' || !body.name.trim()) {
      return { status: 400, json: { error: 'name is required' } };
    }
    p.name = body.name.trim();
  }
  if (body.instructions !== undefined) p.instructions = String(body.instructions);
  if (body.model !== undefined) p.model = String(body.model);
  // E2: project group ("" clears); max 60 chars.
  if (body.group !== undefined) {
    const g = typeof body.group === 'string' ? body.group.trim() : '';
    if (g.length > 60) return { status: 400, json: { error: 'group must be at most 60 characters' } };
    p.group = g;
  }
  // D2: Project.params — same validation as settings defaultParams.
  if (body.params !== undefined) {
    const params = validateParams(store, body.params);
    if (!params.ok) return { status: 400, json: { error: params.error } };
    if (Object.keys(params.value).length) p.params = params.value;
    else delete p.params;
  }
  // E1: per-project budget (>= 0 or null).
  if (body.budgetUsd !== undefined) {
    const b = validateBudgetUsd(body.budgetUsd);
    if (!b.ok) return { status: 400, json: { error: b.error } };
    if (b.value == null) delete p.budgetUsd;
    else p.budgetUsd = b.value;
  }
  if (body.skills !== undefined) {
    p.skills = validateSkills(store, body.skills);
    if (!p.skills.length) delete p.skills;
  }
  // C2: project connectors; unknown ids → 400.
  if (body.connectors !== undefined) {
    try {
      p.connectors = validateConnectors(connectors, body.connectors);
      if (!p.connectors.length) delete p.connectors;
    } catch (err) {
      return { status: err.status || 400, json: { error: err.message || 'invalid connectors' } };
    }
  }
  p.updatedAt = new Date().toISOString();
  store.upsertProject(p);
  return { json: { project: p } };
}

function deleteProject(store, id) {
  const p = store.getProject(id);
  if (!p) return { status: 404, json: { error: 'project not found' } };
  store.deleteProject(id);
  return { json: { ok: true } };
}

function addProjectFile(store, id, body) {
  const p = store.getProject(id);
  if (!p) return { status: 404, json: { error: 'project not found' } };
  if (typeof body.name !== 'string' || !body.name.trim()) {
    return { status: 400, json: { error: 'name is required' } };
  }
  if (typeof body.content !== 'string') {
    return { status: 400, json: { error: 'content is required' } };
  }
  if (Buffer.byteLength(body.content, 'utf8') > MAX_FILE_BYTES) {
    return { status: 413, json: { error: 'file too large (max 1 MB)' } };
  }
  const file = {
    id: crypto.randomUUID(),
    name: body.name.trim(),
    content: body.content,
    bytes: Buffer.byteLength(body.content, 'utf8'),
    addedAt: new Date().toISOString(),
    enabled: body.enabled === false ? false : true,
  };
  p.files = Array.isArray(p.files) ? p.files : [];
  p.files.push(file);
  p.updatedAt = new Date().toISOString();
  store.upsertProject(p);
  return { status: 201, json: { file } };
}

function deleteProjectFile(store, projectId, fileId) {
  const p = store.getProject(projectId);
  if (!p) return { status: 404, json: { error: 'project not found' } };
  const before = p.files.length;
  p.files = p.files.filter((f) => f.id !== fileId);
  if (p.files.length === before) {
    return { status: 404, json: { error: 'file not found' } };
  }
  p.updatedAt = new Date().toISOString();
  store.upsertProject(p);
  return { json: { ok: true } };
}

// E2: PUT /api/projects/:id/files/:fileId { enabled: bool }.
function updateProjectFileEnabled(store, projectId, fileId, body) {
  const p = store.getProject(projectId);
  if (!p) return { status: 404, json: { error: 'project not found' } };
  const file = (p.files || []).find((f) => f.id === fileId);
  if (!file) return { status: 404, json: { error: 'file not found' } };
  if (typeof body.enabled !== 'boolean') {
    return { status: 400, json: { error: 'enabled must be a boolean' } };
  }
  file.enabled = body.enabled;
  p.updatedAt = new Date().toISOString();
  store.upsertProject(p);
  return { json: { file } };
}

// D2: validate a params object with the same ranges as settings defaultParams
// (unknown keys → 400).
const PARAM_FIELDS = {
  temperature: { type: 'number', range: [0, 2] },
  top_p: { type: 'number', range: [0, 1] },
  max_tokens: { type: 'number', int: true, min: 1, max: 200000 },
  seed: { type: 'number', int: true, min: 0 },
  reasoning: { type: 'enum', values: ['off', 'low', 'medium', 'high'] },
  webSearch: { type: 'boolean' },
  systemPrompt: { type: 'string', maxlen: 20000 },
  style: { type: 'string', maxlen: 100 },
};
function validateParams(store, value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, error: 'params must be an object' };
  }
  const out = {};
  for (const key of Object.keys(value)) {
    if (!(key in PARAM_FIELDS)) return { ok: false, error: `unknown params key: ${key}` };
    const def = PARAM_FIELDS[key];
    const v = value[key];
    if (v === undefined || v === null || v === '') continue;
    if (def.type === 'enum') {
      if (!def.values.includes(v)) return { ok: false, error: `'${key}' must be one of ${def.values.join(', ')}` };
    } else if (def.type === 'boolean') {
      if (typeof v !== 'boolean') return { ok: false, error: `'${key}' must be a boolean` };
    } else if (def.type === 'number') {
      const n = Number(v);
      if (!Number.isFinite(n)) return { ok: false, error: `'${key}' must be a number` };
      if (def.range && (n < def.range[0] || n > def.range[1])) return { ok: false, error: `'${key}' must be between ${def.range[0]} and ${def.range[1]}` };
      if (def.min != null && n < def.min) return { ok: false, error: `'${key}' must be at least ${def.min}` };
      if (def.max != null && n > def.max) return { ok: false, error: `'${key}' must be at most ${def.max}` };
      out[key] = def.int === true ? Math.round(n) : n;
    } else {
      out[key] = String(v);
    }
  }
  return { ok: true, value: out };
}

function validateBudgetUsd(value) {
  if (value === null || value === undefined || value === '') return { ok: true, value: null };
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return { ok: false, error: 'budgetUsd must be a non-negative number or null' };
  return { ok: true, value: n };
}

module.exports = {
  listProjects,
  createProject,
  getProject,
  updateProject,
  deleteProject,
  addProjectFile,
  deleteProjectFile,
  updateProjectFileEnabled,
  validateParams,
  validateBudgetUsd,
  MAX_FILE_BYTES,
};