#!/usr/bin/env bash
# Copies message attachments exported from Floot into the portal's upload volume.
#   ops/import-floot-files.sh <folder>
# <folder> holds the Floot files laid out as msg/<tenant id>/<attachment id> (the names Floot used).
# Existing files are kept; the import is safe to run again.
set -euo pipefail
ENV_FILE="${ENV_FILE:-.env.production}"
src="${1:-}"
if [[ -z "$src" || ! -d "$src/msg" ]]; then echo "Usage: ops/import-floot-files.sh <folder containing msg/>" >&2; exit 2; fi
compose() { docker compose --env-file "$ENV_FILE" "$@"; }
n=0
while IFS= read -r -d '' f; do
  rel="${f#"$src"/}"
  [[ "$rel" =~ ^msg/[0-9a-f-]{36}/[0-9a-f-]{36}$ ]] || { echo "skipped $rel (not an attachment name)"; continue; }
  compose exec -T app sh -c 'd="${UPLOAD_DIR:-/app/data/uploads}"; mkdir -p "$d/$(dirname "$1")"; [ -e "$d/$1" ] || { cat > "$d/$1.partial" && mv "$d/$1.partial" "$d/$1" && chmod 600 "$d/$1"; }' _ "$rel" < "$f"
  n=$((n + 1))
done < <(find "$src/msg" -type f -print0)
echo "$n attachment(s) in place."
