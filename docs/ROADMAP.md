# FOXFORGE ROADMAP — Kế hoạch phát triển lâu dài (v1.0 → perfection)

> Trạng thái: **ACTIVE** · Branch: `arena/9b2e8e67-ravenhub-license-system` (content chính) · `main` = default (sau khi sync)
> Kế thừa: [`REBUILD-PLAN.md`](REBUILD-PLAN.md) (P0–P7 ✅ hoàn tất) · [`STANDARDS.md`](STANDARDS.md) (gates + learnings)
> Nguyên tắc bất biến: **BẢO MẬT TỐI ĐA → 0đ hạ tầng → benchmark tự quyết → debug thật kỹ**

---

## 0. Trạng thái xuất phát (đã có)

| Nhóm | Trạng thái |
|---|---|
| Core FF1 (crypto, license, key v1/v2) | ✅ + property/tamper tests |
| Server (validate, auth, CRM, federation, builds, audit chain) | ✅ 179 tests / 178 pass / 1 skip |
| Engines Lua·JS·Go·Rust + SDK Node·Lua | ✅ (Go/Rust fail-closed khi thiếu toolchain) |
| Panel + landing + docs (Starlight → GitHub Pages) | ✅ gates: detect 0 · copy-lint 0/0 · load ✅ RSS ≤117/120MB |
| CI (Pages deploy) | ✅ `pages.yml` + CI5 job (test · docs+weight · bench · lighthouse · docker) · tag `v*` trigger |
| `main` còn bản history cũ (secret đã dead nhưng content v1) | ⛔ chờ sync — blocker duy nhất của v1.0 ship |

**Chưa có:** sweep bug logic có hệ thống · coverage gaps (refresh/logout/keys-patch/federation edges) · crash-recovery tests · soak dài · backup/restore runbook · release tag.

---

## Kỷ luật BẮT BUỘC mọi phase (yêu cầu chủ sở hữu)

> *"Fix tất cả các bugs logic, các loại bugs, sau khi code xong."*

Mọi phase kết thúc bằng **BUG SWEEP** trước khi sang phase sau:

1. **Audit từng module** theo 2 lens §7: test *tính năng* + test *tấn công* (boundary, race, tamper, replay, crash).
2. Mỗi bug tìm được → **repro test RED → fix → GREEN** → ghi [`BUGS-LOG.md`](BUGS-LOG.md) (mô tả · root cause · fix · regression test).
3. **Gates không được regress**: suite 0 fail · impeccable detect 0 · copy-lint 0/0 · load ✅.
4. **STANDARDS log → commit → push** (nhánh arena) · PR→`main` khi có divergence.
5. Không `--force` pin · không thêm dependency không justified · không fake pass (gate lỗi = báo GATE: ERROR).

**Exit criteria chung:** `BUGS-LOG` 0 mục mở · gates xanh · log STANDARDS · đã push.

---

## Phase 0 — SHIP v1.0 (blockers, làm ngay)

| # | Việc | Người thực hiện | Exit |
|---|---|---|---|
| 0.1 | **Sync `main`**:4 click UI (đổi default→arena · xóa main · tạo main từ arena · đổi default về) **hoặc** 1 lệnh `git push --force origin arena/…:main` | chủ repo | `main` tip = tip arena, history sạch |
| 0.2 | **Pages live**: dispatch workflow trên `main` → verify `https://nggkhaiz.github.io/RavenHub-License-System/` | agent (sau 0.1) | site 200, 7 trang |
| 0.3 | **CI test**: `.github/workflows/ci.yml` — push/PR → `npm ci` + `npm test` + `npm run docs:build` (test suite + build docs mỗi push) | agent | run xanh đầu tiên |
| 0.4 | **Release v1.0.0**: tag + `CHANGELOG.md` (tóm tắt P0–P7 + hardening table) | agent | tag pushed |
| 0.5 | Public repo hygiene: secret scanning alert xanh, `SECURITY.md`/`README` đúng link Pages | agent | checklist ✓ |

---

## Phase 1 ✅ HOÀN THÀNH (2026-12-02 — 16 bug fix: BUG-003..022, sweep 1a–1g) — LOGIC BUG SWEEP (trọng tâm)

