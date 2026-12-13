// Standpoint Seychelles: visitor questions API (Cloudflare Worker + D1).
//
//   POST /api/questions   store one question (browser form on the Standpoint website)
//   OPTIONS /api/questions  CORS preflight
//   GET  /health          liveness + database check (no data returned)
//   scheduled (cron)      retention: scrub contact details, delete old rows, clear old rate-limit rows
//
// Rules this file keeps:
//   * Only parameterised SQL. No string is ever concatenated into a statement.
//   * Nothing a visitor typed is written to logs. Errors log a name only.
//   * Only the configured website origins may call the API from a browser.
//   * No cookies, no sessions, no third-party calls.

import {
  MAX_BODY_BYTES, clientBucket, corsHeaders, intVar, jsonResponse, parseOrigins, readLimitedText, validateQuestion,
} from './lib.js';

const ISO = (ms) => new Date(ms).toISOString().slice(0, 19) + 'Z';

function config(env) {
  return {
    origins: parseOrigins(env.ALLOWED_ORIGINS),
    perHour: intVar(env.RATE_LIMIT_PER_HOUR, 8),
    globalDaily: intVar(env.GLOBAL_DAILY_CAP, 300),
    contactDays: intVar(env.CONTACT_RETENTION_DAYS, 90, 1, 3650),
    retentionDays: intVar(env.RETENTION_DAYS, 365, 1, 3650),
    privacyVersion: String(env.PRIVACY_VERSION || ''),
  };
}

const MESSAGES = {
  forbidden: 'This request is not allowed.',
  unsupported: 'Please send the form as JSON.',
  tooLarge: 'Your message is too large.',
  invalid: 'Please check your question, contact details and consent, then try again.',
  rate: 'Too many questions from this connection. Please try again later, or send us a WhatsApp message.',
  busy: 'Questions are temporarily unavailable. Please send us a WhatsApp message instead.',
  saved: 'Thank you. Your question has been received.',
  unavailable: 'We could not save your question. Please try again, or send us a WhatsApp message.',
};

