'use strict';

// Attachment storage + validation (Round A, A2).
//
// Attachment bytes live on disk, never in the chat JSON:
//   dataDir/attachments/<chatId>/<attachmentId>   (raw bytes)
// A stored/returned Attachment is:
//   { id, kind: "image"|"text"|"pdf", name, mime, bytes, dataFile }
// where `dataFile` is the attachment file's basename and `bytes` is the size.
//
// `kind` is always derived server-side from the mime + magic bytes — never
// trusted from the client. The spec's derivation:
//   image: mime is png/jpeg/webp/gif AND bytes match the magic number
//   pdf:   mime application/pdf AND bytes start with "%PDF-"
//   text:  anything else whose bytes are valid UTF-8 with no NUL byte, ≤ 1 MB
//   otherwise → 400 "Unsupported file type: NAME"
//
// Validation is two-phase so a capability check can run on the DERIVED kinds
// before anything is written to disk:
//   planAttachments(input)   → validates, derives kinds, no disk writes
//   persistAttachments(...)  → writes the planned files, returns metadata

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_ATTACHMENTS_PER_MESSAGE = 10;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB per file (decoded)
const MAX_TEXT_ATTACHMENT_BYTES = 1024 * 1024; // 1 MB for text attachments

const IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

// Magic-number sniffing helpers. Always check the mime first, then the bytes.
function sniffPng(bytes) {
  return bytes.length >= 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e &&
    bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a &&
    bytes[6] === 0x1a && bytes[7] === 0x0a;
}
function sniffJpeg(bytes) {
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}
function sniffWebp(bytes) {
  return bytes.length >= 12 &&
    bytes.toString('latin1', 0, 4) === 'RIFF' &&
    bytes.toString('latin1', 8, 12) === 'WEBP';
}
function sniffGif(bytes) {
  return bytes.length >= 6 &&
    bytes.toString('latin1', 0, 4) === 'GIF8' &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61;
}
function sniffPdf(bytes) {
  return bytes.length >= 5 && bytes.toString('latin1', 0, 5) === '%PDF-';
}

function looksLikeUTF8NoNul(buf) {
  return !buf.includes(0) && buf.toString('utf8').indexOf('\uFFFD') === -1;
}

function attachmentsDir(dataDir, chatId) {
  return path.join(dataDir, 'attachments', chatId);
}

function attachmentPath(dataDir, chatId, attachmentId) {
  return path.join(attachmentsDir(dataDir, chatId), attachmentId);
}

// Everything that can go wrong while validating an incoming attachment. The
// route layer turns this into a 400 response and persists nothing.
class AttachmentError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

// Size/b64 sanity: rejects malformed base64, empty payloads and files over
// the 10 MB decoded cap.
function decodePayload(raw) {
  const name =
    typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : 'attachment';
  const mime = typeof raw.mime === 'string' ? raw.mime.toLowerCase() : '';
  if (typeof raw.dataBase64 !== 'string' || !raw.dataBase64) {
    throw new AttachmentError(`Missing data for attachment: ${name}`);
  }
  const compact = raw.dataBase64.replace(/\s/g, '');
  if (!/^[A-Za-z0-9+/]+=*$/.test(compact)) {
    throw new AttachmentError(`Invalid file data: ${name}`);
  }
  const bytes = Buffer.from(compact, 'base64');
  if (bytes.length === 0) throw new AttachmentError(`Invalid file data: ${name}`);
  if (bytes.length > MAX_ATTACHMENT_BYTES) {
    throw new AttachmentError(`Attachment too large (max 10 MB): ${name}`);
  }
  return { name, mime, bytes };
}

// Derive the kind for one validated payload (pure; no disk access).
function deriveKind(raw) {
  const { name, mime, bytes } = raw;
  if (IMAGE_MIMES.includes(mime)) {
    const magic =
      (mime === 'image/png' && sniffPng(bytes)) ||
      (mime === 'image/jpeg' && sniffJpeg(bytes)) ||
      (mime === 'image/webp' && sniffWebp(bytes)) ||
      (mime === 'image/gif' && sniffGif(bytes));
    if (magic) return 'image';
  } else if (mime === 'application/pdf') {
    if (sniffPdf(bytes)) return 'pdf';
  }
  // text: ANYTHING ELSE whose bytes are valid UTF-8, no NUL, ≤ 1 MB.
  if (bytes.length <= MAX_TEXT_ATTACHMENT_BYTES && looksLikeUTF8NoNul(bytes)) {
    return 'text';
  }
  throw new AttachmentError(`Unsupported file type: ${name}`);
}