**Mục tiêu:** tìm & fix **mọi bug logic** còn sót, có hệ thống theo module. Mỗi mục: audit → repro test → fix → gates.

### 1a. License & validate (hot path — bug = lỗ hổng bẻ khoá)
- Boundary: đúng tại thời điểm expiry (giây cuối / vừa qua), `not_before` tương lai, device-slot cuối cùng khi **2 request đồng thời**, suspended→activate giữa chừng, revoked + offline-grant.
- Key format: v1 CHK8 ↔ v2 CHK16 trộn, salt sai, slug không khớp, tamper từng byte envelope.
- Clock: lệch giờ client/server, `Retry-After` đúng khi budget reset.

### 1b. Auth & session
- Refresh token: **double-use** của cùng refresh → revoke-all có thật?, rotation race2 request song song.
- TOTP: time-step biên (±1 step), enable→login ngay, replay trong window.
- Password change: mọi device bị logout thật, audit đủ2 event, current-sai vs weak phân biệt đúng.
- Bootstrap: idempotency (2 bootstrap call), uniform error không leak.

### 1c. CRM & credits (integer cents)
- Deal transition: open→won→open (illegal?), won→lost, amount ≤0 / fractional / >max.
- Customer delete: license sống sót + unlink đúng, deals cascade semantics.
- Key ↔ customer link/unlink idempotent, patch whitelist drop-unknown đúng.

### 1d. Federation
- Batch: cùng license 2 lần trong1 batch (last-win đúng?), cursor sau partial batch, replay cửa sổ ±300s biên.
- Node 429 → dừng (không hammer), upsert app+license idempotent, HMAC slug-binding sai → 401.

### 1e. Build queue & artifacts
- Queue full → drain race, **crash giữa build** → recovery sạch (không artifact rác), artifact ACL sau khi JWT hết hạn, pause/drain idempotent.

### 1f. Audit chain & telemetry
- Verify dưới tamper (đã có) + **deferred FIFO drain khi crash** (mất ≤2s telemetry — kiểm chứng), admin action không bao giờ queue, `recent/verify` nhất quán.

### 1g. Rate limit & middleware
- Budget reset edge (15 sai/phút), per-route isolation (validate không nuốt budget của auth), CSP/nosniff mọi route mới, Origin check với header hiếm (null origin, proxy).

**Exit Phase 1:** `BUGS-LOG.md` 0 mở · suite tăng (target **≥200 tests**) · gates xanh · STANDARDS log.

---

## Phase 2 — SECURITY HARDENING pass 2 ("apply all") ✅ (2026-12-02)

- Chạy lại security-review 10 mục standing trên code hiện tại + **audit dependency CVE** (root + docs-site, giữ pin có lý do đã ghi).
- **Constant-time sweep**: mọi so sánh bí mật (`===` trên secret/token/mac → timing-safe), nonce/IV reuse check, JWT alg confusion.
- **IDOR/authorization sweep**: mọi route `:id` — user A có đụng được resource B? (CRM, keys, builds, customers).
- Attack suite §7 mở rộng: replay, fixation, bypass rate-limit qua header, path traversal artifact.
- Threat-model refresh (`SECURITY.md`) nếu có thay đổi.

**Exit:** report (`docs/SECURITY-REVIEW-2.md`) · 0 high/critical ✅ · harden.test mở rộng (phase2 +5: two-time pad · ct-contract · revoke · atomicity · traversal) · gates xanh ✅ — **5 bug BUG-023..027** (FFC2 two-time pad, atomic audit, node revoke, ct-chain, body-parser500).

---

## Phase 3 — RELIABILITY & COVERAGE CLOSURE ✅ (2026-12-02)

- **Coverage map**: liệt kê endpoint × test file → viết nốt các gap (`refresh`, `logout`, `keys/:id/status`, `auth/password`, `audit/recent`, `federation/register`, `apps` CRUD, settings).
- **Crash-recovery tests**: `kill -9` giữa write → boot fail-closed đúng; DB corrupt → từ chối boot; artifact dở dang → dọn khi restart.
- **Soak**: load 30 phút, RSS trend phẳng, không leak (so sánh heap snapshot đầu/cuối).
- **Fault injection**: DB locked (SQLITE_BUSY), disk-full mô phỏng (write fail) → lỗi uniform, không 500 stack.

