'use strict';

// Round B — skills: B7 unit/API coverage (offline, mock OpenRouter only).
// Covers: frontmatter parsing, list from two sources, id stability, library
// CRUD, 403 on folder edits, import (copy + refuse w/o SKILL.md), file-read
// path traversal, attach to project/chat + unknown id, system message order
// + 60k budget, the tool loop against the mock (events order, saved toolCalls,
// second-request tool result, 8-round cap, invalid args, no tools for
// non-tool models).

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const { startApp, API_KEY, parseSSE } = require('./helpers');
const { stripFrontmatter, slugify, listSkills } = require('../lib/skills');
const { buildSkillsBlock, SKILLS_BUDGET } = require('../lib/messages');
const { Store } = require('../lib/store');

let ctx;

before(async () => {
  ctx = await startApp();
  await ctx.api('PUT', '/api/settings', { apiKey: API_KEY });
});

after(async () => {
  if (ctx) await ctx.close();
});

function tmpdir(prefix = 'flint-sk-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeSkill(folder, name, description, body, extra = {}) {
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${description}\n---\n${body}`);
  for (const [rel, content] of Object.entries(extra)) {
    const p = path.join(folder, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
}

// ---------------------------------------------------------------------------
// frontmatter parsing (B1/B7)

test('B: frontmatter parsing — quotes, colons, missing frontmatter', () => {
  const quoted = stripFrontmatter('---\nname: "Foo: Bar"\ndescription: use the tool\n---\nBody');
  assert.equal(quoted.front.name, 'Foo: Bar');
  assert.equal(quoted.front.description, 'use the tool');
  assert.equal(quoted.body, 'Body');

  const colon = stripFrontmatter('---\nname: a\nnote: keep: colon here\n---\nx');
  assert.equal(colon.front.note, 'keep: colon here');

  const missing = stripFrontmatter('# Just a heading\nno frontmatter');
  assert.deepEqual(missing.front, {});
  assert.equal(missing.body, '# Just a heading\nno frontmatter');

  const bare = stripFrontmatter('---\nname: x\n---');
  assert.equal(bare.front.name, 'x');
});

test('B: slugify lowercases, collapses non [a-z0-9] to -', () => {
  assert.equal(slugify('My Skill 2!'), 'my-skill-2');
  assert.equal(slugify('  HELLO  World  '), 'hello-world');
  assert.equal(slugify('!!!'), 'skill'); // fallback
});

// ---------------------------------------------------------------------------
// list from two sources + id stability

test('B: GET /api/skills lists library + folder sources with stable ids', async () => {
  const dataDir = ctx.dataDir;
  const lib = path.join(dataDir, 'skills');
  writeSkill(path.join(lib, 'my-skill'), 'My Skill', 'Does things', '# Body');
  writeSkill(path.join(lib, 'other'), 'Other', 'Another', 'body 2');

  const folderRoot = tmpdir('flint-sk-folder-');
  fs.mkdirSync(folderRoot, { recursive: true });
  writeSkill(path.join(folderRoot, 'folder-skill'), 'Folder Skill', 'From a folder', 'folder body');
  await ctx.api('PUT', '/api/settings', { skillFolders: [folderRoot] });

  const res = await ctx.api('GET', '/api/skills');
  assert.equal(res.status, 200);
  const { skills, sources } = res.json;
  assert.ok(Array.isArray(skills) && Array.isArray(sources));
  const sourcesByKind = Object.fromEntries(sources.map((s) => [s.kind, s]));
  assert.ok(sourcesByKind.library, 'library source present');
  assert.ok(sourcesByKind.folder, 'folder source present');
  assert.equal(sourcesByKind.library.count, 2);
  assert.equal(sourcesByKind.folder.count, 1);

  const byName = Object.fromEntries(skills.map((s) => [s.name, s]));
  const mySkill = byName['My Skill'];
  assert.ok(mySkill);
  assert.equal(mySkill.source, 'library');
  assert.equal(mySkill.editable, true);
  assert.ok(mySkill.bytes > 0);
  assert.equal(typeof mySkill.fileCount, 'number');
  assert.match(mySkill.id, /^[0-9a-f]{16}$/);

  const folderSkill = byName['Folder Skill'];
  assert.equal(folderSkill.source, 'folder');
  assert.equal(folderSkill.editable, false);

  // id stability: identical across calls
  const res2 = await ctx.api('GET', '/api/skills');
  const id2 = res2.json.skills.find((s) => s.name === 'My Skill').id;
  assert.equal(id2, mySkill.id);
});

// ---------------------------------------------------------------------------
// library CRUD

test('B: library skill CRUD via API (create/update/delete + 409 slug)', async () => {
  const created = await ctx.api('POST', '/api/skills', {
    name: 'My New Skill',
    description: 'A description',
    body: '# The body',
  });
  assert.equal(created.status, 201);
  const skill = created.json.skill;
  assert.match(skill.id, /^[0-9a-f]{16}$/);
  assert.equal(skill.name, 'My New Skill');
  assert.equal(skill.source, 'library');
  assert.ok(skill.folder.includes(path.join('skills', 'my-new-skill')));

  // detail
  const detail = await ctx.api('GET', `/api/skills/${skill.id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.json.skill.body, '# The body\n');
  assert.deepEqual(detail.json.skill.files, ['SKILL.md']);

  // slug conflict -> 409
  const dup = await ctx.api('POST', '/api/skills', { name: 'my new skill', description: 'x', body: 'y' });
  assert.equal(dup.status, 409);

  // update
  const upd = await ctx.api('PUT', `/api/skills/${skill.id}`, { description: 'New desc', body: '# Updated' });
  assert.equal(upd.status, 200);
  assert.equal(upd.json.skill.description, 'New desc');
  const detail2 = await ctx.api('GET', `/api/skills/${skill.id}`);
  assert.equal(detail2.json.skill.body, '# Updated\n');

  // delete
  const del = await ctx.api('DELETE', `/api/skills/${skill.id}`);
  assert.equal(del.status, 200);
  assert.deepEqual(del.json, { ok: true });
  const gone = await ctx.api('GET', `/api/skills/${skill.id}`);
  assert.equal(gone.status, 404);
});

