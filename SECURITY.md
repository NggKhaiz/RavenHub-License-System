# FOXFORGE — Bảo mật & Threat Model

> Tài liệu này mô tả các cơ chế bảo mật của FOXFORGE (protocol **FF1**), threat
> model thực tế, và quy tắc bảo trì. Đối tượng: chủ dự án + người mua bán lại
> license system. Plan tham chiếu: `docs/REBUILD-PLAN.md` §8.

## 1. Threat model — chống cái gì?

Kẻ tấn công được coi là **thực sự có động cơ** (cracker, seller chung key,
reverse-engineer khách hàng), không phải script kiddie:

| # | Mối đe dọa | Đối tượng | Cơ chế phòng |
|---|---|---|---|
| T1 | Chia sẻ key / dùng key máy khác | key, client | HWID binding + FFC2 cache MAC + lockout |
| T2 | Patch code client bỏ license check | SDK, engine output | gate trong VM, cfgMac tamper-evident, fail-closed `os.Exit(3)` |
| T3 | Deobfuscate / trích gateway | engine (lua/js) | per-build seed, anti-devirt, cấm pattern dễ deobf |
| T4 | Replay handshake / validate | protocol | nonce ±window, challenge ECDSA, constant-time |
| T5 | Trộm DB (SQLite leak) | server data | secrets sealed AES-256-GCM, audit HMAC-chain, salt BLOB |
| T6 | Brute-force key qua validate | API | failure-budget 15 sai/phút/IP → 429 |
| T7 | Forge audit / lịch sử license | audit chain | HMAC-keyed chain — không có jwtSecret không re-forge được |
| T8 | Tamper config build (đổi slug/pubkey) | artifact | cfgMac (HKDF checkSalt) → `CONFIG_TAMPERED` |
| T9 | CSRF / request forge từ web | panel API | Origin/Host 403 · SameSite=Strict · headers cứng |
| T10 | Retry-storm / quá tải server free | availability | rate budget · build queue 429 · federation sync theo lô |

**Ngoài scope**: tấn công vật lý vào máy chủ, Compromise master key + DB + lúc
đang chạy (không thể phòng bằng software), supply-chain npm (xem §6).

## 2. Lớp hardening đã áp (P4.5 — "bảo mật tối đa, apply all")

