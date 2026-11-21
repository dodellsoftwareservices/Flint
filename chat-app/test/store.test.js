'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const { Store } = require('../lib/store');

function tmpDataDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'flint-store-test-'));
}

test('Store: projects CRUD + atomic persistence', () => {
  const store = new Store(tmpDataDir());
  assert.deepEqual(store.listProjects(), []);

  const p = {
    id: store.newId ? store.newId() : undefined,
    name: 'P',
    instructions: '',
    model: '',
    files: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  // store exposes newId via the module; build a project manually here
  const { newId } = require('../lib/store');
  p.id = newId();
  store.upsertProject(p);
  assert.equal(store.getProject(p.id).name, 'P');
  assert.equal(store.listProjects().length, 1);

  store.deleteProject(p.id);
  assert.equal(store.getProject(p.id), null);
  assert.deepEqual(store.listProjects(), []);
});

test('Store: IDs must match the uuid pattern', () => {
  const store = new Store(tmpDataDir());
  assert.equal(store.getProject('not-a-uuid'), null);
  assert.equal(store.getChat('../etc/passwd'), null);
  assert.equal(store.isId('550e8400-e29b-41d4-a716-446655440000'), true);
  assert.equal(store.isId('../../evil'), false);
});

test('Store: settings written with mode 0600', () => {
  const dir = tmpDataDir();
  const store = new Store(dir);
  store.saveSettings({ apiKey: 'sekrit' });
  const mode = fs.statSync(path.join(dir, 'settings.json')).mode & 0o777;
  assert.equal(mode, 0o600);
  assert.equal(store.getSettings().apiKey, 'sekrit');
});

test('Store: chats persist per file', () => {
  const store = new Store(tmpDataDir());
  const { newId, nowIso } = require('../lib/store');
  const chat = {
    id: newId(),
    projectId: null,
    title: 'T',
    model: '',
    messages: [{ id: newId(), role: 'user', content: 'hi', createdAt: nowIso() }],
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  store.saveChat(chat);
  assert.equal(store.listChats().length, 1);
  assert.equal(store.getChat(chat.id).messages.length, 1);
  assert.equal(store.getChat(chat.id).title, 'T');

  // a new Store over the same dir sees the same data (disk persistence)
  const store2 = new Store(store.dataDir);
  assert.equal(store2.getChat(chat.id).title, 'T');

  store.deleteChat(chat.id);
  assert.equal(store.getChat(chat.id), null);
  assert.equal(store.listChats().length, 0);
});

test('Store: deleteProject removes its chats too', () => {
  const store = new Store(tmpDataDir());
  const { newId, nowIso } = require('../lib/store');
  const pid = newId();
  store.upsertProject({ id: pid, name: 'P', instructions: '', model: '', files: [], createdAt: nowIso(), updatedAt: nowIso() });
  const chat = { id: newId(), projectId: pid, title: 'T', model: '', messages: [], createdAt: nowIso(), updatedAt: nowIso() };
  store.saveChat(chat);
  store.deleteProject(pid);
  assert.equal(store.getChat(chat.id), null);
});

test('Store: writeJsonAtomic leaves no .tmp behind', () => {
  const store = new Store(tmpDataDir());
  store.saveSettings({ a: 1 });
  store.saveSettings({ a: 2 });
  const dir = fs.readdirSync(store.dataDir);
  assert.ok(!dir.some((f) => f.endsWith('.tmp')));
});
