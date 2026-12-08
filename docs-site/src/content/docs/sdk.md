---
title: SDK & CLI
description: Client order of trust, the foxforge protect CLI, supported runtimes and server-side integration.
---

The Node SDK is embedded into protected artifacts by the engine. Order of
trust inside the client:

1. **Local key format + HMAC precheck**: zero network, anti brute-force.
2. **Offline encrypted cache**: rollback-protected, HWID-bound.
3. **Full FF1 handshake**: ECDH + AEAD + ECDSA per-app key.

## CLI quickstart

Protect a file locally (the default build path, nothing uploads):

```bash
foxforge protect ./src/main.lua --lang luau --profile standard

# profiles: lite | standard | extreme
# the config block injected at protect time:
#   { v:1, slug, apiBase, checkSalt, hwidSalt, publicKey, keyPrefix }
```

The injected config carries its own MAC: patch the shipped values and
startup refuses to run.

## Supported runtimes

| Runtime | Engine | Notes |
|---|---|---|
| Luau / Lua | Native protect engine | Roblox HttpService speaks `/api/v1` |
| Node.js | esbuild + obfuscation + bytecode | Bun primary, Node 20 floor |
| Go | garble | Fail-closed when toolchain missing |
| Rust | CFG-aware obfuscation | Fail-closed when toolchain missing |

## Code examples

Copy-paste runnable clients live in [`examples/`](https://github.com/NggKhaiz/RavenHub-License-System/tree/main/examples)
— one per runtime, each with `--help`:

| Language | File | Verified by |
|---|---|---|
| Node.js | `examples/node/license-check.mjs` | runs against a live server in CI |
| Lua / Luau | `examples/lua/license-check.lua` | Roblox `HttpService` shape, flow-tested in CI |
| Go | `examples/go/license-check.go` | compiled + `--help` in CI (stdlib only) |
| Rust | `examples/rust/license-check.rs` | bare `rustc`, no crates — CI |

All four speak the same `POST /api/v1/validate` contract and exit
`0` licensed / `1` not licensed / `2` usage-or-server error.

## Server-side integration

```bash
npm install
npm start          # SQLite, no external services
```

All SDKs share one envelope, so a single license server covers every
product you ship. Server-side validation cost stays in single-digit
milliseconds under load (budgets are re-proven by `npm run test:load`).

## Offline cache hardening (P8.8 / I4)

A client that caches a verified grant must make replay expensive:

- **Grace window ≤ 72h** — a cached grant is usable offline for at most
  three days; after that the client refuses and re-contacts the server.
  Never extend the window client-side: the server's `exp` is authoritative.
- **Monotonic counter** — store the highest `iat`/`seq` seen per app and
  reject any grant with a lower value (rollback protection: an attacker
  replaying an older, still-unexpired bundle gets a hard fail).
- **Tamper binding** — persist `{payload, signature}` verbatim; re-verify
  the signature on every load, never trust a deserialized `valid: true`.
- **Swift parity** — `RavenHubCore` implements the same rules: the offline
  check order is signature → expiry → app → device, fail-closed at each
  step, with the counter stored in the app's Keychain/UserDefaults next to
  the grant.
