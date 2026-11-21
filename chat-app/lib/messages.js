'use strict';

// Upstream message building (Round A, A2).
//
// A user message with attachments becomes a content array sent to OpenRouter:
//   [ { type:"text", text: CONTENT + for each text attachment
//                        "\n\n<attachment name=\"NAME\">\nTEXT\n</attachment>" },
//     { type:"image_url", image_url:{ url:"data:MIME;base64,..." } },   // one per image
//     { type:"file", file:{ filename: NAME, file_data:"data:application/pdf;base64,..." } } ]
//     // one per pdf
// Messages without attachments stay plain strings. When replaying history to a
// model that lacks the capability (the user switched models mid-chat),
// image/pdf parts are replaced by a text part
// "[image omitted: NAME — this model cannot read images]" instead of failing.
//
// The server stores attachment METADATA on user messages ({id,kind,name,mime,
// bytes,dataFile}) but never the bytes; the bytes are re-read from disk when a
// message is (re)played upstream so the upstream body stays complete.

const fs = require('node:fs');
const path = require('node:path');

const { attachmentPath } = require('./attachments');
const skillsLib = require('./skills');

// B4: the skills block budget (characters) and the tools hint.
const SKILLS_BUDGET = 60000;
const SKILLS_HINT =
  'Skills may link to files with relative paths. Use read_skill_file to open them when needed; do not guess their contents.';

function readDataUrl(dataDir, chatId, dataFile, mime) {
  try {
    const bytes = fs.readFileSync(attachmentPath(dataDir, chatId, dataFile));
    return `data:${mime || 'application/octet-stream'};base64,${bytes.toString('base64')}`;
  } catch {
    return null;
  }
}

// Builds the upstream content for one user message that has attachments.
// `model` is the model that will receive it (used for capability checks).
// Returns an array of content parts, or null if the message has no
// attachments (callers then keep the plain string).
function buildUserContent(dataDir, chatId, message, model) {
  const attachments = Array.isArray(message.attachments) ? message.attachments : [];
  if (attachments.length === 0) return null;

  // A model that is null/unknown means the capability list is unavailable —
  // per spec we allow it (include the real parts rather than omitting them).
  const supportsImages = !model || !!model.supportsImages;
  const supportsFiles = !model || !!model.supportsFiles;
  const parts = [];

  const textAttachments = attachments.filter((a) => a.kind === 'text');
  const imageAttachments = attachments.filter((a) => a.kind === 'image');
  const pdfAttachments = attachments.filter((a) => a.kind === 'pdf');

  let text = typeof message.content === 'string' ? message.content : '';
  for (const a of textAttachments) {
    const file = attachmentPath(dataDir, chatId, a.dataFile);
    let body = '';
    try {
      body = fs.readFileSync(file, 'utf8');
    } catch {
      body = '';
    }
    text += `\n\n<attachment name="${a.name}">\n${body}\n</attachment>`;
  }
  parts.push({ type: 'text', text });

  for (const a of imageAttachments) {
    if (!supportsImages) {
      parts.push({ type: 'text', text: `[image omitted: ${a.name} — this model cannot read images]` });
      continue;
    }
    const url = readDataUrl(dataDir, chatId, a.dataFile, a.mime);
    if (!url) continue;
    parts.push({ type: 'image_url', image_url: { url } });
  }

  for (const a of pdfAttachments) {
    if (!supportsFiles) {
      parts.push({ type: 'text', text: `[PDF omitted: ${a.name} — this model cannot read PDF files]` });
      continue;
    }
    const fileData = readDataUrl(dataDir, chatId, a.dataFile, a.mime || 'application/pdf');
    if (!fileData) continue;
    parts.push({
      type: 'file',
      file: { filename: a.name, file_data: fileData },
    });
  }

  return parts;
}

// Builds the full upstream messages array for a chat:
//   [system message (project instructions + files), then each chat message]
// Messages with attachments become content arrays; the current model's
// capabilities decide whether image/pdf parts are included or replaced with
// an "[... omitted ...]" text part.
function buildUpstream(dataDir, chat, model, project, effectiveSkills, opts) {
  const upstream = [];
  const system = buildSystemMessage(project || null, effectiveSkills, opts || {});
  if (system) {
    upstream.push({ role: 'system', content: system });
  }
  for (const m of chat.messages || []) {
    if (m.role === 'assistant' && m.error && !m.content) continue;
    const built = buildUserContent(dataDir, chat.id, m, model);
    upstream.push({
      role: m.role,
      content: built || m.content,
    });
  }
  return upstream;
}

// B4: builds the skills block that goes into the system message, in the order
// of the effective skills (project ∪ chat, de-duplicated). The block is capped
// at 60 000 chars total; when over, later skills are included as name +
// description only with the body-omission line ("(body not loaded — call
// read_skill_file to read it)" when the model has tools, else
// "(body omitted for size)").
function buildSkillsBlock(effectiveSkills, { hasTools = false } = {}) {
  const omitLine = hasTools
    ? '(body not loaded — call read_skill_file to read it)'
    : '(body omitted for size)';
  const parts = [];
  let used = 0;
  for (const skill of effectiveSkills || []) {
    const full = `<skill name="${skill.name}" id="${skill.id}">\n${skill.description || ''}\n\n${skill.body || ''}\n</skill>`;
    if (used + full.length <= SKILLS_BUDGET) {
      parts.push(full);
      used += full.length;
      continue;
    }
    // budget exceeded: include name + description only
    const brief = `<skill name="${skill.name}" id="${skill.id}">\n${skill.description || ''}\n\n${omitLine}\n</skill>`;
    parts.push(brief);
    used += brief.length;
  }
  return parts.join('\n\n');
}

// Builds the system message: project instructions → project files → skills
// block → tools hint. `effectiveSkills` is the resolved skill list from
// skills.effectiveSkillsFor (already has .body).
function buildSystemMessage(project, effectiveSkills, opts = {}) {
  const parts = [];
  if (project && project.instructions) parts.push(project.instructions);
  for (const f of (project && project.files) || []) {
    parts.push(`<file name="${f.name}">\n${f.content}\n</file>`);
  }
  const skills = Array.isArray(effectiveSkills) ? effectiveSkills : [];
  if (skills.length) {
    parts.push(buildSkillsBlock(skills, opts));
    if (opts.hasTools) parts.push(SKILLS_HINT);
  }
  return parts.join('\n\n');
}

module.exports = {
  SKILLS_BUDGET,
  SKILLS_HINT,
  buildSkillsBlock,
  buildSystemMessage,
  buildUserContent,
  buildUpstream,
};