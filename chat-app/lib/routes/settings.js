'use strict';

// Settings routes (JSON).

const fs = require('node:fs');
const path = require('node:path');

const { resolveApiKey } = require('./chat');
const { defaultCorpusSkillFolder } = require('../skills');
const { validateSettingsPatch } = require('../settingsSchema');

const DEFAULT_MODEL = 'openrouter/auto';

function getSettings(store, opts) {
  const s = store.getSettings();
  const effRoot = s.flintRoot || opts.flintRoot;
  const keySource = resolveKeySource(s, effRoot);
  return {
    hasKey: !!resolveApiKey(s, effRoot),
    keySource,
    defaultModel: s.defaultModel || DEFAULT_MODEL,
    flintRoot: effRoot,
    skillFolders: effectiveSkillFoldersSetting(store),
    ...publicExtraFields(s),
  };
}

// Every schema field is echoed back except apiKey (never leaks) — E3: the
// settings page reads profile/budget/defaultParams/… from GET /api/settings.
function publicExtraFields(s) {
  const out = {};
  if (s.profile && typeof s.profile === 'object') out.profile = s.profile;
  if (s.budget && typeof s.budget === 'object') out.budget = s.budget;
  if (s.defaultParams && typeof s.defaultParams === 'object') out.defaultParams = s.defaultParams;
  if (s.projectBudgets && typeof s.projectBudgets === 'object') out.projectBudgets = s.projectBudgets;
  for (const key of ['theme', 'fontSize', 'sendWithEnter', 'startPage', 'autoTitle', 'titleModel',
    'pinnedModels', 'hiddenProviders', 'pythonPath']) {
    if (s[key] !== undefined) out[key] = s[key];
  }
  return out;
}

// B1: on first run (settings.skillFolders undefined) auto-add the corpus skill
// folder when it exists, and persist it so the app treats it like a folder.
function effectiveSkillFoldersSetting(store) {
  const s = store.getSettings();
  if (Array.isArray(s.skillFolders)) return [...s.skillFolders];
  const corpus = defaultCorpusSkillFolder();
  if (corpus) {
    store.saveSettings({ skillFolders: [corpus] });
    return [corpus];
  }
  return [];
}

function putSettings(store, opts, body) {
  const cur = store.getSettings();
  const patch = {};
  if (body.apiKey !== undefined) {
    if (body.apiKey === null) patch.apiKey = '';
    else patch.apiKey = String(body.apiKey);
  }
  if (body.defaultModel !== undefined) {
    patch.defaultModel = body.defaultModel === null ? '' : String(body.defaultModel);
  }
  if (body.flintRoot !== undefined) {
    const root = body.flintRoot === null ? '' : String(body.flintRoot).trim();
    // "" means "back to the default". Anything else must look like a Flint
    // checkout, because Swarm Mode runs <root>/.venv/bin/python.
    if (root && !(path.isAbsolute(root) && fs.existsSync(path.join(root, 'swarm', 'bridge.py')))) {
      throw Object.assign(new Error('Flint root must be an absolute path to a checkout containing swarm/bridge.py'), { status: 400 });
    }
    patch.flintRoot = root;
  }
  if (body.skillFolders !== undefined) {
    const list = Array.isArray(body.skillFolders) ? body.skillFolders : [];
    const validated = [];
    for (const raw of list) {
      if (typeof raw !== 'string' || !raw.trim()) {
        throw Object.assign(new Error('each skill folder must be an absolute path'), { status: 400 });
      }
      const p = path.resolve(raw.trim());
      if (!path.isAbsolute(p) || !fs.existsSync(p) || !fs.statSync(p).isDirectory()) {
        throw Object.assign(new Error(`skill folder does not exist: ${raw.trim()}`), { status: 400 });
      }
      validated.push(p);
    }
    patch.skillFolders = validated;
  }

  // E3: everything else validates against the schema (unknown keys → 400).
  const rest = {};
  for (const key of Object.keys(body)) {
    if (['apiKey', 'defaultModel', 'flintRoot', 'skillFolders'].includes(key)) continue;
    rest[key] = body[key];
  }
  if (Object.keys(rest).length) {
    const v = validateSettingsPatch(rest, cur);
    if (!v.ok) throw Object.assign(new Error(v.error), { status: 400 });
    Object.assign(patch, v.value);
  }
  store.saveSettings(patch);
  return getSettings(store, opts);
}

function resolveKeySource(settings, flintRoot) {
  if (settings.apiKey) return 'settings';
  if (process.env.OPENROUTER_API_KEY) return 'env';
  if (readDotenvKey(flintRoot)) return 'dotenv';
  return null;
}

function readDotenvKey(flintRoot) {
  try {
    const raw = fs.readFileSync(path.join(flintRoot, '.env'), 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const m = /^\s*OPENROUTER_API_KEY\s*=\s*(.*?)\s*$/.exec(line);
      if (m && m[1] && !m[1].startsWith('#')) {
        let v = m[1].trim();
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
          v = v.slice(1, -1);
        }
        return v;
      }
    }
  } catch {
    // no .env
  }
  return null;
}

module.exports = {
  getSettings,
  putSettings,
  resolveKeySource,
  readDotenvKey,
  DEFAULT_MODEL,
};