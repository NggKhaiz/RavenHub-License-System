# server/ — Central service (Node)

Service HTTP chính của FOXFORGE: Express + SQLite (WAL), zero external
service, chạy bằng `npm start` từ **root repo** (root `package.json`
trỏ `server/src/index.js`).

## Chạy & test

```bash
npm start              # từ root → http://localhost:5000
npm run dev            # node --watch (dev)
npm test               # toàn bộ suite (unit + integration) — server là trung tâm
npm run test:pen       # pen-test subset (p2 + harden)
```

## Cấu trúc

| Đường | Vai trò |
|---|---|
| `src/index.js` | entry — load config, tạo app, listen |
| `src/app.js` | app factory: rate2 tầng → routers → static (panel/site) → error handler |
| `src/config.js` | env + secrets (tự sinh/seal), production hardening (secret ≥32 ký tự) |
| `src/middleware/` | security headers (CSP/HSTS/Origin-check) · JWT · sign-verify · cookies |
| `src/routes/` | auth · validate (FF1 handshake) · keys/apps · builds · backup · federation · dav · admin |
| `src/services/` | db · ratelimit · audit (HMAC chain) · auth (scrypt/TOTP/JWT) · builds worker |
| `src/db/` | schema + migration (prepared statements, WAL, `db.tx()` nguyên tử mutation+audit) |
| `src/bot/` | (legacy path — bot thật ở [`../bot/`](../bot/)) |

## Bất biến

- **Fail-closed**: thiếu secret/MAC/toolchain → từ chối, không warning.
- Mọi mutation pairing với `audit.record` trong **cùng** `db.tx()`.
- Route **không** đụng SQL trực tiếp — qua `services` + prepared stmt.
- Rate limit2 tầng (global + IP) **trước** json parser; auth thêm tầng
  theo username + express-rate-limit (model CodeQL CWE-770).

Docs sâu: [`../SECURITY.md`](../SECURITY.md) ·
[`../docs/SETUP.md`](../docs/SETUP.md) ·
[API reference](https://nggkhaiz.github.io/RavenHub-License-System/api/).
