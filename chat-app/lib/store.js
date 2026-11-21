'use strict';

// JSON-file persistence for projects, chats and settings.
//
//   dataDir/settings.json          (single object, mode 0600)
//   dataDir/projects.json          (array of Project)
//   dataDir/chats/<id>.json        (one Chat per file)
//
// All writes are atomic: write `<file>.tmp` then rename over the target.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ID_RE = /^[0-9a-f-]{36}$/;

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function readJson(file, fallback) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file, value, mode) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  if (mode !== undefined) {
    try {
      fs.chmodSync(tmp, mode);
    } catch {
      // best effort
    }
  }
  fs.renameSync(tmp, file);
}

function newId() {
  return crypto.randomUUID();
}

function nowIso() {
  return new Date().toISOString();
}

class Store {
  constructor(dataDir) {
    this.dataDir = dataDir;
    ensureDir(dataDir);
    ensureDir(this.chatsDir());
    ensureDir(this.skillsDir());
  }

  chatsDir() {
    return path.join(this.dataDir, 'chats');
  }

  // B1: the built-in skill Library (skills the user writes or imports).
  skillsDir() {
    return path.join(this.dataDir, 'skills');
  }

  settingsFile() {
    return path.join(this.dataDir, 'settings.json');
  }

  projectsFile() {
    return path.join(this.dataDir, 'projects.json');
  }

  chatFile(id) {
    return path.join(this.chatsDir(), `${id}.json`);
  }

  // ---------------------------------------------------------------- settings

  getSettings() {
    return readJson(this.settingsFile(), {});
  }

  saveSettings(patch) {
    const cur = this.getSettings();
    const next = { ...cur, ...patch };
    writeJsonAtomic(this.settingsFile(), next, 0o600);
    return next;
  }

  // ---------------------------------------------------------------- projects

  listProjects() {
    return readJson(this.projectsFile(), []);
  }

  saveProjects(projects) {
    writeJsonAtomic(this.projectsFile(), projects);
  }

  getProject(id) {
    if (!ID_RE.test(id)) return null;
    return this.listProjects().find((p) => p.id === id) || null;
  }

  upsertProject(project) {
    const projects = this.listProjects();
    const i = projects.findIndex((p) => p.id === project.id);
    if (i === -1) projects.push(project);
    else projects[i] = project;
    this.saveProjects(projects);
    return project;
  }

  deleteProject(id) {
    const projects = this.listProjects().filter((p) => p.id !== id);
    this.saveProjects(projects);
    for (const chat of this.listChats()) {
      if (chat.projectId === id) this.deleteChat(chat.id);
    }
  }

  // ---------------------------------------------------------------- chats

  listChats() {
    const out = [];
    let entries;
    try {
      entries = fs.readdirSync(this.chatsDir());
    } catch {
      return out;
    }
    for (const entry of entries) {
      if (!entry.endsWith('.json')) continue;
      const chat = readJson(path.join(this.chatsDir(), entry), null);
      if (chat && typeof chat.id === 'string') out.push(chat);
    }
    return out;
  }

  getChat(id) {
    if (!ID_RE.test(id)) return null;
    return readJson(this.chatFile(id), null);
  }

  saveChat(chat) {
    writeJsonAtomic(this.chatFile(chat.id), chat);
    return chat;
  }

  deleteChat(id) {
    if (!ID_RE.test(id)) return;
    try {
      fs.unlinkSync(this.chatFile(id));
    } catch {
      // already gone
    }
    this.deleteChatAttachments(id);
  }

  // dataDir/attachments/<chatId>/ — the raw attachment bytes for the chat.
  attachmentsDir(chatId) {
    return path.join(this.dataDir, 'attachments', chatId);
  }

  // Deletes the whole attachment directory for a chat (used on chat delete).
  deleteChatAttachments(chatId) {
    try {
      fs.rmSync(this.attachmentsDir(chatId), { recursive: true, force: true });
    } catch {
      // best effort
    }
  }

  // ---------------------------------------------------------------- misc

  isId(id) {
    return ID_RE.test(id);
  }
}

module.exports = { Store, newId, nowIso, ID_RE };