**Exit:** coverage table (`docs/COVERAGE.md` — mọi endpoint ≥1 test, gap logout/sync/recovery đóng) ✅ · crash tests pass (SIGKILL reboot · corrupt-DB exit1 · running-job requeue) · fault injection uniform (readonly + SQLITE_BUSY) · soak30 **PASS** (×1.006 flat ·0 bad/604k ·886 builds) · `npm run test:soak` · gates xanh ✅ — phase3 **7/7**.

---

## Phase 4 — PRODUCT PERFECTION (UX · docs · onboarding) ✅ (2026-12-02)

- Panel: detect/copy-lint **từng view** ✅ (6/6 view0 FAIL/0 WARN · index.html0/0 · app.js0 FAIL — em-dash0 sau khi dọn, exclaim WARN = false-positive do `!` operator trong JS) · error uniform ✅ (friendlyError21 chỗ,0 raw `err.message`,2 catch còn lại = control-flow NOT_FOUND/TOTP đúng) · empty states ✅ (4/4 list view) · **loading state** ✅ (`withBusy` giờ thêm class `.loading` + spinner CSS + `aria-busy` — trước chỉ `disabled` trong khi comment hứa loading → BUG-028).
- **Onboarding ≤3 bước** ✅: `test/integration/onboarding.test.js`3/3 — bootstrap → app → key → **key validate thật** · entry points (health/landing/panel) trước setup · bootstrap one-shot403.
- SDK examples ×4 ✅: `examples/{node,lua,go,rust}/license-check.*` — node chạy thật against live server (exit0/1/2) · lua chạy dưới fengari với HttpService stub · go/rust compile+`--help` conditional (CI có toolchain) · `examples.test.js`5 test ·400 fail-closed = NOT LICENSED (BUG-029) · CLI `--help` contextual ✓.
- Docs ✅: **FAQ · Troubleshooting · Migration v1→v2** (7→**10 trang**, sidebar Help group, Pagefind index9/10 trang —404 không index, dist4.5MB ≤5MB) · leak gate `.ffmaster` etc. pass · 404 UX có sẵn.
- Landing ✅: reduced-motion×3 · responsive940/640 (390 lọt) · **Lighthouse = CI job** (`ci.yml` job `lighthouse`: serve repo root → `lighthouse@13` mobile390 (`scripts/lh.config.json`) → `scripts/lh-budget.mjs` assert perf≥95 + LCP≤2.5s + CLS≤0.1 + TBT≤200ms, report = artifact). *Local không có Chrome (CDN ngoài allowlist) nên budget gate chạy trên runner.*

**Exit:** E2E walkthrough pass ✅ (3/3) · detect 0 ✅ · copy-lint 0/0 ✅ · docs gates ✅ (10 trang, pagefind, leak-free) · **Lighthouse CI ✓** (`b803cfd`: test✓ docs✓ lighthouse✓ — perf ≥95 đạt trên mobile390).

---

## Phase 5 — PERFORMANCE REGRESSION GATE ✅ (2026-12-02)

