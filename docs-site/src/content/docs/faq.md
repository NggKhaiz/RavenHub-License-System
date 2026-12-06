---
title: FAQ
description: Short answers on licensing, key formats, offline behavior, data on the free plan, and what FOXFORGE does not do.
---

## Is there a free tier / what does it cost?

The **server is0-cost by design** (Render free + GitHub Pages + GitHub
Actions). You pay nothing until you outgrow the free plan; see
[Deploy](https://github.com/NggKhaiz/RavenHub-License-System/blob/main/docs/DEPLOY.md)
for the exact limits (ephemeral disk, spin-down, backup flow).

## What happens to my data when I redeploy on Render free?

The filesystem is **ephemeral**: every redeploy factory-resets SQLite,
sealed secrets and audit history. Always **Download backup before
deploying, Restore after** (Panel → Settings → Backup & restore). The
restore validates the whole bundle and restarts the server on the old
data.

## Which key format do clients get?

Two formats share one server:

| Version | Shape | Check |
|---|---|---|
| v1 | `FOX-XXXXXXXX-XXXX` |8-hex checksum (compat) |
| **v2** | `FOX-XXXXXXXXXXXXXXXX-XXXXXXXXXXXXXXXX` | **16-hex HMAC check** (default for new keys) |

Both pass `precheck` offline; v2 resists brute-force probing harder
(domain-separated HMAC,128-bit filter).

## Do licenses work offline?

Layered, fail-closed:

1. **Local precheck**: format + HMAC, zero network, throttles guessing.
2. **Offline cache**: AES/FFC2 encrypted, HWID-bound, rollback-protected;
   tamper wipes it and counts toward a lockout.
3. **Full handshake**: ECDH + AEAD + ECDSA against the server.

Without a prior online grant, a cache miss returns
`TRANSPORT_REQUIRED`; offline grants are never silent.

## Can I self-host somewhere else?

Yes: it is plain Node (SQLite file, no external services). `npm install
&& npm start` anywhere Node20+/22 runs. Docker image and `render.yaml`
are provided.

A single-binary **Go port** (`server-go/`, `Dockerfile.go`) implements the
same API with ~15MB resident memory instead of ~117MB — same env vars,
same `/api/health`, same backup bundles, so you can switch runtimes in
place. It is optional: Node remains the reference implementation.

## Does the admin panel support multiple admins / roles?

One bootstrap admin (single-operator model). Federation **nodes** are
separate limited principals, bound to one app, revocable via
`DELETE /api/federation/nodes/:id`.

## What is the audit chain?

Every security-relevant action appends to an **HMAC-keyed hash chain**
(derived from your instance secret). Anyone with DB write access but
without your secrets cannot rewrite history. `GET /api/audit/verify`
walks the whole chain and reports the first broken row.

## Which expiry types exist?

`monthly` · `yearly` · `lifetime` (see `POST /api/keys/generate`). Times
are epoch-ms; validation treats `exp == now` as **expired** (RFC-style
strictness).
