# Deploy lên Render (0đ) — hướng dẫn đầy đủ

> Mục tiêu: 1-click Blueprint từ `render.yaml` ở root repo. Mọi thứ quan
> trọng (SQLite, `secrets.json`, audit chain, artifacts) nằm dưới
> `data/` — đúng chỗ Render Disk mount khi nâng cấp plan.

## 0. Checklist trước khi deploy

- [x] Repo GitHub đã push, nhánh `main` là **default branch** — verified 2026-12-09 (v1.0.0 tagged on main)
- [x] `render.yaml` nằm ở **root** repo (Render bắt buộc)
- [x] `package-lock.json` đồng bộ với `package.json` (test
      `test/integration/deploy.test.js` kiểm tra — chạy `npm test` xanh là ok)
- [x] CI xanh trên commit sắp deploy — main `d8d9b6c` 15/15 checks
- [x] Node pin `.nvmrc` = 22 (Render đọc file này)

## 1. Deploy 1-click (Blueprint)

1. Đăng nhập [render.com](https://render.com) (free account)
2. **New + → Blueprint** → kết nối GitHub repo `NggKhaiz/RavenHub-License-System`
   (Render cần quyền GitHub App — authorize 1 lần)
3. Render đọc `render.yaml` tự động → kiểm tra:
   - `plan: free` · `region: singapore` · `buildCommand: npm ci --omit=dev`
   - `healthCheckPath: /api/health` · env `TRUST_PROXY=1`, `HOST=0.0.0.0`,
     `NODE_ENV=production`, `PUBLIC_BASE=https://foxforge.onrender.com`
4. **Apply Blueprint** → build (~2-5 phút: `npm ci` + native better-sqlite3)

**Nếu đổi tên service** → sửa `PUBLIC_BASE` trong `render.yaml` cho khớp
URL mới (artifact download + `apiBase` trong build embed dùng giá trị này).

## 2. Lần boot đầu tiên

Server tự:

- Tạo `data/.ffmaster` + `data/secrets.json` (jwtSecret / sessionPepper /
  identity) — **chmod 600**, fail-closed nếu bị sửa hỏng
- Mở SQLite `data/foxforge.db` + migrate schema
- Lắng nghe `/api/health` → `{"status":"online"}`

Bạn làm:

1. Mở `https://foxforge.onrender.com/panel/`
2. **Create first admin** (bootstrap chỉ cho phép đúng 1 lần, sau đó khóa)
3. Tạo App → issue key → validate thử

## 3. Checklist sau deploy

```bash
curl -s https://foxforge.onrender.com/api/health          # → {"status":"online"...}
curl -sI https://foxforge.onrender.com/docs | head -1     # → 302 (GitHub Pages)
```

- [ ] `/panel/` mở được, bootstrap admin thành công
- [ ] Tạo app + issue key + `POST /api/v1/validate` → `valid: true`
- [ ] Build thử 1 job (`lang: lua`) — engine runtime deps đã nằm trong
      `dependencies` nên `npm ci --omit=dev` vẫn build được
- [ ] `GET /api/audit/verify` → `{"ok":true}`

## 4. ⚠️ Rủi ro bắt buộc biết khi ở plan Free

| Hạng mục | Thực tế |
|---|---|
| **Disk** | Free **không gắn được disk** (Render yêu cầu plan paid) |
| **Filesystem** | **Ephemeral** — mỗi **redeploy = factory reset**: SQLite, `secrets.json`, audit chain, sessions, artifacts **mất hết** |
| **Spin-down** | Idle 15 phút → tắt; request đầu tiên wake lại (~30-60s) |
| **Giờ chạy** | ~750 giờ/tháng (miễn phí) |
| **Backup** | **Không có shell/FS** → dùng **Backup & restore API** (mục 4a) |

### 4a. Backup & restore trên free (bắt buộc trước MỖI redeploy)

Panel → **Settings → Backup & restore** (hoặc API trực tiếp):

```bash
# TRƯỚC khi deploy (instance cũ còn dữ liệu):
curl -H "Authorization: Bearer $TOKEN" \
  https://foxforge.onrender.com/api/backup -o backup.json

# SAU khi deploy xong (instance mới trống) — cần JWT mới (bootstrap/login):
curl -X POST -H "Content-Type: application/json" -H "Authorization: Bearer $TOKEN2" \
  -d "{\"bundle\": $(cat backup.json)}" \
  https://foxforge.onrender.com/api/restore
# → {"ok":true,"restarting":true} · server tự exit · Render restart
#   → dữ liệu cũ trở lại toàn bộ (admin, keys, licenses, audit chain)
```

- Bundle = `db` (gzip+sha256) + `secrets.json` + `.ffmaster` + artifacts —
  **đủ** để dựng lại toàn instance (audit key derive từ jwtSecret)
- Restore **validate tất cả** trước khi swap (checksum · AEAD pair ·
  schema · audit chain ↔ secrets) — bundle hỏng → 400, KHÔNG đụng dữ
  liệu hiện tại, KHÔNG restart
-Thất bại hoàn toàn fail-closed; thành công mới exit để Render boot lại

⇒ Flow free an toàn: **backup → push → deploy → restore**. Muốn bỏ
thao tác tay: xem mục 5 (paid + disk).

## 5. Nâng cấp production (persist data)

1. Render dashboard → service → **Instance Type**: `free → starter`
2. Trong `render.yaml`, **bỏ comment disk block**:

   ```yaml
   disk:
     name: foxforge-data
     mountPath: /opt/render/project/src/data   # TRÙNG dataDir mặc định
     sizeGB: 1
   ```

3. Push → Render apply → disk mount vào đúng `data/` (đường dẫn mặc định
   của app: `DB_PATH=./data/foxforge.db`, secrets/audit cùng chỗ)
   → **dữ liệu sống sót qua mọi redeploy**

> Lưu ý mount: Render **cấm** mount thẳng `/opt/render/project/src`
> (root) — chỉ mount thư mục **con** được. `…/src/data` là hợp lệ.

## 6. Auto-deploy

- Render theo dõi **default branch (`main`)** → push lên `main` = tự build +
  deploy (không cần tay)
- Nhánh `arena/…` (đang dùng cho phiên này) **không** tự deploy — tới lúc
  PR merge vào `main` thì production mới cập nhật
- Muốn test trước khi lên production: dùng **Preview environments**
  (Blueprint `previews.generation: automatic`) hoặc manually sync nhánh

## 7. Sự cố thường gặp

| Triệu chứng | Nguyên nhân / Fix |
|---|---|
| Build fail ở `npm ci` | Lockfile lệch package.json → chạy `npm install --package-lock-only`, commit lock |
| Build job `failed: ERR_MODULE_NOT_FOUND` | Engine deps lại rơi về devDependencies — test `deploy.test.js` sẽ bắt |
| Health check fail liên tục | Boot fail-closed đọc log (`data/secrets.json` corrupt → xóa data để auto-seal lại, mất dữ liệu) |
| Mọi request `429` giống nhau | Thiếu `TRUST_PROXY=1` (đã set trong render.yaml — đừng xoá) |
| Session/keys "mất" sau deploy | Plan free ephemeral (mục 4) — nâng disk (mục 5) |
| HSTS không hiện | Cần `TRUST_PROXY=1` **và** `x-forwarded-proto: https` (Render set sẵn) |

## 8. Smoke test production-like (chạy local trước khi push)

```bash
TMP=$(mktemp -d)
NODE_ENV=production HOST=127.0.0.1 PORT=4877 \
  DATA_DIR=$TMP/data DB_PATH=$TMP/x.db TRUST_PROXY=1 \
  PUBLIC_BASE=http://127.0.0.1:4877 node server/src/index.js
# khác cửa sổ:
curl -s localhost:4877/api/health
curl -sI localhost:4877/docs
```
