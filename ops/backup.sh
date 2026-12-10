#!/usr/bin/env bash
# Backs up the portal (docker compose deployment): the database to backups/giddy-<date>.dump and the message
# attachments to backups/giddy-<date>-uploads.tar.gz. Checks the dump can be read back, copies both off the
# server when an off-site store is set, and deletes local backups older than KEEP_DAYS.
# Run from the repository folder, e.g. nightly from cron:
#   15 2 * * *  cd /opt/giddy && ops/backup.sh >> backups/backup.log 2>&1
#
# Off-site copies (strongly recommended: a backup on the same machine does not survive losing the machine):
#   * Set OFFSITE_* in .env.production (see ops/production.env.example) and they go, encrypted, to Backblaze B2
#     (or any S3-compatible store) with rclone. The encryption passphrase never leaves this server and your
#     password manager; the storage company only ever sees scrambled files.
#   * Or set BACKUP_COPY_CMD to any command; it is run once per new file with the file's path as $1.
set -euo pipefail
ENV_FILE="${ENV_FILE:-.env.production}"
BACKUP_DIR="${BACKUP_DIR:-backups}"
KEEP_DAYS="${KEEP_DAYS:-14}"
compose() { docker compose --env-file "$ENV_FILE" "$@"; }
env_get() { grep -E "^$1=" "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2- || true; }

mkdir -p "$BACKUP_DIR"
stamp=$(date -u +%Y%m%dT%H%M%SZ)
file="$BACKUP_DIR/giddy-$stamp.dump"
tmp="$file.partial"
compose exec -T db pg_dump -U postgres -d giddy --format=custom --compress=9 > "$tmp"
# A dump that cannot be listed is not a backup.
compose exec -T db pg_restore --list < "$tmp" > /dev/null
mv "$tmp" "$file"
chmod 600 "$file"
echo "$(date -u +%FT%TZ) backup written: $file ($(du -h "$file" | cut -f1))"
files=("$file")

uploads="$BACKUP_DIR/giddy-$stamp-uploads.tar.gz"
if compose exec -T app sh -c 'test -d "${UPLOAD_DIR:-/app/data/uploads}"' 2>/dev/null; then
  compose exec -T app sh -c 'tar -czf - -C "${UPLOAD_DIR:-/app/data/uploads}" .' > "$uploads.partial"
  mv "$uploads.partial" "$uploads"
  chmod 600 "$uploads"
  echo "$(date -u +%FT%TZ) attachments written: $uploads ($(du -h "$uploads" | cut -f1))"
  files+=("$uploads")
fi

offsite_bucket=$(env_get OFFSITE_BUCKET)
if [[ -n "$offsite_bucket" ]]; then
  # rclone reads its whole setup from these variables; no config file is written.
  export RCLONE_CONFIG_STORE_TYPE=s3
  export RCLONE_CONFIG_STORE_PROVIDER="$(env_get OFFSITE_PROVIDER)"
  export RCLONE_CONFIG_STORE_ACCESS_KEY_ID="$(env_get OFFSITE_KEY_ID)"
  export RCLONE_CONFIG_STORE_SECRET_ACCESS_KEY="$(env_get OFFSITE_SECRET_KEY)"
  export RCLONE_CONFIG_STORE_ENDPOINT="$(env_get OFFSITE_ENDPOINT)"
  export RCLONE_CONFIG_STORE_NO_CHECK_BUCKET=true
  export RCLONE_CONFIG_SAFE_TYPE=crypt
  export RCLONE_CONFIG_SAFE_REMOTE="store:$offsite_bucket/giddy"
  export RCLONE_CONFIG_SAFE_PASSWORD="$(rclone obscure "$(env_get OFFSITE_PASSPHRASE)")"
  for f in "${files[@]}"; do
    rclone copy --no-traverse "$f" safe:
  done
  echo "$(date -u +%FT%TZ) copied off-site (encrypted) to $offsite_bucket"
elif [[ -n "${BACKUP_COPY_CMD:-}" ]]; then
  for f in "${files[@]}"; do bash -c "$BACKUP_COPY_CMD" _ "$f"; done
  echo "$(date -u +%FT%TZ) copied off-site"
else
  echo "$(date -u +%FT%TZ) WARNING: no off-site copy configured; backups exist on this server only"
fi
find "$BACKUP_DIR" -name 'giddy-*' -type f -mtime +"$KEEP_DAYS" -print -delete
