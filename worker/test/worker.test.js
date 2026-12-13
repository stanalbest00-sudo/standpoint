import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { handleRequest, runRetention } from '../src/index.js';
import { clientBucket, parseOrigins, validateQuestion } from '../src/lib.js';
import { createDb } from './d1-shim.js';

const SITE = 'https://site.example';
const NOW = Date.parse('2026-12-13T10:00:00Z');
const baseEnv = (d1, extra = {}) => ({
  DB: d1, ALLOWED_ORIGINS: SITE, PRIVACY_VERSION: '2026-12-13', RATE_LIMIT_SECRET: 'k'.repeat(40),
  RATE_LIMIT_PER_HOUR: '3', GLOBAL_DAILY_CAP: '50', CONTACT_RETENTION_DAYS: '90', RETENTION_DAYS: '365', ...extra,
});
const goodBody = (over = {}) => ({ key: crypto.randomUUID(), question: 'How do I register to vote in my district?', consent: true, ...over });
const post = (body, { ip = '203.0.113.7', origin = SITE, type = 'application/json', raw } = {}) =>
  new Request('https://worker.test/api/questions', {
    method: 'POST',
    headers: { 'Content-Type': type, 'CF-Connecting-IP': ip, ...(origin ? { Origin: origin } : {}) },
    body: raw ?? JSON.stringify(body),
  });
const count = (sqlite, table) => sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;

// ── database constraints ───────────────────────────────────────────
test('migration: constraints refuse bad rows even if the Worker had a bug', () => {
  const { sqlite } = createDb();
  const ins = (o = {}) => {
    const r = { ref: crypto.randomUUID(), key: crypto.randomUUID(), q: 'A real question here?', name: null, contact: null, lang: null, consent: 1, pv: '2026-12-13', status: 'new', ...o };
    return sqlite.prepare('INSERT INTO questions (ref, idempotency_key, question, name, contact, language, consent, privacy_version, status) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(r.ref, r.key, r.q, r.name, r.contact, r.lang, r.consent, r.pv, r.status);
  };
  assert.doesNotThrow(() => ins());
  assert.throws(() => ins({ consent: 0 }), /CHECK/);
  assert.throws(() => ins({ q: 'short' }), /CHECK/);
  assert.throws(() => ins({ q: 'x'.repeat(1001) }), /CHECK/);
  assert.throws(() => ins({ lang: 'fr' }), /CHECK/);
  assert.throws(() => ins({ status: 'deleted' }), /CHECK/);
  assert.throws(() => ins({ name: '' }), /CHECK/);
  const dupe = crypto.randomUUID();
  ins({ key: dupe });
  assert.throws(() => ins({ key: dupe }), /UNIQUE/);
  assert.equal(sqlite.prepare("SELECT created_at FROM questions LIMIT 1").get().created_at.length, 20);
});

// ── validation ─────────────────────────────────────────────────────
test('validate: accepts a minimal and a full submission, normalises text', () => {
  assert.equal(validateQuestion(goodBody()).ok, true);
  const full = validateQuestion(goodBody({ name: '  Marie   Laure ', contact: 'marie@example.com', language: 'crs', question: ' Ki mannyer pou anrezistre?\u0007  ' }));
  assert.deepEqual([full.ok, full.value.name, full.value.contact, full.value.language, full.value.question], [true, 'Marie Laure', 'marie@example.com', 'crs', 'Ki mannyer pou anrezistre?']);
  assert.equal(validateQuestion(goodBody({ contact: '+248 262 8049' })).ok, true);
  assert.equal(validateQuestion(goodBody({ name: '', contact: '', language: '' })).value.name, null);
});

test('validate: rejects bad input and names the field', () => {
  const bad = (over, field) => { const r = validateQuestion(goodBody(over)); assert.deepEqual([r.ok, r.field], [false, field], JSON.stringify(over)); };
  bad({ question: 'too short' }, 'question');
  bad({ question: 'x'.repeat(1001) }, 'question');
  bad({ question: 123 }, 'question');
  bad({ consent: false }, 'consent');
  bad({ consent: 'true' }, 'consent');
  bad({ key: 'not-a-uuid' }, 'key');
  bad({ contact: 'not an email or phone' }, 'contact');
  bad({ contact: 'a@b' }, 'contact');
  bad({ name: 'n'.repeat(101) }, 'name');
  bad({ language: 'fr' }, 'language');
  bad({ website: 'http://spam.example' }, 'spam');
  assert.equal(validateQuestion(null).ok, false);
  assert.equal(validateQuestion([]).ok, false);
});

test('validate: unknown fields are ignored, never stored', () => {
  const r = validateQuestion(goodBody({ role: 'admin', status: 'answered', id: 1 }));
  assert.deepEqual(Object.keys(r.value).sort(), ['contact', 'key', 'language', 'name', 'question']);
});

// ── request handling ───────────────────────────────────────────────
test('POST stores a question and returns a reference', async () => {
  const { sqlite, d1 } = createDb();
  const res = await handleRequest(post(goodBody({ name: 'Jean', contact: 'jean@example.com', language: 'en' })), baseEnv(d1), NOW);
  assert.equal(res.status, 201);
  const out = await res.json();
  assert.equal(out.ok, true);
  const row = sqlite.prepare('SELECT * FROM questions').get();
  assert.deepEqual([row.ref, row.status, row.consent, row.privacy_version, row.name], [out.ref, 'new', 1, '2026-12-13', 'Jean']);
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), SITE);
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
});

