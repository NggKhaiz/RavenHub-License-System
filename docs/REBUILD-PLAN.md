# FOXFORGE REBUILD PLAN v2.0 — Kế hoạch làm lại (cập nhật theo yêu cầu mới)

> Trạng thái: **✅ COMPLETED (P0–P7)** — kế hoạch tiếp theo: [`ROADMAP.md`](ROADMAP.md)
> Branch: `arena/9b2e8e67-ravenhub-license-system`
> Brand: **FOXFORGE** (tác giả: `its.fox_`) · Repo: NggKhaiz/RavenHub-License-System
> Nguyên tắc bất biến: **BẢO MẬT TỐI ĐA → HIỆU SUẤT TỐI ƯU → 0đ hạ tầng → UI chuyên nghiệp**

---

## 0. Thay đổi so với v1.0 (yêu cầu mới của chủ sở hữu)

| # | Yêu cầu | Quyết định |
|---|---|---|
| 1 | Tối đa hóa hiệu suất, **benchmark tự quyết** | ✅ Đã benchmark 3 runtime — kết quả §2. Chọn **Bun primary** |
| 2 | Ngôn ngữ tập trung: **Lua/LuaU, Rust, Go, Node.js** | ✅ 4 engine trọng tâm, còn lại thêm sau |
| 3 | Được code lại bằng Rust/Go/Zig tùy tôi | ✅ Kết luận benchmark: **không** thay crypto bằng Zig std (chậm hơn BoringSSL); **Zig = native accelerator** ở chỗ bench chứng minh thắng (§2.3) |
| 4 | UI: **TUI hoặc CLI**, professional, basic nhưng chỉn chu | ✅ CLI `foxforge` + TUI interactive (§4) |
| 5 | Tên theo phong cách fox | ✅ **FOXFORGE** (fox + forge — rèn giáp cho code) |
| 6 | Tự tạo icon/logo/stats | ✅ Logo mark (§5), stats panel ở P6 |
| 7 | Tham khảo vô vàn repo obf/deobf | ✅ Đã nghiên cứu — tổng hợp thành thiết kế chống-devirt §3 |
| 8 | Tự tạo cơ chế an toàn riêng, free | ✅ Các cơ chế mới §3.3 |
| 9 | Debug kỹ, mọi bug loại trừ được | ✅ Kỷ luật §7 |

---

## 1. Kiến trúc tổng (giữ nguyên tinh thần v1, cập nhật runtime)

```
┌──────────────────────────────────────────────────────────────────┐
│              FOXFORGE CENTRAL (web app — MODE=central)           │
│   Runtime: Bun (fallback Node ≥20) · SQLite WAL · 0đ            │
│   ┌─────────┐ ┌───────────┐ ┌────────────┐ ┌──────────────────┐  │
│   │ REST API│ │ Build     │ │ Federation │ │ Web Panel (stats)│  │
│   │ validate│ │ Queue     │ │ Hub        │ │ CSP strict       │  │
│   │ +auth   │ │ (opt-in)  │ │ (nodes)    │ │ self-host assets │  │
│   └─────────┘ └───────────┘ └────────────┘ └──────────────────┘  │
│   rate-limit 3 lớp · audit hash-chain · per-app ECDSA keypair   │
└──────────────▲──────────────────────────────▲────────────────────┘
               │ sync batch (outbound)        │
    ┌──────────┴───────────┐      ┌───────────┴────────────────────┐
    │ SELF-HOST NODE       │      │ APP ĐƯỢC BÁO VỆ                │
    │ (khách tự host,      │◄─────│ validate 100% tại edge         │
    │  MODE=node)          │      │ (qua node hoặc central)        │
    └──────────────────────┘      └────────────────────────────────┘

    CLI/TUI `foxforge` (máy khách dev): protect · keys · login · build --remote
    Engines: node(full) · lua/luau(full) · go(garble wrapper) · rust(cargo wrapper)
```

**Không bao giờ quá tải** (giữ v1) + ràng buộc perf mới: xem §2.4.

---

## 2. Benchmark & quyết định stack (số liệu thật, sandbox 2 core / 3.8GB)