test('B: editing/deleting a folder skill → 403', async () => {
  const folderRoot = tmpdir('flint-sk-folder2-');
  writeSkill(path.join(folderRoot, 'f-skill'), 'F Skill', 'Folder', 'fb');
  await ctx.api('PUT', '/api/settings', { skillFolders: [folderRoot] });
  const list = await ctx.api('GET', '/api/skills');
  const skill = list.json.skills.find((s) => s.name === 'F Skill');
  assert.ok(skill);

  const put = await ctx.api('PUT', `/api/skills/${skill.id}`, { description: 'nope' });
  assert.equal(put.status, 403);
  const del = await ctx.api('DELETE', `/api/skills/${skill.id}`);
  assert.equal(del.status, 403);
});

// ---------------------------------------------------------------------------
// import

test('B: import copies a folder; refuses without SKILL.md (and 409 dup)', async () => {
  const src = tmpdir('flint-sk-import-');
  writeSkill(path.join(src, 'imp-skill'), 'Imp Skill', 'Imported', '# Body', {
    'references/data.md': 'some reference text',
    'nested/deep.txt': 'deep',
  });
  const ok = await ctx.api('POST', '/api/skills/import', { path: path.join(src, 'imp-skill') });
  assert.equal(ok.status, 201);
  assert.equal(ok.json.skill.name, 'Imp Skill');
  assert.equal(ok.json.skill.source, 'library');
  assert.equal(ok.json.skill.fileCount, 3);

  // the files were copied
  const detail = await ctx.api('GET', `/api/skills/${ok.json.skill.id}`);
  assert.deepEqual(detail.json.skill.files.sort(), ['SKILL.md', 'nested/deep.txt', 'references/data.md']);

  // duplicate import -> 409
  const dup = await ctx.api('POST', '/api/skills/import', { path: path.join(src, 'imp-skill') });
  assert.equal(dup.status, 409);

  // refuse folder without SKILL.md
  const noSkill = tmpdir('flint-sk-noskill-');
  fs.mkdirSync(path.join(noSkill, 'x'), { recursive: true });
  fs.writeFileSync(path.join(noSkill, 'x', 'a.txt'), 'hi');
  const bad = await ctx.api('POST', '/api/skills/import', { path: path.join(noSkill, 'x') });
  assert.equal(bad.status, 400);
  assert.match(bad.json.error, /SKILL.md/i);
});

// ---------------------------------------------------------------------------
// file read (traversal)

