# FOXFORGE — Operations runbook (0đ trên free plan)

> Phase 6 · Monitoring + incident + release ·kèm theo [`DEPLOY.md`](DEPLOY.md) (deploy/backup flow).
> Nguyên tắc: **không có shell trên Render free** → mọi thao tác qua API/Panel/GitHub UI.

##1. Monitoring (miễn phí)

### UptimeRobot — ping health (5 phút/lần, free50 monitors)

1. [uptimerobot.com](https://uptimerobot.com) → Add New Monitor
2. Type: **HTTP(s)** · URL: `https://foxforge.onrender.com/api/health`
3. Interval: **5 minutes** · Alert contacts: email/Telegram bạn
4. Expected body: `{"status":"online","v":1,...}` — Monitor DOWN = server chết/wake fail

> Free plan spin-down ~15 phút idle → wake có thể30-60s; UptimeRobot timeout
> mặc định **>30s** nên không false-alarm khi wake. Đặt alert nếu DOWN **2 lần liên tiếp** (tránh flap khi redeploy).

### Xem "sức khỏe" từ trong app

- `GET /api/stats` — validation24h, build queue, federation, rates (dùng Panel Dashboard/CEO view)
- `GET /api/audit/verify` — chuỗi audit còn nguyên vẹn (`{ok:true}`) — chạy sau MỖI restore/redeploy
- RSS/load: xem `test:load` / `test:soak` trước khi ship (budget: p95≤5ms · RSS≤120MB · soak steady ≤240MB)

### Alert nên thiết

| Signal | Nguồn | Hành động |
|---|---|---|
| Monitor DOWN ×2 | UptimeRobot | Xem Render dashboard → deploy log → restart service |
| `audit/verify` ok:false | script curl5' /lần | **STOP** — khôi phục từ backup ngay (§3) |
| validate429 spike | stats/audit | Brute-force thật → để budget tự chặn; xem IP pattern |
| RSS > 200MB kéo dài | load/soak trước ship | Chạy `test:soak` reproduce → heap leak nghi ngờ |

##2. Redploy checklist (mỗi lần push production)

```
1. Panel → Settings → Backup & restore → "Download backup"   ← BẮT BUỘC
2. GitHub → Actions → xem CI xanh trên sắp deploy
3. Render → Deploy (auto theo main, hoặc Manual Deploy)
4. SAU khi boot:  POST /api/restore với bundle ở bước1  (hoặc Panel → Restore from file)
5. Verify: GET /api/audit/verify → {"ok":true} · login admin cũ · GET /api/apps có data
6. (lần đầu sau khi mất data) kiểm tra key vẫn validate được
```

Chi tiết API: [`DEPLOY.md` §4a](DEPLOY.md).

##3. Incident runbook

### A. Server không bật được (Render deploy fail / crash loop)

1. Render → Logs — tìm `[foxforge] FATAL: <lý do>`:
   - `data/.ffmaster corrupt` / `secrets` lỗi → **restore từ backup** (copy bundle, đổi file trong data/ — nhưng free plan không có shell ⇒ redeploy + `POST /api/restore` với bundle mới nhất)
   - `file is not a database` → db hỏng → restore từ backup (fail-closed đúng thiết kế: KHÔNG serve trên db rác)
2. Không có log gì? → Render dashboard → Events/Deploys → rollback commit trước (`Manual Deploy` → Deploy commit cuối xanh)

### B. Mất dữ liệu (factory reset sau redeploy — free plan)

Như flow §2 bước4-5. **Không có backup?** → data mất vĩnh viễn (đây là lý do bước1 bắt buộc).
Backup bundle chứa đủ: db + secrets + master + artifacts — restore = instance mới thành instance cũ.

### C. Admin mất mật khẩu / mất2FA

Không có forgot-password (an toàn — không reset channel để abuse):

1. **Còn cookie refresh trên máy đã đăng nhập** → vẫn giữ session → đổi mật khẩu trong Settings (cần2FA code nếu bật)
2. **Mất cả hai** → restore backup từ thời điểm còn đăng nhập được (bundle mới nhất bạn có)
3. Không có backup nào → đành factory-reset: redeploy với data trống → bootstrap admin mới → **mọi key cũ chết theo db** (issue lại từ license records đã in ra nơi khác — KHÔNG thể lách fail-closed, by design)

### D. Node federation bị nghi leak secret

`DELETE /api/federation/nodes/<id>` (Panel → Federation hoặc curl JWT) → secret cũ401 ngay → tạo node mới → đổi secret phía node.

### E. Bị brute-force / traffic lạ

- Budget tự động: per-IP auth10/phút · validate15/phút/fail →429 (không cần action)
- Pattern lạ dồn một IP → chặn tại Render/Cloudflare layer (nếu thêm CF sau này: **revisit `ipOf`** — rightmost sẽ là CF edge, xem BUG-022)
- Sau sự kiện: `GET /api/audit?action=…` lọc `login-fail` xem quy mô

### F. Bundle restore bị từ chối (400)

- `checksum` → file download hỏng → tải lại backup
- `audit chain mismatch` → db và secrets KHÔNG cùng instance (trộn bundle) → dùng đúng cặp
- `secrets pair invalid` → master/box không khớp → dùng bundle đầy đủ (không edit tay)

##4. Release engineering

```bash
# mỗi tag production:
1. CHANGELOG.md entry (Added/Fixed/Security — có BUG-XXX nếu là fix)
2. git tag v1.x.y && git push origin v1.x.y
3. CI on tag (test + docs) phải xanh → GitHub Release đính kèm notes
4. Deploy theo checklist §2
```

- CI: `.github/workflows/ci.yml` (push arena/main + PR + tag dispatch) · docs job · pages.yml (main-only)
- Docker: `Dockerfile` multi-stage + HEALTHCHECK (test p7 contract) — image build test trong CI, **không push registry trả phí**
- Dependency: `npm audit` mỗi phase (root phải0) · astro giữ pin · không `audit fix --force`

##5. Quy tắc "0đ" tóm tắt

| Nhu cầu | Công cụ0đ |
|---|---|
| Deploy | Render free (Blueprint từ `render.yaml`) |
| Backup/restore | `GET /api/backup` + Panel (không cron, không shell) |
| Uptime | UptimeRobot free50 monitors |
| Docs | GitHub Pages (Starlight) |
| CI/CD | GitHub Actions |
| Analytics sự kiện | `GET /api/audit` + `/api/stats` (trong app) |
| Disk thật | **Không có** — thay bằng backup/restore; upgrade chỉ khi cần >0đ |

## Go runtime (Phase 7 rewrite — `server-go/`)

- **Image**: [`Dockerfile.go`](../Dockerfile.go) — multi-stage `golang:alpine` → `alpine:3.22` (cgo sqlite3), binary `/app/foxforge`, non-root `foxforge` (uid 10001), tini.
- **Contract y hệt Node image**: `HOST=0.0.0.0` · `PORT=5000` · `DATA_DIR=/app/data` (`VOLUME`) · `RAVEN_ROOT=/app` · `GET /api/health` → `{"status":"online",…}` · HEALTHCHECK wget.
- **First boot**: identity ECDSA + `jwtSecret` + `sessionPepper` tự sinh vào volume `DATA_DIR` (fail-closed nếu volume read-only) — không bake secret vào image.
- **CI**: job `docker` build **cả 2 image** và health-contract cả 2 (`foxforge:ci` :5001 · `foxforge:go` :5002).
- **Cutover Render (khi user sẵn sàng, vẫn0đ)**: đổi Dockerfile path của service sang `Dockerfile.go` → redeploy → cùng env + volume; bundle backup v1 (db + secrets + master + builds) restore được giữa 2 runtime vì schema chung. Node giữ nguyên làm default cho tới lúc user chủ động switch.
