'use strict';

// Shared JSON/SSE helpers for the route modules + server.js.
// Node 24 built-ins only.

const MAX_BODY = 5 * 1024 * 1024; // 5 MB JSON bodies (default)
const MAX_ATTACH_BODY = 60 * 1024 * 1024; // raised to 60 MB for messages (A2)

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function sendError(res, status, message) {
  sendJson(res, status, { error: message });
}

function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        tooBig = true;
        return; // keep draining so the response can be delivered
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (tooBig) reject(Object.assign(new Error('body too large'), { status: 413 }));
      else resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (err) => reject(Object.assign(err, { status: 400 })));
  });
}

async function readJsonBody(req, limit) {
  const raw = await readBody(req, limit);
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error('invalid JSON body'), { status: 400 });
  }
}

function sse(res, event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  res.write(payload);
}

// Split an SSE data buffer into lines; returns the remaining partial line.
function splitLines(buf, carry) {
  const text = carry + buf.toString('utf8');
  const lines = text.split('\n');
  const rest = lines.pop();
  return { lines, rest };
}

// Host/Origin/Sec-Fetch-Site security checks (SPEC.md). Returns null when the
// request should be allowed, or a { status, json } rejection to send.
function checkSecurity(req) {
  if (hostnameOf(req.headers.host) !== '127.0.0.1' &&
      hostnameOf(req.headers.host) !== 'localhost') {
    return { status: 403, json: { error: 'forbidden' } };
  }
  const origin = req.headers.origin;
  if (origin !== undefined) {
    let originHost = null;
    try {
      originHost = new URL(origin).host.toLowerCase();
    } catch {
      originHost = null;
    }
    if (!originHost || originHost !== String(req.headers.host || '').trim().toLowerCase()) {
      return { status: 403, json: { error: 'forbidden' } };
    }
  }
  const fetchSite = req.headers['sec-fetch-site'];
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    return { status: 403, json: { error: 'forbidden' } };
  }
  return null;
}

module.exports = {
  MAX_BODY,
  MAX_ATTACH_BODY,
  sendJson,
  sendError,
  readBody,
  readJsonBody,
  sse,
  splitLines,
  hostnameOf,
  checkSecurity,
};

function hostnameOf(value) {
  if (!value) return '';
  let v = value.trim();
  const at = v.lastIndexOf('@');
  if (at !== -1) v = v.slice(at + 1);
  if (v.startsWith('[')) {
    const close = v.indexOf(']');
    if (close !== -1) return v.slice(1, close).toLowerCase();
  }
  const colon = v.indexOf(':');
  if (colon !== -1) v = v.slice(0, colon);
  return v.toLowerCase();
}