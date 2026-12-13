-- 0001_questions: visitor questions for the Standpoint Seychelles website.
-- Applied with:  wrangler d1 migrations apply standpoint --remote   (wrangler records it in d1_migrations)
-- Never edit this file after it has been applied; add 0002_*.sql instead.

CREATE TABLE questions (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  -- Public reference shown to the visitor. Lets them ask for their entry to be deleted.
  ref             TEXT    NOT NULL UNIQUE CHECK (length(ref) = 36),
  -- Chosen by the browser per submission, so a retry after a network error cannot create a duplicate.
  idempotency_key TEXT    NOT NULL UNIQUE CHECK (length(idempotency_key) = 36),
  question        TEXT    NOT NULL CHECK (length(question) BETWEEN 10 AND 1000),
  name            TEXT    CHECK (name IS NULL OR length(name) BETWEEN 1 AND 100),
  contact         TEXT    CHECK (contact IS NULL OR length(contact) BETWEEN 3 AND 254),
  language        TEXT    CHECK (language IS NULL OR language IN ('en', 'crs')),
  -- The form cannot be submitted without consent; the database refuses a row without it too.
  consent         INTEGER NOT NULL CHECK (consent = 1),
  privacy_version TEXT    NOT NULL CHECK (length(privacy_version) BETWEEN 4 AND 40),
  status          TEXT    NOT NULL DEFAULT 'new'
                  CHECK (status IN ('new', 'shortlisted', 'answered', 'declined', 'archived')),
  created_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- Staff review: newest unanswered first.
CREATE INDEX idx_questions_status_created ON questions (status, created_at);
-- Retention jobs scan by age.
CREATE INDEX idx_questions_created ON questions (created_at);

-- Abuse limits. The bucket is a keyed hash of the visitor's address (never the address itself).
CREATE TABLE rate_limits (
  bucket       TEXT    PRIMARY KEY CHECK (length(bucket) BETWEEN 1 AND 80),
  window_start INTEGER NOT NULL,                       -- unix seconds
  attempts     INTEGER NOT NULL CHECK (attempts >= 0)
);
CREATE INDEX idx_rate_limits_window ON rate_limits (window_start);
