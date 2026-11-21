'use strict';

// Skills routes (B2): list, detail, CRUD on library skills, import and the
// per-file text endpoint. All skill-folder reads are sandboxed in lib/skills.js
// (realpath containment, size caps). Errors are thrown with .status and the
// dispatcher turns them into `{ error }` responses.

const path = require('node:path');

const skillsLib = require('../skills');

function listSkills(store) {
  const { skills, sources } = skillsLib.listSkills(store);
  return { skills, sources };
}

function getSkillDetail(store, id) {
  const skill = skillsLib.skillDetail(store, id);
  return { json: { skill } };
}

function createSkill(store, body) {
  const skill = skillsLib.createSkill(store, body || {});
  return { status: 201, json: { skill } };
}

function updateSkill(store, id, body) {
  const skill = skillsLib.updateSkill(store, id, body || {});
  return { json: { skill } };
}

function deleteSkill(store, id) {
  return { json: skillsLib.deleteSkill(store, id) };
}

function importSkill(store, body) {
  const p = body && typeof body.path === 'string' ? body.path : '';
  if (!p.trim()) {
    const err = new Error('path is required');
    err.status = 400;
    throw err;
  }
  const skill = skillsLib.importSkill(store, p);
  return { status: 201, json: { skill } };
}

function getSkillFile(store, id, query) {
  const entry = skillsLib.getSkill(store, id);
  if (!entry) {
    const err = new Error('skill not found');
    err.status = 404;
    throw err;
  }
  const rel = query.get('path') || '';
  if (!rel) {
    const err = new Error('path is required');
    err.status = 400;
    throw err;
  }
  const { content } = skillsLib.readSkillFile(entry.folder, rel);
  return { json: { path: rel, content } };
}

module.exports = {
  listSkills,
  getSkillDetail,
  createSkill,
  updateSkill,
  deleteSkill,
  importSkill,
  getSkillFile,
};