- **Bench vào CI** ✅: job `bench` (test · docs · **bench** · lighthouse) — `http-validate --json` ×3, `scripts/bench-gate.mjs` best-of p50 vs `test/bench/baseline.json` (fa32f1b: seq1.51 / conc8 7.57, tolerance15% = §7.4) · fail → `::error` annotation + exit1 · report artifact7 ngày + step summary · job riêng nên đỏ không đụng test gate (repo không có required check → không block merge, đúng spec).
- **Bench hiện tại (sandbox2026-12-02)**: seq p50 **1.10–1.52ms** · conc8 p50 **7.30–7.58ms** — so fa32f1b (1.51 / 7.57): seq **−27% ở run tốt** · conc8 ~ngang, tất cả ≤ gate ✓. (Run-to-run variance ±30% trên box shared → best-of3 trong job.)
- **EXPLAIN QUERY PLAN** ✅ `phase5.test.js` **5/5**: licenseByKey + appBySlug = SEARCH USING INDEX (UNIQUE) · metrics validations24h = SEARCH COVERING `idx_audit_ts_action` · countActive = SEARCH COVERING `idx_licenses_status_expiry` · audit tail = PK, không TEMP B-TREE · drift guard (SQL phải còn nguyên trong source). **2 index mới** (additive, IF NOT EXISTS): `audit(ts, action)` + `licenses(status, expires_at)` — trước = full scan. Lesson: planner KHÔNG seek theo `LIKE prefix` ở sample50k → index theo **ts range** là đúng shape.
- **async ECDSA: ĐÓNG** — bench-refused từ `fa32f1b`-era (sync47.9µs < promisified52.5µs effective conc8, STANDARDS "bench-refused async sign") · số bench mới không cho thấy ECDSA là bottleneck → không refactor (luật ship-bench-winners).
- **Docs weight** ✅: `scripts/docs-weight.mjs` trong job `docs` — dist ≤5MB (hiện **4.31MB**) · pagefind ≤1.5MB (0.63MB) · index ≤40 trang (9).

**Exit:** bench table cập nhật ✅ · không regression ✅ (gate actively soi) · gates xanh ✅ · **CI4 job xanh** (test · docs+weight · bench · lighthouse best-of2).

---

## Phase 6 — OPS & LONGEVITY (0đ, bền vững)

- **Backup/restore** ✅ **(2026-12-02)**: `GET /api/backup` (VACUUM INTO + sealed secrets + artifacts → bundle gzip+sha256) · `POST /api/restore` (validate fail-closed → atomic swap → exit cho Render restart) · nút **Settings → Backup & restore** · roundtrip drill child-process pass (7/7) · flow `backup → push → deploy → restore` trong [`DEPLOY.md`](DEPLOY.md) §4a. *(Cron/script shell như kế hoạch gốc KHÔNG khả thi trên free — không có shell; API thay thế.)*
- **Backup/ops docs** ✅: [`OPERATIONS.md`](OPERATIONS.md) — monitoring · redeploy checklist · incident runbook A-F · release §4.
- Monitoring: UptimeRobot free ping `/api/health` + alert RSS; `GET /api/stats` làm dashboard nhẹ.
- Release engineering ✅ **(2026-12-02)**: [`CHANGELOG.md`](../CHANGELOG.md) (Keep a Changelog, v1.0.0 entry — BUG-XXX gắn fix) · CI trigger `tags: v*` (test + docs + bench + lighthouse + docker) · job `docker`: `docker build` + boot container + chờ HEALTHCHECK `/api/health` → online (build ONLY, không push registry — local không có docker nên gate chạy trên runner).
- ~~Render free-tier: xác nhận disk persistence~~ → **đã xác nhận free KHÔNG có disk** (mất data mỗi redeploy) → dùng backup/restore ở trên; upgrade chỉ khi cần disk thật.

**Exit:** `OPERATIONS.md` ✅ · backup drill ✅ (roundtrip7/7) · release engineering ✅ (CHANGELOG + tag-CI + docker build+health) · **còn lại = việc user**: UptimeRobot free monitor + chạy tag `v1.0.0` khi quyết định release.

---

## Phase 7 — GO REWRITE (server-go/) ✅ HOÀN THÀNH (2026-12-05)

