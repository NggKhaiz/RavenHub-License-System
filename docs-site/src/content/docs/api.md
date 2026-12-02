---
title: API reference
description: Every route the server exposes — validation, authentication, apps and keys, CRM, federation, builds and audit.
---

All bodies are JSON. State-changing requests must send an `Origin` header
matching the server origin or they are refused with `403 ORIGIN_REJECTED`.
Admin routes require `Authorization: Bearer <JWT>`.

## Validation (public)

| Method & path | Purpose |
|---|---|
| `POST /api/v1/validate` | Plaintext fallback validation |
| `POST /api/v1/handshake/init` | Step 1: start the FF1 handshake |
| `POST /api/v1/handshake/verify` | Step 2: open the box, issue the signed license |
| `GET /api/v1/public-key/:slug` | Pinned ECDSA public key (safe to expose) |

### Request and response for POST /api/v1/validate

```json
{ "slug": "my-app", "key": "FOX-...-...", "hwid": "<64 hex chars>" }
```

```json
{
  "valid": true,
  "payload": {
    "key": "FOX-...-...",
    "hwid": "<64 hex chars>",
    "app": "my-app",
    "exp": 1799999999999,
    "iat": 1795000000000,
    "ttlHours": 168,
    "v": 1
  },
  "signature": "<base64 ECDSA P-256/SHA-256>",
  "pub": "<MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgA...>"
}
```

The `signature` covers **exactly the `payload` object above** — verify it
with the app public key (`pub`) over the payload as received:

```js
verify(pub, "license-res", payload, signature) // ← payload, verbatim
```

Failure responses are uniform: `{"error":"CODE"}` with the matching
status. Brute-force attempts are additionally charged to a per-IP failure
budget (15 per minute) that returns `429 RATE_LIMITED` with `Retry-After`.

## Authentication (JWT admin)

| Method & path | Purpose |
|---|---|
| `POST /api/auth/bootstrap` | Create the first admin (only while zero admins exist) |
| `POST /api/auth/login` | Password login, optional `totp` code |
| `POST /api/auth/refresh` | Rotate the refresh cookie (HttpOnly, SameSite=Strict) |
| `POST /api/auth/logout` | Revoke the current refresh session |
| `GET /api/auth/me` | Username and 2FA state |
| `POST /api/auth/password` | Rotate password; revokes every refresh session |
| `POST /api/auth/totp/setup` | Start RFC 6238 enrollment (secret + otpauth URI) |
| `POST /api/auth/totp/enable` | Confirm a live code, enable 2FA |

## Apps and keys

| Method & path | Purpose |
|---|---|
| `GET /api/apps` | List applications |
| `POST /api/apps` | Create app (slug, prefix, per-app salts and ECDSA keys) |
| `GET /api/apps/:slug/bundle-config` | Embedded config for CLI protect (MAC'd) |
| `GET /api/keys` | List keys (`?app=` filter, `?limit=` up to 500) |
| `POST /api/keys/generate` | Issue keys: `{slug, expiry, maxDevices, count, note, customerId}` |
| `POST /api/keys/:id/status` | `{status: active, suspended or revoked}` |
| `POST /api/keys/:id/reset-hwid` | Clear bound device slots |
| `PATCH /api/keys/:id/customer` | `{customerId: id or null}` link or unlink |
| `GET /api/stats` | Platform counters (keys, validations 24h, builds, federation) |

Expiries: `hourly`, `daily`, `weekly`, `monthly`, `lifetime`. `count` is
capped at 100 per call, `maxDevices` at 64.

## CRM and CEO

| Method & path | Purpose |
|---|---|
| `GET /api/customers` | List customers (`?q=` search, `?limit=`) |
| `POST /api/customers` | Create `{name, email, company, status, notes}` |
| `GET /api/customers/:id` | Customer with deals and linked licenses |
| `PATCH /api/customers/:id` | Whitelisted update (unknown fields dropped) |
| `DELETE /api/customers/:id` | Unlink licenses (keys survive), then delete |
| `POST /api/customers/:id/deals` | `{title, amountCents, currency}` — integer cents |
| `PATCH /api/deals/:id` | `{status: open, won or lost}` |
| `GET /api/ceo` | Executive snapshot: revenue, pipeline, customers, licenses, health, audit verify |

## Federation and builds

| Method & path | Purpose |
|---|---|
| `POST /api/federation/nodes` | Register a node `{slug, name}` → `{id, secret}` (shown once) |
| `GET /api/federation/nodes` | List nodes with last pull time |
| `POST /api/federation/pull` | Node batch pull (HMAC-authenticated, batched sync) |
| `POST /api/builds` | Queue a server build (never blocks validation) |
| `GET /api/builds/:id` | Build status |
| `GET /api/builds/:id/artifact` | Download the protected artifact |

## Audit reads

| Method & path | Purpose |
|---|---|
| `GET /api/audit` | Recent entries (`?limit=` up to 500) |
| `GET /api/audit/verify` | Re-hash the whole chain, `{ok, checked, brokenAt}` |
