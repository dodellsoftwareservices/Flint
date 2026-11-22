'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { Store } = require('../lib/store');
const { createConnectorStore } = require('../lib/connectors');
const dataLib = require('../lib/data');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'flint-data-'));
}

function newStore(dir) {
  return new Store(dir);
}

test('stats: counts and byte sizes for chats, attachments, usage, skills', () => {
  const dir = tmpDir();
  const store = new Store(dir);
  store.saveChat({ id: 'c1', projectId: null, title: 'one', messages: [] });
  store.saveChat({ id: 'c2', projectId: null, title: 'two', messages: [] });
  // an attachment file
  const attDir = path.join(dir, 'attachments', 'c1');
  fs.mkdirSync(attDir, { recursive: true });
  fs.writeFileSync(path.join(attDir, 'img.png'), Buffer.from('hello'));
  // a usage ledger row
  const useDir = path.join(dir, 'usage');
  fs.mkdirSync(useDir, { recursive: true });
  fs.writeFileSync(path.join(useDir, '2024-05.jsonl'), '{"at":"2024-05-01T00:00:00Z"}\n');

  const s = dataLib.stats(dir);
  assert.equal(s.chats.count, 2);
  assert.ok(s.chats.bytes > 0);
  assert.equal(s.attachments.bytes, 5);
  assert.equal(s.usage.files, 1);
  assert.ok(s.usage.bytes > 0);
  assert.equal(typeof s.skills.count, 'number');
  assert.equal(typeof s.skills.bytes, 'number');
});

test('exportBundle: settings WITHOUT apiKey and connectors without secrets', () => {
  const dir = tmpDir();
  const store = new Store(dir);
  store.saveSettings({ apiKey: 'top-secret-key-abc', theme: 'dark', sendWithEnter: true });
  store.saveChat({ id: 'c1', projectId: null, title: 'A', messages: [{ id: 'm1', role: 'user', content: 'hi' }] });
  store.saveProjects([{ id: 'p1', name: 'P' }]);

  const cs = createConnectorStore(dir, {});
  cs.connectors.push({
    id: 'k1', name: 'Con', kind: 'openai', url: 'https://x', enabled: true,
    headers: { Authorization: 'secret-header-9999' }, toolPolicy: 'ask',
  });
  cs.save();

  const bundle = dataLib.exportBundle({ store, connectors: cs });
  const serialized = JSON.stringify(bundle);
  assert.ok(!serialized.includes('top-secret-key-abc'), 'apiKey must not appear');
  assert.ok(!serialized.includes('secret-header-9999'), 'connector header value must not appear');
  assert.equal(bundle.settings.apiKey, undefined);
  assert.equal(typeof bundle.settings.theme, 'string');
  assert.ok(Array.isArray(bundle.projects));
  assert.ok(Array.isArray(bundle.chats));
  assert.ok(Array.isArray(bundle.skills));
  // connectors headers fully removed (not just masked)
  assert.equal(bundle.connectors[0].headers, undefined);
  assert.equal(bundle.connectors[0].id, 'k1');
});

test('importBundle: validates shape; merges by id; counts; never imports secrets', () => {
  const dir = tmpDir();
  const store = new Store(dir);
  store.saveProjects([{ id: 'p1', name: 'Old' }]);
  store.saveChat({ id: 'c1', projectId: 'p1', title: 'Old title', messages: [] });

  assert.throws(() => dataLib.importBundle(store, null), (e) => e.status === 400);
  assert.throws(() => dataLib.importBundle(store, { format: 'nope' }), (e) => e.status === 400);

  const bundle = {
    format: 'flint-chat-bundle',
    version: 1,
    settings: { apiKey: 'sneaky-secret-555' }, // ignored entirely
    projects: [
      { id: 'p1', name: 'New', apiKey: 'proj-secret-666' },
      { id: 'p2', name: 'Added', someField: 'v' },
    ],
    chats: [
      { id: 'c1', title: 'merged', messages: [], apiKey: 'chat-secret-777' },
      { id: 'c3', title: 'new chat', messages: [{ id: 'm', role: 'user', content: 'hey' }] },
    ],
    skills: [{ id: 's1' }, { id: 's2' }],
  };
  const counts = dataLib.importBundle(store, bundle);
  assert.deepEqual(counts, { projects: 1, chats: 1, skills: 2 });

  const projects = store.listProjects();
  assert.equal(projects.find((p) => p.id === 'p1').name, 'New');
  assert.ok(projects.some((p) => p.id === 'p2'));
  // secrets stripped from imported projects
  assert.ok(!JSON.stringify(projects).includes('proj-secret-666'));

  const c1 = store.listChats().find((c) => c.id === 'c1');
  assert.equal(c1.title, 'merged');
  assert.ok(!JSON.stringify(c1).includes('chat-secret-777'));
  const c3 = store.listChats().find((c) => c.id === 'c3');
  assert.equal(c3.title, 'new chat');

  // settings never imported
  assert.ok(!JSON.stringify(store.getSettings()).includes('sneaky-secret-555'));
});

test('deleteAllChats requires confirm === "DELETE"', () => {
  const dir = tmpDir();
  const store = new Store(dir);
  store.saveChat({ id: 'c1', projectId: null, title: 'x', messages: [] });
  assert.throws(() => dataLib.deleteAllChats(store, 'DELETE!'), (e) => e.status === 400);
  assert.throws(() => dataLib.deleteAllChats(store, undefined), (e) => e.status === 400);
  const r = dataLib.deleteAllChats(store, 'DELETE');
  assert.equal(r.deleted, 1);
  assert.equal(store.listChats().length, 0);
});