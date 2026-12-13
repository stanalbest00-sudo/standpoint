// Pure helpers for the questions Worker. No network, no database: easy to test.

export const LIMITS = {
  question: { min: 10, max: 1000 },
  name: { max: 100 },
  contact: { min: 3, max: 254 },
};
export const MAX_BODY_BYTES = 8 * 1024;
export const LANGUAGES = ['en', 'crs'];

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]{2,}$/;
const PHONE = /^\+?[0-9][0-9 ()-]{5,18}[0-9]$/;
// Control characters except tab and newline.
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

export function jsonResponse(status, body, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  });
}

export function parseOrigins(value) {
  return String(value || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((raw) => {
      try {
        const u = new URL(raw);
        const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
        if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) return null;
        return u.origin;
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

export function corsHeaders(origin, allowed) {
  const base = { Vary: 'Origin' };
  if (!origin || !allowed.includes(origin)) return base;
  return {
    ...base,
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '600',
  };
}

function clean(value) {
  return String(value).normalize('NFC').replace(CONTROL, '').trim();
}

/** Validate and normalise a submission. Returns { ok: true, value } or { ok: false, field }. */
export function validateQuestion(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, field: 'body' };
  // Honeypot: real visitors never see or fill this field.
  if (typeof body.website === 'string' && body.website.trim() !== '') return { ok: false, field: 'spam' };

  if (typeof body.key !== 'string' || !UUID_V4.test(body.key)) return { ok: false, field: 'key' };
  if (body.consent !== true) return { ok: false, field: 'consent' };

  if (typeof body.question !== 'string') return { ok: false, field: 'question' };
  const question = clean(body.question);
  if (question.length < LIMITS.question.min || question.length > LIMITS.question.max) return { ok: false, field: 'question' };

  let name = null;
  if (body.name !== undefined && body.name !== null && body.name !== '') {
    if (typeof body.name !== 'string') return { ok: false, field: 'name' };
    name = clean(body.name).replace(/\s+/g, ' ');
    if (name.length === 0) name = null;
    else if (name.length > LIMITS.name.max) return { ok: false, field: 'name' };
  }

  let contact = null;
  if (body.contact !== undefined && body.contact !== null && body.contact !== '') {
    if (typeof body.contact !== 'string') return { ok: false, field: 'contact' };
    contact = clean(body.contact);
    if (contact.length === 0) contact = null;
    else if (contact.length < LIMITS.contact.min || contact.length > LIMITS.contact.max || !(EMAIL.test(contact) || PHONE.test(contact))) {
      return { ok: false, field: 'contact' };
    }
  }

  let language = null;
  if (body.language !== undefined && body.language !== null && body.language !== '') {
    if (!LANGUAGES.includes(body.language)) return { ok: false, field: 'language' };
    language = body.language;
  }

  return { ok: true, value: { key: body.key.toLowerCase(), question, name, contact, language } };
}

/** Keyed hash of the visitor address. The address itself is never stored or logged. */
export async function clientBucket(address, secret) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(String(address)));
  return [...new Uint8Array(sig)].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Read a request body as text, refusing anything over `max` bytes without buffering it all. */
export async function readLimitedText(request, max = MAX_BODY_BYTES) {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) return { tooLarge: true };
  if (!request.body) return { text: '' };
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return { tooLarge: true };
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) { all.set(c, offset); offset += c.byteLength; }
  return { text: new TextDecoder('utf-8', { fatal: false }).decode(all) };
}

export function intVar(value, fallback, min = 1, max = 100000) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
}