### 2.1 Hot-path licence (`test/bench/hotpath.mjs` + `hotpath.zig`, N=2000)

| Thành phần | Node 22 (OpenSSL) | **Bun 1.4 (BoringSSL)** | Zig 0.17 std |
|---|---|---|---|
| ECDSA P-256 sign+verify | 206.4 µs | **119.5 µs** | 385.9 µs |
| ECDH (ephemeral+shared) | 134.2 µs | **100.8 µs** | 161.2 µs |
| HKDF-SHA256 | 14.2 µs | **2.5 µs** | 0.7 µs |
| AES-256-GCM seal+open 512B | 25.3 µs | **8.6 µs** | 2.1 µs |
| HMAC precheck | 4.1 µs | **3.0 µs** | — |
| **FULL handshake** | 447.7 µs (2.234 ops/s) | **256.6 µs (3.897 ops/s)** | ~550 µs |

### 2.2 SQLite (`test/bench/sqlite_bench.mjs`, in-memory, 5000 rows)

| | Node + better-sqlite3 | **bun:sqlite** |
|---|---|---|
| insert | 329K/s | **425K/s** |
| select | 569K/s | **744K/s** |

### 2.3 Kết luận (evidence-based)
1. **Bun thắng toàn diện** ở hot-path (1.75× Node ở full handshake) → **runtime primary = Bun**
2. **Zig std crypto THUA BoringSSL** ở P-256 (P-256 software, không asm) → **không** viết lại crypto bằng Zig
3. Zig vẫn giữ chỗ ở: module native tăng tốc transform CPU-heavy (AES/HKDF zig nhanh 3–14×), **bridge binary** Lua (static, 0 dependency) — chỉ thêm khi bench chứng minh thắng ở đúng chỗ đó
4. **Node ≥20 = floor tương thích** (cùng code JS chạy được cả 2 → test BOTH trong CI)
5. Go/Rust engine: shell ra toolchain của khách (`garble`, `cargo`) — không cần cài trong sandbox/server
6. Ngân sách perf: full handshake ≤ 300 µs/server-core · API p95 ≤ 5ms · build queue không bao giờ block validate · memory server ≤ 120MB steady-state (Render free 512MB)

### 2.4 Z-config (môi trường)
- Dev/CI: `node` hoặc `bun` bất kỳ · Prod Docker: `oven/bun:1-alpine` · Render: `BUN_INSTALL` detection hoặc Node fallback
- `npm start` (node) LUÔN hoạt động — không hard-require bun

---

## 3. Thiết kế chống reverse ENGINE (nghiên cứu obf + deobf GitHub)

### 3.1 Tóm tắt nghiên cứu (các repo đã đọc)
**Obf bên địch (đối thủ tham khảo):** Eatfuscator (VM+LZSS+lazy-const), Obscura (rename/string/const/deadcode, verify bằng Luau parser thật), Lua-Obfuscation (polymorphic opcodes), Vault-Obfuscator (VM), Prometheus (AST CF-flatten), garble (Go: literal+identifier+positions), javascript-obfuscator (string array, CFF, self-defending).

**Deobf bên địch (các công cụ phải sống sót):**
- `Prometheus-Deobfuscator` — phát hiện PHASE_BOUNDARY, cấu trúc VM, đảo CF, giải string hybrid
- `Deobfuscator-Luraph-V15` — **5 stage**: AST-hook dispatcher → sandbox mô phỏng offline → REPL giải mã constants → CFG/SSA lifting → đặt tên lại
- `jsdeob` / `deobfuscate-js` / `js-deobfuscator` — **chạy decoder trong sandbox** để resolve string array; unflatten `while(true){switch(order[i++])}` (pipe-delimited + arithmetic state machine); constant folding; strip anti-debug

### 3.2 Bài học → quy tắc thiết kế FoxForge engine (4 ngôn ngữ)

