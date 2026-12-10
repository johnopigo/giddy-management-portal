#!/usr/bin/env bash
# Moves the live data from Floot into this server's database, REPLACING what is there now.
#   ops/import-floot.sh <floot-export.sql.gz> --yes
# The export comes from Floot: Services → Data → open a table → cog icon → Download Database (not "Structure only").
# It is a plain pg_dump made with PostgreSQL 18 tools, without owners or GRANTs, so this script:
#   1. restores it as giddy_owner (so the tables belong to the portal's owner role, as on a fresh install),
#   2. gives the API role (giddy_app) exactly the rights it had on Floot (ops/floot-grants.sql),
#   3. swaps two guards to work with this server's sign-in (ops/floot-fixups.sql),
#   4. records migrations 001-015 as applied (the restored database already has them; 016+ run at start-up),
#   5. signs everyone out (old Floot sessions are useless here anyway) and checks the audit trail.
# The portal is stopped while this runs. Back up first if the database holds anything you want to keep.
set -euo pipefail
ENV_FILE="${ENV_FILE:-.env.production}"
file="${1:-}"
if [[ -z "$file" || ! -f "$file" ]]; then echo "Usage: ops/import-floot.sh <floot-export.sql.gz> --yes" >&2; exit 2; fi
if [[ "${2:-}" != "--yes" ]]; then
  echo "This REPLACES the portal database with $file. Run again with --yes to go ahead." >&2; exit 2
fi
compose() { docker compose --env-file "$ENV_FILE" "$@"; }
psql_su() { compose exec -T db psql -v ON_ERROR_STOP=1 -q -U postgres -d giddy "$@"; }
cat_dump() { case "$file" in *.gz) gunzip -c "$file" ;; *) cat "$file" ;; esac; }

case "$file" in *.gz) gzip -t "$file" ;; esac   # readable before anything is dropped
compose up -d db
compose stop app
compose exec -T db dropdb -U postgres --if-exists --force giddy
compose exec -T db createdb -U postgres -O giddy_owner giddy
psql_su -c "REVOKE ALL ON SCHEMA public FROM PUBLIC; GRANT ALL ON SCHEMA public TO giddy_owner; ALTER SCHEMA public OWNER TO giddy_owner;"

echo "Restoring $file as giddy_owner…"
# PGOPTIONS makes every object in the dump belong to giddy_owner.
cat_dump | compose exec -T -e PGOPTIONS='-c role=giddy_owner' db \
  psql -v ON_ERROR_STOP=1 -q -U postgres -d giddy > /dev/null

echo "Applying privileges and fix-ups…"
psql_su < ops/floot-grants.sql
psql_su -c "SET ROLE giddy_owner;" -f - < ops/floot-fixups.sql
# Migrations 001-015 are all in the Floot database; later ones apply when the portal starts.
done_list=$(ls server/migrations | awk '$0 <= "015_floot_changes.sql"' | sed "s/.*/('&')/" | paste -sd, -)
psql_su -c "SET ROLE giddy_owner; CREATE TABLE IF NOT EXISTS schema_migration (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());
  INSERT INTO schema_migration (name) VALUES $done_list ON CONFLICT DO NOTHING;"
psql_su -c "UPDATE app_session SET revoked_at = now() WHERE revoked_at IS NULL;" 2>/dev/null \
  || echo "(no open sessions to close)"

echo "Checking the audit trail…"
broken=$(compose exec -T db psql -U postgres -d giddy -tAc \
  "SELECT string_agg(name || ' (first bad entry ' || b || ')', ', ') FROM (SELECT t.name, sec.audit_verify_chain(t.id) AS b FROM tenant t) x WHERE b IS NOT NULL")
if [[ -n "$broken" ]]; then
  echo "WARNING: the audit chain is broken for: $broken. The portal stays stopped; investigate before starting it." >&2
  exit 1
fi
counts=$(compose exec -T db psql -U postgres -d giddy -tAc \
  "SELECT format('%s users, %s customers, %s reservations, %s appointments, %s messages', (SELECT count(*) FROM app_user WHERE NOT is_system), (SELECT count(*) FROM customer), (SELECT count(*) FROM reservation), (SELECT count(*) FROM appointment), (SELECT count(*) FROM msg_message))")
echo "Imported: $counts. Audit trail intact."
compose start app
echo "Portal started. Next: copy the message attachments (ops/import-floot-files.sh)."
