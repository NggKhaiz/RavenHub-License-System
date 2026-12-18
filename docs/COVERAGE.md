# FOXFORGE — Coverage map (endpoint × test)

> Phase 3 exit artifact · 2026-12-02 · **mọi endpoint ≥1 test** · gap đóng: `logout`, `POST /api/sync`, build running-job recovery, crash/corruption/fault-injection.
> Duy trì: backup/builds/sync rows thêm giai đoạn Phase6 · **Go parity** (Phase7) · BUG-034/035 regressions · **Node fuzz + cookie/validate/abuse/edge** (suite377, PR31+45).
> Đọc: một endpoint có thể được nhiều file cover (đa tầng: unit/contract/e2e/load).

## API endpoints

| Endpoint | Test files (chính → phụ) |
|---|---|
| `GET /api/health` | harden · p2 · phase1g · backup · phase3 · load · soak |
| `POST /api/auth/bootstrap` | p2 · phase1 · phase1b/f · settings · backup · phase2 · phase3 · p6 · crm · load · soak |
| `POST /api/auth/login` | p2 · phase1b · settings · docs · backup · phase3 |
| `POST /api/auth/refresh` | **phase1b** (rotation + replay c1→401) · settings · phase3 |
| `POST /api/auth/logout` | **phase3** ← gap đóng (cookie clear + revoke → refresh401) |
| `POST /api/auth/password` | settings (wrong/weak/rotate+revoke-all) · phase1b (TOTP gate) |
| `GET /api/auth/me` | phase1b |
| `POST /api/auth/totp/setup` | p2 · phase1b (re-enroll gate) |
| `POST /api/auth/totp/enable` | p2 · phase1b |
| `POST /api/keys/generate` | p2 · phase1 · phase1c · crm · p6 · backup · phase3 · load · soak · docs |
| `POST /api/keys/:id/status` | p2 · crm · **phase1** (BUG-005 missing→404) |
| `POST /api/keys/:id/reset-hwid` | p2 · phase1 (BUG-005b) |
| `PATCH /api/keys/:id/customer` | crm · phase1c |
| `POST /api/apps` | p2 · phase1 · phase1c · p6 · crm · backup · **phase2** (atomicity) · phase3 (fault ×2) · load · soak |
| `GET /api/apps` | p2 · phase2 · phase3 |
| `GET /api/apps/:slug/bundle-config` | p3 (contract) |
| `GET /api/audit` (recent) | settings · phase2 · phase3 |
| `GET /api/audit/verify` | p2 · phase1f (deep-chain) · backup · phase2 · phase3 (post-crash) |
| `GET /api/stats` | p2 · p6 |
| `GET /api/ceo` | crm · docs |
| `GET/POST/PATCH/DELETE /api/customers…` | crm (full CRUD) · phase1c (cents/no-op/400) · p6 · docs |
| `POST /api/customers/:id/deals` · `PATCH /api/deals/:id` | crm · phase1c |
| `POST /api/federation/nodes` | p6 · **phase2** (revoke pair) |
| `GET /api/federation/nodes` | p6 · phase2 |
| `DELETE /api/federation/nodes/:id` | **phase2** ← gap đóng (BUG-026) |
| `POST /api/federation/pull` | p6 (HMAC/batch/rate) · phase2 (post-revoke401) |
| `POST /api/sync` (node mode) | **phase3** ← gap đóng (JWT-gate + uniform fail) · service-level: p6/phase1d `syncOnce` |
| `POST /api/builds` | p6 (queue/capacity) · phase1e (pause/unlink) · phase3 (crash recovery) · load · soak |
| `GET /api/builds/:id` · `/artifact` | p6 · phase1e · **phase2** (traversal ×4) · phase3 |
| `POST /api/v1/handshake/init` · `/verify` | p2 · phase1 · docs · load · soak |
| `POST /api/v1/validate` · `POST /api/validate` (legacy) | p2 · harden · p5 · phase1 · docs · load · soak · bench |
| `GET /api/v1/public-key/:slug` | p2 · docs |
| `GET /api/backup` · `POST /api/restore` | **backup** (7: bundle/JSON/tamper/cross-pair/roundtrip) |
| Static `/` `/panel` `/site` `/docs` | landing · docs · harden (CSP) |