- **Quyết định (user,2026-12-04)**: rewrite TOÀN BỘ server bằng **Go** (chọn Go: compile nhanh, stdlib đủ, ít surprise khi CI-first) — một binary, RSS mục tiêu ~15MB thay ~117MB cho Render free. Node giữ nguyên làm **spec/reference** +246 test đang xanh (chưa xóa).
- **Kỷ luật CI-first**: sandbox KHÔNG có Go toolchain (GitHub release-asset → objects.githubusercontent.com bị chặn) → mọi compiler/test message phải nổi thành **check-run annotation** (job log = blob host không đọc được). Loop: viết → push → chờ ~2ph → sửa từ annotation.
- **Deps**: `mattn/go-sqlite3 v1.14.53` (zero-dep, cgo) · go.mod/go.sum pin từ CI notice · `golang.org/x/crypto` cho scrypt (slice2).
- **Slices**:
  - **slice1 ✅ `29d8053`**: config (sealed secrets + identity ECDSA) · db (schema+pragmas+Tx+Phase5 indexes) · ratelimit (BUG-022 XFF walk) · httpapi (headers→rate×2→body→routing, health, landing/panel/site static, /docs302,404 JSON/text, origin, method-parity) · main (fail-closed boot, timeouts, shutdown) · **14 tests** · CI job `go` xanh.
  - **slice2 ✅ `fabfded`**: auth (bootstrap/login/logout/refresh/password/totp) + JWT/scrypt/TOTP + audit chain (HMAC-keyed, BUG-020) + auth E2E tests — CI6/6.
  - **slice3 ✅ `4ea3571`**: apps/keys/validate — ffkey (v1/v2 HMAC, Node vectors) + ffecdsa (canonical/signature/fingerprint cross-compat) + licsvc (createApp/issueKey/status/reset/simpleValidate, BUG-003/004/005/006/023) + admin & validate routes (v4:/kf: budgets) + BUG-032 ratelimit fix — CI6/6.
  - **slice4 ✅ `b6f69d2`**: CRM (customers/deals/key-link/CEO snapshot) + stats/audit read + platform metrics + BUG-033 triple fix — CI6/6.
  - **slice5 ✅ `bf04e9a`**: ffproto (ECDH/HKDF/AEAD/envelope — Node vectors pinned) + handshake init/verify (single-use nonce, replay cache, identity transcript) + federation central (HMAC pull, secret-once, revoke, fed budget) — CI6/6.
  - **slice6 ✅ `52c85ce`**: 6a fedsync Sign/HMAC + SyncOnce pull-loop `10322dd` · 6b backup/restore bundle v1 `5b13da2` · 6c builds queue + `engines/engined.mjs` subprocess `52c85ce` — CI6/6 từng bước. settings bỏ (0 routes). BUG-034/035 ghi ở BUGS-LOG.
  - **slice7 ✅**: coverage parity audit — mọi endpoint×method của Node spec đều đã có ≥1 Go test (apps/keys/validate/handshake/auth/CRM/federation/sync/backup/builds + static/404/405/origin/rate/body-limits) · **BUG-031 fixed** (cookie sau commit, 3 call sites) · docs ghi tại đây + BUGS-LOG.

- **Exit ✅ (2026-12-05)**: slices1–7 xanh CI · Node suite246 giữ nguyên (spec) · `Dockerfile.go` (cgo sqlite, non-root, contract y hệt Node image) + CI `docker` health-check CẢ2 image · BUG-031/032/033/034/035 đã log · **cutover Render = việc user** (xem OPERATIONS — Go runtime).

---

## Thứ tự & nhịp

```
Phase 0 (giờ)  → Phase 1 (ngày — trọng tâm bug) → Phase 2 → Phase 3
     → Phase 4 → Phase 5 → Phase 6   (mỗi phase = code → BUG SWEEP → gates → log → push)
```

- **Không nhảy phase** khi exit criteria chưa xanh (trừ 0.x là blocker ship).
- Mỗi session làm **1 phase lõi** hoặc 1 mục con của Phase 1 (audit module) — đủ sâu, không lớt phớt.
- Kết thúc mỗi session: gates + STANDARDS + push, ghi continuation vào memory.

---

## Mục lục tài liệu

| File | Vai trò |
|---|---|
| `docs/ROADMAP.md` (file này) | kế hoạch phase dài hạn |
| `docs/REBUILD-PLAN.md` | lịch sử P0–P7 (archived, ✅) |
| `docs/BUGS-LOG.md` | (tạo ở Phase 1) toàn bộ bug tìm thấy + fix + regression test |
| `docs/STANDARDS.md` | log tuân thủ gates mỗi batch |
| `docs/SECURITY-REVIEW-2.md` | (tạo ở Phase 2) |
| `docs/OPERATIONS.md` | (tạo ở Phase 6) |