| Lớp | Cơ chế | Test |
|---|---|---|
| **Key format** | v1 CHK8 (compat) + **v2 CHK16** (domain `FF1\|keycheck2`, filter 128-bit) · constant-time compare · salt = BLOB raw bytes thống nhất server/sdk-node/sdk-lua | harden.test · p4 |
| **Secrets at rest** | `data/secrets.json` seal **AES-256-GCM** + HKDF(`.ffmaster`) · fail-closed khi thiếu master/tamper · migration plaintext→sealed | harden ×3 |
| **Audit chain** | **HMAC-keyed** chain (`FF1\|audit` derived từ jwtSecret) — attacker có DB-write nhưng không có secrets không thể re-forge lịch sử | harden ×3 |
| **HTTP headers** | nosniff · frame DENY · COOP/CORP same-origin · **no-store cho mọi /api** · HSTS (trust `x-forwarded-proto`) · Permissions-Policy · X-Permitted-Cross-Domain-Policies | harden |
| **CSRF/Origin** | mọi POST `/api/*` có `Origin` khác Host → **403 ORIGIN_REJECTED** | harden |
| **Brute-force budget** | 15 lần sai/phút/IP trên validate → 429 + Retry-After (kể cả khi tổng request chưa chạm rate chung) | harden |
| **Artifact config** | `cfgMac` (HKDF checkSalt) nhúng wrapper · `requireCfgMac` ở enforce → patch 1 field → `CONFIG_TAMPERED` | harden ×2 · p3 |
| **SDK-node cache** | AEAD AES-256-GCM · HWID-bound · AAD slug+path · rollback wipe · overwrite-before-unlink | p3 |
| **SDK-lua cache** | **FFC2 Encrypt-then-MAC** · wipe khi tag fail · **lockout** 3 tag-fail/60s → `LOCKED` · offline-grant không xóa counter | p4 ×3 |
| **Server auth** | scrypt N=16384 + per-password salt + pepper · TOTP · JWT · refresh HttpOnly SameSite=Strict · uniform error (không stack leak) | p2 |
| **Lua engine anti-deobf** | checksum envelope + watermark + limbo decoy · license-gate trong VM · lazy consts · per-build seed · cấm string-array/dispatcher tuyến tính | p4 ×27 |
| **Federation** | HMAC pull (`FF1\|fed\|…`, ±300s, per-node budget →429, batch ≤100, slug-binding) · node: sync lô, 429 → dừng ngay, validate local | p6 ×5 |
| **Build queue** | bounded `BUILD_QUEUE_MAX` → **429 QUEUE_FULL** · pause/drain · crash-recovery · artifact ACL (JWT, không leak path) · worker isolate tách event loop | p6 ×2 · p7 |
| **Go/Rust gates** | init()/pre-main gate · HMAC v1+v2 offline · online validate (profile≠lite) · `os.Exit(3)` fail-closed · **không emit binary khi thiếu toolchain** | p5 |
| **Cache keystream (P2)** | FFC2 IV **SIV-style** (`HMAC(kmac, pl)` 12B) + keystream key theo IV — chặn two-time pad (2 snapshot XOR-leak license) · tag bao trùm IV | phase2a |
| **Node revocation (P2)** | `DELETE /api/federation/nodes/:id` — secret chết ngay (pull →401) + audit `fed.revoke` nguyên tử | phase2 |
| **Atomic audit pairs (P2)** | `db.tx()` — mutation + `audit.record` commit/rollback **cùng nhau** (15+ cặp: apps/keys/licenses/CRM/auth/fed/builds) — không còn "invisible actions" | phase2 |
| **Constant-time chain (P2)** | audit verify so sánh prev/hash bằng `timingEqual` (không `!==` trên secret-derived) | phase2 |
| **TOTP replay (MAX-HARDEN B1)** | `totpClaim` — 1 code = 1 login/timestep/tag · sai mã và replay không phân biệt được với client · step-up actions (setup/enable/password) giữ verify (đã có JWT) | auth-max |
| **Refresh reuse kill-switch (B2)** | cookie đã rotation mà bị present lại → `revokeAll` cả session family + audit `auth.refresh-reuse` (OAuth-style) · panel **single-flight refresh** (concurrent 401 dùng chung1 lần quay) | auth-max |
| **Login throttle theo username (B3)** | 10 fail / 10 phút / username → 429 + Retry-After + audit `auth.login-throttled` — trói1 account kể cả khi attacker đổi IP liên tục (IP rate vẫn chạy song song) | auth-max |
| **Static hardening (B4)** | CSP cho `/site` (bỏ sót trước) · `dotfiles: 'ignore'` cho cả2 mount panel/site | auth-max ×2 |
| **Production secret gate (B5)** | `NODE_ENV=production` mà env `JWT_SECRET`/`SESSION_PEPPER` < 32 ký tự → fail-closed boot (chỉ báo độ dài, không lộ giá trị) | auth-max |
| **Lua const 5-shape + hex (A)** | 5-shape seeded add/sub mutation (chứa `/`-shape sẽ rò float5.0 trên5.3 → bị loại) · hex representation `0x…` cho hằng dương ≤0xFFFFFF · bound `2^53-128` · research: Prometheus/hercules/IronBrew3 | lua-maxshapes ×4 |
| **Junk range-fact guards (A)** | parity + range-fact (`_oz ∈ [3,99]`) + never-while families · property-test mọi guard false với MỌI oz∈[3,99] · fix: `_oz` decl giờ emit cả khi nguồn không có số nguyên nào (trước: nil-arith crash) | lua-maxshapes ×3 |

## 3. Nguyên tắc bất biến

1. **Fail-closed everywhere**: thiếu master key, sai MAC, sai tag, thiếu
   toolchain, treo build → từ chối/kill, không bao giờ "chạy tiếp với warning".
2. **Constant-time** ở mọi so sánh bí mật (`crypto.timingSafeEqual` sau length
   check; so sánh tag MAC theo byte).
