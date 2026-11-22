'use strict';

// E3: one declarative schema for every settings field, with type/range
// validation. `validateSettingsPatch` rejects unknown keys and out-of-range
// / wrong-type values; `publicSettings` guarantees apiKey is never included.

// Each field: { type, range?, default?, validate?(raw, value) }
const schema = {
  // Account
  profile: {
    type: 'object',
    fields: {
      name: { type: 'string', maxlen: 200 },
      about: { type: 'string', maxlen: 5000 },
      responseStyle: { type: 'string', maxlen: 200 },
    },
    // The Settings page (E3) sends displayName/aboutYou/responseStyle at the
    // top level; map them onto profile.{name,about} on the way in.
    mapFromFrontend: (raw) => {
      const out = {};
      if (raw.displayName !== undefined) out.name = raw.displayName;
      if (raw.aboutYou !== undefined) out.about = raw.aboutYou;
      if (raw.responseStyle !== undefined) out.responseStyle = raw.responseStyle;
      return out;
    },
  },

  // General
  theme: { type: 'enum', values: ['dark', 'light', 'system'] },
  fontSize: { type: 'enum', values: ['S', 'M', 'L'] },
  sendWithEnter: { type: 'boolean' },
  startPage: { type: 'enum', values: ['new', 'last'] },

  // Models
  defaultModel: { type: 'string', allowEmpty: true },
  autoTitle: { type: 'boolean' },
  titleModel: { type: 'string', allowEmpty: true },
  defaultParams: {
    type: 'object',
    fields: {
      temperature: { type: 'number', range: [0, 2] },
      top_p: { type: 'number', range: [0, 1] },
      max_tokens: { type: 'number', int: true, min: 1, max: 2000000 },
      reasoning: { type: 'enum', values: ['low', 'medium', 'high', null] },
    },
  },
  pinnedModels: { type: 'array', items: { type: 'string' } },
  hiddenProviders: { type: 'array', items: { type: 'string' } },

  // Usage & budget
  budget: {
    type: 'object',
    fields: {
      monthlyUsd: { type: 'number', min: 0, nullable: true },
      warnAt: { type: 'number', range: [0, 1] },
      hardStop: { type: 'boolean' },
    },
  },
  // E1: per-project spend caps (map of projectId -> USD number|null).
  projectBudgets: {
    type: 'object',
    values: { type: 'number', min: 0, nullable: true },
  },

  // Skills
  skillFolders: { type: 'array', items: { type: 'string', mustBeAbsolute: true } },

  // Swarm
  flintRoot: { type: 'string', allowEmpty: true },
  pythonPath: { type: 'string', allowEmpty: true },
};

const ALL_KEYS = new Set(Object.keys(schema));

function checkType(value, def) {
  switch (def.type) {
    case 'boolean': return typeof value === 'boolean';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'string':
      return typeof value === 'string' || (value === null && def.nullable === true) || (value === '' && def.allowEmpty === true);
    case 'enum':
      return def.values.some((v) => v === value || (v === null && value === null));
    case 'array':
      return Array.isArray(value);
    case 'object':
      return value && typeof value === 'object' && !Array.isArray(value);
    default:
      return false;
  }
}

function checkRange(value, def) {
  if (def.range) {
    const [lo, hi] = def.range;
    if (value !== null && (value < lo || value > hi)) return `must be between ${lo} and ${hi}`;
  }
  if (def.min != null && value !== null && value < def.min) return `must be at least ${def.min}`;
  if (def.max != null && value !== null && value > def.max) return `must be at most ${def.max}`;
  if (def.int === true && value !== null && !Number.isInteger(value)) return 'must be an integer';
  return null;
}

function checkObject(value, def, pathStr) {
  for (const key of Object.keys(value)) {
    if (!(key in def.fields)) return { error: `unknown key: ${pathStr ? `${pathStr}.` : ''}${key}` };
  }
  for (const key of Object.keys(def.fields)) {
    const fieldDef = def.fields[key];
    const raw = value[key];
    if (raw === undefined) continue;
    const err = checkField(raw, fieldDef, `${pathStr ? `${pathStr}.` : ''}${key}`);
    if (err) return { error: err };
  }
  return { ok: true };
}

// Validate an object whose VALUES have a shared definition (projectBudgets).
function checkValuesMap(value, def, pathStr) {
  if (!def.values) return { ok: true };
  for (const key of Object.keys(value)) {
    const err = checkField(value[key], def.values, `${pathStr ? `${pathStr}.` : ''}${key}`);
    if (err) return { error: err };
  }
  return { ok: true };
}

// Frontend aliases: the Settings page sends displayName/aboutYou at the top
// level (E3) — map them onto profile before validation.
const ALIAS_PATCH = (patch) => {
  const out = { ...patch };
  if (patch.profile && typeof patch.profile === 'object' && !Array.isArray(patch.profile)) {
    if (patch.profile.name !== undefined) out.displayName = patch.profile.name;
    if (patch.profile.about !== undefined) out.aboutYou = patch.profile.about;
  }
  return out;
};

