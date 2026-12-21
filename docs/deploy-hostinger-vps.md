# Moving the portal to a Hostinger VPS

This is the plan for moving the live portal off Floot onto a Hostinger VPS, and how to run it there.
Everything runs on one server: the database (PostgreSQL 18), the portal, and Caddy, which gets and renews the
HTTPS certificate. Floot keeps running untouched until the new server has been checked.

## What to buy

**Hostinger VPS, KVM 2** (2 vCPU, 8 GB memory, 100 GB disk) with **Ubuntu 24.04** (plain, no control panel).
Pick the data centre closest to Lagos that Hostinger offers (Europe: United Kingdom or France). KVM 1 would run
the portal, but KVM 2 leaves room for growth and makes the nightly backup and updates faster.

Also turn on Hostinger's weekly VPS backups if offered, as a second safety net.

## Giving access safely

Never paste the root password into a chat. Either:

- run the setup yourself in hPanel's **Browser terminal** (copy and paste the two commands below), or
- add an SSH key for the person helping you in **hPanel → VPS → Settings → SSH keys**, and remove it when the
  move is finished.

## 1. Install (about 10 minutes)

In hPanel → VPS → **Browser terminal**:

```bash
curl -fsSL https://raw.githubusercontent.com/johnopigo/giddy-management-portal/main/ops/hostinger-vps-setup.sh -o setup.sh
bash setup.sh
```

(Before the hostinger-vps branch is merged, add `BRANCH=hostinger-vps` in front of `bash`, and fetch the file
from `…/hostinger-vps/ops/…` instead of `…/main/ops/…`.)

The script turns on the firewall (only SSH and the web are open), automatic security updates, and blocking of
repeated wrong SSH passwords; installs Docker; creates `/opt/giddy/.env.production` with fresh random passwords;
starts everything; and schedules the nightly backup at 02:15 Lagos time.

Without a domain the portal answers at `https://<server-ip-with-dashes>.sslip.io`, with a real certificate.
That address is used for testing until the switch-over.

**Copy `/opt/giddy/.env.production` into the business password manager** (`cat /opt/giddy/.env.production`).
It holds the database passwords and the passphrase for the backup copies.

## 2. Off-site backups

A backup kept on the same server is lost with the server, so copies also go elsewhere, encrypted on the server
before they leave it. The cheapest simple option is **Backblaze B2** (about $6 per TB per month; the portal's
backups are a few MB):

1. Create a Backblaze account, then **Buckets → Create a bucket**: private, name e.g. `ora-portal-backups`.
   Under **Lifecycle settings** choose "Keep only the last version" or keep 30 days.
2. **Application keys → Add a new application key**, limited to that bucket, read and write.
3. On the server, `nano /opt/giddy/.env.production` and fill in:
   ```
   OFFSITE_PROVIDER=Other
   OFFSITE_ENDPOINT=<the bucket's "Endpoint", e.g. s3.eu-central-003.backblazeb2.com>
   OFFSITE_BUCKET=ora-portal-backups
   OFFSITE_KEY_ID=<keyID>
   OFFSITE_SECRET_KEY=<applicationKey>
   ```
   `OFFSITE_PASSPHRASE` was already generated. Without it the copies cannot be opened, so it must be in the
   password manager.
4. Test it: `cd /opt/giddy && ops/backup.sh`. The last line says "copied off-site (encrypted)".

## 3. Moving the data from Floot (the switch-over)

Total downtime: about 15–30 minutes, best early morning or late evening.

1. **Freeze:** tell staff the portal is closed for 30 minutes. In Floot, take the portal offline (the
   assistant switches the app to "maintenance"; data stays) so nothing changes during the copy.
2. **Export:** Floot → Services → Data → open any table → cog icon → **Download Database** (not "Structure only").
3. **Copy the file to the server** (from your computer): `scp database-*.sql.gz root@<server IP>:/opt/giddy/`
   or upload it through the assistant.
4. **Import:** `cd /opt/giddy && ops/import-floot.sh database-*.sql.gz --yes`
   It replaces the server's database with Floot's, restores the portal's access rules, checks the audit trail,
   and prints how many users, customers, bookings and messages arrived.
5. **Attachments:** the message-board files are copied with `ops/import-floot-files.sh <folder>`.
6. **Check** on the test address: every person signs in (they keep their passwords), and the dashboard,
   messages, front desk, till, appointments, reports and the public booking page open.
7. **Switch the address:** point the domain's DNS **A record** at the server's IP, set `DOMAIN` in
   `.env.production`, and run `docker compose --env-file .env.production up -d`. Caddy gets the certificate
   within a minute of the DNS change reaching it.
8. **Paystack:** set the webhook URL to `https://<DOMAIN>/api/public/paystack/webhook` and put the secret key
   in `PAYSTACK_SECRET_KEY`, then `docker compose --env-file .env.production up -d`.
9. Keep the Floot project (unpublished) for two weeks as a fallback, then cancel it.

If anything goes wrong before step 7, nothing has changed for users: put Floot back online and try again later.

## Day to day

See [deployment.md](deployment.md) sections 6–8 for backups, restoring, updates and checking that the portal
is running. Add a free uptime monitor (UptimeRobot or Better Stack) on `https://<DOMAIN>/api/ready`.

## What changed compared with Floot

- Same screens, same data, same rules. The code here is the Floot version merged back into this repository.
- Message attachments are stored on the server (`uploads` volume) and backed up with the database.
- No background jobs: unpaid booking holds are released whenever the booking pages are used, as on Floot.
  `HOLD_SWEEP_SECONDS=300` adds a 5-minute check if ever wanted; on a VPS it costs nothing extra.
- An IT admin can now set a new temporary password for the Owner (decided 9 Dec 2026). On Floot that reset
  was refused by an older database rule (migration 016 fixes it).
