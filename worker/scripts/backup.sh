#!/usr/bin/env bash
# Export the production questions database to a timestamped SQL file.
# Needs you to be signed in to Cloudflare (npx wrangler login) or CLOUDFLARE_API_TOKEN set.
# The file contains visitors' personal data: keep it somewhere private. worker/backups/ is git-ignored.
set -euo pipefail
cd "$(dirname "$0")/.."
WRANGLER=${WRANGLER:-"npx wrangler"}
out="${1:-backups/standpoint-$(date -u +%Y%m%dT%H%M%SZ).sql}"
mkdir -p "$(dirname "$out")"
$WRANGLER d1 export standpoint --remote --output "$out"
chmod 600 "$out"
echo "Saved $out ($(wc -c < "$out") bytes). Now prove it restores:  ./scripts/restore-check.sh $out"