/**
 * Validate a batch of incoming attachments WITHOUT writing anything. Returns
 * [{ name, mime, bytes, kind }]. Throws AttachmentError on any violation
 * (nothing is ever persisted for a rejected batch).
 */
function planAttachments(input) {
  if (!input) return [];
  if (!Array.isArray(input)) {
    throw new AttachmentError('attachments must be an array');
  }
  if (input.length > MAX_ATTACHMENTS_PER_MESSAGE) {
    throw new AttachmentError(`Too many attachments (max ${MAX_ATTACHMENTS_PER_MESSAGE})`);
  }
  const out = [];
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') {
      throw new AttachmentError('attachment must be an object');
    }
    const decoded = decodePayload(raw);
    out.push({ ...decoded, kind: deriveKind(decoded) });
  }
  return out;
}

/**
 * Write a planned batch to disk and return the stored Attachment metadata.
 * If any write fails, files already written are removed again (best effort)
 * so nothing is half-persisted.
 */
function persistAttachments(dataDir, chatId, planned) {
  const out = [];
  try {
    for (const p of planned) {
      const id = crypto.randomUUID();
      fs.mkdirSync(attachmentsDir(dataDir, chatId), { recursive: true });
      fs.writeFileSync(attachmentPath(dataDir, chatId, id), p.bytes);
      out.push({
        id,
        kind: p.kind,
        name: p.name,
        mime: p.mime,
        bytes: p.bytes.length,
        dataFile: id,
      });
    }
  } catch (err) {
    for (const a of out) deleteAttachmentFile(dataDir, chatId, a.id);
    throw err;
  }
  return out;
}

// Convenience: plan + persist in one call (used by tests and simple callers).
function saveAttachments(dataDir, chatId, input) {
  return persistAttachments(dataDir, chatId, planAttachments(input));
}

/**
 * Delete one attachment file (if present). Returns true if a file was removed.
 */
function deleteAttachmentFile(dataDir, chatId, attachmentId) {
  try {
    fs.unlinkSync(attachmentPath(dataDir, chatId, attachmentId));
    return true;
  } catch {
    return false;
  }
}

/**
 * Delete every attachment file referenced by the given messages, for a chat.
 */
function deleteAttachmentsForMessages(dataDir, chatId, messages) {
  for (const m of messages || []) {
    for (const a of m.attachments || []) {
      if (a && a.dataFile) deleteAttachmentFile(dataDir, chatId, a.dataFile);
    }
  }
}

/**
 * Delete the whole attachment directory for a chat.
 */
function deleteAttachmentsForChat(dataDir, chatId) {
  try {
    fs.rmSync(attachmentsDir(dataDir, chatId), { recursive: true, force: true });
  } catch {
    // best effort
  }
}

/**
 * Read an attachment's raw bytes from disk. Returns { bytes } or null when
 * the file is missing.
 */
function readAttachment(dataDir, chatId, attachmentId) {
  const file = attachmentPath(dataDir, chatId, attachmentId);
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return null;
    return { bytes: fs.readFileSync(file) };
  } catch {
    return null;
  }
}

// Mimes safe to serve back verbatim. Anything else (including image/svg+xml
// and text/html) is downgraded to application/octet-stream.
const SAFE_SERVE_MIMES = new Set([
  'image/png', 'image/jpeg', 'image/webp', 'image/gif',
  'application/pdf',
  'text/plain', 'text/markdown', 'text/csv', 'application/json',
  'application/xml', 'application/javascript', 'text/javascript',
]);

function serveMime(mime) {
  return SAFE_SERVE_MIMES.has(mime) ? mime : 'application/octet-stream';
}

// RFC 6266-ish filename (strip quotes, control chars, path separators).
function sanitiseFilename(name) {
  const n = String(name || '').replace(/[\r\n"]/g, '').replace(/[\\/]/g, '_').trim();
  return n || 'attachment';
}

module.exports = {
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_ATTACHMENT_BYTES,
  MAX_TEXT_ATTACHMENT_BYTES,
  AttachmentError,
  attachmentsDir,
  attachmentPath,
  planAttachments,
  persistAttachments,
  saveAttachments,
  deriveKind,
  deleteAttachmentFile,
  deleteAttachmentsForMessages,
  deleteAttachmentsForChat,
  readAttachment,
  serveMime,
  sanitiseFilename,
};