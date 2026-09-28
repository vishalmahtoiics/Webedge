# WebEdge Solution

A white-label hosting control panel and mail platform. Customers manage hosting, domains, DNS,
files, databases and email through WebEdge and never encounter the underlying provider.

**Stack** — NestJS 11 + Prisma 6 + PostgreSQL 16 (API), Next.js 15 + React 19 + Tailwind (portals).

**Status** — phases 1–4 and 6 are built as far as they go without a provider account or a payment
gateway; phase 5 has its panel, rules and lookup maps and is waiting on mail servers. 552 tests
across 33 files, run against a real Postgres rather than mocks.

---

## Contents

- [What it does](#what-it-does) · [Not built yet](#not-built-yet)
- [Running it](#running-it) · [Installing it](#installing-it) · [Deploying it](#deploying-it)
- [Signing in](#signing-in) · [Layout](#layout) · [API surface](#api-surface)
- [How it is put together](#how-it-is-put-together) · [Testing](#testing)

---

## What it does

### Identity, access and tenancy

| | |
|---|---|
| Two identity realms | `AdminUser` and `CustomerUser` are separate tables with separate sign-in endpoints |
| Sign-in | argon2id, account lockout, no user enumeration, no `realm` parameter anywhere |
| Sessions | Short-lived JWT access tokens; refresh tokens random, stored hashed, rotated on use |
| Reuse detection | Presenting an already-rotated token revokes the whole token family |
| Authorization | 67 permissions (48 customer, 19 staff) across 15 modules, four seeded roles |
| Deny by default | A route declaring neither `@Public` nor `@RequirePermissions` is refused, and a test walks the real router to enforce it |
| Tenancy | Customer data goes through `TenantScope`, which takes the principal and never a `customerId` from the request |
| Staff password reset | `npm run admin:password` from a shell — deliberately not an HTTP route |

### Provider integration

| | |
|---|---|
| Multiple accounts | Several provider accounts side by side, each with its own credential |
| Credential storage | AES-256-GCM with a versioned key, so tokens rotate with overlap |
| Connection test | Every GET and no writes, reported per product area (domains, websites, VPS, billing) |
| Resource sync | Discovers what is on an account into `DiscoveredResource`, staff-only, never a customer table |
| Resource mapping | Guesses fields by exact key name, says so when it could not, and shows the provider's own keys on screen |
| Write guard | Nothing outside production is written unless the name starts with `wetest-` or the account is flagged staging |

### Hosting panel

| | |
|---|---|
| Admin dashboard | Customers, provider accounts, infrastructure health, invoice sequence integrity |
| Customer dashboard | Websites, subscription, domains, notifications — read from local state, never a live provider fan-out |
| Domains | Sold domains and discovered ones merged into one list, each row naming its origin; unassigned sorts first |
| Claiming | Attaching a discovered domain to a customer is a separate, deliberate act |
| DNS | Full record CRUD with per-type validation, for staff and for customers, plus publishing a zone upstream |
| File manager | Browse, read, write, rename, delete and create folders over SFTP, with path confinement |
| Code editor | Monaco, served locally rather than from a CDN |
| Databases | Create, delete, change password, and open phpMyAdmin |
| SSL | Certificate inspection behind an SSRF guard that refuses internal and metadata addresses |

### WebEdge Mail

| | |
|---|---|
| Mail domains | Added, verified for ownership before any mail is accepted, and deleted |
| Mailboxes | Create, set display name and quota, change password, switch off, delete — with plan limits enforced |
| Aliases | Create and edit, with loop detection before the write rather than at delivery |
| Passwords | argon2id with Dovecot's `{ARGON2ID}` prefix, checked against a real `doveadm pw -t` |
| Routing trace | Shows where an address actually delivers |
| Lookup maps | Postfix and Dovecot read the same database the panel writes to — no sync job, no flat files |

### Business

| | |
|---|---|
| Plans | Create, edit, withdraw — never delete, because subscriptions and issued invoices cite what was sold |
| Subscriptions | Start, renew, change plan with proration, cancel at the end of the paid period |
| Renewal dates | Clamped at month ends and measured from the anniversary, so they never drift |
| Renewal worker | Invoices, then advances the date; the unique index is the lock and the table is the queue |
| Invoices | Gapless serial numbering under concurrency; no edit or delete route |
| Corrections | Void keeps the number; a credit note takes its own from the same sequence, per Rule 53(1A) |
| GST | Integer paise, per line, rounded half away from zero |

### Audit

| | |
|---|---|
| Append-only | A database trigger refuses `UPDATE` and `DELETE`, because the migration role owns the table and an owner bypasses its own grants |
| Redaction | Secrets are stripped before the row is written |
| Two staff trails | `admin.logs` for what happened to resources, `admin.security_logs` for who can get in and with what |
| Customer trail | Excludes internal rows and other tenants; a staff actor is "WebEdge support", an automatic one is "WebEdge (automatic)" |
| Survives deletion | Actor columns are plain ids plus an email snapshot, not foreign keys |

### Installer

A first-run wizard — environment checks, database connection, generated keys, migrations, seed,
administrator — that then locks itself permanently. It authenticates by proof of filesystem access:
it prints a one-time token and requires it on every request, because there is no administrator to
authenticate as yet and anyone who can read that token already has the server.

## Not built yet

Stated plainly, because a README that implies otherwise costs somebody an afternoon.

| | |
|---|---|
| Payments | No Razorpay, no gateway of any kind. Renewals raise an invoice and mark it due; nothing marks it paid. |
| Webmail | No IMAP/SMTP client UI. Mailboxes exist; there is no browser to read them in. |
| Mail servers | Postfix and Dovecot configuration is in `mail/` as examples; no servers are deployed. |
| Backups, WordPress, storage metrics | Permission keys exist; the screens do not, and the provider exposes little for them. |
| Two-factor | `totpSecret` and recovery-code columns are in the schema. No code reads them. |
| Change-password screen | Staff and customer passwords change from a shell, not from the panel. |
| `workers/`, `nginx/` | Empty directories reserved for phase 7. Renewals run on an in-process timer, not BullMQ. |

## Running it

Postgres and Redis, then the API and the portal:

```bash
docker compose -f docker/docker-compose.dev.yml up -d

cd backend
cp .env.example .env          # fill in the generated secrets it asks for
npm install
npx prisma migrate deploy
npm run seed                  # prints the super-admin password once
npm run start:dev             # http://localhost:4000/api/v1

cd ../frontend
npm install
npm run dev                   # http://localhost:3000
```

```bash
npm run typecheck   # tsc over src and the scripts
npm test            # vitest — needs a live migrated database
```

## Installing it

`npm run install:wizard` in `backend/` runs the first-run setup wizard. See [`INSTALL.md`](INSTALL.md).

## Deploying it

The repository root deploys as **one** application. `scripts/start.mjs` runs migrations, starts the
API on loopback and publishes only the portal:

```
browser ──► Next.js (public port) ──► NestJS (127.0.0.1, internal only)
```

Nothing outside the container reaches the API, the browser never addresses it, and every call to it
is made server-side — so there is no cross-origin request anywhere and `CLIENT_ORIGIN`,
`ADMIN_ORIGIN` and `API_BASE_URL` have nothing to get wrong. Deploying `backend/` and `frontend/`
separately still works and is documented, but it needs four settings to agree across two resources
and each way of getting them wrong fails silently. See [`DEPLOY.md`](DEPLOY.md).

## Signing in

`/admin/login` is the staff portal and `/login` is the customer portal. They are one application.

The first administrator comes from the seed, which prints a generated password **once** and stores
only an argon2id hash — so it cannot be recovered, and re-running the seed reports `password
unchanged` and prints nothing. If it is lost, set a new one from the server:

```bash
npm run admin:password -- admin@webedgesolution.com
```

Session cookies take their `Secure` flag from `x-forwarded-proto`, so sign-in works over plain HTTP
for a local demo and is secure behind TLS, with nothing to configure either way.

## Layout

```
backend/     NestJS API, Prisma schema, 12 migrations, 24 models
  src/
    auth/        Sign-in, tokens, refresh rotation
    rbac/        Permission catalog and the deny-by-default guard
    providers/   Provider client, credential cipher, sync, resource mapping
    customers/   Customer management and the customer portal's data
    domains/     Sold and discovered domains
    dns/         Record validation and CRUD, staff and customer
    files/       SFTP transport and path confinement
    hosting/     Databases, provider mailboxes, zone publishing
    mail/        Mail domains, mailboxes, aliases, routing, lookup maps
    plans/       Plans, subscriptions, the renewal worker
    billing/     GST, invoice numbering, credit notes
    checks/      SSL inspection behind an SSRF guard
    activity/    Reading the audit trail
    installer/   The first-run wizard
frontend/    Next.js — 11 staff pages, 10 customer pages
mail/        Postfix and Dovecot lookup configuration (examples)
docker/      Compose stack for development
scripts/     start.mjs — the single-application entry point
docs/        Verified provider endpoint index, build brief
workers/     Reserved — phase 7
nginx/       Reserved — phase 7
```

## API surface

Everything is under `/api/v1`. Staff routes are `admin/*`, customer routes are `customer/*`, and the
split is structural rather than a flag.

```
auth/                    customer/login, admin/login, refresh, logout
admin/customers          list, read, create, suspend, assign plan, add and suspend users
admin/providers          list, capabilities, create, status, verify, sync, credentials
admin/domains            list, claim, create, delete, and DNS record CRUD + publish
admin/websites/:id       databases (list, create, delete, password, phpMyAdmin), SFTP credential
admin/plans              list, read, create, edit, withdraw
admin/subscriptions      create, renew, cancel, change plan
admin/renewals           due, run
admin/billing            invoices, void, credit note, sequence integrity
admin/activity           activity trail, security trail
customer/                dashboard, websites, subscription, domains, notifications
customer/domains/:id     DNS record CRUD, SSL check
customer/websites/:id    file browse, read, write, rename, delete, folders
customer/mail            domains, verification, mailboxes, aliases, routing trace
customer/invoices        list, read
customer/plans           catalogue
customer/activity        own trail
```

## How it is put together

The reasoning behind each decision lives in [`CLAUDE.md`](CLAUDE.md). The ones that shape everything
else:

**Two identity tables, not one `users` table.** With a single table, a customer session authorizing a
staff route is one forgotten `WHERE` clause away. With two, it is not expressible.

**Permissions are read per request, not carried in the token.** Costs a query; buys immediate
revocation when a role changes or an account is suspended.

**Cross-tenant reads return `RESOURCE_NOT_FOUND`, never `PERMISSION_DENIED`.** A 403 confirms the id
exists and turns ids into an enumeration oracle.

**No brand leaks.** The provider's name must not appear in UI copy, API responses, browser bundles,
emails, invoices, error messages or logs. `providerResourceId` and `providerUsername` exist on
`Website` and are never serialized to a customer.

**No invented data.** A metric with no real source shows "Not available", never a placeholder number
or a fabricated list. This matters most for backups, storage and security signals, where the provider
often has nothing.

**Provider endpoints are verified against the provider's own MCP package**, and the source is
recorded in [`docs/provider-api.md`](docs/provider-api.md). Of four probe paths written from the
published prose reference, one did not exist — which would have reported "this token cannot reach
DNS" forever, a false statement about a customer's account.

**Money is stored in paise, as integers.** Never floats.

**No dependency may require a compiler, and no package may run code at install time.** Every package
ships a prebuilt binary or is pure JavaScript, and it must load on Enterprise Linux 8 (glibc 2.28),
which is what most managed hosting runs. `backend/.npmrc` sets `ignore-scripts`.

> `src/billing/gst.ts` has not been reviewed by a Chartered Accountant. Its rules are read from the
> CGST and IGST Acts and tested thoroughly against that reading, which is not the same as being
> correct. It must be reviewed before it bills anyone, and the tests are the artefact to hand the
> reviewer.

## Testing

Tests assert behaviour that would be a security incident if it broke, not line coverage. Several run
against real services rather than mocks, because they assert things a mock cannot show — that a
symlink resolves somewhere its textual path does not reveal, that a database trigger refuses an
`UPDATE`, that Dovecot accepts a hash written here, that Postfix's own lookup refuses an unverified
domain.

```bash
sudo backend/test/start-test-services.sh   # Postgres, SFTP, doveadm, postmap
cd backend && npm test
```

The ones that matter most:

| | |
|---|---|
| `test/tenant-isolation.spec.ts` | Customer A cannot reach Customer B by any path, and a foreign id is indistinguishable from a missing one |
| `test/route-authorization.e2e-spec.ts` | Walks the real router; fails the build on any route without a permission declaration |
| `test/activity-log-durability.spec.ts` | The trail survives account deletion, redacts secrets, and cannot be rewritten |
| `test/invoice-numbering.spec.ts` | Concurrent invoices get distinct, consecutive numbers with no gaps |
| `test/renewal-worker.spec.ts` | A subscription is invoiced exactly once per period under retries, concurrent sweeps and an interrupted run |
| `test/sftp-file-transport.spec.ts` | A symlink inside the website cannot be used to read, write or delete outside it |
| `test/mail-lookup-maps.spec.ts` | A real `postmap -q` refuses an unverified domain, a suspended one, and a switched-off mailbox |
| `src/mail/mail-password.spec.ts` | A real `doveadm` accepts the hashes WebEdge writes |
| `src/checks/ssrf-guard.spec.ts` | Outbound checks cannot be pointed at internal or metadata addresses |
| `test/portal-cookie-security.spec.ts` | A session cookie is `Secure` over TLS and storable over plain HTTP |

Test files run one at a time. Several assert properties of a whole table against one real database,
and in parallel they see each other's rows — a failure that reads as a defect in the code rather
than in the setup, which is why it is closed off in config rather than worked around.

A concurrency test that passes proves nothing until you have seen it fail. The invoice numbering
test was checked by swapping the atomic allocator for a naive read-then-write one, which produced 30
missing serials. Do the same before trusting any test that claims to prove a race is handled.

## Phases

1. **Foundation** — auth, RBAC, tenancy — *done*
2. **Provider integration** — multiple accounts, encrypted credentials, resource mapping — *done*
3. **Hosting panel** — dashboard, domains, websites, DNS, file manager, editor — *done*
4. **Advanced hosting** — databases, SSL — *done to the limit of what the API exposes; backups and WordPress need a staging account*
5. **WebEdge Mail** — panel, rules and lookup maps built; needs servers and a webmail client
6. **Business** — plans, orders, invoices, renewals — *everything but the payment gateway*
7. **Scale** — multiple providers, queues, monitoring, migration tools

Each phase can only automate what the provider API actually exposes. Map every module against the
current official documentation before building it, and test against the exact hosting product in use.
