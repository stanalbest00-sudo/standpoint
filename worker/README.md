# Standpoint questions Worker (Cloudflare Worker + D1)

Stores questions that visitors send through the form on the Standpoint Seychelles website.
The website itself stays static on GitHub Pages. Only this small Worker talks to the database.

```
visitor's browser ──POST /api/questions──▶ Worker (standpoint-questions) ──▶ D1 database "standpoint"
        GitHub Pages site                  checks origin, size, rate limit        questions, rate_limits
```

| What | Where |
|---|---|
| Worker code | `src/index.js` (requests, retention), `src/lib.js` (validation) |
| Database schema | `migrations/0001_questions.sql` (versioned; never edit an applied file, add `0002_...`) |
| Settings | `wrangler.toml` (no secrets in it) |
| Tests | `test/worker.test.js` (21 tests, run with `npm test`; they run the real migration and the real SQL) |
| Database | D1 `standpoint`, id `db7a5f33-2c9f-4e9e-a774-96cd928893dc` (an identifier, not a secret) |

## Status (updated 2026-12-13)

| Item | State |
|---|---|
| D1 database `standpoint` | Migration `0001_questions.sql` applied to production. Schema checked against the tested copy; the database refuses a missing consent, a too-short question and an invalid status. Empty after testing. |
| Worker `standpoint-questions` | Deployed, version `d2a3a112-5688-4f5c-9eea-b56e11c6b515`, at `https://standpoint-questions.standpointsey.workers.dev` |
| Secret `RATE_LIMIT_SECRET` | Set (generated at deploy time, never shown or stored in the repo) |
| Daily retention job | Registered for 03:17 UTC. Not yet seen to run; see "Check health". |
| Production smoke test | Passed: stranger's site 403, preflight, wrong type 415, oversized 413, GET 405, unknown path 404, one valid question 201, retry 200 with the same reference and no duplicate, no consent 400, bot trap 400. All test rows were deleted afterwards. |
| Website form | **Still off.** `questions.endpoint` in `src/data/site.json` is empty. To turn it on, set it to `https://standpoint-questions.standpointsey.workers.dev/api/questions` after the owner approves the privacy notice (`content/EDITORIAL-REVIEW.md`). |

Not yet checked: Time Travel restore, a flood against production, and the form working from the real GitHub Pages address
(it cannot be until the form is turned on).

## What is stored, and for how long

| Field | Notes |
|---|---|
| `question` | 10 to 1000 characters. Kept 365 days, then deleted. |
| `name`, `contact` | Optional. **Removed after 90 days.** |
| `language`, `status`, dates, `ref`, `privacy_version`, `consent` | Housekeeping. `consent` must be 1 or the database refuses the row. |
| `rate_limits.bucket` | A keyed hash of the visitor's address, never the address. Removed after 2 days. |

Retention runs every day at 03:17 UTC from a cron trigger. The numbers live in `wrangler.toml`
(`CONTACT_RETENTION_DAYS`, `RETENTION_DAYS`). The owner must approve them (see `content/EDITORIAL-REVIEW.md`).

## One-time setup (needs your Cloudflare account)

These steps were run on 2026-12-13 (see "Status"). They are kept here for rebuilding or moving to another account.

1. `cd worker && npm install`, then `npx wrangler login` (or set `CLOUDFLARE_API_TOKEN` in your shell with permissions
   *D1: Edit* and *Workers Scripts: Edit*. Never paste a token into a file or a chat).
2. Apply the schema to the empty database: `npm run migrate:remote`. Wrangler lists the migration and asks you to confirm.
3. Set the one secret: `openssl rand -hex 24 | npx wrangler secret put RATE_LIMIT_SECRET`
4. Deploy: `npm run deploy`. It prints the Worker address, for example `https://standpoint-questions.<your-subdomain>.workers.dev`.
5. Smoke test: `curl https://<that address>/health` must answer `{"ok":true}`.
6. Send one real test question from the site's address (see "Turning the form on"), read it back (see "Read questions"),
   then delete that test row.

## Turning the form on (and off)

The form is hidden until `questions.endpoint` in `src/data/site.json` is set.

- **On:** set it to `https://<worker address>/api/questions`, run `python3 scripts/check.py`, and merge. The site publishes the form.
- **Off (fast):** set it back to `""` and merge. The form disappears. To also refuse all traffic at once, set
  `ALLOWED_ORIGINS = ""` in `wrangler.toml` and run `npm run deploy`.
