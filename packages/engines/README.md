# packages/engines —4 engine protect

Mỗi ngôn ngữ1 thư mục — cùng hợp đồng: **input source → output đã protect
(chạy được) + parity guard**. Profile: `lite` · `standard` · `max`
(max = license-gate + payload wrap).

## Các engine

| Thư mục | Đường | Ghi chú |
|---|---|---|
| `lua/` | **hot path** | parser→printer→transforms→**VM BST dispatch** · checksum envelope + watermark + limbo · string keystream · const5-shape+hex · junk range-fact guards · parity guard · profile max: `_G._FF_LIC` + payload wrap |
| `node/` | esbuild + javascript-obfuscator + bytenode (`.jsc`) | build server-side |
| `go/` | garble (shelling toolchain khách) | thiếu `go` → **không emit binary** (fail-closed) |
| `rust/` | cargo CFG obf | thiếu `cargo` → fail-closed `os.Exit(3)` |

## Lua engine (`lua/src/`)

```
lexer → parser → printer        (roundtrip,5.1-floor output)
transforms/  strings · const · junk · rename · cff · envelope · hardening
vm/          emit (BST dispatch + per-fn salt + K-pool) · run
protect.js   pipeline theo profile — entry duy nhất
runner.js    fengari oracle (equivalence tests)
```

**Hợp đồng fuzz** (`test/fuzz/run.mjs` target `luaprotect`): allowed fail
chỉ `LUA_INPUT_SYNTAX` · same-seed byte-identical · parse lại được ·
self-host `seed^0x55aa` ·3 profile.

## Test

`test/integration/p4.test.js` (roundtrip + equivalence + VM + license) ·
`lua-hardening.test.js` · `test/unit/lua-maxshapes.test.js` · fuzz5×10.

Docs: [`../docs/PLAN-OBF-MAX.md`](../docs/PLAN-OBF-MAX.md) ·
[`../docs/PLAN-MAX-HARDEN.md`](../docs/PLAN-MAX-HARDEN.md).