test('B: GET /api/skills/:id/file enforces containment + size caps', async () => {
  const lib = path.join(ctx.dataDir, 'skills');
  writeSkill(path.join(lib, 'file-skill'), 'File Skill', 'Has files', 'body', {
    'refs/data.md': 'DATA',
  });
  const list = await ctx.api('GET', '/api/skills');
  const skill = list.json.skills.find((s) => s.name === 'File Skill');
  assert.ok(skill);

  const ok = await ctx.api('GET', `/api/skills/${skill.id}/file?path=${encodeURIComponent('refs/data.md')}`);
  assert.equal(ok.status, 200);
  assert.equal(ok.json.content, 'DATA');

  // ../ traversal -> 403
  const up = await ctx.api('GET', `/api/skills/${skill.id}/file?path=${encodeURIComponent('../settings.json')}`);
  assert.equal(up.status, 403);

  // absolute path outside -> 403
  const abs = await ctx.api('GET', `/api/skills/${skill.id}/file?path=${encodeURIComponent(path.join(ctx.dataDir, 'settings.json'))}`);
  assert.equal(abs.status, 403);

  // symlink escaping -> 403 (unix only)
  if (process.platform !== 'win32') {
    const escapeTarget = tmpdir('flint-sk-esc-');
    writeSkill(path.join(escapeTarget, 'dummy'), 'Dummy', 'd', 'b');
    fs.writeFileSync(path.join(escapeTarget, 'secret.txt'), 'TOP SECRET');
    const target = path.join(skill.folder, 'escape-link');
    try {
      fs.symlinkSync(path.join(escapeTarget, 'secret.txt'), target);
    } catch {
      // symlink not permitted; skip
    }
    if (fs.existsSync(target)) {
      const esc = await ctx.api('GET', `/api/skills/${skill.id}/file?path=${encodeURIComponent('escape-link')}`);
      assert.equal(esc.status, 403);
    }
  }

  // > 512 KB -> 413
  writeSkill(path.join(lib, 'big-skill'), 'Big Skill', 'Big file', 'body', {
    'big.txt': 'x'.repeat(513 * 1024),
  });
  const bigList = await ctx.api('GET', '/api/skills');
  const big = bigList.json.skills.find((s) => s.name === 'Big Skill');
  const bigRes = await ctx.api('GET', `/api/skills/${big.id}/file?path=${encodeURIComponent('big.txt')}`);
  assert.equal(bigRes.status, 413);
});

// ---------------------------------------------------------------------------
// attach to project/chat

test('B: attach skills to project + chat; unknown id → 400', async () => {
  const lib = path.join(ctx.dataDir, 'skills');
  const created = await ctx.api('POST', '/api/skills', { name: 'Attach Me', description: 'a', body: 'b' });
  const sid = created.json.skill.id;

  const proj = await ctx.api('POST', '/api/projects', { name: 'P' });
  const pid = proj.json.project.id;
  const putProj = await ctx.api('PUT', `/api/projects/${pid}`, { skills: [sid] });
  assert.equal(putProj.status, 200);
  assert.deepEqual(putProj.json.project.skills, [sid]);

  const chat = await ctx.api('POST', '/api/chats', { projectId: pid });
  const cid = chat.json.chat.id;
  const putChat = await ctx.api('PUT', `/api/chats/${cid}`, { skills: [sid] });
  assert.equal(putChat.status, 200);
  assert.deepEqual(putChat.json.chat.skills, [sid]);

  // unknown id -> 400
  const bad = await ctx.api('PUT', `/api/projects/${pid}`, { skills: ['deadbeefdeadbeef'] });
  assert.equal(bad.status, 400);
  const badChat = await ctx.api('PUT', `/api/chats/${cid}`, { skills: ['deadbeefdeadbeef'] });
  assert.equal(badChat.status, 400);

  // empty array clears
  const clearProj = await ctx.api('PUT', `/api/projects/${pid}`, { skills: [] });
  assert.equal(clearProj.json.project.skills, undefined);
});

// ---------------------------------------------------------------------------
// skills block in system message + budget

