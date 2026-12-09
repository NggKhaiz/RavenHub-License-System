# Changelog

All notable changes to FOXFORGE (RavenHub License System).
Format: [Keep a Changelog](https://keepachangelog.com/ko/1.1.0/) ·
versioning: [Semantic Versioning](https://semver.org/lang/vi/).
Mỗi entry fix gắn `BUG-XXX` (bảng chi tiết: [`docs/BUGS-LOG.md`](docs/BUGS-LOG.md)).

## [1.0.0] - 2026-12-09

Bản production đầu tiên — license server FF1 hoàn chỉnh,0đ infrastructure
(Render free + GitHub Pages + GitHub Actions).

### Added

- **Go rewrite — ROADMAP Phase7 ✅** (`server-go/`): toàn bộ API contract của
  Node spec bằng Go — auth · apps/keys/validate · handshake · CRM ·
  federation/sync · backup/restore · **builds queue** (`engines/engined.mjs`
  subprocess, lua/js/go/rust, TOOLCHAIN_MISSING fail-closed) · **59 tests** ·
  CI job `go` xanh · `Dockerfile.go` (single binary, env/health contract y hệt
  image Node) + CI `docker` health-check **cả 2 image**. Node giữ nguyên làm
  spec (246 test, chưa xóa) — cutover Render = việc user (OPERATIONS §Go runtime).
- **ASCII studio** (`ascii/`): hero WebGPU + Canvas2D fallback · 3 tools
  (txt/ANSI/PNG) · landing `site/` restyle ASCII zero-JS (Lighthouse gate giữ
  perf ≥95).

### Fixed

- **BUG-031**: refresh `Set-Cookie` chỉ ship **sau khi commit thành công**
  (bootstrap/login/refresh — failed commit không còn gửi cookie "ma").
- **BUG-034/035 — Node runtime fixed** (Go đã safe từ trước, chi tiết
  BUGS-LOG): restore component names giờ qua `safeRel()` segment-check chặn
  `..` traversal · artifact dist dir (js/go/rust) → zip in-memory `<id>.zip`
  (`services/zip.js`, zero-dep deflate) thay vì `EISDIR`500 — contract
  Node/Go giống nhau, regression test RED→GREEN cả2.
- **BUG-036..040 (P8/PR31)**: ios CI chạy suite **rỗng** xanh
  (LicenseTests chưa từng tồn tại) → nay12+7 test thật + gate `Executed ≥8`
  fail-closed · ios step nuốt exit code (`tee`) → PIPESTATUS + `::error`
  annotation · Swift verify PEM pub (`decodeSPKI`) · CRL canonical `Int64 →
  Int` · **hwid format gate TRƯỚC mọi DB query** (counting-DB test chứng minh
 0 query). Chi tiết: `docs/BUGS-LOG.md`.

### Added

**License core (FF1)**
- Simple + full validate: `POST /api/v1/validate` · `POST /api/v1/handshake/init|verify`
  (ECDH → AEAD → ECDSA per-app), key format v1 `FOX-8hex-4hex` và
  **v2 `FOX-16hex-16hex`** (HMAC check, anti brute-force) song song vĩnh viễn.
- Expiry `monthly|yearly|lifetime` (integer epoch-ms, `exp == now` = expired) ·
  device limit + HWID binding · offline encrypted cache client
  (`FFC2` = AES-CTR + HMAC-SHA256, HWID-bound, rollback-protected).
- Rate limits nhiều tầng (global/IP/auth/validate + fail-budget) ·
  Origin check non-GET `/api/*` · XFF chỉ tin IP đầu tiên.

**Admin panel + landing**
- Panel6 view (Dashboard/CRM/Apps/Keys/Audit/Settings) — zero-framework,
  CSP `self`, empty/loading/error states, deep-link `?view=`, friendlyError
  uniform, Backup & restore nút.
- Landing `site/` (mobile390, reduced-motion) · docs-site Starlight10 trang
  (FAQ · Troubleshooting · Migration v1→v2) + Pagefind search.

**Ops (0đ)**
- Backup/restore bundle (VACUUM INTO + sealed secrets + artifacts,
  gzip+sha256, fail-closed validate → atomic swap → Render restart).
- Federation node sync (HMAC `FF1|fed|…` ±300s, batch≤100) ·
  build queue (persist Worker, crash-recover `running→pending`).
- Audit chain HMAC-keyed (`GET /api/audit/verify`) · fail-closed boot
  (DB hỏng = FATAL exit1, không serve).
- CI4 job: **test** (246 tests) · **docs** (+weight budget) · **bench**
  (http-validate best-of vs `fa32f1b` ±15%) · **lighthouse** (mobile390,
  perf≥95 best-of2) · Pages deploy · Docker image (build + health, no push).

### Fixed

- **BUG-001..022** (Phase1 logic sweep): go-gate syntax rác ·
  flaky p7 CI · validate: app disabled qua federation vẫn pass ·
  hwids corrupt →500 · phantom `{ok:true}` cho id không tồn tại ·
  signature ký subset ≠ docs · … (xem BUGS-LOG).
- **BUG-023..027** (Phase2 security): body-parser `entity.*` →400/413 ·
  FFC2 two-time pad (IV deterministic → SIV-style) · `/audit/verify`
  `!==` → `timingEqual` · node secret không revoke → `DELETE /nodes/:id` ·
  mutation+audit không atomic → `db.tx()`.
- **BUG-028..029** (Phase4): `withBusy` loading state (spinner + `aria-busy`) ·
  examples map HTTP400 precheck → exit1 NOT LICENSED.
- **BUG-030** (Phase5): bench rate-limit env cũ →429 giữa run.

### Security

- Phase2 hardening10 mục: JWT alg pin · GCM IV `randomBytes(12)` ·
  license nonce · fed ±300s · single-admin IDOR (node bind `app_id`) ·
  XFF only · artifact DB-lookup · refresh rotation + revoke-all ·
  FFC2 tag timing-safe · root CVE **0**.
- `auditKey` = HKDF-SHA256 (`foxforge-audit-v1`) · secrets sealed
  (`.ffmaster` + `secrets.json` pair, mode600) · cookies
  HttpOnly+SameSite=Strict · constant-time compare (`timingEqual`).

[Unreleased]: https://github.com/NggKhaiz/RavenHub-License-System/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/NggKhaiz/RavenHub-License-System/releases/tag/v1.0.0
