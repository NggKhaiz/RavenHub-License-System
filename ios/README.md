# ios/ — RavenHubCore (Swift SDK)

Swift Package bảo vệ license cho app iOS/macOS: **verify offline** trên
device, fail-closed khi tamper, XOR strings (không để plaintext trong
binary), envelope chặt.

## Thành phần

| Đường | Vai trò |
|---|---|
| `RavenHubCore/Sources/.../Protection.swift` | core: verify · gates · XOR string decode |
| `RavenHubCore/Sources/.../License*.swift` | key/license model + CRL |
| `RavenHubCore/Tests/` |9+ test (verify · tamper · strict mode) |
| `fixtures/` | fixture sinh từ `packages/core` (cross-language contract) |

## Test

```bash
swift test       # cần Xcode — CI chạy mỗi PR (job `ios`, macOS runner)
```

KAT cross-check: fixture do core (JS) sinh → Swift verify cùng bytes —
khác bytes = bug contract.

## Doc

[`../docs/IOS.md`](../docs/IOS.md) (setup · API · anti-tamper) ·
[public iOS page](https://nggkhaiz.github.io/RavenHub-License-System/ios/).
