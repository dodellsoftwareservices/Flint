'use strict';

// Project routes (JSON).
// The project files endpoints are unchanged in Round A (text only).

const crypto = require('node:crypto');
const { Store } = require('../store');
const { validateSkills, validateConnectors } = require('./chat');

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
    files: [],
    createdAt: now,
    updatedAt: now,
  };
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

module.exports = {
  listProjects,
  createProject,
  getProject,
  updateProject,
  deleteProject,
  addProjectFile,
  deleteProjectFile,
  MAX_FILE_BYTES,
};