3. **Zero secret in log/git/output**: `--json` không chứa secret; secrets.json
   mode 0600; master key nằm trong `data/.ffmaster` (tự sinh lần đầu, không env).
4. **Secrets never leave the machine**: key check salt chỉ đi vào artifact dưới
   dạng cfgMac (HKDF), không bao giờ nguyên bản.
5. **Không bao giờ block event loop** bởi build CPU (worker thread + persistent
   warm isolate, idle-TTL trả memory) — availability cũng là bảo mật.

## 4. Protocol FF1 — tóm tắt an toàn

```
handshake/init : clientPub → server eph key + nonce + sig(ECDSA)   (256-bit)
handshake/ack  : proof = ECDSA(serverSig, clientPub‖nonce)         — không gửi key
validate       : key‖hwid → filter128 + constant-time keycheck + HMAC challenge
federation     : HMAC(FF1|fed|POST|/api/federation/pull|ts|sha256(body)), ±300s
```

- JWT: HS256 (jwtSecret sealed) · TTL 15' · refresh cookie HttpOnly SameSite=Strict.
- Audit mọi thao tác nhạy cảm (login, generate, build, pull) trong HMAC chain.

## 5. Báo cáo lỗ hổng

- **Không mở issue công khai** cho lỗ hổng chưa patch.
- Dùng **GitHub Security Advisory** (repo → Security → Report a vulnerability)
  hoặc contact riêng qua email chủ repo.
- Gồm: mô tả, bước tái hiện, impact, (nếu có) PoC tối giản.
- SLA mục tiêu: xác nhận ≤72h, patch theo mức nghiêm trọng.
- Credit nếu muốn được ghi nhận.

## 6. Dependency policy (kỷ luật §7.6)

Mọi dependency mới phải được justify trong file này (tên, lý do, threat added):

| Dependency | Lý do | Threat nhận thêm |
|---|---|---|
| express | HTTP server, battle-tested | patch-theo-dõi (npm audit trong CI) |
| better-sqlite3 | SQLite WAL synchronous, 0đ infra | DB file → đã sealed secrets + audit HMAC |
| jsonwebtoken | JWT chuẩn | misconfig → đã set ttl/audience/checksum |
| scrypt (node:crypto) | password KDF — built-in | — |
| bytenode / javascript-obfuscator / esbuild | engine output (chỉ chạy server-side, output qua review) | build-time, không runtime server |
| express-rate-limit | limiter ĐƯỢC CodeQL CWE-770 model nhận diện (custom bucket của mình thì không) — chạy lockstep với rateAuth (cùng window, cùng budget) trên router auth + `/dav`; zero-dep | patch-theo-dõi (npm audit CI) |

Không thêm dependency cho "tiện lợi" — cryptography luôn dùng `node:crypto`.

**Kiểm CVE liên tục** (bản snapshot + bảng trạng thái: [`docs/CVE-REVIEW.md`](docs/CVE-REVIEW.md)):

- mỗi push/PR → `ci.yml` job `audit` (npm root+docs-site, severity **high+** = gate merge);
- weekly → `vuln-scan.yml`: npm **mọi severity** · `govulncheck ./...` ·
  **sqlite embedded gate** (`scripts/sqlite-cve-gate.mjs` — `npm audit` *không*
  thấy CVE của SQLite C engine bundled trong better-sqlite3);
- `dependency-review.yml` chặn PR introduce version vulnerable · `codeql.yml`
  (push + weekly) · `dependabot.yml` bump PR (4 ecosystem).

## 7. Checklist triển khai an toàn

- [ ] `NODE_ENV=production`
- [ ] Volume/disk cho `/app/data` (mất data = mất sealed secrets + audit chain)
- [ ] HTTPS terminated phía trước (Render natively) — HSTS đã set app-side
- [ ] Đổi panel admin password ngay sau bootstrap + bật TOTP
- [ ] `PUBLIC_BASE` trỏ đúng origin (dùng cho apiBase/artifact)
- [ ] Federation: `FED_SECRET` ≥32 bytes ngẫu nhiên, không reuse chung
- [ ] `docker compose` check: không mount `data/` read-only, không share volume giữa 2 instance ghi đồng thời (SQLite 1 writer)
