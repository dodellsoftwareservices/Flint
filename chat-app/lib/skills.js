'use strict';

// Skills: sources, SKILL.md parsing, safe reads, import and the skill tools
// for the tool loop (Round B).
//
// Skill sources are directories whose immediate children are skill folders
// (each containing SKILL.md):
//   - the built-in Library: dataDir/skills/  (writable; users create/import)
//   - extra "folders" from settings.skillFolders (read-only to the app)
//
// Skill ids are stable: sha256(realpath(folder)).slice(0,16). The id -> folder
// map is rebuilt on every list call (cheap: one readdir per source + reading
// only the first 4 KB of each SKILL.md for the frontmatter).
//
// All skill-folder reads are sandboxed: resolve with fs.realpathSync and verify
// containment before touching a file, never follow a symlink out of the folder,
// and cap sizes as the spec says (SKILL.md frontmatter 4 KB, file reads 512 KB,
// file listings capped, import capped at 20 MB / 2000 files, no symlinks).
//
// The tool builder (`buildSkillTools`) knows nothing about the tool loop; it
// returns `{ tools: [OpenAI tool definitions], execute: async (name, args, ctx)
// => ({ ok, content }) }` exactly the shape lib/toolloop.js consumes.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');

const SKILL_MD = 'SKILL.md';
const FRONTMATTER_READ = 4096; // read only this much of SKILL.md for the parser
const MAX_FILE_BYTES = 512 * 1024; // per-file read cap (B2: GET file, 512 KB)
const MAX_IMPORT_BYTES = 20 * 1024 * 1024; // total import cap
const MAX_FILES_CAP = 2000; // fileCount / import file cap
const MAX_LIST_FILES = 500; // file listing cap in the skill detail
const READ_LIMIT_DEFAULT = 12000; // tool: default chars
const READ_LIMIT_HARD = 30000; // tool: hard cap
const TOOL_RESULT_CAP = 30000; // tool result chars (B5)
const LIST_TOOL_FILES = 300; // tool: up to 300 relative paths

// ---------------------------------------------------------------------------
// helpers

function realDir(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
}

function readFirst(file, max) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(max);
    const read = fs.readSync(fd, buf, 0, max, 0);
    return buf.toString('utf8', 0, read);
  } finally {
    fs.closeSync(fd);
  }
}

