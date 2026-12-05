# FOXFORGE — Coverage map (endpoint × test)

> Phase 3 exit artifact · 2026-12-02 · **mọi endpoint ≥1 test** · gap đóng: `logout`, `POST /api/sync`, build running-job recovery, crash/corruption/fault-injection.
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

## Accepted thin spots (kèm lý do)

- **`POST /api/sync`**: route = wrapper mỏng `requireJWT + fedSync.syncOnce()` — coverage chính ở service level (p6 "sync pulls all batches" + phase1d cursor bug); phase3 thêm JWT-gate + failure-shape qua HTTP.
- **`GET /apps/:slug/bundle-config`**: contract test p3 (salts/pubkey trong response, không leak private).
- **Panel UI**: không có browser-E2E (không Playwright trong stack) — gate gián tiếp = copy-lint + detect + API contract tests.
