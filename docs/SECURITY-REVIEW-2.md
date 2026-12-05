# FOXFORGE — SECURITY REVIEW 2 (Phase 2 · "apply all")

> **Ngày**: 2026-12-02 · **Branch**: `arena/9b2e8e67-ravenhub-license-system`
> **Kết luận**: **0 high/critical còn mở** · 5 phát hiện (BUG-023..027) — tất cả repro RED → fix → GREEN · suite 226/225 pass/0 fail/1 skip
> **Scope**: code hiện tại sau Phase 1 (license/auth/audit/ratelimit/federation/builds/backup) · server + sdk-lua + core · dependency root + docs-site

## 1. Method —10 mục standing

| # | Mục | Kết quả |
|---|---|---|
| 1 | **Constant-time sweep** — mọi so sánh bí mật | 🔧 **1 bug (BUG-025)**: audit verify `!==` trên chain hash → `timingEqual`. Đã OK sẵn: `verifyPassword` (scrypt→timingSafeEqual), `verifyJWT` (length-guarded), TOTP (no early-exit), fed HMAC (`timingEqualHex` loop), FFC2 tag (`timing_equal` loop). Origin/host compare = không phải bí mật. |
| 2 | **Nonce/IV reuse** | 🔧 **1 bug (BUG-024)**: FFC2 deterministic keystream = **two-time pad** (ct⊕ leak pt⊕ giữa2 payload cùng cache key) → IV SIV-style + keystream key theo IV. Đã OK: AES-GCM `randomBytes(12)` mỗi seal (config/aead/sdk-node), scrypt salt per-password, license nonce (DB `NONCE_REUSED` chặn), fed HMAC ±300s. |
| 3 | **JWT alg confusion** | ✅ `verifyJWT` pin `alg===HS256` + `typ===JWT` + length-guarded HMAC + `exp <= now` expired (RFC 7519) · p2 test `alg=none and tampered tokens rejected`. |
| 4 | **IDOR / authorization (`:id`)** | ✅ **Single-admin trust domain** (bootstrap1 lần, không route tạo admin thứ2 — mọi admin resource cùng owner-by-design). Federation node = principal giới hạn: pull bind `node.app_id` từ DB (không nhận từ body) + `slug` binding → node A không đụng app B. CRM/keys/builds: JWT admin toàn quyền theo thiết kế, không có cross-tenant. **+ BUG-026**: thiếu DELETE node = không revoke được principal bị leak → đã thêm `DELETE /nodes/:id`. |
| 5 | **Replay** | ✅ fed pull: ±300s window + HMAC over body hash — replay ngoài window =401 (p6); replay trong window trên `/pull` = read-only idempotent (cursor) → không có state change để replay. License validate: **nonce đơn** (`NONCE_REUSED` khi INSERT conflict). JWT short-TTL stateless. Backup/restore: JWT + rate. |
| 6 | **Session fixation / hijack** | ✅ Stateless access JWT (không có session cố định để fixate) · refresh opaque **luân chuyển** mỗi lần dùng (row revoke + phát mới — BUG-007 đã sửa) · cookie `HttpOnly SameSite=Strict Path=/api/auth` · password-change **revoke mọi refresh** · TOTP gate cho password/2FA-setup (BUG-008/012). |
| 7 | **Rate-limit bypass qua header** | ✅ `ipOf` chỉ đọc XFF (Phase 1g: right→left, skip private — BUG-022) · `X-Real-IP`/`Forwarded` bị bỏ hoàn toàn · rate budget key gồm endpoint-prefix (`auth:`/`bld:`/`bkp:`/`fed:<id>`) — không share chéo · validate budget gắn sau auth (p2). |
| 8 | **Path traversal (artifact)** | ✅ `artifactPath(id)` = **DB lookup trả path do server sinh** — id không bao giờ join vào path · test encode `..%2f`/`%2e%2e` →404, không leak (phase2). Backup restore: tên file trong bundle phải match whitelist/`builds/<safe>` — chặn traversal khi swap. |
| 9 | **Dependency CVE** | ✅ root: **0 vulnerability** (6 runtime deps). docs-site: **1 moderate** — `astro ≤7.4.6` (fix7.4.14). **Giữ pin 7.4.1** theo quyết định đã ghi (lần upgrade trước fail; astro chỉ chạy lúc BUILD → output tĩnh Pages, không chạy production). Không có high/critical ở cả2. Không `audit fix --force`. |
| 10 | **Audit trail integrity** | 🔧 **2 bug**: **BUG-027** mutation+audit không atomic (invisible actions) → `db.tx()` wrap mọi cặp · **BUG-025** (mục1) so sánh chain không constant-time. Đã OK: HMAC-keyed chain (DB-write không có secrets không re-forge được — harden ×3), verify **toàn bộ chain** không limit (BUG-020), backup bundle verify chain↔secrets trước khi restore. |

## 2. Phát hiện & fix (5)

| Bug | Nghiêm trọng | Mô tả ngắn | Fix | Test |
|---|---|---|---|---|
| **BUG-023** | medium | JSON hỏng → 500 leak internal qua mọi route | errorHandler map `entity.*` →400/413 | backup.test |
| **BUG-024** | **high** (crypto) | FFC2 two-time pad — recover license XOR từ2 cache snapshot | IV SIV + keystream theo IV (`ff.lua`) | phase2a RED→GREEN |
| **BUG-025** | low-medium | audit verify `!==` timing leak | `timingEqual` | phase2 source-contract |
| **BUG-026** | medium | node secret không revoke được | `DELETE /nodes/:id` + tx + audit | phase2 revoke |
| **BUG-027** | medium | mutation commit khi audit fail (invisible actions) | `db.tx()` wrap15+ cặp | phase2 atomicity |

> BUG-024 là cao nhất nhưng exploit cần2 snapshot cache trên máy client cùng hwid (không phải remote unauth) → phân loại **high trong crypto class, medium-remote thực tế**; đã fix triệt để. Không còn high/critical nào OPEN.

## 3. Attack suite §7 — coverage

| Attack | Coverage |
|---|---|
| Replay fed HMAC | p6 (missing/bad/stale →401) · ±300s |
| Nonce replay (validate) | license `NONCE_REUSED` (Phase 1a) |
| Session fixation | p2 (rotation + SameSite + revoke-on-password) |
| Rate-limit qua header | phase1g (XFF forged/private/v6/socket + `TRUST_PROXY`) |
| Path traversal artifact | **phase2** (encoded `..%2f` ×3 + status route) |
| Alg confusion / tampered JWT | p2 |
| Origin/CSRF | harden |
| Secrets tamper | harden + backup (cross-pair reject) |
| Two-time pad (mới) | **phase2a** |

## 4. Gates

- `node --test test/integration/phase2.test.js` → **5/5**
- `npm test` → **226 tests /225 pass /0 fail /1 skip**
- `npm audit` root → **0** · docs-site →1 moderate (pin accepted, ghi ở mục1.9)
- detect0 · copy-lint 0/0 (panel không đổi phase này) · load ✅
- CI: commit Phase 2 → watch xanh

## 5. Không thay đổi threat model

SECURITY.md §1 vẫn đúng: attacker model chính = **DB-write không có secrets**, **client-side disk reader**, **network attacker**. Phase 2 siết thêm: client disk reader với2 snapshot (BUG-024) và audit-oracle timing (BUG-025) — cả2 đã đóng. Không thêm primitive/protocol mới → §1 giữ nguyên, §2 thêm4 dòng.
