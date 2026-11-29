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

## Server-side integration

```bash
npm install
npm start          # SQLite, no external services
```

All SDKs share one envelope, so a single license server covers every
product you ship. Server-side validation cost stays in single-digit
milliseconds under load (budgets are re-proven by `npm run test:load`).
