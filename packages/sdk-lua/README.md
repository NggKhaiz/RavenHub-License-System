# packages/sdk-lua — Lua/LuaU SDK

Runtime license cho client Lua/LuaU (Roblox/Luau · OpenResty · FiveM …):
file `ff.lua` tự chứa, **zero dependency**, chạy được cả5.1/5.3/Luau.

## Tính năng

- Handshake FF1 với server (HTTP) — profile online/offline theo license.
- Cache **FFC2 Encrypt-then-MAC** (IV SIV-style → chặn two-time pad),
  wipe ngay khi tag fail.
- **Lockout**3 tag-fail/60s → `LOCKED` (brute-force cache không có cửa).
- Offline-grant **không** xóa counter (anti-rollback).
- HWID-bind · hết hạn/giảm quyền fail-closed.

## Dùng

```lua
local FF = require("ff")            -- hoặc load từ artifact đã protect
FF.init({ server = "...", slug = "..." })
local ok = FF.validate(KEY, HWID)
```

## Test

`test/integration/p4.test.js` (SDK-lua section) · equivalence qua fengari ·
fuzz target `luaprotect` cover cả SDK-side.

Docs: [SDK & CLI](https://nggkhaiz.github.io/RavenHub-License-System/sdk/) ·
[`../SECURITY.md`](../SECURITY.md) (§ SDK-lua cache).