/** Allow `limit` attempts per `windowSec` for a bucket. One atomic statement, so concurrent calls cannot race past the limit. */
export async function takeToken(db, bucket, nowSec, limit, windowSec) {
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (bucket, window_start, attempts) VALUES (?1, ?2, 1)
       ON CONFLICT (bucket) DO UPDATE SET
         attempts = CASE WHEN window_start <= ?3 THEN 1 ELSE attempts + 1 END,
         window_start = CASE WHEN window_start <= ?3 THEN ?2 ELSE window_start END
       RETURNING attempts`,
    )
    .bind(bucket, nowSec, nowSec - windowSec)
    .first();
  return Boolean(row) && row.attempts <= limit;
}

export async function handleRequest(request, env, now = Date.now()) {
  const cfg = config(env);
  const url = new URL(request.url);
  const origin = request.headers.get('Origin');
  const cors = corsHeaders(origin, cfg.origins);
  const reply = (status, body) => jsonResponse(status, body, cors);

  if (url.pathname === '/health') {
    if (request.method !== 'GET') return reply(405, { ok: false });
    try {
      await env.DB.prepare('SELECT 1 AS ok').first();
      return jsonResponse(200, { ok: true });
    } catch {
      return jsonResponse(503, { ok: false });
    }
  }

  if (url.pathname !== '/api/questions') return jsonResponse(404, { ok: false, error: 'not_found' });

  if (request.method === 'OPTIONS') {
    if (!origin || !cfg.origins.includes(origin)) return reply(403, { ok: false, error: 'forbidden', message: MESSAGES.forbidden });
    return new Response(null, { status: 204, headers: { ...cors, 'Cache-Control': 'no-store' } });
  }
  if (request.method !== 'POST') return reply(405, { ok: false, error: 'method_not_allowed' });

  // Origin must be one of our websites. (Browsers always send it on a cross-site POST.)
  if (!origin || !cfg.origins.includes(origin)) return reply(403, { ok: false, error: 'forbidden', message: MESSAGES.forbidden });
  if (!(request.headers.get('Content-Type') || '').toLowerCase().startsWith('application/json')) {
    return reply(415, { ok: false, error: 'unsupported', message: MESSAGES.unsupported });
  }
  if (!env.DB || !env.RATE_LIMIT_SECRET || String(env.RATE_LIMIT_SECRET).length < 32 || !cfg.privacyVersion) {
    return reply(503, { ok: false, error: 'unavailable', message: MESSAGES.busy });
  }

  const body = await readLimitedText(request, MAX_BODY_BYTES);
  if (body.tooLarge) return reply(413, { ok: false, error: 'too_large', message: MESSAGES.tooLarge });

  // Count the attempt before doing anything else, so junk cannot be sent for free.
  const nowSec = Math.floor(now / 1000);
  try {
    const address = request.headers.get('CF-Connecting-IP') || 'unknown';
    const bucket = await clientBucket(address, env.RATE_LIMIT_SECRET);
    if (!(await takeToken(env.DB, `ip:${bucket}`, nowSec, cfg.perHour, 3600))) {
      return reply(429, { ok: false, error: 'rate_limited', message: MESSAGES.rate });
    }
    if (!(await takeToken(env.DB, 'global', nowSec, cfg.globalDaily, 86400))) {
      return reply(503, { ok: false, error: 'busy', message: MESSAGES.busy });
    }
  } catch {
    console.error('questions: rate limit failed');
    return reply(503, { ok: false, error: 'unavailable', message: MESSAGES.unavailable });
  }

  let json;
  try { json = JSON.parse(body.text); } catch { return reply(400, { ok: false, error: 'invalid', message: MESSAGES.invalid }); }
  const checked = validateQuestion(json);
  if (!checked.ok) return reply(400, { ok: false, error: 'invalid', field: checked.field === 'spam' ? undefined : checked.field, message: checked.field === 'spam' ? 'This submission could not be accepted.' : MESSAGES.invalid });

  const q = checked.value;
  try {
    const ref = crypto.randomUUID();
    const inserted = await env.DB
      .prepare(
        `INSERT INTO questions (ref, idempotency_key, question, name, contact, language, consent, privacy_version)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7)
         ON CONFLICT (idempotency_key) DO NOTHING
         RETURNING ref`,
      )
      .bind(ref, q.key, q.question, q.name, q.contact, q.language, cfg.privacyVersion)
      .first();
    if (inserted) return reply(201, { ok: true, ref: inserted.ref, message: MESSAGES.saved });
    // Same key sent again (a retry): report the original, store nothing new.
    const existing = await env.DB.prepare('SELECT ref FROM questions WHERE idempotency_key = ?1').bind(q.key).first();
    if (existing) return reply(200, { ok: true, ref: existing.ref, duplicate: true, message: MESSAGES.saved });
    return reply(503, { ok: false, error: 'unavailable', message: MESSAGES.unavailable });
  } catch {
    console.error('questions: save failed');
    return reply(503, { ok: false, error: 'unavailable', message: MESSAGES.unavailable });
  }
}

/** Retention. Runs daily from the cron trigger; safe to run any number of times. */
export async function runRetention(env, now = Date.now()) {
  const cfg = config(env);
  const results = await env.DB.batch([
    env.DB.prepare(
      `UPDATE questions SET name = NULL, contact = NULL, updated_at = ?1
       WHERE (name IS NOT NULL OR contact IS NOT NULL) AND created_at < ?2`,
    ).bind(ISO(now), ISO(now - cfg.contactDays * 86400000)),
    env.DB.prepare('DELETE FROM questions WHERE created_at < ?1').bind(ISO(now - cfg.retentionDays * 86400000)),
    env.DB.prepare('DELETE FROM rate_limits WHERE window_start < ?1').bind(Math.floor(now / 1000) - 2 * 86400),
  ]);
  return { scrubbed: results[0].meta.changes, deleted: results[1].meta.changes, rateLimitRowsRemoved: results[2].meta.changes };
}

export default {
  async fetch(request, env) {
    try {
      return await handleRequest(request, env);
    } catch (err) {
      console.error('questions: unexpected error', err && err.name);
      return jsonResponse(500, { ok: false, error: 'server_error', message: MESSAGES.unavailable });
    }
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(
      runRetention(env).catch((err) => console.error('questions: retention failed', err && err.name)),
    );
  },
};
