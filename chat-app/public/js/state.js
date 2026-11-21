/* ============================================================
   Flint Chat — shared state + tiny pub/sub
   ============================================================ */

export const state = {
  settings: { hasKey: false, keySource: null, defaultModel: 'openrouter/auto', flintRoot: '' },
  models: [],            // all models from /api/models
  projects: [],          // project summaries (no file content)
  chats: [],             // chat summaries (no messages)
  currentChat: null,     // full chat object (with messages), or null
  selectedProjectId: null, // project filter for sidebar chat list / new chat
  editingProject: null,  // full project object when project view is open
  currentModel: null,    // effective model for the open chat / next new chat
  isStreaming: false,
  streamAbort: null,     // AbortController for the in-flight SSE request
  pendingProjectFiles: [], // files staged in the project view
  swarmRepos: [],
  swarmRepo: null,       // selected repo slug
  swarmStatus: null,
  swarmInterval: null,
  modelHighlight: -1,    // highlighted row index in the model popover
};

const listeners = {};

/** Subscribe to a state key. fn(newValue, oldValue, key). Returns unsubscribe. */
export function on(key, fn) {
  (listeners[key] = listeners[key] || []).push(fn);
  return () => {
    const arr = listeners[key];
    if (!arr) return;
    const i = arr.indexOf(fn);
    if (i >= 0) arr.splice(i, 1);
  };
}

/** Update a state key and notify subscribers (only when it actually changed). */
export function set(key, value) {
  const old = state[key];
  if (old === value) return;
  state[key] = value;
  const arr = listeners[key];
  if (arr) arr.slice().forEach((fn) => fn(value, old, key));
}

/** Emit a custom event name (e.g. 'mode-changed') with a payload. */
export function emit(name, payload) {
  const arr = listeners[name];
  if (arr) arr.slice().forEach((fn) => fn(payload));
}
