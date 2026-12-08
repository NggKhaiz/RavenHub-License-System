---
title: Red-team checklist
description: The manual adversarial checklist for a FoxForge deployment — every attack mapped to its control and the automated test that proves it.
---

Run this checklist against every production deployment. Each row names the
attack, the control that stops it, and the automated test that proves the
control works — if the test is green, the control is in place; the manual
step is confirming it end-to-end on YOUR instance.

## Network surface

| # | Attack | Control | Automated proof |
| --- | --- | --- | --- |
| 1 | Replay a captured validate request | `X-FF-Auth` HMAC over `method\|path\|ts\|nonce\|body`, ±120s window, single-use nonce (TTL 300s) | `test/unit/sign-verify.test.js` · replay header tests |
| 2 | Brute-force keys online | Per-IP failure budget (15/min) + validate rate budget;429 + `Retry-After` | `harden.test.js` “failure budget → 429” |
| 3 | Flood the process | Global + per-IP + per-route limiters, all with `stop()` on shutdown | rate-limit unit tests |
| 4 | Hit unknown `/api/*` paths | Router-scoped auth middleware → uniform 401/404 discipline | `p2.test.js` 404-discipline tests |
| 5 | Smuggle oversized/malformed JSON | Body limits + `entity.parse.failed` → 400, never 500 | `harden.test.js` payload tests |
| 6 | SSRF via admin-configured URL (DAV) | HTTPS-enforced endpoints, loopback-only escape in non-production, probe via DB-loaded config (taint-broken), filename allowlist | CodeQL CWE-918 gate + `dav.test.js` |
| 7 | ReDoS via adversarial path/name | Regex-free linear path join; CodeQL CWE-730 gate | CodeQL + `dav-client.test.js` |

## Key & license layer

| # | Attack | Control | Automated proof |
| --- | --- | --- | --- |
| 8 | Forge a key offline | HMAC-SHA256 checksum in its own domain, timing-safe compare | `keyfmt` tests · Go `ffkey` parity tests |
| 9 | Replay an old activation grant | FF1 envelope: ECDH P-256 + HKDF + AEAD, single-use server nonce (persistent replay cache) | handshake tests · `NONCE_REUSED` |
| 10 | Tamper the grant payload | ECDSA over `FF1\|license-res\|<canonical>` — one flipped byte fails | envelope/sign tests (Node ↔ Go ↔ Swift parity) |
| 11 | Roll back the CRL | Monotonic sequence — lower `seq` rejected | Go `crl_test.go` anti-rollback |
| 12 | Steal a rotated salt | Dual-window rotation: old salt verifies only until `retire_at` | Go `rotate_test.go` dual-window tests |
| 13 | Swap devices past the limit | `max_devices` slots, first-come bind, fail-closed on full | device-limit tests |
| 14 | Keyless abuse (policy off) | Default `off` → 403; fingerprint/first-run grants signed + audited + rate-budgeted | `keyless.test.js` 9/9 |

## Data & admin layer

| # | Attack | Control | Automated proof |
| --- | --- | --- | --- |
| 15 | Read secrets from a stolen DB | AES-256-GCM at rest under the machine key; DAV config additionally FFENC2-wrapped (scrypt N=2¹⁵) | `enc.test.js` |
| 16 | Exfiltrate secrets via backup | Sealed secrets file + instance master pair must travel together; a foreign pair is rejected on restore | `backup.test.js` |
| 17 | Tamper the audit chain | HMAC-linked entries — edit one row and `audit/verify` breaks | audit verify tests |
| 18 | Session theft / CSRF | Short-lived JWT, strict Origin checks on state changes, `httpOnly` cookies where used | auth middleware tests |
| 19 | Privilege escalation via routes | JWT required on every admin route; keyless toggle behind JWT + audit | route guard tests |
| 20 | Timing side-channels on secrets | Constant-time compares for checksums, HMACs, and audit verification | `timingEqual` usage + Go `hmac.Equal` |

## Deployment posture (manual, per instance)

- [ ] TLS terminated with a valid certificate; HTTP→HTTPS redirect on.
- [ ] `NODE_ENV=production` (disables loopback-HTTP escapes, tightens cookies).
- [ ] Keyring/`DATA_DIR` permissions `700`, files `600`.
- [ ] `npm audit --omit=dev` = 0 on the deployed commit.
- [ ] Backups restored once into a scratch instance (prove the pair works).
- [ ] Admin password unique + 2FA enrolled; old bootstrap tokens rotated.
- [ ] DAV endpoint pinned (`pinSha256`) if the CA is not publicly trusted.
- [ ] Reverse proxy rate limits in front of the app (defense in depth).
- [ ] Release binaries verified against `SHA256SUMS` before install
      (`foxforge update` does this automatically and fails closed).
