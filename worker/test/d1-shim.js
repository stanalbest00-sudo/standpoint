// A minimal stand-in for Cloudflare D1 over Node's built-in SQLite, so the real migration and the
// real Worker SQL run in tests. D1 itself is SQLite, so statements behave the same way.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

export function migrationFiles() {
  return readdirSync(MIGRATIONS).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();
}

function statement(sqlite, sql, params = []) {
  return {
    bind: (...p) => statement(sqlite, sql, p),
    first: async () => sqlite.prepare(sql).get(...params) ?? null,
    all: async () => ({ success: true, results: sqlite.prepare(sql).all(...params) }),
    run: async () => {
      const r = sqlite.prepare(sql).run(...params);
      return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
    },
  };
}

export function createDb({ migrate = true } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  if (migrate) for (const f of migrationFiles()) sqlite.exec(readFileSync(join(MIGRATIONS, f), 'utf8'));
  const d1 = {
    prepare: (sql) => statement(sqlite, sql),
    // D1 batches run in one transaction: all or nothing.
    batch: async (stmts) => {
      sqlite.exec('BEGIN');
      try {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        sqlite.exec('COMMIT');
        return out;
      } catch (e) {
        sqlite.exec('ROLLBACK');
        throw e;
      }
    },
  };
  return { sqlite, d1 };
}
