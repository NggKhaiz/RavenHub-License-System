# ravenhubz License System

Hệ thống license key cho tool Node.js: gắn HWID, thu hồi từng key từ xa, token ký Ed25519
(client tự xác minh offline), web dashboard quản lý, và tool đóng gói tool của bạn thành
binary có nhúng license check + minify + obfuscate.

Chạy 100% miễn phí — không thẻ tín dụng, không KYC (xem phần "Free hosting" bên dưới).

```
.gitignore
render.yaml              ← Render Blueprint (1-click deploy)
server/                  ← license server, deploy lên Render
  server.cjs
  db.cjs
  crypto-keys.cjs
  admin-cli.cjs
  dashboard.html
  package.json
  .env.example
client/
  license-client.cjs     ← nhúng vào tool cần bảo vệ (build-tool tự làm việc này)
build-tool/               ← chạy ở máy bạn để đóng gói tool cho từng khách hàng
  build-protected.cjs
  package.json
```

---

## Phần 1 — Deploy License Server (free, không thẻ)

### Bước 1: Tạo database Turso

```bash
curl -sSfL https://get.tur.so/install.sh | bash
turso auth signup
turso db create rvhz-license
turso db show rvhz-license --url        # → TURSO_URL
turso db tokens create rvhz-license     # → TURSO_TOKEN
```

⚠️ Copy **toàn bộ** token (1 dòng dài bắt đầu `eyJ...`), dán bằng clipboard — không gõ tay,
không để dính khoảng trắng/xuống dòng thừa. Dán sai token là nguyên nhân lỗi phổ biến nhất
(server báo `HTTP 401` khi khởi động).

### Bước 2: Sinh Ed25519 keypair

```bash
cd server && npm install
node crypto-keys.cjs
```
Copy `PRIVATE_KEY_PEM` và `PUBLIC_KEY_PEM` in ra — dùng ở bước 3.
⚠️ Lưu `PRIVATE_KEY_PEM` riêng, chỗ an toàn. Mất là mất, không phục hồi được.

### Bước 3: Push lên GitHub

Cấu trúc repo phải **khớp với `render.yaml`** — file này không dùng `rootDir`, nghĩa là
`server.cjs`, `db.cjs`, `package.json`... phải nằm **thẳng ở root repo** (không bọc trong
thư mục `server/` khi push, dù trong bộ file mình gửi nó nằm trong thư mục `server/` —
copy nội dung *bên trong* `server/` ra root repo của bạn).

Đảm bảo có file `.gitignore` (mình gửi kèm) **trước khi** `git add` lần đầu, để không bị
dính `node_modules/` vào repo — đây là nguyên nhân gây lỗi build khó hiểu nhất bọn mình từng
gặp (`npm error Cannot read properties of null (reading 'matches')`, do npm install đè lên
node_modules cũ tạo bởi pnpm).

### Bước 4: Deploy lên Render

1. Render → **New +** → **Blueprint** → chọn repo.
2. Vào **Environment**, điền: `TURSO_URL`, `TURSO_TOKEN`, `PRIVATE_KEY_PEM`, `PUBLIC_KEY_PEM`.
   `ADMIN_SECRET` Render tự sinh — copy lại để dùng dashboard/CLI.
3. Có URL thật rồi, quay lại thêm `SELF_PING_URL=https://<your-app>.onrender.com/api/v1/health`
   (tránh service ngủ sau 15 phút không traffic).
4. **Manual Deploy**.

### Troubleshooting — các lỗi đã gặp thật và cách fix

| Log lỗi | Nguyên nhân | Fix |
|---|---|---|
| `Root directory "server" does not exist` | `render.yaml` có `rootDir: server` nhưng repo không có thư mục con đó | Bỏ dòng `rootDir` (bản mình gửi đã bỏ sẵn) |
| `npm error Cannot read properties of null (reading 'matches')` | Cache build cũ bị hỏng, **hoặc** `node_modules/` (tạo bởi pnpm) bị commit nhầm vào repo | (1) Render → Manual Deploy → **Clear build cache & deploy**. (2) Nếu vẫn lỗi: kiểm tra repo có `node_modules/` không, xoá bằng `git rm -r --cached node_modules`, thêm `.gitignore` |
| `LibsqlError: SERVER_ERROR: ... HTTP status 401` khi start | `TURSO_TOKEN` sai/thiếu/dán lỗi | Tạo token mới `turso db tokens create <db>`, dán lại cẩn thận vào Render → Environment. Bản `db.cjs`/`server.cjs` mới sẽ báo lỗi này rõ ràng ngay thay vì in stack trace dài |

### Web Dashboard

```
https://<your-app>.onrender.com/admin/dashboard
```
Đăng nhập bằng Server URL + Admin Secret (lưu `sessionStorage`, mất khi đóng tab).
Tạo/thu hồi/kích hoạt lại key, xem activations, dọn DB — không cần SSH/CLI.