// Walk a folder depth-first WITHOUT following symlinks and return the relative
// paths of all regular files (and symlinks, flagged with `symlink: true` so
// callers can refuse them). `maxFiles` stops the walk early (capped count).
function walkFolder(folder, maxFiles) {
  const root = path.resolve(folder);
  const out = [];
  const seen = new Set();
  const stack = [''];
  while (stack.length) {
    const rel = stack.pop();
    const abs = path.join(root, rel);
    let st;
    try {
      st = fs.lstatSync(abs);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) {
      out.push({ rel: rel || '.', symlink: true });
      if (out.length >= maxFiles) break;
      continue;
    }
    if (st.isDirectory()) {
      let entries;
      try {
        entries = fs.readdirSync(abs);
      } catch {
        continue;
      }
      // depth-first, deterministic order
      for (let i = entries.length - 1; i >= 0; i--) {
        const child = path.join(rel, entries[i]);
        if (seen.has(child)) continue;
        seen.add(child);
        stack.push(child);
      }
      continue;
    }
    if (st.isFile()) {
      out.push({ rel: rel || path.basename(abs), symlink: false });
      if (out.length >= maxFiles) break;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// frontmatter parsing (B1/B7): single-line `key: value` pairs between `---`
// lines, parsed by hand. Values keep everything after the first ': ' (quotes
// and colons are fine), single-line only.

function stripFrontmatter(raw) {
  if (!raw.startsWith('---')) return { front: {}, body: raw };
  const end = raw.indexOf('\n---');
  if (end === -1) return { front: {}, body: raw };
  const frontRaw = raw.slice(3, end);
  const body = raw.slice(end + 4).replace(/^\n+/, '');
  const front = {};
  for (const line of frontRaw.split('\n')) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    if (!key || key.includes(' ')) continue;
    let value = line.slice(idx + 1).trim();
    if (!value) continue;
    // strip surrounding quotes (single or double)
    if (value.length >= 2) {
      const first = value[0];
      const last = value[value.length - 1];
      if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
        value = value.slice(1, -1);
      }
    }
    front[key] = value;
  }
  return { front, body };
}

// Read name/description from a SKILL.md. Missing frontmatter (or a missing
// name) falls back to the folder name only on the list; `parseSkill` fills
// name = basename when absent, exactly as B7 requires.
function frontmatterOf(skillFile) {
  try {
    return stripFrontmatter(readFirst(skillFile, FRONTMATTER_READ)).front;
  } catch {
    return {};
  }
}

function skillIdFor(folder) {
  const real = realDir(folder);
  if (!real) return null;
  return crypto.createHash('sha256').update(real).digest('hex').slice(0, 16);
}

// ---------------------------------------------------------------------------
// sources

function corpusRootDefault() {
  const env = process.env.FLINT_CORPUS_ROOT;
  if (env) return env;
  return path.join(require('node:os').homedir(), 'Documents', 'flint-training');
}

// The corpus folder auto-added on first run: settings.skillFolders is
// undefined AND <corpusRoot>/MIT OCW Courses/agent-skills exists.
function defaultCorpusSkillFolder() {
  const candidate = path.join(corpusRootDefault(), 'MIT OCW Courses', 'agent-skills');
  try {
    if (fs.statSync(candidate).isDirectory()) return candidate;
  } catch {
    // fall through
  }
  return null;
}

// The effective skillFolders for the server: settings value if it is an array;
// otherwise the auto-added corpus folder (persisted on first run).
function effectiveSkillFolders(store) {
  const s = store.getSettings();
  if (Array.isArray(s.skillFolders)) return [...s.skillFolders];
  const corpus = defaultCorpusSkillFolder();
  if (corpus) {
    // Persist the auto-add so the app treats it like any other folder source.
    store.saveSettings({ skillFolders: [corpus] });
    return [corpus];
  }
  return [];
}

// ---------------------------------------------------------------------------
// list / registry (rebuilt per call)

/**
 * List all skills and their sources. Returns
 *   { map: { id: {folder, source, sourceLabel, editable} },
 *     skills: [Skill], sources: [{ path, label, kind, count, exists }] }
 * The map is rebuilt from disk on every call (cheap by design, B1).
 */
function listSkills(store) {
  const sources = [];
  const map = {};
  const skills = [];
  const pushSource = (folderRaw, kind, label, editable) => {
    const folder = path.resolve(folderRaw);
    const exists = realDir(folder) !== null;
    const count = { value: 0 };
    sources.push({ path: folder, label, kind, count, exists });
    if (!exists) return;
    let entries;
    try {
      entries = fs.readdirSync(folder).sort();
    } catch {
      return;
    }
    for (const entry of entries) {
      const dir = path.join(folder, entry);
      let st;
      try {
        st = fs.lstatSync(dir);
      } catch {
        continue;
      }
      if (!st.isDirectory() || st.isSymbolicLink()) continue;
      const skillFile = path.join(dir, SKILL_MD);
      let fst;
      try {
        fst = fs.statSync(skillFile);
      } catch {
        continue; // not a skill folder
      }
      if (!fst.isFile()) continue;
      const real = realDir(dir);
      if (!real) continue;
      const id = crypto.createHash('sha256').update(real).digest('hex').slice(0, 16);
      const front = frontmatterOf(skillFile);
      const files = walkFolder(dir, MAX_FILES_CAP);
      const skill = {
        id,
        name: front.name || entry,
        description: front.description || '',
        source: kind,
        sourceLabel: label,
        folder: dir,
        editable,
        bytes: fst.size,
        fileCount: Math.min(files.length, MAX_FILES_CAP),
      };
      map[id] = { folder: dir, source: kind, sourceLabel: label, editable };
      skills.push(skill);
      count.value++;
    }
  };

  const library = path.join(store.dataDir, 'skills');
  fs.mkdirSync(library, { recursive: true });
  pushSource(library, 'library', 'Library', true);
  for (const folder of effectiveSkillFolders(store)) {
    if (typeof folder !== 'string' || !folder.trim()) continue;
    pushSource(folder, 'folder', folder, false);
  }
  return { map, skills, sources: sources.map((s) => ({ ...s, count: s.count.value })) };
}

function getSkill(store, id) {
  const { map } = listSkills(store);
  return map[id] || null;
}

// Find a skill by id OR by exact name among the given list (B4 tool `skill`
// accepts the id or the exact name of an effective skill).
function resolveSkillRef(ref, skills) {
  if (!ref || typeof ref !== 'string') return null;
  if (Array.isArray(skills) && skills.length) {
    const byId = skills.find((s) => s.id === ref);
    if (byId) return byId;
    const byName = skills.find((s) => s.name === ref);
    if (byName) return byName;
    return null;
  }
  return null;
}

function getSkillFromAnywhere(id) {
  const { map } = listSkills({ getSettings: () => ({}) }); // no-op settings
  return map[id] ? { ...map[id], id } : null;
}

// ---------------------------------------------------------------------------
// safe file reads

// Resolve a relative path inside `folder` and verify (after realpath) that it
// stays inside the folder. Returns the resolved absolute path or null. Never
// follows a path outside the folder; the file must exist and be a regular
// file (not a symlink).
function safeJoin(folder, rel) {
  const root = realDir(folder);
  if (!root) return null;
  const candidate = path.resolve(root, String(rel));
  const real = realDir(candidate);
  if (!real) return null;
  const isInside = real === root || real.startsWith(root + path.sep);
  if (!isInside) return null;
  let st;
  try {
    st = fs.lstatSync(real);
  } catch {
    return null;
  }
  if (!st.isFile() || st.isSymbolicLink()) return null;
  return real;
}

// Read a text file inside a skill folder with the 512 KB cap. Returns
// { content, truncated } or throws an error with .status (403/413/404).
function readSkillFile(folder, rel) {
  const target = safeJoin(folder, rel);
  if (!target) {
    const err = new Error('file not found inside skill folder');
    err.status = 403;
    throw err;
  }
  let st;
  try {
    st = fs.statSync(target);
  } catch {
    const err = new Error('file not found');
    err.status = 404;
    throw err;
  }
  if (st.size > MAX_FILE_BYTES) {
    const err = new Error(`file too large (max ${MAX_FILE_BYTES} bytes)`);
    err.status = 413;
    throw err;
  }
  let content;
  try {
    content = fs.readFileSync(target, 'utf8');
  } catch {
    const err = new Error('file not found');
    err.status = 404;
    throw err;
  }
  return { content };
}

// ---------------------------------------------------------------------------
// create / update / delete (library only)

const SLUG_RE = /[^a-z0-9]+/g;

function slugify(name) {
  return String(name)
    .toLowerCase()
    .replace(SLUG_RE, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100) || 'skill';
}

// A skill folder exists in the library for the given slug?
function librarySlugExists(store, slug, exceptId) {
  const dir = path.join(store.dataDir, 'skills', slug);
  const real = realDir(dir);
  if (!real) return false;
  const id = crypto.createHash('sha256').update(real).digest('hex').slice(0, 16);
  return exceptId ? id !== exceptId : true;
}

function validateCreateBody(body) {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) {
    const err = new Error('name is required');
    err.status = 400;
    throw err;
  }
  if (name.length > 64) {
    const err = new Error('name must be 1-64 characters');
    err.status = 400;
    throw err;
  }
  const description = typeof body.description === 'string' ? body.description : '';
  const skillBody = typeof body.body === 'string' ? body.body : '';
  return { name, description, body: skillBody };
}