## Non-HTTP coverage (crash & fault — phase3)

| Lĩnh vực | Test |
|---|---|
| SIGKILL mid-service → reboot | phase3 — data + chain + login nhất quán |
| Corrupt DB → boot từ chối | phase3 — exit1 + `FATAL`, không serve |
| Build `running` kẹt sau crash | phase3 — `q.recover` → `pending` khi boot |
| DB readonly (disk-full class) | phase3 — uniform500, no stack, server sống, tự hồi phục |
| DB locked (SQLITE_BUSY class) | phase3 — uniform500, no stack, tự hồi phục khi unlock |
| Body-parser hỏng (JSON/oversize) | backup —400/413 (BUG-023) |
| Soak30' RSS trend (anti-leak) | `npm run test:soak` — steady-third growth ≤×1.15, ceiling240MB, zero bad |
| Load budgets §2.3 | `npm run test:load` — p95≤5ms · RSS≤120MB · zero bad |
| **Fuzz (Node, plan §177)** | `npm run fuzz` — canonical/keyfmt/cookie/hwid/crl × deterministic seed + time budget · CI `FUZZ_MS=30000` · caught **BUG-042** |

## Accepted thin spots (kèm lý do)

- **`POST /api/sync`**: route = wrapper mỏng `requireJWT + fedSync.syncOnce()` — coverage chính ở service level (p6 "sync pulls all batches" + phase1d cursor bug); phase3 thêm JWT-gate + failure-shape qua HTTP.
- **`GET /apps/:slug/bundle-config`**: contract test p3 (salts/pubkey trong response, không leak private).
- **Panel UI**: không có browser-E2E (không Playwright trong stack) — gate gián tiếp = copy-lint + detect + API contract tests.

## Go parity — `server-go/` (Phase7 exit · 2026-12-05 · 59 tests)

Node = spec (248 tests), Go = implementation cùng contract — mọi endpoint×method
đều có ≥1 Go test (audit slice7, chi tiết `docs/ROADMAP.md` Phase7):

| Endpoint group | Go tests |
|---|---|
| auth (bootstrap/login/refresh/logout/password/totp/me + rate + cookie shape) | auth_test · TestAuthRateLimit · TestRefreshTokenShape · TestTOTPEnrollmentFlow · TestPasswordRotation |
| admin (apps list/create · bundle-config · keys list/generate/status/reset-hwid · stats · audit + verify) | admin_test (TestAppsKeysValidateFlow) · crm_test (stats/audit) |
| validate (v4 · legacy · public-key · handshake init/verify + ECDH/AEAD vectors) | server_test · handshake_test (TestHandshakeFlow + vector tests) |
| CRM (customers CRUD · deals PATCH · keys→customer · CEO) | crm_test (TestCRMStatsAuditFlow) |
| federation (nodes CRUD · pull HMAC) + `POST /sync` (node mode) | handshake_test (TestFederationFlow) · sync_test (TestNodeSyncFlow) |
| backup/restore (roundtrip · tamper · mixed-instance · shape · secrets) | backup_test (4 tests) |
| builds (lua e2e · failure path · validation matrix · QUEUE_FULL) | builds_test (4 tests, slice6c) |
| cross-cutting (health · static/site/panel/docs · 404/405 · origin · rate · body limits · method parity · config/secrets/audit/ratelimit/ffkey/ffecdsa units) | server_test · config/db/audit/authn/ffkey/ratelimit package tests |

Cửa sổ mỏng đã chấp nhận (Node side, có lý do): `Panel UI` không browser-E2E
(copy-lint + contract tests thay) — Go side tương đương (không UI trong server-go).