function checkField(value, def, pathStr) {
  if (value === undefined) return null;
  if (value === null) {
    if (def.nullable === true ||
        (def.type === 'string' && def.allowEmpty === true) ||
        (def.type === 'enum' && Array.isArray(def.values) && def.values.includes(null))) {
      return null;
    }
    return `'${pathStr}' must not be null`;
  }
  if (def.type === 'enum' && !checkType(value, def)) {
    return `'${pathStr}' must be one of ${def.values.filter((v) => v !== null).map((v) => JSON.stringify(v)).join(', ')}`;
  }
  if (def.type === 'object') {
    if (def.values) {
      const r = checkValuesMap(value, def, pathStr);
      return r && r.error ? r.error : null;
    }
    const r = checkObject(value, def, pathStr);
    return r && r.error ? r.error : null;
  }
  if (!checkType(value, def)) {
    return `'${pathStr}' must be of type ${def.type}`;
  }
  if (def.type === 'number') {
    const err = checkRange(value, def);
    if (err) return `'${pathStr}' ${err}`;
  }
  if (def.type === 'array') {
    if (!Array.isArray(value)) return `'${pathStr}' must be an array`;
    for (let i = 0; i < value.length; i++) {
      const item = value[i];
      if (def.items && !checkType(item, def.items)) {
        return `'${pathStr}[${i}]' must be of type ${def.items.type}`;
      }
      if (def.items && def.items.mustBeAbsolute && item != null) {
        if (typeof item !== 'string' || !item.startsWith('/')) {
          return `'${pathStr}[${i}]' must be an absolute path`;
        }
      }
      if (def.items && def.items.type === 'number') {
        const err = checkRange(item, def.items);
        if (err) return `'${pathStr}[${i}]' ${err}`;
      }
    }
  }
  if (def.type === 'string' && def.maxlen && value.length > def.maxlen) {
    return `'${pathStr}' must be at most ${def.maxlen} characters`;
  }
  return null;
}

/**
 * Validate a settings patch. Returns { ok: true, value } with only the valid
 * fields, or { ok: false, error }. Nested objects (profile, budget,
 * defaultParams) are deep-merged with the stored value so a partial patch
 * never erases sibling fields.
 */
function validateSettingsPatch(patch, current = null) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { ok: false, error: 'settings must be an object' };
  }
  const base = ALIAS_PATCH(patch);
  const out = {};
  for (const key of Object.keys(base)) {
    if (key === 'apiKey') {
      // apiKey is handled by the route (masking/never-returned); the value is
      // stored as-is for the connector/runtime, only used to compute hasKey.
      if (base.apiKey === null) out.apiKey = '';
      else if (typeof base.apiKey === 'string') out.apiKey = base.apiKey;
      else return { ok: false, error: "'apiKey' must be a string" };
      continue;
    }
    if (key === 'displayName' || key === 'aboutYou' || key === 'responseStyle') {
      // frontend aliases — folded into profile below (never stored bare)
      continue;
    }
    if (!ALL_KEYS.has(key)) {
      return { ok: false, error: `unknown settings key: ${key}` };
    }
    const def = schema[key];
    const err = checkField(base[key], def, key);
    if (err) return { ok: false, error: err };
    out[key] = base[key];
  }

  // profile aliases: displayName/aboutYou/responseStyle at the top level map
  // onto profile.{name,about,responseStyle} and merge with the stored profile.
  let profilePatch = null;
  if (base.displayName !== undefined || base.aboutYou !== undefined || base.responseStyle !== undefined) {
    profilePatch = {};
    if (base.displayName !== undefined) profilePatch.name = base.displayName;
    if (base.aboutYou !== undefined) profilePatch.about = base.aboutYou;
    if (base.responseStyle !== undefined) profilePatch.responseStyle = base.responseStyle;
  } else if (base.profile !== undefined) {
    profilePatch = base.profile;
  }
  if (profilePatch !== null) {
    const cur = (current && current.profile) || {};
    out.profile = { ...cur, ...profilePatch };
  }

  // nested objects merge with existing so partial PUTs never erase siblings
  for (const key of ['budget', 'defaultParams']) {
    if (out[key] !== undefined && current && current[key] && typeof current[key] === 'object') {
      out[key] = { ...current[key], ...out[key] };
    }
  }

  return { ok: true, value: out };
}

/**
 * Return a settings object that can be serialized to the client WITHOUT secrets.
 * Strips apiKey and any key-derived field; never includes the key itself.
 */
function publicSettings(settings) {
  const s = settings || {};
  const out = {};
  for (const key of Object.keys(schema)) {
    if (s[key] !== undefined) out[key] = s[key];
  }
  // explicit: never include apiKey
  if (s.profile) out.profile = s.profile;
  return out;
}

module.exports = { schema, validateSettingsPatch, publicSettings };