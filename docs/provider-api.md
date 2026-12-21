# The provider API, as verified

Two sources, both recorded.

**Paths** were read from the provider's own MCP package,
`hostinger-api-mcp@1.61.1`, fetched from npm on 19 September 2026. That package
carries the method and path of every endpoint it exposes, so it is a stronger
source than prose documentation and a much stronger one than memory.

**Response bodies** below marked *verified live* were read from a real account
through the provider's hosted MCP connector on 21 December 2026, with read-only
operations only. That is stronger still: it is the API answering, not a
description of it.

This matters because the first four probe paths in `hostinger.client.ts` were
written from the published reference and **one of them was wrong**. Recording
the source is what makes the next correction cheap — and the live read found a
second defect the package could not have shown, in *Pagination* below.

## Base URL and authentication

```
https://developers.hostinger.com
Authorization: Bearer <token>
```

Tokens are created in the provider's panel under API. A token inherits the
permissions of the user who created it and may carry an expiry, so a token that
reaches some products and not others is ordinary, not a fault.

Paths are `/api/{product}/v{n}/...`.

## GET endpoints that take no path parameter

These are the ones usable as a connection test, because they need nothing known
in advance.

| Product | Path |
|---|---|
| domains | `/api/domains/v1/portfolio` |
| domains | `/api/domains/v1/transfers` |
| domains | `/api/domains/v1/whois` |
| hosting | `/api/hosting/v1/websites` |
| agency-hosting | `/api/agency-hosting/v1/websites` |
| agency-hosting | `/api/agency-hosting/v1/domains` |
| agency-hosting | `/api/agency-hosting/v1/orders` |
| hosting | `/api/hosting/v1/orders` |
| hosting | `/api/hosting/v1/datacenters` |
| vps | `/api/vps/v1/virtual-machines` |
| vps | `/api/vps/v1/templates` |
| vps | `/api/vps/v1/data-centers` |
| billing | `/api/billing/v1/subscriptions` |
| billing | `/api/billing/v1/catalog` |
| billing | `/api/billing/v1/payment-methods` |
| mail | `/api/mail/v1/orders` |

## DNS has none

Every DNS read is scoped to a domain:

```
/api/dns/v1/zones/{domain}
/api/dns/v1/zones/{domain}/validate
/api/dns/v1/snapshots/{domain}
/api/dns/v1/snapshots/{domain}/{snapshotId}
/api/dns/v1/snapshots/{domain}/{snapshotId}/restore
```

`/api/dns/v1/zones` does not exist. Probing it returns 404, which reads as "this
token cannot reach DNS" — a false statement about the customer's account. DNS is
checked against a domain from the portfolio instead, and is deliberately absent
from the probe list.

## Response shapes, as observed

The provider publishes none — its generated types read
`response: any; // Response structure will depend on the API` and its README
carries no example bodies. What follows was observed from a live account on
19 September 2026 and is the only record of it.

### `GET /api/hosting/v1/websites`

```
client_id, created_at, domain, horizons_uuid, is_enabled, order_id,
parent_domain, root_directory, username, vhost_type, website_type
```

Three things that shaped the mapping:

- **There is no `id`.** Identity falls back to `domain`, which is correct.
  `client_id` is the same value on *every* website of an account and `order_id`
  belongs to the order, not the site. Matching either — for instance by taking
  anything ending in `_id` — collapses every website into one row, each sync
  overwriting the last, and leaves an inventory that looks plausible and is
  wrong. `resource-mapping.spec.ts` fails if the candidate list is loosened
  that way.
- **There is no `status`.** There is `is_enabled`, a boolean. The mapping reads
  it as `enabled`/`disabled`, and `false` is a value rather than an absence: a
  disabled site must read disabled, not unknown.
- **There is no expiry.** A website does not expire; the subscription paying
  for it does. Expected fields are therefore declared per kind, so a missing
  expiry on a website is not reported as a mapping gap — a false alarm on a
  diagnostic teaches people to ignore the line where a real gap will appear.

`username` and `root_directory` correspond to `Website.providerUsername` and
`Website.documentRoot`, both internal and never serialized to a customer.

`vhost_type` is one of `main`, `addon`, `subdomain` — verified live across 32
websites. `website_type` is one of `wordpress`, `builder`, `horizons`,
`nodejs`, `other`; `horizons_uuid` was null on every row of a shared-hosting
account, and `username` is null for a website that is not on a hosting account
at all.

**The `client_id` trap, now proven at scale.** Verified live: all 32 websites
on one account carried the *same* `client_id` (one value) and the *same*
`order_id` (one value). Keying on either would have collapsed 32 rows into one.
The earlier note said nine; it is 32, and the shape of the failure is
unchanged.

### `GET /api/domains/v1/portfolio` — verified live

```
id, domain, type, status, created_at, expires_at, verification, folders
```