test('SQL injection text is stored as plain text and tables stay intact', async () => {
  const { sqlite, d1 } = createDb();
  const evil = "x'); DROP TABLE questions; --  and ?1 ?2 ' OR '1'='1";
  const res = await handleRequest(post(goodBody({ question: evil, name: "Robert'); DROP TABLE rate_limits;--" })), baseEnv(d1), NOW);
  assert.equal(res.status, 201);
  assert.equal(sqlite.prepare('SELECT question FROM questions').get().question, evil);
  assert.equal(count(sqlite, 'questions'), 1);
  assert.ok(count(sqlite, 'rate_limits') >= 1);
});

test('a retry with the same key stores nothing new and returns the original reference', async () => {
  const { sqlite, d1 } = createDb();
  const body = goodBody();
  const first = await (await handleRequest(post(body), baseEnv(d1), NOW)).json();
  const second = await handleRequest(post(body), baseEnv(d1), NOW + 1000);
  assert.equal(second.status, 200);
  const again = await second.json();
  assert.deepEqual([again.ref, again.duplicate], [first.ref, true]);
  assert.equal(count(sqlite, 'questions'), 1);
});

test('origin rules: only the website may post; preflight works for it only', async () => {
  const { sqlite, d1 } = createDb();
  const env = baseEnv(d1);
  assert.equal((await handleRequest(post(goodBody(), { origin: 'https://evil.example' }), env, NOW)).status, 403);
  assert.equal((await handleRequest(post(goodBody(), { origin: null }), env, NOW)).status, 403);
  assert.equal(count(sqlite, 'questions'), 0);
  const pre = (origin) => new Request('https://worker.test/api/questions', { method: 'OPTIONS', headers: origin ? { Origin: origin } : {} });
  const ok = await handleRequest(pre(SITE), env, NOW);
  assert.equal(ok.status, 204);
  assert.equal(ok.headers.get('Access-Control-Allow-Origin'), SITE);
  assert.match(ok.headers.get('Access-Control-Allow-Methods'), /POST/);
  const no = await handleRequest(pre('https://evil.example'), env, NOW);
  assert.equal(no.status, 403);
  assert.equal(no.headers.get('Access-Control-Allow-Origin'), null);
});

test('request shape: content type, size, JSON, method, path', async () => {
  const { sqlite, d1 } = createDb();
  const env = baseEnv(d1);
  assert.equal((await handleRequest(post(null, { type: 'text/plain', raw: 'hello' }), env, NOW)).status, 415);
  assert.equal((await handleRequest(post(null, { raw: '{"question":"' + 'x'.repeat(9000) + '"}' }), env, NOW)).status, 413);
  assert.equal((await handleRequest(post(null, { raw: '{not json' }), env, NOW)).status, 400);
  assert.equal((await handleRequest(new Request('https://worker.test/api/questions', { method: 'GET', headers: { Origin: SITE } }), env, NOW)).status, 405);
  assert.equal((await handleRequest(new Request('https://worker.test/api/other', { method: 'POST' }), env, NOW)).status, 404);
  assert.equal(count(sqlite, 'questions'), 0);
});