| Kỹ thuật deobf đang phổ biến | Quy tắc FoxForge (không được dùng / phải đối trọng) |
|---|---|
| Chạy decoder string-array trong sandbox → ra plaintext | **Cấm pattern string-array + decoder function kinh điển.** Dùng *lazy decode gắn runtime-state*: chuỗi chỉ giải được khi có giá trị chỉ có lúc chạy thật (env-derived, callback-derived), static analyzer không mô phỏng được |
| Unflatten `while/switch(order\|…)` và state-machine tuyến tính | **Cấm dispatcher pipe/arith tuyến tính.** Dùng CFG bất khả quy (irreducible) + opaque predicate dữ liệu + state transition phụ thuộc vào dữ liệu runtime |
| Constant folding biểu tượng | Const **không được là hằng biểu tượng** — derive từ runtime (consistency-check: fold vẫn đúng nhưng chỉ lộ dạng đã trộn); quan trọng: semantic phải giữ 100% |
| AST-hook closure maker + sandbox chạy thử để trace | **Anti-instrumentation**: phát hiện `debug.sethook`/hook runner → decoy behavior + trap; mỗi build **structurally unique** (seed per build) → canned deobfuscator không match |
| Fingerprint nhận diện obfuscator cụ thể | **Không fingerprint lặp**: seed per-build randomize naming scheme, VM shape, junk distribution → output của FoxForge không khớp corpus deobf nào |
| Devirt: đọc dispatcher table tĩnh, map opcode → AST | Dispatcher **không có bảng tĩnh**: opcode semantics per-build permuted + mã hoá theo phase; bảng chỉ tồn tại sau khi decode bằng state nội bộ (self-modifying trong Lua = table rebuild mỗi phase) |

### 3.3 Cơ chế AN TOÀN RIÊNG (mới, free, per-language)

1. **Build-unique polymorphism** — mọi build lấy seed riêng (HMAC app-key + counter) → tên biến, shape VM, vị trí junk, thứ tự phase đều khác → deobfuscator viết sẵn cho "FoxForge" không tổng quát được, mỗi binary/script là 1 bài toán riêng
2. **Lazy, state-gated constant decode** (học từ AZT/Eatfuscator) — const table qua `__index` metamethod, giải từng phần khi chạm tới; static scan = 0 plaintext
3. **Semantic checksum envelope** — block code gắn checksum nội suy (invariant tính toán được lúc chạy), sửa 1 byte → checksum fail → **fail-closed behavior profile** (không phải exit lộ obvious — behavior theo policy: limbo/dummy output)
4. **Trap branches (opaque)** — nhánh chết dựa trên bí mật build;Instr sẽ "nổ" (thay vì error) nếu bị debug/patch: biến output sai có kiểm soát thay vì crash sớm
5. **License gate ngay trong tầng VM/loader** (không tách rời): wrong key → VM decode phase dừng → code vô nghĩa, không hiện "license invalid" cho attacker easy-hook
6. **Anti-hook counters** — timing-sensitive sections (hrtime đã đo), hook detect ở tầng VM dispatch
7. **Watermark ẩn** — build-id nhúng ở tầng dữ liệu (không phải comment) để truy vết leak
8. **Verification harness bắt buộc** — mỗi transform pass chạy qua corpus test thật bằng interpreter thật (`lua5.1`, `luau` CLI, `go test`, `cargo test`, `node --test`) trước khi được bật mặc định — semantic drift = bug P0

### 3.4 Lõi thoả thuận licence (giữ P1, đã hardened)
Envelope `RH1` → đổi tag thành **`FF1`** khi rebrand (P2, trước khi API freeze). ECDH P-256 + HKDF directional + AEAD AAD + ECDSA domain-sep + per-app keypair + offline cache chống rollback (đã test 51/51).

---

## 4. CLI + TUI (professional, basic nhưng chỉn chu)

```
$ foxforge protect ./src/main.lua --lang luau --profile max
  FoxForge 1.0.0 · luau · profile=max
  ▸ parse        ████████████ 124ms   1.2k nodes
  ▸ rename       ████████      61ms   184 locals mangled
  ▸ strings      ██████████   97ms   412 → lazy-gated
  ▸ vm-encode    ████████████████ 210ms  912 insns, seed 7f3a…
  ▸ envelope     ██████        44ms   checksum sealed
  ▸ verify       ████████      58ms   semantic ✓ (luau -q)
  ✓ output/main.protected.luau  (38KB, 0 plaintext literals)
```