function createSkill(store, bodyIn) {
  const { name, description, body } = validateCreateBody(bodyIn);
  const slug = slugify(name);
  if (librarySlugExists(store, slug)) {
    const err = new Error(`a skill named "${slug}" already exists`);
    err.status = 409;
    throw err;
  }
  const dir = path.join(store.dataDir, 'skills', slug);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, SKILL_MD);
  const front = `---\nname: ${name}\ndescription: ${description}\n---\n`;
  fs.writeFileSync(file, front + (body ? body + '\n' : ''));
  const st = fs.statSync(file);
  const real = realDir(dir);
  const id = real ? crypto.createHash('sha256').update(real).digest('hex').slice(0, 16) : null;
  return {
    id,
    name,
    description,
    source: 'library',
    sourceLabel: 'Library',
    folder: dir,
    editable: true,
    bytes: st.size,
    fileCount: 1,
  };
}

function updateSkill(store, id, bodyIn) {
  const entry = getSkill(store, id);
  if (!entry) {
    const err = new Error('skill not found');
    err.status = 404;
    throw err;
  }
  if (!entry.editable) {
    const err = new Error('folder skills are read-only');
    err.status = 403;
    throw err;
  }
  const current = readSkillMeta(entry.folder);
  const name = bodyIn.name !== undefined ? String(bodyIn.name).trim() : current.name;
  const description = bodyIn.description !== undefined ? String(bodyIn.description || '') : current.description;
  const body = bodyIn.body !== undefined ? String(bodyIn.body || '') : current.body;
  if (!name) {
    const err = new Error('name is required');
    err.status = 400;
    throw err;
  }
  if (name.length > 64) {
    const err = new Error('name must be 1-64 characters');
    err.status = 400;
    throw err;
  }
  const slug = slugify(name);
  if (slug !== path.basename(entry.folder) && librarySlugExists(store, slug, id)) {
    const err = new Error(`a skill named "${slug}" already exists`);
    err.status = 409;
    throw err;
  }
  const file = path.join(entry.folder, SKILL_MD);
  const front = `---\nname: ${name}\ndescription: ${description}\n---\n`;
  fs.writeFileSync(file, front + (body ? body + '\n' : ''));
  if (slug !== path.basename(entry.folder)) {
    // rename the folder to keep ids stable
    const newDir = path.join(path.dirname(entry.folder), slug);
    if (!fs.existsSync(newDir)) fs.renameSync(entry.folder, newDir);
  }
  return getSkillByFolder(store, entry.folder);
}

