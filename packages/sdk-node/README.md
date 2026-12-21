# packages/sdk-node — Node SDK

Client runtime cho Node/Bun: gọi handshake + validate FF1, cache licence
**AEAD AES-256-GCM** HWID-bound (AAD slug+path), rollback-safe
(overwrite-before-unlink), tự wipe khi tag fail.

## Cấu trúc (`src/`)

| File | Vai trò |
|---|---|
| `index.js` | API chính: init/validate + lifecycle |
| `cache.js` | file cache AEAD · TTL · wipe-on-tamper |
| `hwid.js` | fingerprint thiết bị (stable, không PII) |
| `cfgmac.js` | `cfgMac` (HKDF checkSalt) — patch1 field → `CONFIG_TAMPERED` |

## Dùng

```js
import { createClient } from './packages/sdk-node/src/index.js';
// init(server, slug) → handshake → validate(key, hwid) fail-closed
```

## Test

`test/integration/p3.test.js` · `phase2*.test.js` (cache keystream
SIV-style, lockout) · fuzz targets `aead/ecdh`.

Docs: [SDK & CLI](https://nggkhaiz.github.io/RavenHub-License-System/sdk/) ·
[protocol](https://nggkhaiz.github.io/RavenHub-License-System/protocol/).
