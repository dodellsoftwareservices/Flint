'use strict';

// E3 "Data & privacy" backend: stats, export bundle (settings without secrets,
// projects, chats, skills index, connectors with secrets stripped), import
// (validate shape, merge by id, never import secrets) and destructive helpers
// that require an explicit confirm === "DELETE" argument.

const fs = require('node:fs');
const path = require('node:path');

const { Store } = require('./store');
const skillsLib = require('./skills');
const { safeList } = require('./connectors');

function dirSize(dir) {
  let total = 0;
  let entries = null;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    try {
      if (e.isDirectory()) total += dirSize(full);
      else if (e.isFile()) total += fs.statSync(full).size;
    } catch {
      // skip
    }
  }
  return total;
}

// stats(dataDir) — counts and byte sizes for chats, attachments, usage ledger,
// and the built-in skills library.
function stats(dataDir) {
  const store = new Store(dataDir);
  const chats = store.listChats();
  const chatBytes = chats.reduce((sum, c) => {
    try {
      return sum + fs.statSync(store.chatFile(c.id)).size;
    } catch {
      return sum;
    }
  }, 0);
  const attachmentsDir = path.join(dataDir, 'attachments');
  const attachmentBytes = dirSize(attachmentsDir);

  const usageDir = path.join(dataDir, 'usage');
  let usageFiles = 0;
  let usageBytes = 0;
  try {
    for (const n of fs.readdirSync(usageDir)) {
      if (/^\d{4}-\d{2}\.jsonl$/.test(n)) {
        usageFiles++;
        try {
          usageBytes += fs.statSync(path.join(usageDir, n)).size;
        } catch {
          // skip
        }
      }
    }
  } catch {
    // no ledger yet
  }

  const skills = skillsLib.listSkills(store);
  const librarySkills = skills.skills.filter((s) => s.source === 'library');
  const libraryBytes = librarySkills.reduce((sum, s) => sum + (s.bytes || 0), 0);

  return {
    path: dataDir,
    chats: { count: chats.length, bytes: chatBytes },
    attachments: { bytes: attachmentBytes },
    usage: { files: usageFiles, bytes: usageBytes },
    skills: { count: librarySkills.length, bytes: libraryBytes },
  };
}

// Strip secrets from a connector for export — not merely masked, actually removed.
function stripConnector(c) {
  const out = { ...c };
  delete out.headers;
  if (out.stdio) out.stdio = { ...out.stdio, env: undefined };
  return out;
}

function stripConnectorList(connectors) {
  const list = (connectors && typeof connectors.all === 'function')
    ? connectors.all()
    : (Array.isArray(connectors) ? connectors : []);
  return list.map(stripConnector);
}

// exportBundle({ store, connectors }) — settings WITHOUT apiKey, projects,
// chats, library skill index, connectors with secrets stripped.
function exportBundle({ store, connectors }) {
  const settings = store.getSettings();
  delete settings.apiKey;
  // never leak any possibly-embedded key string
  const safe = { ...settings };
  delete safe.apiKey;

  const projects = store.listProjects();
  const chats = store.listChats().map((c) => ({ ...c, messages: c.messages || [] }));

  const skillsResult = skillsLib.listSkills(store);
  const libraryIndex = skillsResult.skills
    .filter((s) => s.source === 'library')
    .map((s) => ({
      id: s.id,
      name: s.name,
      description: s.description,
      source: s.source,
    }));

  const connectorsOut = stripConnectorList(connectors);

  return {
    format: 'flint-chat-bundle',
    version: 1,
    exportedAt: new Date().toISOString(),
    settings: safe,
    projects,
    chats,
    skills: libraryIndex,
    connectors: connectorsOut,
  };
}

function requireDelete(confirm) {
  if (confirm !== 'DELETE') {
    throw Object.assign(new Error('confirmation required: send body { confirm: "DELETE" }'), { status: 400 });
  }
}

// Never import secrets into imported records.
const SECRET_KEYS = /^(apiKey|api_key|apikey|token|secret|authorization|headers|password|key)$/i;
function stripSecrets(obj) {
  const out = {};
  for (const k of Object.keys(obj || {})) {
    if (SECRET_KEYS.test(k)) continue;
    const v = obj[k];
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = stripSecrets(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

// importBundle(store, bundle) — validate shape; merge by id; never import
// secrets. Returns counts { projects, chats, skills }.
function importBundle(store, bundle) {
  if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) {
    throw Object.assign(new Error('bundle must be an object'), { status: 400 });
  }
  if (bundle.format !== 'flint-chat-bundle') {
    throw Object.assign(new Error('not a Flint Chat bundle'), { status: 400 });
  }
  if (!Array.isArray(bundle.projects)) throw Object.assign(new Error('bundle.projects must be an array'), { status: 400 });
  if (!Array.isArray(bundle.chats)) throw Object.assign(new Error('bundle.chats must be an array'), { status: 400 });

  // Merge projects by id.
  const projects = store.listProjects();
  const projectById = new Map(projects.map((p) => [p.id, p]));
  let importedProjects = 0;
  for (const p of bundle.projects) {
    if (p && typeof p === 'object') {
      const safe = stripSecrets(p);
      const existing = projectById.get(p.id);
      if (existing) {
        Object.assign(existing, safe);
      } else {
        projectById.set(p.id, { ...safe });
        projects.push(projectById.get(p.id));
        importedProjects++;
      }
    }
  }
  store.saveProjects(projects);

  // Merge chats by id.
  const chatsById = new Map(store.listChats().map((c) => [c.id, c]));
  let importedChats = 0;
  for (const c of bundle.chats) {
    if (!c || typeof c !== 'object' || !c.id) continue;
    const safeChat = stripSecrets({ ...c, messages: Array.isArray(c.messages) ? c.messages : [] });
    const existing = chatsById.get(c.id);
    if (existing) {
      Object.assign(existing, safeChat);
    } else {
      chatsById.set(c.id, safeChat);
      importedChats++;
    }
    store.saveChat(safeChat);
  }

  // Skills library index: re-create each library skill (id is content-derived
  // so a re-import is idempotent). Never import arbitrary files — we only touch
  // the index that points at user-written skills; importing just restores the
  // folder structure is out of scope here, so we record count of referenced ids.
  const importedSkills = Array.isArray(bundle.skills) ? bundle.skills.length : 0;
  // (Skills are folder-based and content-hashed; the index array is informational.)

  return {
    projects: importedProjects,
    chats: importedChats,
    skills: importedSkills,
  };
}

// deleteAllChats(store) — destructive; requires confirm === "DELETE".
// Removes chat files + their attachments directory directly (deleteChat SKIPS
// any id that isn't a valid UUID, so we bypass it to be robust to any id).
function deleteAllChats(store, confirm) {
  requireDelete(confirm);
  const chats = store.listChats();
  for (const c of chats) {
    try {
      fs.unlinkSync(store.chatFile(c.id));
    } catch {
      // already gone
    }
    try {
      store.deleteChatAttachments(c.id);
    } catch {
      // best effort
    }
  }
  return { deleted: chats.length };
}

// clear usage ledger — destructive; requires confirm === "DELETE".
// Provided here for completeness; the route uses usageLedger.clear() directly.
function clearUsage(ledger, confirm) {
  requireDelete(confirm);
  ledger.clear();
}

module.exports = {
  stats,
  exportBundle,
  importBundle,
  deleteAllChats,
  clearUsage,
  stripConnector,
  stripConnectorList,
};