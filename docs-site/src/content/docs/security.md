---
title: Security model
description: Threat model, secrets at rest, key format integrity, replay defense, admin surface, audit chain and artifact defense.
---

**Threat model:** a motivated cracker holding your binary and your
database. The full twelve-layer list, key schedules and abuse cases live
in
[SECURITY.md](https://github.com/NggKhaiz/RavenHub-License-System/blob/HEAD/SECURITY.md)
on GitHub. The short version:

## Secrets at rest

Database fields are encrypted with AES-256-GCM under a machine key that
never leaves the host. A missing keyring fails closed, never open.

## Key format integrity

Every key carries an HMAC checksum computed in its own domain. One flipped
character fails precheck before any network call or database lookup.

## Replay and brute force

- Single-use nonces, persisted, so a restart does not reset the replay cache.
- A validation failure budget of 15 failed keys per minute per IP makes
  online guessing expensive by design.

## Admin surface

- JWT access tokens with short TTL plus rotating HttpOnly refresh cookies
  (SameSite=Strict, Secure in production).
- Strict Origin checks on every state-changing request.
- Per-route rate limits on authentication, admin and validation traffic.
- Password rotation revokes every refresh session for the account.
- Uniform error bodies that leak nothing.

## Audit chain

Each audit row embeds the HMAC of the previous row, keyed with a
server-held secret. An attacker who only has the database cannot recompute
history; editing one row breaks `GET /api/audit/verify`, which the CEO
dashboard re-runs on every load.

## Artifact defense

The config embedded into protected artifacts carries its own MAC. Patch
the shipped values and the artifact refuses to start.

## Reporting

Open an issue on
[GitHub](https://github.com/NggKhaiz/RavenHub-License-System) with the
label `security`. Do not disclose exploitable details publicly before a
fix ships.