- **CLI** (primary): subcommands `protect · keys · login · logout · build · verify · status · doctor`
- **TUI** (`foxforge` không args / `foxforge tui`): dashboard tương tác — bảng key, stats validation realtime (poll), job queue, wizard protect. Render ANSI/alt-screen, hỗ trợ NO_COLOR + non-TTY fallback → plain output (scriptable)
- UX rules: exit code có nghĩa (0/1/2.usage), mọi lỗi 1 dòng actionable, `--json` cho mọi lệnh (automation), không bao giờ in secret ra log
- Phân phối: `npm i -g foxforge` (node) + single-binary Bun compile (`foxforge-linux-x64`…) — free

---

## 5. Brand — FOXFORGE

- **Tên:** FOXFORGE · **CLI:** `foxforge` · **protocol tag:** `FF1`
- **Ý nghĩa:** con cáo (fox — khôn, nhanh, tinh) + lò rèn (forge — rèn giáp cho code)
- **Logo:** mark hình đầu cáo geometric + khiên/lửa lò rèn, amber/slate — tinh giản flat (deliverable: `panel/assets/logo.svg` + PNG)
- **Palette:** `--ff-amber:#F59E0B` (fox) · `--ff-slate:#0B1220` bg · `--ff-steel:#1E293B` surface · `--ff-fox:#FB923C` accent · `--ff-ok:#34D399` · `--ff-bad:#F87171`
- **Voice:** thẳng, kỹ thuật, không marketing thổi phồng (README mới nói đúng chỗ được/không được)
- Stats dashboard (web, P6): total keys · active/expired · validations/min sparkline · per-app breakdown · build jobs · node health

---

## 6. Giai đoạn (cập nhật)

| Phase | Nội dung | Done khi |
|---|---|---|
| **P0** ✅ | Plan v1, dọn repo, untrack secret | commit `5bd35c5` |
| **P1** ✅ | Core crypto `RH1` (→ đổi `FF1` ở P2) | **51/51 test**, commit `53a18d5` |
| **P1.5** ✅ | Benchmark 3 runtime + nghiên cứu obf/deobf | plan v2 (file này) + `test/bench/*` |
| **P2** ✅ | Server central (Bun-first): auth scrypt+JWT+TOTP thật · multi-app per-app keypair · validate `FF1` · ratelimit · audit-chain · rate-budget | **74/74 test**, p95 ≤5ms (health 1.81ms), commit `e655c06` |
| **P3** ✅ | `foxforge` CLI + TUI · sdk-node · engine node (SEA, profile lite/extreme) | **85/85 test**, E2E CLI protect→validate, commit `bd31096` |
| **P4** ✅ | engine luau/lua (parser tự viết + VM per-build + lazy-gated consts + anti-devirt §3) · sdk-lua · verification harness · CLI `--lang lua` | **110/110 test** · protect max corpus 4/4 · chống deobf §3 (envelope/watermark/limbo/license-gate-VM/per-build seed/no string-array/no linear dispatch) |
| **P5** ✅ | engine go (init-gate, garble khi extreme) · engine rust (std-only gate, zero deps) · CLI wiring `.go`/`.rs` | scaffold + fail-closed `TOOLCHAIN_MISSING` test (build thật SKIP khi thiếu toolchain — CI có toolchain sẽ chạy) |
| **P6** ✅ | Federation node (HMAC batch pull + MODE=node sync) · build queue (bounded + pause/drain) · **web panel stats** (queue/fed/v24) | **p6 8/8**: sync + local validate · **queue 429 QUEUE_FULL** · per-node fed 429 · stats API |
| **P7** ✅ | Load test budget §2.3 · persistent build worker (engine tách event loop, idle-TTL RSS) · **Zig: kết luận KHÔNG ship** (crypto thua Bun — §2.1, chỉ viết chỗ bench thắng) · Docker/Render · SECURITY.md + README · xoá `legacy/` | **load 5/5: p95 ≤5ms · RSS 105–116≤120 · build không block validate** · suite 140/139/0 · Docker HEALTHCHECK+non-root · render.yaml healthCheckPath |

---

## 8. Hardening đã áp dụng (P4.5 — "bảo mật tối đa, apply all")