- If you change the privacy notice in a way that affects what is collected, bump the version in **both** `PRIVACY_VERSION`
  (`wrangler.toml`) and `questions.privacy_version` (`site.json`). `scripts/check.py` fails if they differ.

## Daily use

**Read new questions** (this prints personal data, so do it somewhere private):

```sh
npx wrangler d1 execute standpoint --remote --command \
  "select ref, created_at, language, question, name, contact from questions where status='new' order by created_at limit 50"
```

**Mark one as handled** (always check it matches exactly one row first):

```sh
npx wrangler d1 execute standpoint --remote --command "select count(*) from questions where ref like 'abcd1234%'"
npx wrangler d1 execute standpoint --remote --command \
  "update questions set status='answered', updated_at=strftime('%Y-%m-%dT%H:%M:%SZ','now') where ref like 'abcd1234%'"
```

Statuses: `new`, `shortlisted`, `answered`, `declined`, `archived`.

**Delete a visitor's question** (they quote the 8-character reference the site showed them):

```sh
npx wrangler d1 execute standpoint --remote --command "select count(*) from questions where ref like '929ea40b%'"   # must be 1
npx wrangler d1 execute standpoint --remote --command "delete from questions where ref like '929ea40b%'"
```

## Back up and restore

**Back up** (a SQL file with all data; keep it private; the folder is git-ignored):

```sh
./scripts/backup.sh                          # writes backups/standpoint-<time>.sql
./scripts/restore-check.sh backups/standpoint-<time>.sql   # proves it restores, locally, touching nothing live
```

Run both before any schema change and at least weekly while the form is in use. On the test data, an export restored into a
fresh database matched the original row for row (same counts, same content fingerprint).

**Restore from a backup** (only after the owner approves; this replaces data):

1. Create an empty database, for example `standpoint-restore`, and run `wrangler d1 execute standpoint-restore --remote --file backups/<file>.sql`.
2. Compare counts with `./scripts/restore-check.sh` output. If it is right, point `database_id` in `wrangler.toml` at the restored database and `npm run deploy`.
   Do not import over the live database.

**Undo a recent mistake** (a bad delete or update): D1 has Time Travel (`npx wrangler d1 time-travel info standpoint`,
then `... restore standpoint --timestamp=<time>`). Check Cloudflare's current documentation for how far back your plan goes
before relying on it. It was not tested here.

## Check health

```sh
curl https://<worker address>/health                       # {"ok":true} means the Worker can reach the database
npx wrangler d1 execute standpoint --remote --command \
  "select count(*) as questions, min(created_at) as oldest, max(created_at) as newest from questions"
```

- `oldest` should never be more than about 366 days ago. If it is, the daily retention job is not running: check the Worker's
  *Triggers* tab in the Cloudflare dashboard.
- A sudden jump in `questions` or lots of HTTP 429/503 answers means someone is flooding the form. The limits are 8 per
  address per hour and 300 per day overall (`RATE_LIMIT_PER_HOUR`, `GLOBAL_DAILY_CAP`).
- `npx wrangler tail standpoint-questions` streams live events. By design the code never logs what visitors write.

## Rollback

| Problem | Fix |
|---|---|
| Bad Worker release | `npx wrangler rollback` (previous version) |
| Bad site change | Revert the merge on GitHub; the site republishes. Or set `questions.endpoint` to `""`. |
| Bad migration | Migrations only go forward. Fix with a new `0002_...sql`. For lost or damaged data use the backup or Time Travel above. |
| Leaked or suspect secret | `openssl rand -hex 24 | npx wrangler secret put RATE_LIMIT_SECRET`, then `npm run deploy`. Effect: rate-limit counters restart. Nothing else. |

## Safety rules this code follows

- Only parameterised SQL. The check script fails the build if SQL is built from strings.
- No `console.log` anywhere, and `console.error` may only carry a fixed message and an error's class name.
- Only the website's address may call the API (`ALLOWED_ORIGINS`). There are no cookies, sessions or third-party calls.
- Request size is capped at 8 KB, and a retry with the same key never makes a duplicate.
- Missing settings fail closed: the Worker answers 503 and stores nothing.
- Nothing here can read questions over the internet. Reading is only through your Cloudflare sign-in.

## Local development

```sh
npm install
npm test                      # unit tests, no Cloudflare account needed
npm run migrate:local         # apply migrations to a local D1
echo 'RATE_LIMIT_SECRET=local-only-secret-at-least-32-characters-long' > .dev.vars   # git-ignored
npm run dev                   # http://127.0.0.1:8787
```