- `id` is a **number**, not a string. `asText` renders it, so identity works.
- `type` is `domain`, `free_domain` or `free_domain_transfer`. A plan's free
  domain and its free domain transfer are alternatives, and a claimed one may
  linger in the list.
- **The same domain name can appear twice**, under two ids: once as
  `type: free_domain` and once as `type: domain`. Observed. Both are real
  portfolio items, so storing both is correct — identity is the id — but the
  domains page merges by *name*, and two provider rows for one name must fold
  into one row there, not two.
- `expires_at` is **null** for a `free_domain` row. Null is a value here, not a
  mapping gap.
- `status` is a word (`active`, `pending_verification`), and `verification`
  says what a pending registration is waiting for.

### `GET /api/billing/v1/subscriptions` — verified live

```
id, name, status, billing_period, billing_period_unit, currency_code,
total_price, renewal_price, is_auto_renewed, created_at, expires_at,
next_billing_at, upgrade_prices
```

- `id` is a string, `name` is the product (`.COM Domain`, `Premium Web
  Hosting`), `status` is `active` or `non_renewing`. All four target fields
  resolve.
- **Prices are integer minor units.** `89900` with `currency_code: INR` is
  ₹899.00 — the same convention WebEdge uses, so no conversion and no float.
- `billing_period` + `billing_period_unit` is the term (`4` + `year`).
- `upgrade_prices` lists `{ item_price_id, price }` for the plans this
  subscription may move to. Empty for domains.

### `GET /api/vps/v1/virtual-machines` — verified live

A **bare empty array** on an account with no VPS — no wrapper, no meta. This is
the case the connection test has to tell apart from an unreadable answer: the
shape was recognised, so zero is a true count here, and `listOf` returning an
empty array rather than null is what makes that distinction.

### `GET /api/dns/v1/zones/{domain}` — verified live

Records come back **grouped by name and type**, not flat:

```json
[{ "name": "@", "type": "MX", "ttl": 14400,
   "records": [{ "content": "5 mx1...", "is_disabled": false },
               { "content": "10 mx2...", "is_disabled": false }] }]
```

- One entry per `(name, type)` pair, with every value for it in `records`.
  Several entries share `name: "@"` with different types.
- `content` carries the full RDATA: `5 mx1.example.com.` for MX (priority
  included), quoted strings for TXT, a trailing dot on targets.
- `is_disabled` is per value. A disabled value in a set is why the provider's
  own update and delete endpoints answer `409` rather than silently re-enabling
  it.

## Pagination — found by reading the live API

`/api/hosting/v1/websites` answers:

```json
{ "data": [ ... ], "meta": { "current_page": 1, "per_page": 25, "total": 32 } }
```

**25 of 32.** Nothing in the rows says the other seven exist. The sync made one
request per source, so it stored 25 websites, reported success, and the gap was
visible nowhere — an inventory that looks complete and is not, which is the
failure this project treats as worse than an outright error.

`fetchRows` now follows pages until it has `meta.total`, and reports
`truncated` with both counts when the provider serves fewer than it promised.
Products answering with a bare array carry no `meta`, so they make exactly one
request: a null total means "no claim was made", never "there is nothing more".

`test/provider-sync.spec.ts` covers it, and the pagination was reverted to a
single request to watch those tests fail first — they reported
`expected 25 to be 32`, the same numbers the live account produced.

## A product family the package list missed

The connector also exposes **`managed-apps`** (`managed-apps_virtual-machines_list`
and friends), which is absent from the family list below. Treat that list as
what one package version shipped, not as the API's full surface.

## Agency hosting is a separate product, not a flag

`agency-hosting` has its own paths — `/api/agency-hosting/v1/websites`,
`/domains`, `/orders` — distinct from `/api/hosting/v1/...`. An agency account
404s on the shared path and the reverse, which is why the connection test probes
both: the account's own answer decides which product it is, rather than whatever
product family somebody selected on the form.

## Every product family the package ships

`agency-hosting`, `billing`, `dns`, `domains`, `ecommerce`, `horizons`,
`hosting`, `mail`, `reach`, `vps`, `wordpress`. WebEdge models a subset; the
others are listed so nobody re-derives the list to find out whether something
exists.

## Hosting is per account, not flat

Databases, cron jobs and the rest hang off a hosting account username:

```
/api/hosting/v1/accounts/{username}/databases
/api/hosting/v1/accounts/{username}/cron-jobs
```

`/api/hosting/v1/websites` is the flat list; anything below a website needs the
username first. This is also why `Website.providerUsername` exists on the model
and is never serialized to a customer.

## Re-checking this file

```bash
npm pack hostinger-api-mcp@latest
tar -xzf hostinger-api-mcp-*.tgz
grep -o '"path": "[^"]*"' package/src/core/tools/*.js | sort -u
```

Correct this file rather than working around it, and note the package version
that was read.