| Lớp | Cơ chế | Test |
|---|---|---|
| **Key format** | v1 CHK8 (compat) + **v2 CHK16** (domain `FF1|keycheck2`, filter128-bit) · constant-time compare · salt = BLOB raw bytes thống nhất server/sdk-node/sdk-lua | harden.test · p4 |
| **Secrets at rest** | `data/secrets.json` seal **AES-256-GCM** + HKDF(`.ffmaster`) · fail-closed khi thiếu master/tamper · migration plaintext→sealed | harden ×3 |
| **Audit chain** | **HMAC-keyed** chain (`FF1|audit` derived từ jwtSecret) — attacker có DB-write nhưng không có secrets **không thể re-forge lịch sử** | harden ×3 |
| **HTTP headers** | nosniff · frame DENY · COOP/CORP same-origin · **no-store cho mọi /api** · HSTS (trust `x-forwarded-proto` sau proxy) · Permissions-Policy · X-Permitted-Cross-Domain-Policies | harden |
| **CSRF/Origin** | mọi POST `/api/*` có `Origin` khác Host → **403 ORIGIN_REJECTED** | harden |
| **Brute-force budget** | failure-budget15 lần sai/phút/IP trên validate (kể cả khi tổng request chưa chạm rate chung) → 429 + Retry-After | harden |
| **Artifact config** | `cfgMac` (HKDF checkSalt) nhúng vào wrapper · `requireCfgMac` ở enforce → patch slug/pubkey một field → `CONFIG_TAMPERED` | harden ×2 · p3 |
| **SDK-node cache** | AEAD AES-256-GCM · HWID-bound · AAD slug+path · rollback wipe · overwrite-before-unlink | p3 |
| **SDK-lua cache** | **FFC2 Encrypt-then-MAC** (XOR-keystream + HMAC tag verify trước) · wipe khi tag fail · **lockout** 3 tag-fail/60s → `LOCKED` · offline-grant không xóa counter | p4 ×3 |
| **Server auth** | scrypt N=16384 + per-password salt + pepper · TOTP · JWT · refresh HttpOnly SameSite=Strict · uniform error (không stack leak) | p2 |
| **Lua engine anti-deobf** | checksum envelope + watermark + limbo decoy · license-gate trong VM · lazy consts · per-build seed · cấm string-array/dispatcher tuyến tính | p4 ×27 |
| **Federation** | central: HMAC pull (`FF1|fed|…`, ±300s replay window, per-node budget →429+Retry-After, batch ≤100, slug-binding) · node: cursor sync lô, 429 → dừng ngay (không bao giờ hammer central), upsert app+licenses, validate local | p6 ×5 |
| **Build queue** | bounded `BUILD_QUEUE_MAX` → **429 QUEUE_FULL** · pause/drain · crash-recovery · artifact ACL (JWT, không leak path) · langs lua/js/go/rust | p6 ×2 |
| **Panel stats** | `/api/stats`: validations24h · builds queue · federation nodes/lastSeen · cards Queue/Fed/V24 | p6 ×2 |
| **Go/Rust gates** | init()/pre-main gate · HMAC v1+v2 offline · online validate (profile≠lite) · `os.Exit(3)` fail-closed · **không bao giờ emit binary khi thiếu toolchain** | p5 |

---

## 7. Kỷ luật code (từ yêu cầu "debug thật kỹ")

1. **Test-before-merge nội bộ**: mỗi pass engine có corpus test chạy interpreter thật; fail = P0
2. **Property/fuzz**: parser Lua/LuaU fuzz với corpus syntax (5.1–5.4 + Luau); crypto property tests (roundtrip, tamper mọi byte → fail)
3. **Hai lens bắt bug logic (= lỗ hổng bẻ khoá)**: viết test *tấn công* (mô phỏng deobf/patch/rollback) song song test *tính năng*
4. **Benchmark regression gate**: `test/bench/*` chạy trước mỗi release, so với bảng §2.1 — giảm >15% = fail
5. **Zero secret in log/git** · `--json` output không bao giờ chứa secret · constant-time ở mọi so sánh bí mật
6. Không thêm dependency không justified trong SECURITY.md