function readSkillMeta(folder) {
  const file = path.join(folder, SKILL_MD);
  const raw = fs.readFileSync(file, 'utf8');
  const { front, body } = stripFrontmatter(raw);
  return { name: front.name || path.basename(folder), description: front.description || '', body };
}

function getSkillByFolder(store, folder) {
  const { skills } = listSkills(store);
  return skills.find((s) => s.folder === folder) || null;
}

function deleteSkill(store, id) {
  const entry = getSkill(store, id);
  if (!entry) {
    const err = new Error('skill not found');
    err.status = 404;
    throw err;
  }
  if (!entry.editable) {
    const err = new Error('folder skills are read-only');
    err.status = 403;
    throw err;
  }
  try {
    fs.rmSync(entry.folder, { recursive: true, force: true });
  } catch {
    const err = new Error('could not delete skill');
    err.status = 500;
    throw err;
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// import (copies a folder into the library; no symlinks followed)

function importSkill(store, folderIn) {
  const src = path.resolve(String(folderIn || ''));
  const srcReal = realDir(src);
  if (!srcReal) {
    const err = new Error('folder does not exist');
    err.status = 400;
    throw err;
  }
  const skillFile = path.join(srcReal, SKILL_MD);
  let fst;
  try {
    fst = fs.statSync(skillFile);
  } catch {
    const err = new Error('folder does not contain SKILL.md');
    err.status = 400;
    throw err;
  }
  if (!fst.isFile()) {
    const err = new Error('folder does not contain SKILL.md');
    err.status = 400;
    throw err;
  }
  // Walk the source (no symlink follow); enforce caps.
  const files = walkFolder(srcReal, MAX_FILES_CAP + 1);
  if (files.length > MAX_FILES_CAP) {
    const err = new Error(`too many files (max ${MAX_FILES_CAP})`);
    err.status = 400;
    throw err;
  }
  if (files.some((f) => f.symlink)) {
    const err = new Error('import refused: symlinks are not allowed');
    err.status = 400;
    throw err;
  }
  let totalBytes = 0;
  for (const f of files) {
    try {
      totalBytes += fs.statSync(path.join(srcReal, f.rel)).size;
    } catch {
      // ignore vanished files during the walk
    }
    if (totalBytes > MAX_IMPORT_BYTES) {
      const err = new Error('import too large (max 20 MB)');
      err.status = 400;
      throw err;
    }
  }
  const front = stripFrontmatter(fs.readFileSync(skillFile, 'utf8')).front;
  const name = front.name || path.basename(srcReal);
  const slug = slugify(name);
  const target = path.join(store.dataDir, 'skills', slug);
  if (realDir(target)) {
    const err = new Error(`a skill named "${slug}" already exists`);
    err.status = 409;
    throw err;
  }
  fs.mkdirSync(target, { recursive: true });
  for (const f of files) {
    const from = path.join(srcReal, f.rel);
    const to = path.join(target, f.rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
  }
  const real = realDir(target);
  const id = real ? crypto.createHash('sha256').update(real).digest('hex').slice(0, 16) : null;
  return {
    id,
    name,
    description: front.description || '',
    source: 'library',
    sourceLabel: 'Library',
    folder: target,
    editable: true,
    bytes: fst.size,
    fileCount: Math.min(files.length, MAX_FILES_CAP),
  };
}

// ---------------------------------------------------------------------------
// skill detail (B2): Skill + body + files (max 500, sorted)

function skillDetail(store, id) {
  const entry = getSkill(store, id);
  if (!entry) {
    const err = new Error('skill not found');
    err.status = 404;
    throw err;
  }
  let meta;
  try {
    meta = readSkillMeta(entry.folder);
  } catch {
    const err = new Error('skill not found');
    err.status = 404;
    throw err;
  }
  const files = walkFolder(entry.folder, MAX_LIST_FILES + 1)
    .filter((f) => !f.symlink)
    .map((f) => f.rel)
    .slice(0, MAX_LIST_FILES)
    .sort();
  return {
    id: entry.id || id,
    name: meta.name,
    description: meta.description,
    source: entry.source,
    sourceLabel: entry.sourceLabel,
    folder: entry.folder,
    editable: entry.editable,
    bytes: (fs.statSync(path.join(entry.folder, SKILL_MD))).size,
    fileCount: Math.min(walkFolder(entry.folder, MAX_FILES_CAP).length, MAX_FILES_CAP),
    body: meta.body,
    files,
  };
}

// ---------------------------------------------------------------------------
// effective skills + tools
//
// `effectiveSkillsFor` resolves a chat's effective skill ids (project.skills ∪
// chat.skills, de-duplicated) against the registry; ids that no longer resolve
// are returned as `missing`.

function effectiveSkillsFor(store, chat, project) {
  const { map } = listSkills(store);
  const ids = [];
  const seen = new Set();
  const add = (id) => {
    if (id && typeof id === 'string' && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  };
  for (const id of (project && project.skills) || []) add(id);
  for (const id of (chat && chat.skills) || []) add(id);
  const skills = [];
  const missing = [];
  for (const id of ids) {
    const entry = map[id];
    if (!entry) {
      missing.push(id);
      continue;
    }
    let meta;
    try {
      meta = readSkillMeta(entry.folder);
    } catch {
      continue;
    }
    skills.push({ ...entry, id, name: meta.name, description: meta.description, body: meta.body });
  }
  return { skills, missing };
}

// Human-readable folder label for a path (used by the sources list).
function folderLabel(p) {
  return String(p || '').replace(/\/+$/, '') || p;
}

// ---------------------------------------------------------------------------
// corpus search tool (B4): search_corpus — only offered when
// <flintRoot>/swarm/mit_corpus.py exists AND at least one effective skill lives
// under a corpus folder (its folder path contains "/agent-skills/").
// Runs via execFile (never a shell): python mit_corpus.py QUERY -k K --json,
// 30 s timeout, k clamped 1..8, each hit's text cut to 1400 chars.

const CORPUS_MARKER = path.sep + 'agent-skills' + path.sep;
const CORPUS_TIMEOUT_MS = 30000;
const CORPUS_TEXT_CAP = 1400;

function pythonBin(flintRoot) {
  return path.join(flintRoot, '.venv', 'bin', 'python');
}

function corpusScript(flintRoot) {
  return path.join(flintRoot, 'swarm', 'mit_corpus.py');
}

function corpusAvailable(flintRoot, effectiveSkills) {
  if (!flintRoot || !effectiveSkills || !effectiveSkills.length) return false;
  const script = corpusScript(flintRoot);
  try {
    if (!fs.existsSync(script)) return false;
  } catch {
    return false;
  }
  return effectiveSkills.some((s) => {
    const folder = String(s.folder || s.folderPath || '');
    return folder.includes(CORPUS_MARKER);
  });
}

function runCorpusSearch(flintRoot, query, k) {
  return new Promise((resolve) => {
    const script = corpusScript(flintRoot);
    const clamped = Math.max(1, Math.min(Math.floor(Number(k) || 5), 8));
    execFile(
      pythonBin(flintRoot),
      [script, String(query || ''), '-k', String(clamped), '--json'],
      { timeout: CORPUS_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => {
        if (err) {
          resolve({ ok: false, content: JSON.stringify({ error: 'corpus search failed: ' + (err.message || 'error') }) });
          return;
        }
        let hits = [];
        try {
          hits = JSON.parse(stdout);
        } catch {
          resolve({ ok: false, content: JSON.stringify({ error: 'corpus search returned invalid JSON' }) });
          return;
        }
        if (!Array.isArray(hits)) hits = [];
        // Keep only agent-skills hits (the corpus root), cut text to 1400.
        const mapped = hits
          .filter((h) => h && typeof h.path === 'string' && h.path.includes(CORPUS_MARKER))
          .map((h) => ({
            course: h.course || null,
            lecture: h.lecture || null,
            heading: h.heading || null,
            path: h.path,
            text: String(h.text || '').slice(0, CORPUS_TEXT_CAP),
          }));
        resolve({ ok: true, content: JSON.stringify(mapped.length ? mapped : { hits: [] }) });
      }
    );
  });
}

// ---------------------------------------------------------------------------
// buildSkillTools: returns OpenAI-style tool definitions + an execute() that
// resolves one call. `effectiveSkills` is the array of resolved skills
// ({ id, name, description, body, folder, ... }). execute is async and
// returns { ok, content } — it never throws (the tool loop treats throws as
// errors too, but the spec wants tool errors returned as results).

function buildSkillTools(effectiveSkills, { flintRoot } = {}) {
  const skills = Array.isArray(effectiveSkills) ? effectiveSkills : [];
  const tools = [
    {
      type: 'function',
      function: {
        name: 'list_skill_files',
        description: 'List the files inside a skill folder (up to 300 relative paths).',
        parameters: {
          type: 'object',
          properties: { skill: { type: 'string', description: "The skill's id or exact name" } },
          required: ['skill'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'read_skill_file',
        description: 'Read a text file from a skill folder. Give a relative path (resolved against the skill folder) or an absolute path inside one of the chat\'s skills. Returns up to the requested limit of characters ("…truncated, N more chars" when cut).',
        parameters: {
          type: 'object',
          properties: {
            skill: { type: 'string', description: "The skill's id or exact name" },
            path: { type: 'string', description: 'Relative file path inside the skill, or an absolute path' },
            offset: { type: 'integer', description: 'Character offset to start from (default 0)' },
            limit: { type: 'integer', description: 'Max characters to return (default 12000, hard cap 30000)' },
          },
          required: ['skill', 'path'],
        },
      },
    },
  ];
  if (corpusAvailable(flintRoot, skills)) {
    tools.push({
      type: 'function',
      function: {
        name: 'search_corpus',
        description: 'Search the MIT OpenCourseWare corpus (lecture cards + source pages, BM25). Returns hits with course, lecture, heading, absolute path and excerpt.',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Search terms (technical terms work best)' },
            k: { type: 'integer', description: 'Number of hits (1-8, default 5)' },
          },
          required: ['query'],
        },
      },
    });
  }

  const resolveSkill = (ref) => {
    const found = skills.find((s) => s.id === ref || s.name === ref);
    if (found) return found;
    return skills.find((s) => s.id === ref || s.name === ref);
  };

  const readFile = async (skill, rel, offset, limit) => {
    const realFolder = skill.folder || skill.folderPath;
    let target = null;
    if (path.isAbsolute(String(rel))) {
      // absolute: must resolve back inside one of the effective skills
      const absReal = realDir(String(rel));
      if (absReal) {
        for (const s of skills) {
          const root = realDir(s.folder || s.folderPath);
          if (root && (absReal === root || absReal.startsWith(root + path.sep))) {
            target = absReal;
            break;
          }
        }
        if (!target) {
          return { ok: false, content: JSON.stringify({ error: "path is outside this chat's skills" }) };
        }
      } else {
        return { ok: false, content: JSON.stringify({ error: 'file not found' }) };
      }
    } else {
      target = safeJoin(realFolder, rel);
      if (!target) {
        return { ok: false, content: JSON.stringify({ error: "path is outside this chat's skills" }) };
      }
    }
    let text;
    try {
      text = fs.readFileSync(target, 'utf8');
    } catch {
      return { ok: false, content: JSON.stringify({ error: 'file not found' }) };
    }
    if (text.length && !target.endsWith(SKILL_MD)) {
      const st = fs.statSync(target);
      if (st.size > MAX_FILE_BYTES) {
        return {
          ok: false,
          content: JSON.stringify({ error: `file too large (max ${MAX_FILE_BYTES} bytes)` }),
        };
      }
    }
    const off = Math.max(0, Math.floor(Number(offset) || 0));
    const lim = Math.min(Math.max(1, Math.floor(Number(limit) || READ_LIMIT_DEFAULT)), READ_LIMIT_HARD);
    const sliced = text.slice(off, off + lim);
    const remaining = text.length - (off + sliced.length);
    let content = sliced;
    if (remaining > 0) content += `\n…truncated, ${remaining} more chars`;
    return { ok: true, content };
  };

  const execute = async (name, args, ctx) => {
    const a = args && typeof args === 'object' ? args : {};
    switch (name) {
      case 'list_skill_files': {
        const skill = resolveSkill(a.skill);
        if (!skill) {
          return { ok: false, content: JSON.stringify({ error: 'unknown skill' }) };
        }
        const files = walkFolder(skill.folder || skill.folderPath, LIST_TOOL_FILES + 1)
          .filter((f) => !f.symlink)
          .map((f) => f.rel)
          .slice(0, LIST_TOOL_FILES);
        return { ok: true, content: JSON.stringify(files) };
      }
      case 'read_skill_file': {
        const skill = resolveSkill(a.skill);
        if (!skill) {
          return { ok: false, content: JSON.stringify({ error: 'unknown skill' }) };
        }
        return readFile(skill, a.path, a.offset, a.limit);
      }
      case 'search_corpus': {
        if (!corpusAvailable(flintRoot, skills)) {
          return { ok: false, content: JSON.stringify({ error: 'corpus search is not available' }) };
        }
        return runCorpusSearch(flintRoot, a.query, a.k);
      }
      default:
        return { ok: false, content: JSON.stringify({ error: `unknown tool: ${name}` }) };
    }
  };

  return { tools, execute };
}

module.exports = {
  SKILL_MD,
  FRONTMATTER_READ,
  MAX_FILE_BYTES,
  MAX_IMPORT_BYTES,
  MAX_FILES_CAP,
  MAX_LIST_FILES,
  READ_LIMIT_DEFAULT,
  READ_LIMIT_HARD,
  TOOL_RESULT_CAP,
  LIST_TOOL_FILES,
  stripFrontmatter,
  slugify,
  walkFolder,
  safeJoin,
  realDir,
  readSkillFile,
  corpusRootDefault,
  defaultCorpusSkillFolder,
  effectiveSkillFolders,
  listSkills,
  getSkill,
  skillIdFor,
  createSkill,
  updateSkill,
  deleteSkill,
  importSkill,
  skillDetail,
  effectiveSkillsFor,
  buildSkillTools,
  runCorpusSearch,
  corpusAvailable,
  folderLabel,
};