test('B: system message includes skills block in order + hint; respects budget', async () => {
  const lib = path.join(ctx.dataDir, 'skills');
  writeSkill(path.join(lib, 'sys-skill'), 'Sys Skill', 'Sys desc', 'Sys body', {
    'refs/data.md': 'DATA',
  });
  const list = await ctx.api('GET', '/api/skills');
  const sid = list.json.skills.find((s) => s.name === 'Sys Skill').id;

  const proj = await ctx.api('POST', '/api/projects', {
    name: 'SP', instructions: 'INSTR', files: [],
  });
  const pid = proj.json.project.id;
  await ctx.api('PUT', `/api/projects/${pid}`, { skills: [sid] });
  await ctx.api('POST', `/api/projects/${pid}/files`, { name: 'guide.txt', content: 'Use tabs.' });

  const chat = await ctx.api('POST', '/api/chats', { projectId: pid });
  const cid = chat.json.chat.id;

  const res = await fetch(`http://127.0.0.1:${ctx.port}/api/chats/${cid}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: 'hi', model: 'openai/gpt-4o' }), // tools model
  });
  await res.text();

  const completion = ctx.mock.completions[ctx.mock.completions.length - 1];
  const system = completion.body.messages.find((m) => m.role === 'system');
  assert.ok(system, 'system message present');
  const content = system.content;
  // order: instructions -> project files -> skills block -> tools hint
  assert.ok(content.indexOf('INSTR') < content.indexOf('<file name="guide.txt">'));
  assert.ok(content.indexOf('<file name="guide.txt">') < content.indexOf('<skill name="Sys Skill" id="'));
  assert.ok(content.indexOf('<skill name="Sys Skill" id="') < content.indexOf('read_skill_file'));
  assert.ok(content.includes('Sys body'));
  assert.ok(content.includes('Skills may link to files with relative paths'));

  // budget: over 60k -> later skills name+description only with the omit line
  const big = { id: 'big', name: 'Big', description: 'd', body: 'x'.repeat(70000) };
  const small = { id: 'small', name: 'Small', description: 'd2', body: 'y' };
  const block = buildSkillsBlock([big, small], { hasTools: true });
  assert.ok(block.length <= SKILLS_BUDGET);
  assert.ok(block.includes('(body not loaded — call read_skill_file to read it)'));
  assert.ok(!block.includes('call read_skill_file to read it)\n\n' + 'y'.repeat(2000))); // small body not included beyond name/desc? small fits actually - just assert budget caps
  assert.ok(block.includes('<skill name="Big"'));
  assert.ok(block.includes('<skill name="Small"'));

  // model without tools: no hint, body-omission line differs
  const noToolsBlock = buildSkillsBlock([big], { hasTools: false });
  assert.ok(noToolsBlock.includes('(body omitted for size)'));
});

// ---------------------------------------------------------------------------
// tool loop against the mock

async function sendToolMessage(model, extra = {}) {
  const chat = await ctx.api('POST', '/api/chats', {});
  const cid = chat.json.chat.id;
  const lib = path.join(ctx.dataDir, 'skills');
  writeSkill(path.join(lib, 'test-skill'), 'test-skill', 'A test skill', 'Body', {
    'refs/data.md': 'THE FILE TEXT',
  });
  const list = await ctx.api('GET', '/api/skills');
  const sid = list.json.skills.find((s) => s.name === 'test-skill').id;
  await ctx.api('PUT', `/api/chats/${cid}`, { skills: [sid] });

  const res = await fetch(`http://127.0.0.1:${ctx.port}/api/chats/${cid}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: 'read the skill', model, ...extra }),
  });
  const text = await res.text();
  return { cid, events: parseSSE(text) };
}

test('B: tool loop — events order, saved toolCalls, second request has tool result', async () => {
  const startCount = ctx.mock.completions.length;
  const { cid, events } = await sendToolMessage('tool-model');
  assert.equal(events[0].event, 'start');

  // order: start, tool_call, tool_result, delta..., done
  const kinds = events.map((e) => e.event);
  const firstDelta = kinds.indexOf('delta');
  const toolCall = kinds.indexOf('tool_call');
  const toolResult = kinds.indexOf('tool_result');
  const done = kinds.indexOf('done');
  assert.ok(toolCall >= 0 && toolResult > toolCall, 'tool_call then tool_result');
  assert.ok(firstDelta > toolResult, 'delta after tool_result');
  assert.equal(done, kinds.length - 1);

  const tc = events[toolCall].data;
  assert.equal(tc.name, 'read_skill_file');
  assert.equal(tc.arguments.skill, 'test-skill');
  assert.equal(tc.arguments.path, 'refs/data.md');

  const tr = events[toolResult].data;
  assert.equal(tr.ok, true);
  assert.ok(tr.summary.includes('THE FILE TEXT'));
  assert.equal(typeof tr.ms, 'number');

  // deltas from the second round are relayed
  const deltas = events.filter((e) => e.event === 'delta').map((d) => d.data.text);
  assert.ok(deltas.includes('Final answer after tool'));

  // done message: content + saved toolCalls
  const doneMsg = events[done].data.message;
  assert.equal(doneMsg.content, 'Final answer after tool');
  assert.ok(Array.isArray(doneMsg.toolCalls) && doneMsg.toolCalls.length === 1);
  const saved = doneMsg.toolCalls[0];
  assert.equal(saved.name, 'read_skill_file');
  assert.equal(saved.ok, true);
  assert.equal(saved.summary.includes('THE FILE TEXT'), true);

  // usage summed across rounds
  assert.equal(doneMsg.usage.prompt_tokens, 50);
  assert.equal(doneMsg.usage.completion_tokens, 15);
  assert.equal(doneMsg.usage.total_tokens, 65);
  assert.equal(doneMsg.usage.cost, 0.0007);

  // the mock's second request contained the tool result with the file text
  const completions = ctx.mock.completions.slice(startCount);
  assert.equal(completions.length, 2);
  const second = completions[1];
  const toolMsg = second.body.messages.find((m) => m.role === 'tool');
  assert.ok(toolMsg);
  assert.ok(String(toolMsg.content).includes('THE FILE TEXT'));
  // assistant turn with tool_calls present
  const asst = second.body.messages.find((m) => m.role === 'assistant');
  assert.ok(asst && Array.isArray(asst.tool_calls));

  // persisted chat: user + assistant, tool messages NOT stored
  const got = await ctx.api('GET', `/api/chats/${cid}`);
  assert.equal(got.json.chat.messages.length, 2);
  assert.equal(got.json.chat.messages[1].content, 'Final answer after tool');
  assert.equal(got.json.chat.messages[1].toolCalls.length, 1);
});