test('honeypot submissions are refused and not stored', async () => {
  const { sqlite, d1 } = createDb();
  const res = await handleRequest(post(goodBody({ website: 'https://spam.example' })), baseEnv(d1), NOW);
  assert.equal(res.status, 400);
  assert.equal((await res.json()).field, undefined);
  assert.equal(count(sqlite, 'questions'), 0);
});

test('rate limit: per address, resets after the hour, other addresses unaffected', async () => {
  const { sqlite, d1 } = createDb();
  const env = baseEnv(d1);
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await handleRequest(post(goodBody(), { ip: '198.51.100.1' }), env, NOW + i * 1000)).status);
  assert.deepEqual(codes, [201, 201, 201, 429, 429]);
  assert.equal((await handleRequest(post(goodBody(), { ip: '198.51.100.2' }), env, NOW + 6000)).status, 201);
  assert.equal((await handleRequest(post(goodBody(), { ip: '198.51.100.1' }), env, NOW + 3601 * 1000)).status, 201);
  assert.equal(count(sqlite, 'questions'), 5);
  // The address itself is never stored.
  const buckets = sqlite.prepare('SELECT bucket FROM rate_limits').all().map((r) => r.bucket).join(' ');
  assert.ok(!buckets.includes('198.51.100'));
});

test('rate limit holds under concurrent requests', async () => {
  const { sqlite, d1 } = createDb();
  const env = baseEnv(d1, { RATE_LIMIT_PER_HOUR: '5' });
  const res = await Promise.all(Array.from({ length: 20 }, () => handleRequest(post(goodBody(), { ip: '198.51.100.9' }), env, NOW)));
  assert.equal(res.filter((r) => r.status === 201).length, 5);
  assert.equal(count(sqlite, 'questions'), 5);
});

test('global daily cap protects the database from a flood', async () => {
  const { sqlite, d1 } = createDb();
  const env = baseEnv(d1, { GLOBAL_DAILY_CAP: '4', RATE_LIMIT_PER_HOUR: '100' });
  const codes = [];
  for (let i = 0; i < 6; i++) codes.push((await handleRequest(post(goodBody(), { ip: `192.0.2.${i}` }), env, NOW + i)).status);
  assert.deepEqual(codes, [201, 201, 201, 201, 503, 503]);
  assert.equal(count(sqlite, 'questions'), 4);
});

test('missing configuration fails closed', async () => {
  const { sqlite, d1 } = createDb();
  assert.equal((await handleRequest(post(goodBody()), baseEnv(d1, { RATE_LIMIT_SECRET: 'short' }), NOW)).status, 503);
  assert.equal((await handleRequest(post(goodBody()), baseEnv(d1, { PRIVACY_VERSION: '' }), NOW)).status, 503);
  assert.equal((await handleRequest(post(goodBody()), { ...baseEnv(d1), DB: undefined }, NOW)).status, 503);
  assert.equal((await handleRequest(post(goodBody()), baseEnv(d1, { ALLOWED_ORIGINS: '' }), NOW)).status, 403);
  assert.equal(count(sqlite, 'questions'), 0);
});

test('a database failure gives a safe error and leaks nothing', async () => {
  const { d1 } = createDb({ migrate: false }); // tables missing
  const res = await handleRequest(post(goodBody()), baseEnv(d1), NOW);
  assert.equal(res.status, 503);
  const text = await res.text();
  assert.ok(!/sqlite|no such table|rate_limits/i.test(text));
});

test('nothing a visitor typed is written to logs', async () => {
  const { d1 } = createDb({ migrate: false });
  const seen = [];
  const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const k of Object.keys(orig)) console[k] = (...a) => seen.push(a.map(String).join(' '));
  try {
    await worker.fetch(post(goodBody({ question: 'My secret question text 12345', name: 'Visible Name', contact: 'private@example.com' })), baseEnv(d1));
  } finally { Object.assign(console, orig); }
  const all = seen.join('\n');
  for (const s of ['secret question', 'Visible Name', 'private@example.com', '203.0.113.7']) assert.ok(!all.includes(s), `log leaked: ${s}`);
});