> Revoke/unrevoke yêu cầu nhập lại key đầy đủ vì server chỉ lưu **hash**, không lưu
> plaintext (kể cả dashboard cũng không đọc lại được) — tự lưu key đã giao cho khách ở
> chỗ khác (spreadsheet/CRM riêng).

CLI vẫn dùng song song:
```bash
export ADMIN_SECRET=...
export LICENSE_SERVER_URL=https://your-app.onrender.com
node server/admin-cli.cjs create --tool m2_tool --customer "A" --max 1 --days 365
```

---

## Phần 2 — Đóng gói tool thành binary (nhúng license + minify + obfuscate)

```bash
cd build-tool
npm install   # esbuild, javascript-obfuscator, @yao-pkg/pkg
```

### Dùng cơ bản — chỉ nhúng license, không minify/obfuscate/đóng binary

```bash
node build-protected.cjs \
  --input /path/to/tool.cjs \
  --output mytool \
  --server https://your-app.onrender.com \
  --tool m2_tool \
  --key RVHZ-XXXX-XXXX-XXXX-XXXX \
  --outdir ./dist
```
→ ra `dist/mytool.cjs`, chạy bằng `node dist/mytool.cjs`, đã có license check.

### Thêm minify + obfuscate

```bash
node build-protected.cjs \
  --input tool.cjs --output mytool \
  --server https://your-app.onrender.com --tool m2_tool --key RVHZ-XXXX-... \
  --minify --obfuscate medium --outdir ./dist
```
`--obfuscate` nhận `low` / `medium` / `high` — càng cao càng khó đọc nhưng file càng to,
chạy chậm hơn 1 chút. **Không có** flag `self-defending`/`debug-protection` (mấy flag đó
chuyên để né debugger, không phải bảo vệ code thông thường — cố tình bỏ).

### Thêm đóng binary (không cần Node.js ở máy khách)

```bash
node build-protected.cjs \
  --input tool.cjs --output mytool \
  --server https://your-app.onrender.com --tool m2_tool --key RVHZ-XXXX-... \
  --minify --obfuscate medium --pkg linux,win,macos --outdir ./dist
```
→ `dist/binaries/mytool-linux`, `mytool-win.exe`, `mytool-macos` — chạy thẳng, không cần
cài Node.js. `--pkg` nhận danh sách phân tách dấu phẩy: `linux`, `win`, `macos`.

⚠️ Lần build binary đầu tiên, `pkg` tự tải base Node.js binary (~50-80MB/platform) từ
GitHub releases — cần mạng bình thường, không qua proxy chặn. Lần sau sẽ dùng cache,
nhanh hơn nhiều.

### Quy trình cho mỗi khách hàng mới

1. Tạo key riêng cho khách: `node server/admin-cli.cjs create --tool m2_tool --customer "Tên khách" --max 1 --days 365`
2. Build binary nhúng đúng key đó: `node build-protected.cjs ... --key <key-vừa-tạo> ...`
3. Gửi binary cho khách. Mỗi khách 1 key riêng → revoke/reset độc lập, không ảnh hưởng khách khác.

### Đã test thật (không phải lý thuyết)

- Inject license check + minify + obfuscate medium → chạy đúng, banner copyright hiện ra,
  output gốc của tool không đổi.
- Revoke key trên server → chạy lại file đã build (kể cả bản đã obfuscate) → bị chặn ngay,
  thông báo rõ ràng, exit code 1.
- Lệnh `pkg` đóng binary chạy đúng cú pháp (test ở sandbox bị chặn mạng tải Node base binary
  do tường lửa sandbox, không phải lỗi code — sẽ tải được bình thường trên máy bạn).

---

## Free hosting — đã xác minh không thẻ, không KYC (06/2026)

| | Thẻ tín dụng? | KYC? | Free tier còn? |
|---|---|---|---|
| **Render** (web service) | ❌ Không | ❌ Không | ✅ 750h/tháng |
| **Turso** (database) | ❌ Không | ❌ Không | ✅ 9GB, 500 DB |

⚠️ Hiếm gặp: 1 số tài khoản Render bị hệ thống chống gian lận đòi thẻ dù free tier (có vẻ
theo vùng/IP lúc đăng ký) — nếu gặp, thử đăng ký bằng GitHub OAuth thay vì email.

❌ Đã loại Railway (chỉ còn $5 credit dùng 1 lần) và Fly.io (không còn free tier cho tài
khoản mới) khỏi danh sách — cả hai từng free nhưng đổi chính sách, nhiều hướng dẫn cũ trên
mạng vẫn ghi nhầm là free.

## Giới hạn cần biết

- Render free: ngủ sau 15 phút không traffic, cold start 30-60s khi thức dậy. Self-ping
  giảm tần suất ngủ nhưng không loại bỏ hoàn toàn.
- Turso free: 9GB, 500 DB, 1 tỷ row reads/tháng — dư dùng cho quy mô vài trăm key.
- `node:sqlite` (nếu dùng local dev `file:` thay vì Turso) vẫn experimental ở Node 22, chỉ
  cảnh báo chứ không lỗi.
