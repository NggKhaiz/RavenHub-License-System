---
title: Keyless modes
description: Local-only CLI mode and the per-app server keyless policy — off, fingerprint, first-run — with endpoints, guarantees and audit behavior.
---

Keyless comes in two independent flavors: the **CLI local mode** (no account
on your machine) and the **server policy** (no typed key on the device).
Both default to off/absent — nothing activates without an explicit choice.

## CLI local mode

```bash
foxforge keyless     # mark this machine local-only
foxforge             # banner shows: keyless · local-only
```

- No `creds.json` → the CLI infers local mode automatically.
- Commands that require an account (`keys`, `sync`, `publish`) print a clear
  “keyless: cần login” notice instead of crashing or exiting red.
- `foxforge.json` may pin `"mode": "keyless" | "online"`; default is inferred.

## Server policy (per app)

An admin flips one field per app — every change is written to the tamper-
evident audit chain:

```http
POST /api/apps/<slug>/keyless     { "mode": "off" | "fingerprint" | "first-run" }
```

| Mode | What the device does | Guarantee |
| --- | --- | --- |
| `off` (default) | `POST /api/v1/keyless` → **403 FORBIDDEN** | Fail-closed: no policy, no grant. |
| `fingerprint` | Activates with its HWID only — the device *is* the key. | Deterministic per-device key, HMAC-checksum valid, 1 device per row, monthly expiry, fully signed. |
| `first-run` | First activation must use a real license key; afterwards HWID-only re-grants. | The key binds the machine once; every later grant reuses that binding and is audited. |

### Endpoint

```http
POST /api/v1/keyless
{ "slug": "myapp", "hwid": "<64 hex chars>" }

→ 200 { "valid": true, "payload": {…}, "signature": "…", "pub": "…" }
→ 403 { "error": "FORBIDDEN" }     # policy off / first-run not yet bound
→ 400 { "error": "…" }             # bad hwid, unknown/expired grant, rate limited
```

The response is the same signed shape as `/api/v1/validate`, so any verifier
works unchanged — including the offline [iOS verifier](../ios/) and the Node
SDK. Failed attempts count against the validation-failure rate budget.

### Audit

| Event | When |
| --- | --- |
| `app.keyless` | Admin toggles the policy (old → new mode recorded). |
| `license.keyless-fingerprint` | First grant for a device (full HWID hashed in the entry). |
| `license.keyless-fingerprint` | Subsequent grants (deferred client audit). |
| `license.keyless-first-run` | HWID-only re-grant under `first-run`. |
| `license.keyless-first-run-blocked` | Attempt without a prior key activation. |
| `license.keyless-rejected` | Any attempt while the policy is `off`. |

## Recommendation

- Public/trial apps → `fingerprint` (zero friction, device-bound, audited).
- Paid apps → `first-run` (one real key purchase, then seamless renewals).
- Everything else → leave `off`.
