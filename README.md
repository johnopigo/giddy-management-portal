# ORA Lifestyle and Hospitality Ltd. management portal

One web platform for the four businesses of ORA Lifestyle and Hospitality Ltd. (formerly Giddy Luxury Apartments):

| Business unit | Managed by | Booking model |
|---|---|---|
| Luxury Apartments | Owner | Room-nights |
| Food & Beverage | Owner | Point of sale |
| Content Studio | Owner | Booths rented by the hour |
| Spa | **Partnership** | Treatments with a therapist and room |

The Owner has full control of the three owner-managed units and sees **everything** in the Spa, read-only (health records included; every view is logged).
The Spa Partner has full control of the Spa and **no access** to the other units.
IT manages user accounts everywhere and has dedicated **read-only Accounting** access to owner-managed units. Cashiers can record daily expenses in their assigned units without access to full Accounting.

These rules are enforced inside PostgreSQL with row-level security, so they hold even if
the application code has a bug. See [docs/architecture.md](docs/architecture.md).

## Stack

- **web/** — React 19 + Vite (JavaScript)
- **server/** — Node.js 22 + Express 5 (JavaScript, ES modules)
- **PostgreSQL 18** — row-level security, append-only hash-chained audit log

Production runs on a Hostinger VPS: see [docs/deploy-hostinger-vps.md](docs/deploy-hostinger-vps.md).
From November to December 2026 the portal ran on Floot; the features added there (message board, sign-in by
username, IT editing sign-in details, unit visibility, the ORA look) are merged back here (migration 015).

## Run it locally

Prerequisites: Node.js 22+, PostgreSQL 18+.

```bash
# 1. Create the database and the two login roles (as a PostgreSQL superuser)
sudo -u postgres bash server/scripts/db-setup.sh
sudo -u postgres DB_NAME=giddy_test bash server/scripts/db-setup.sh   # for the tests

# 2. Configure and install
cp .env.example .env
npm install

# 3. Create the schema and a development tenant
npm run migrate
npm run seed        # prints the sign-in details

# 4. Start the API (port 4000) and the web app (port 5173) in two terminals
npm run dev:server
npm run dev:web
```

Open http://localhost:5173 and sign in as `owner@giddy.local`, `it@giddy.local` or
`partner@giddy.local` (development password `GiddyDev2026`).

### Online booking and Paystack

The public booking site is at `/book/<address>` (the address is shown on the Organisation page). A unit appears there
once its managers set `online.enabled` to `true` in its settings. For real payments set `PAYSTACK_SECRET_KEY`
(`sk_test_…` while testing, `sk_live_…` when live) and `PUBLIC_URL`, and in the Paystack dashboard set the webhook URL
to `<your API address>/api/public/paystack/webhook`. Without a key, development uses a built-in test gateway (no money moves)
when `PAYMENTS_TEST_MODE=true` (set in `.env.example`; refused in production).

## Tests

```bash
npm test
```

Server tests run against the `giddy_test` database, which is wiped and rebuilt for every test
file. They exercise the real database rules through the HTTP API.

## Build stages

| Stage | Scope | Status |
|---|---|---|
| 1 | Foundations: organisation, users, roles, partner approvals, row-level security, audit log | **Done** |
| 2 | Item & supplier masters, three-tier stock locations, stock ledger (FEFO), shared customers | **Done** |
| 3 | Procurement: purchase orders, goods receiving, average costing, transfers between units, item requests, notifications | **Done** |
| 4 | Point of sale (till, receipts, voids) and finance core (double-entry ledger, trial balance, month-end close) | **Done** |
| 5 | Food & Beverage: recipes (ingredients deducted at the till), production orders with yield variance | **Done** |
| 6–7 | Luxury Apartments: rooms, reservations, folios, housekeeping, charge-to-room | **Done** |
| 8 | Booking engine (service-based and slot-based) | **Done** |
| 9 | Content Studio booth rentals: deposits, add-ons, bills, extending | **Done** |
| 10 | Spa: intake forms, treatment notes, intake required before treatment | **Done** |
| 11 | Partnership settlements: agreed terms (blank until known), monthly statements, accrual and payment | **Done** |
| 12–13 | Online booking portals (rooms, Spa, Studio) with Paystack deposits, holds and the guest's booking page | **Done** |
| 14 | Reports and group dashboard: revenue, margin, takings, open bills, stock value, occupancy, appointments, best sellers, CSV | **Done** |
| 15–16 | Hardening (security review fixes), Docker deployment, backups, production setup, data import, CI, go-live checklist | **Done** |
| 17 | ORÄ Content Haus sales point: pricelist admin, hourly backgrounds and packages, receipts, Paystack QR, refunds with approval, daily report ([docs/content-house.md](docs/content-house.md)) | **Done** |

## Going live

- [docs/deployment.md](docs/deployment.md): the server, Docker, HTTPS, first setup, backups, updates
- [docs/deploy-hostinger.md](docs/deploy-hostinger.md): Hostinger Node.js web hosting with a managed PostgreSQL database (Neon)
- [docs/data-import.md](docs/data-import.md): bringing in existing customers, suppliers, items, rooms and stock
- [docs/go-live-checklist.md](docs/go-live-checklist.md): everything to tick off before opening the doors
