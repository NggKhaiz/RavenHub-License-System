# packages/core — FF1 crypto core

Trái tim cryptographic của FOXFORGE: **zero external dependency** — chỉ
`node:crypto` (HMAC · HKDF · ECDH P-256 · ECDSA · AES-256-GCM).

## Nội dung

| Module (src/) | Vai trò |
|---|---|
| handshake | `handshake/init · verify` — eph key + nonce + sig, challenge-response |
| envelope | bọc/giải payload có MAC — fail-closed khi tag sai |
| key format | CHK8 (v1 compat) + **CHK16** (v2, domain `FF1\|keycheck2`, filter128-bit) |
| canonical | JSON chuẩn hóa (key-order independent) — dùng cho audit chain + signing |
| errors | `RavenError` với code ổn định (mọi layer trả code, không message thô) |

## Dùng

```js
import { ... } from '../packages/core/src/index.js';   // trong repo
```

SDK/CLI/server đều import từ đây — **thay đổi API core = thay đổi
protocol** → phải kèm test cross-language (fixture do core sinh, Swift/Go
verify cùng bytes).

## Test

`test/unit/core.test.js` · `enc.test.js` · `sign-verify.test.js` ·
integration `p1/p2/harden` — KAT + equivalence + fuzz target
(`canonical/keyfmt/envelope/ecdsa/aead/ecdh`).

Docs: [protocol](https://nggkhaiz.github.io/RavenHub-License-System/protocol/) ·
[`../SECURITY.md`](../SECURITY.md).
