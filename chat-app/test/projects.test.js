'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const { startApp } = require('./helpers');

let ctx;

before(async () => {
  ctx = await startApp();
});

after(async () => {
  if (ctx) await ctx.close();
});

function uuid() {
  return '00000000-0000-4000-8000-000000000000'.replace(/0/g, () =>
    '0123456789abcdef'[Math.floor(Math.random() * 16)]
  );
}

test('project CRUD', async () => {
  // create
  const created = await ctx.api('POST', '/api/projects', {
    name: 'My Project',
    instructions: 'Be helpful',
    model: 'openai/gpt-4o',
  });
  assert.equal(created.status, 201);
  const project = created.json.project;
  assert.ok(project.id);
  assert.equal(project.name, 'My Project');
  assert.equal(project.instructions, 'Be helpful');
  assert.equal(project.model, 'openai/gpt-4o');
  assert.deepEqual(project.files, []);

  // list (without file content, with fileCount/chatCount)
  const list = await ctx.api('GET', '/api/projects');
  assert.equal(list.status, 200);
  const listed = list.json.projects.find((p) => p.id === project.id);
  assert.ok(listed);
  assert.equal(listed.fileCount, 0);
  assert.equal(listed.chatCount, 0);
  assert.ok(!('files' in listed), 'list must not include file content');

  // get (with content)
  const got = await ctx.api('GET', `/api/projects/${project.id}`);
  assert.equal(got.status, 200);
  assert.deepEqual(got.json.project.files, []);

  // update
  const updated = await ctx.api('PUT', `/api/projects/${project.id}`, {
    name: 'Renamed',
    instructions: 'New instructions',
    model: '',
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.json.project.name, 'Renamed');
  assert.equal(updated.json.project.model, '');

  // name required
  const bad = await ctx.api('POST', '/api/projects', { name: '   ' });
  assert.equal(bad.status, 400);
  assert.ok(bad.json.error);

  // 404s
  const missing = await ctx.api('GET', '/api/projects/not-a-uuid');
  assert.equal(missing.status, 404);
});

test('project files: add, list with content, remove, 1 MB limit', async () => {
  const created = await ctx.api('POST', '/api/projects', { name: 'Files' });
  const pid = created.json.project.id;

  const content = 'line1\nline2\nline3\n';
  const added = await ctx.api('POST', `/api/projects/${pid}/files`, {
    name: 'notes.txt',
    content,
  });
  assert.equal(added.status, 201);
  const file = added.json.file;
  assert.ok(file.id);
  assert.equal(file.name, 'notes.txt');
  assert.equal(file.content, content);
  assert.equal(file.bytes, Buffer.byteLength(content));

  // file appears in project with content
  const got = await ctx.api('GET', `/api/projects/${pid}`);
  assert.equal(got.json.project.files.length, 1);
  assert.equal(got.json.project.files[0].content, content);

  // name required
  const noName = await ctx.api('POST', `/api/projects/${pid}/files`, { name: '', content: 'x' });
  assert.equal(noName.status, 400);

  // > 1 MB → 413
  const big = await ctx.api('POST', `/api/projects/${pid}/files`, {
    name: 'big.txt',
    content: 'a'.repeat(1024 * 1024 + 1),
  });
  assert.equal(big.status, 413);
  const afterBig = await ctx.api('GET', `/api/projects/${pid}`);
  assert.equal(afterBig.json.project.files.length, 1);

  // remove
  const removed = await ctx.api('DELETE', `/api/projects/${pid}/files/${file.id}`);
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.json, { ok: true });
  const after = await ctx.api('GET', `/api/projects/${pid}`);
  assert.equal(after.json.project.files.length, 0);

  // removing a missing file → 404
  const missing = await ctx.api('DELETE', `/api/projects/${pid}/files/${uuid()}`);
  assert.equal(missing.status, 404);
});

test('deleting a project also deletes its chats', async () => {
  const created = await ctx.api('POST', '/api/projects', { name: 'Doomed' });
  const pid = created.json.project.id;
  const chat = await ctx.api('POST', '/api/chats', { projectId: pid, title: 'in project' });
  assert.equal(chat.status, 201);

  const del = await ctx.api('DELETE', `/api/projects/${pid}`);
  assert.equal(del.status, 200);
  assert.deepEqual(del.json, { ok: true });

  const gone = await ctx.api('GET', `/api/projects/${pid}`);
  assert.equal(gone.status, 404);

  const chatGone = await ctx.api('GET', `/api/chats/${chat.json.chat.id}`);
  assert.equal(chatGone.status, 404);
});

test('store writes settings.json atomically with mode 0600 and persists projects.json', async () => {
  // settings.json is created on the first write (PUT /api/settings)
  await ctx.api('PUT', '/api/settings', { defaultModel: 'openrouter/auto' });
  const settingsFile = path.join(ctx.dataDir, 'settings.json');
  assert.ok(fs.existsSync(settingsFile));
  const mode = fs.statSync(settingsFile).mode & 0o777;
  assert.equal(mode, 0o600);
  JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  const projectsFile = path.join(ctx.dataDir, 'projects.json');
  assert.ok(fs.existsSync(projectsFile));
  const projects = JSON.parse(fs.readFileSync(projectsFile, 'utf8'));
  assert.ok(Array.isArray(projects));
});
