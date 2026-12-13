#!/usr/bin/env bash
# Prove a backup is usable: restore it into a throw-away LOCAL database and print the row counts.
# Never touches production.
set -euo pipefail
file="${1:?usage: ./scripts/restore-check.sh backups/standpoint-YYYYMMDDTHHMMSSZ.sql}"
cd "$(dirname "$0")/.."
WRANGLER=${WRANGLER:-"npx wrangler"}
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
$WRANGLER d1 execute standpoint --local --persist-to "$tmp" --file "$file" >/dev/null
$WRANGLER d1 execute standpoint --local --persist-to "$tmp" --command \
  "select (select count(*) from questions) as questions, (select count(*) from rate_limits) as rate_limit_rows, (select min(created_at) from questions) as oldest, (select max(created_at) from questions) as newest"
echo "Restore OK. Compare these counts with the live database (see the runbook, 'Check health')."
