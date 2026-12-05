---
title: Error codes
description: The uniform {"error":"CODE"} contract — every failure code the server can return.
---

Every failure is a uniform body: `{"error":"CODE"}`. Messages never carry
stack traces, SQL, or secrets.

| Code (HTTP) | Meaning |
|---|---|
| `INVALID_FORMAT` (400) | Malformed field, unknown app, bad key shape |
| `INVALID_ARGUMENT` (400) | Value out of range (CRM whitelist validation) |
| `WEAK_PASSWORD` (400) | Password shorter than 10 characters |
| `INVALID_KEY` (400) | Key format fine, license does not exist |
| `HMAC_CHECK_FAILED` (400) | Checksum mismatch — tampered key |
| `EXPIRED` (400) | License past its expiry timestamp |
| `DEVICE_LIMIT` (400) | All device slots bound |
| `NONCE_REUSED` (400) | Handshake replay attempt |
| `LICENSE_SUSPENDED` `LICENSE_DISABLED` `LICENSE_REVOKED` (400) | Admin changed key status |
| `AEAD_AUTH_FAILED` `INVALID_SIGNATURE` `ENVELOPE_VERSION` (400) | Crypto layer refused the message |
| `KID_MISMATCH` `PURPOSE_MISMATCH` `KEY_MISMATCH` (400) | Envelope targeted the wrong key or purpose |
| `UNAUTHORIZED` (401) | Missing or expired JWT, or wrong current password |
| `TOTP_INVALID` (401) | Wrong or expired 2FA code |
| `ORIGIN_REJECTED` (403) | State-changing request from a foreign origin |
| `SETUP_LOCKED` (403) | Bootstrap called while admins already exist |
| `NOT_FOUND` (404) | Resource does not exist |
| `RATE_LIMITED` `QUEUE_FULL` (429) | Rate budget or build queue full — see `Retry-After` |
| `INTERNAL` (500) | Unexpected error; details logged server-side only |

> **Clients should switch on the code.** The code is the contract. The
> human message (when any) exists for operators reading server logs,
> never for end-user display.
