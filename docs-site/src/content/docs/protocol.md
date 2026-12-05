---
title: FF1 protocol
description: The FF1 two-step handshake — init, verify and the signed response, message by message.
---

FF1 is a two-step handshake plus a signed response. Every message is
versioned, every key is HMAC-checked before any state is allocated, and
every failure is fail-closed.

## Flow

### 1. INIT: `client → {v, slug, clientPub}`

The server picks an ephemeral P-256 key, derives directional keys with
HKDF, and returns `{nonce, serverPub, authSig}` where `authSig` is the
server identity over the transcript.

### 2. VERIFY: `client → {nonce, box}`

`box` is AES-256-GCM under `kC2S` (AAD = `FF1|nonce|c2s`). The server
opens it, then runs, in order:

1. HMAC key precheck (offline, no allocation on failure),
2. license status, expiry and device-slot checks,
3. nonce consumption (single-use, survives restart),
4. hardware ID binding for new slots,
5. ECDSA signature over the license envelope with the per-app key,
6. AES-256-GCM seal of the response under `kS2C`.

### 3. RESPONSE: `server → {box, kid}`

The client verifies `kid` against the pinned public key fetched from
`GET /api/v1/public-key/:slug`. If the pin does not match, the response is
discarded.

## Plaintext fallback

`POST /api/v1/validate` is the fallback for TLS-terminated deployments and
legacy SDKs. It still runs the HMAC precheck, all license checks and the
ECDSA signature; only the envelope wrapping differs.

> **Fail-closed everywhere.** A wrong bit at any gate ends the request.
> The server never returns a partial grant, and error bodies never
> describe which internal check failed beyond the public code.

## Cost

Measured on the reference hardware (see `test/bench/`):

| Stage | Cost |
|---|---|
| HMAC key precheck | ~3 µs |
| Full handshake (ECDH + HKDF + AEAD + HMAC + ECDSA) | ~0.3 ms |
| End-to-end HTTP validation, sequential p50 | ~1.5 ms |