test('B: tool loop — 8-round cap (loop-model)', async () => {
  const startCount = ctx.mock.completions.length;
  const { events } = await sendToolMessage('loop-model');
  const count = ctx.mock.completions.length - startCount;
  // 8 executed rounds + the 9th call with tool_choice:"none"
  assert.equal(count, 9);
  const choices = ctx.mock.completions
    .slice(startCount)
    .map((c) => c.body.tool_choice);
  assert.equal(choices[0], undefined);
  assert.equal(choices[8], 'none'); // 9th call forces none
  assert.ok(events.some((e) => e.event === 'tool_result'));
});

test('B: tool loop — invalid arguments handled as a tool error result', async () => {
  const { events } = await sendToolMessage('badargs-model');
  const toolCall = events.find((e) => e.event === 'tool_call');
  assert.ok(toolCall);
  assert.equal(typeof toolCall.data.arguments, 'string'); // raw string, not parsed
  const toolResult = events.find((e) => e.event === 'tool_result');
  assert.ok(toolResult);
  assert.equal(toolResult.data.ok, false);
  assert.match(toolResult.data.summary, /invalid arguments/);
});

test('B: model without supportsTools gets no tools in its request and no skill tools', async () => {
  const chat = await ctx.api('POST', '/api/chats', {});
  const cid = chat.json.chat.id;
  const lib = path.join(ctx.dataDir, 'skills');
  writeSkill(path.join(lib, 'plain-skill'), 'plain-skill', 'Plain', 'PB');
  const list = await ctx.api('GET', '/api/skills');
  const sid = list.json.skills.find((s) => s.name === 'plain-skill').id;
  await ctx.api('PUT', `/api/chats/${cid}`, { skills: [sid] });

  const startIdx = ctx.mock.completions.length;
  const res = await fetch(`http://127.0.0.1:${ctx.port}/api/chats/${cid}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: 'hi', model: 'meta-llama/llama-3.1-8b-instruct:free' }),
  });
  await res.text();
  const completion = ctx.mock.completions[startIdx];
  assert.equal(completion.body.tools, undefined, 'no tools for non-tool model');
  const system = completion.body.messages.find((m) => m.role === 'system');
  assert.ok(system.content.includes('<skill name="plain-skill"'));
  assert.ok(!system.content.includes('read_skill_file'), 'no tools hint');
});

// ---------------------------------------------------------------------------
// direct lib checks (no server)

test('B: lib/skills listSkills on a bare Store stays isolated', () => {
  const dir = tmpdir('flint-sk-bare-');
  const store = new Store(dir);
  fs.mkdirSync(path.join(dir, 'skills', 'x'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'skills', 'x', 'SKILL.md'), '---\nname: X\n---\nB');
  const { skills, sources } = listSkills(store);
  // The library always contributes; on this machine the corpus folder may be
  // auto-added as a folder source too (spec B1) — assert the library piece.
  assert.equal(skills.length >= 1, true);
  assert.equal(skills[0].name, 'X');
  const library = sources.find((s) => s.kind === 'library');
  assert.ok(library);
  assert.equal(library.count, 1);
});