test('health check reports ok without returning data', async () => {
  const { d1 } = createDb();
  const res = await handleRequest(new Request('https://worker.test/health'), baseEnv(d1), NOW);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  const bad = await handleRequest(new Request('https://worker.test/health'), { ...baseEnv(createDb({ migrate: false }).d1), DB: { prepare() { throw new Error('down'); } } }, NOW);
  assert.equal(bad.status, 503);
});

// ── retention ──────────────────────────────────────────────────────
test('retention: scrubs contact details after 90 days, deletes after 365, clears old limiter rows', async () => {
  const { sqlite, d1 } = createDb();
  const iso = (days) => new Date(NOW - days * 86400000).toISOString().slice(0, 19) + 'Z';
  const add = (days, name, contact) => sqlite.prepare("INSERT INTO questions (ref, idempotency_key, question, name, contact, consent, privacy_version, created_at, updated_at) VALUES (?,?,?,?,?,1,'2026-12-13',?,?)")
    .run(crypto.randomUUID(), crypto.randomUUID(), 'A question that is long enough', name, contact, iso(days), iso(days));
  add(10, 'Recent', 'recent@example.com'); add(100, 'Older', 'older@example.com'); add(400, 'Ancient', 'ancient@example.com'); add(200, null, null);
  sqlite.prepare('INSERT INTO rate_limits VALUES (?,?,?)').run('old', Math.floor(NOW / 1000) - 3 * 86400, 5);
  sqlite.prepare('INSERT INTO rate_limits VALUES (?,?,?)').run('fresh', Math.floor(NOW / 1000) - 60, 1);
  const out = await runRetention(baseEnv(d1), NOW);
  // 100-day and 400-day rows both lose contact details first (2); the 400-day row is then deleted (1).
  assert.deepEqual(out, { scrubbed: 2, deleted: 1, rateLimitRowsRemoved: 1 });
  const rows = sqlite.prepare('SELECT name, contact FROM questions ORDER BY created_at DESC').all().map((r) => [r.name, r.contact]);
  assert.deepEqual(rows, [['Recent', 'recent@example.com'], [null, null], [null, null]]);
  assert.deepEqual(sqlite.prepare('SELECT bucket FROM rate_limits').all().map((r) => r.bucket), ['fresh']);
  assert.deepEqual(await runRetention(baseEnv(d1), NOW), { scrubbed: 0, deleted: 0, rateLimitRowsRemoved: 0 }); // safe to repeat
});

test('the cron entry point runs retention', async () => {
  const { sqlite, d1 } = createDb();
  sqlite.prepare("INSERT INTO questions (ref, idempotency_key, question, consent, privacy_version, created_at) VALUES (?,?,?,1,'x1x1','2000-01-01T00:00:00Z')")
    .run(crypto.randomUUID(), crypto.randomUUID(), 'A very old question here');
  let pending;
  await worker.scheduled({}, baseEnv(d1), { waitUntil: (p) => { pending = p; } });
  await pending;
  assert.equal(count(sqlite, 'questions'), 0);
});

// ── helpers ────────────────────────────────────────────────────────
test('clientBucket is keyed, stable and does not contain the address', async () => {
  const a = await clientBucket('203.0.113.7', 'a'.repeat(40));
  assert.equal(a, await clientBucket('203.0.113.7', 'a'.repeat(40)));
  assert.notEqual(a, await clientBucket('203.0.113.7', 'b'.repeat(40)));
  assert.notEqual(a, await clientBucket('203.0.113.8', 'a'.repeat(40)));
  assert.ok(/^[0-9a-f]{32}$/.test(a) && !a.includes('203'));
});

test('parseOrigins accepts https (and localhost http), drops the rest', () => {
  assert.deepEqual(parseOrigins('https://a.example, http://localhost:8765, http://evil.example, ftp://x, not a url, https://b.example/path'),
    ['https://a.example', 'http://localhost:8765', 'https://b.example']);
});
