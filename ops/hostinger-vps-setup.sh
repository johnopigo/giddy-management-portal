#!/bin/bash
# =====================================================================================
# ORA portal: one-command install on a new Hostinger VPS (KVM 2 or larger, Ubuntu 24.04).
#
#   1. hPanel → VPS → choose the OS "Ubuntu 24.04" (plain, no control panel) and set a root password.
#   2. Open the VPS's Browser terminal in hPanel (or ssh root@<server IP>) and run:
#        curl -fsSL https://raw.githubusercontent.com/johnopigo/giddy-management-portal/main/ops/hostinger-vps-setup.sh -o setup.sh
#        DOMAIN=portal.example.com bash setup.sh
#      DOMAIN is optional: without it the portal answers at https://<server-ip-with-dashes>.sslip.io
#      with a real certificate, which is enough for testing before the real address is switched over.
#   3. About 10 minutes later: https://<DOMAIN> shows the sign-in page. Nothing is in the database yet:
#      either move the Floot data in (ops/import-floot.sh) or create a fresh business (see docs/deployment.md).
#
# Safe to run again: it keeps existing passwords, data and backups. Log: /var/log/ora-install.log
# =====================================================================================
set -euo pipefail
DOMAIN="${DOMAIN:-}"
REPO="${REPO:-https://github.com/johnopigo/giddy-management-portal.git}"
BRANCH="${BRANCH:-main}"
APP_DIR=/opt/giddy

exec > >(tee -a /var/log/ora-install.log) 2>&1
echo "== ORA portal install started $(date -u)"
export DEBIAN_FRONTEND=noninteractive
[ "$(id -u)" = 0 ] || { echo "Run this as root." >&2; exit 1; }

# Time zone: logs and the nightly backup follow Lagos time.
timedatectl set-timezone Africa/Lagos || true

# Swap, so building the web app never runs out of memory.
if ! swapon --show | grep -q /swapfile; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

# Security updates install themselves; repeated wrong SSH passwords get blocked; only SSH and the web are open.
apt-get update -y
apt-get install -y ufw fail2ban git curl openssl ca-certificates unattended-upgrades rclone
dpkg-reconfigure -f noninteractive unattended-upgrades
systemctl enable --now fail2ban
ufw allow OpenSSH && ufw allow 80/tcp && ufw allow 443/tcp && ufw --force enable

# Docker.
if ! command -v docker >/dev/null; then curl -fsSL https://get.docker.com | sh; fi
systemctl enable --now docker

# The code.
if [ ! -d "$APP_DIR/.git" ]; then git clone --depth 1 --branch "$BRANCH" "$REPO" "$APP_DIR"; fi
cd "$APP_DIR"

# The address: the given domain, or this server's public IP through sslip.io.
if [ -z "$DOMAIN" ]; then
  IP=$(curl -fsS https://api.ipify.org)
  DOMAIN="${IP//./-}.sslip.io"
fi

# Production settings with fresh random passwords (kept only on this server; copy them to the password manager).
if [ ! -f .env.production ]; then
  umask 077
  cat > .env.production <<ENV
DOMAIN=$DOMAIN
POSTGRES_PASSWORD=$(openssl rand -hex 24)
DB_OWNER_PASSWORD=$(openssl rand -hex 24)
DB_APP_PASSWORD=$(openssl rand -hex 24)
FILE_SIGNING_KEY=$(openssl rand -hex 32)
PAYSTACK_SECRET_KEY=
SESSION_TTL_HOURS=12
HOLD_SWEEP_SECONDS=0
OFFSITE_PROVIDER=
OFFSITE_ENDPOINT=
OFFSITE_BUCKET=
OFFSITE_KEY_ID=
OFFSITE_SECRET_KEY=
OFFSITE_PASSPHRASE=$(openssl rand -base64 30 | tr -d '\n')
ENV
  umask 022
else
  sed -i "s|^DOMAIN=.*|DOMAIN=$DOMAIN|" .env.production
fi

# Build and start: the database, the portal, and Caddy (HTTPS certificate, renewed automatically).
docker compose --env-file .env.production up -d --build
echo "== waiting for the portal to be ready"
for _ in $(seq 1 60); do
  if docker compose --env-file .env.production exec -T app wget -qO- http://127.0.0.1:4000/api/ready >/dev/null 2>&1; then break; fi
  sleep 5
done

# Nightly backups at 02:15 Lagos time, kept 14 days here and copied off-site once OFFSITE_* is filled in.
mkdir -p "$APP_DIR/backups" && chmod 700 "$APP_DIR/backups"
( { crontab -l 2>/dev/null || true; } | { grep -v giddy-backup || true; } ; echo "15 2 * * * cd $APP_DIR && ops/backup.sh >> backups/backup.log 2>&1 # giddy-backup" ) | crontab -

docker compose --env-file .env.production ps
echo "== ORA portal install finished $(date -u): https://$DOMAIN"
echo "Settings and passwords: $APP_DIR/.env.production (copy it into the password manager)."
