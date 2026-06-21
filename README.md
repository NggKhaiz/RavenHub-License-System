# ravenhubz License System

Hệ thống license key cho tool Node.js: gắn HWID, thu hồi từng key từ xa (gần real-time),
token ký Ed25519 (client tự xác minh offline), web dashboard quản lý toàn bộ vòng đời key
(tạo/thu hồi/thùng rác/audit log), và tool đóng gói tool của bạn thành binary có nhúng
license check + TUI nhập key + minify + obfuscate.

Chạy 100% miễn phí — không thẻ tín dụng, không KYC (xem phần "Free hosting" bên dưới).

```
.gitignore
render.yaml              ← Render Blueprint (1-click deploy)
server/                  ← license server, deploy lên Render — copy nội dung ra ROOT repo
  server.cjs               API + dashboard route + audit log + brute-force lockout + self-ping
  db.cjs                   Turso/libsql layer + bulk ops + trash (soft-delete)
  crypto-keys.cjs          Ed25519 keypair, env-var based
  admin-cli.cjs            CLI: create/revoke/unrevoke/reset-hwid/notes/clean-all/list
  dashboard.html           Web điều khiển — Catppuccin Mocha, full KEYMANAGE
  package.json
  .env.example
client/
  license-client.cjs      Bản gốc — CHỈ để tham khảo/chỉnh sửa. build-protected.cjs đã
                           nhúng sẵn nội dung này, không cần copy tay nữa.
build-tool/
  build-protected.cjs     CHỈ 1 FILE — tự chứa license-client.cjs (base64), không phụ
                           thuộc file ngoài. Chạy ở máy bạn để đóng gói tool cho khách.
  package.json             devDeps: esbuild, javascript-obfuscator, @yao-pkg/pkg
```

> ⚠️ Nếu bạn chỉnh sửa logic trong `client/license-client.cjs`, phải **build lại**
> `build-protected.cjs` để nhúng bản mới (script generate nằm trong lịch sử trò chuyện —
> hỏi lại nếu cần). Tự sửa tay base64 trong `build-protected.cjs` sẽ hỏng file.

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

⚠️ Copy **toàn bộ** token (1 dòng dài bắt đầu `eyJ...`), dán bằng clipboard — không gõ tay.
Dán sai token là nguyên nhân lỗi `HTTP 401` phổ biến nhất khi server khởi động.

### Bước 2: Sinh Ed25519 keypair

```bash
cd server && npm install
node crypto-keys.cjs
```
Copy `PRIVATE_KEY_PEM` và `PUBLIC_KEY_PEM` in ra — dùng ở bước 3.
⚠️ Lưu `PRIVATE_KEY_PEM` riêng, chỗ an toàn. Mất là mất, không phục hồi được.

### Bước 3: Push lên GitHub

Cấu trúc repo phải **khớp với `render.yaml`** (không dùng `rootDir`) — nghĩa là nội dung
**bên trong** thư mục `server/` (server.cjs, db.cjs, package.json...) phải nằm thẳng ở
**root repo**, không bọc trong thư mục con `server/`.

Đảm bảo có file `.gitignore` (gửi kèm) **trước khi** `git add` lần đầu — tránh dính
`node_modules/` vào repo (nguyên nhân lỗi `npm error Cannot read properties of null
(reading 'matches')` từng gặp).

### Bước 4: Deploy lên Render

1. Render → **New +** → **Blueprint** → chọn repo.
2. Vào **Environment**, điền: `TURSO_URL`, `TURSO_TOKEN`, `PRIVATE_KEY_PEM`, `PUBLIC_KEY_PEM`.
   `ADMIN_SECRET` Render tự sinh — copy lại để dùng dashboard/CLI.
3. Có URL thật rồi, thêm `SELF_PING_URL=https://<your-app>.onrender.com/api/v1/health`
   (mặc định tự ping mỗi **5 phút**, chỉnh bằng `SELF_PING_INTERVAL_MS` nếu muốn).
4. **Manual Deploy**.

### Troubleshooting — các lỗi đã gặp thật và cách fix

| Log lỗi | Nguyên nhân | Fix |
|---|---|---|
| `Root directory "server" does not exist` | `render.yaml` có `rootDir: server` nhưng repo không có thư mục con đó | Bỏ dòng `rootDir` (bản gửi đã bỏ sẵn) |
| `npm error Cannot read properties of null (reading 'matches')` | Cache build hỏng, hoặc `node_modules/` (tạo bởi pnpm) bị commit nhầm | Render → Manual Deploy → **Clear build cache & deploy**. Nếu vẫn lỗi: `git rm -r --cached node_modules`, thêm `.gitignore` |
| `LibsqlError: SERVER_ERROR: ... HTTP status 401` khi start | `TURSO_TOKEN` sai/thiếu/dán lỗi | Tạo token mới, dán lại cẩn thận. Server sẽ tự báo rõ nguyên nhân thay vì stack trace dài |
| `Cannot find module 'express'` dù build log show đúng | `package.json` ở root repo bị nhầm thành bản của `build-tool` (devDeps esbuild/obfuscator/pkg thay vì express/@libsql) | Kiểm tra `package.json` ở root đúng là bản server (có `express`, `@libsql/client`, KHÔNG có `esbuild`/`pkg`) |

---

## Phần 2 — Web Dashboard (điều khiển toàn bộ, không cần CLI)

```
https://<your-app>.onrender.com/admin/dashboard
```
Đăng nhập bằng Server URL + Admin Secret (lưu `sessionStorage`, **tự đăng xuất sau 15 phút
không thao tác**).

**Tab "Danh sách key"**
- Tạo key mới (tool, khách hàng, số máy tối đa, hạn dùng, ghi chú)
- Sửa ghi chú trực tiếp (bấm vào ô ghi chú)
- ✅ Chọn nhiều (checkbox) → thu hồi / kích hoạt lại / chuyển vào thùng rác hàng loạt
- Thu hồi/kích hoạt lại 1 key lẻ vẫn cần nhập lại key đầy đủ (xác nhận — server chỉ lưu hash)

**Tab "🗑 Thùng rác"** — key bị "xoá mềm" (vẫn còn dữ liệu, ẩn khỏi danh sách chính)
- Khôi phục (chọn nhiều) hoặc **xoá vĩnh viễn** (gõ `DELETE` xác nhận — KHÔNG hoàn tác được)

**Tab "📜 Nhật ký"** — audit log mọi hành động admin (tạo/thu hồi/bulk/clean-all...), kèm
thời gian + IP, không thể chỉnh sửa qua dashboard (chỉ đọc).

**Danger Zone** — xoá toàn bộ database (key + activations, không xoá audit log), gõ
`DELETE_EVERYTHING` để xác nhận.

CLI vẫn dùng song song nếu thích scripting:
```bash
export ADMIN_SECRET=...
export LICENSE_SERVER_URL=https://your-app.onrender.com
node server/admin-cli.cjs create --tool m2_tool --customer "A" --max 1 --days 365
node server/admin-cli.cjs notes --key RVHZ-... --text "Đã thanh toán MoMo"
node server/admin-cli.cjs clean-all --confirm DELETE_EVERYTHING
```

### Bảo mật server (nâng cấp)

- **Brute-force lockout**: sai `ADMIN_SECRET` 10 lần trong 10 phút → khoá IP đó 15 phút (429).
- **Security headers**: `X-Frame-Options`, `X-Content-Type-Options`, `Strict-Transport-Security`.
- **HTTPS redirect** tự động (bỏ qua khi chạy local).
- **Audit log** không thể xoá qua dashboard, sống sót qua cả "Xoá toàn bộ".
- Token client ký **Ed25519** — không có cách nào giả mạo nếu không có `PRIVATE_KEY_PEM`.

---

## Phần 3 — Đóng gói tool thành binary (license + TUI + minify + obfuscate)

```bash
cd build-tool
npm install   # esbuild, javascript-obfuscator, @yao-pkg/pkg
```

### Chế độ A — Bake 1 key sẵn cho 1 khách cụ thể

```bash
node build-protected.cjs \
  --input tool.cjs --output mytool \
  --server https://your-app.onrender.com --tool m2_tool --key RVHZ-XXXX-XXXX-XXXX-XXXX \
  --copyright "@nggkhaiz" --contact "t.me/yourhandle" \
  --minify --obfuscate high --check-interval 60 \
  --pkg linux,win,macos --outdir ./dist
```
→ Binary này chỉ chạy với đúng key đã bake sẵn. Mỗi khách 1 bản build riêng.

### Chế độ B — Binary generic, khách tự nhập key qua TUI (khuyên dùng)

```bash
node build-protected.cjs \
  --input tool.cjs --output mytool \
  --server https://your-app.onrender.com --tool m2_tool --prompt-key \
  --copyright "@nggkhaiz" --contact "t.me/yourhandle" \
  --minify --obfuscate high --pkg linux,win,macos --outdir ./dist
```
→ **Build 1 lần, gửi cho bao nhiêu khách cũng được.** Lần chạy đầu, tool hiện khung TUI
hỏi key (tối đa 3 lần thử, validate trực tiếp với server), sau đó tự lưu lại — lần sau
không hỏi nữa.

### Tham số đầy đủ

| Flag | Bắt buộc? | Mô tả |
|---|---|---|
| `--input` | ✅ | File `.cjs` nguồn |
| `--output` | ✅ | Tên file output (không có đuôi) |
| `--server` | ✅ | URL license server |
| `--tool` | ✅ | Tool ID — phải khớp lúc tạo key |
| `--key` hoặc `--prompt-key` | ✅ (1 trong 2) | Bake key sẵn / hoặc hỏi qua TUI |
| `--copyright` | — | Tên hiện ở banner + watermark (mặc định `ravenhubz`) |
| `--contact` | — | Thông tin liên hệ kèm theo (Telegram, email...) |
| `--check-interval` | — | Giây giữa các lần check lại server (mặc định **60** — gần real-time) |
| `--minify` | — | esbuild minify |
| `--obfuscate low\|medium\|high` | — | Mức obfuscate cấu trúc code (không anti-debug) |
| `--pkg linux,win,macos` | — | Đóng binary cho các nền tảng này |
| `--outdir` | — | Thư mục output (mặc định `./dist`) |

⚠️ Lần build binary đầu tiên, `pkg` tự tải base Node.js binary (~50-80MB/platform) từ
GitHub releases — cần mạng bình thường. Lần sau dùng cache, nhanh hơn nhiều.

### Hành vi license trong tool đã build (đã test thật)

- **Mỗi lần khởi động** đều hỏi server trước (security-first) — chỉ dùng cache khi server
  thật sự không kết nối được (offline grace).
- **Check lại định kỳ** trong lúc chạy (mặc định 60s) — revoke trên server sẽ cắt tool
  đang chạy trong vòng tối đa 1 chu kỳ, không cần đợi khởi động lại.
- **Watermark** `© <copyright>` tự in lại mỗi chu kỳ check (qua stderr, không phá luồng
  output chính của tool).
- TUI nhập key: sai tối đa 3 lần thì thoát; đúng thì lưu lại (`~/.config/ravenhubz-license/`).
- Không có anti-debug / anti-hook / self-defending — license không hợp lệ thì thoát rõ
  ràng (`process.exit(1)`), không can thiệp tiến trình khác trên máy người dùng.

### Quy trình cho mỗi khách hàng mới

1. Tạo key qua dashboard hoặc CLI (gắn `customerName` + ghi chú để dễ tra cứu sau này).
2. Chế độ A: build riêng 1 bản với `--key`. Chế độ B (khuyên dùng): build 1 lần với
   `--prompt-key`, gửi cùng 1 file cho mọi khách, mỗi người tự nhập key của họ.
3. Gửi binary cho khách (mình không upload hộ lên host ngoài được — bạn tự tải file
   `.exe`/binary về máy rồi tự đưa lên đâu tùy bạn, vd GitHub Releases).

### Giới hạn cần biết thật

- **Không có obfuscation nào "100% không decode được"** — đây là giới hạn vật lý của
  phần mềm chạy phía client (trusted client problem), không riêng gì tool này. Lớp bảo vệ
  thật nằm ở license server (revoke + HWID), không phải độ khó đọc của code.
- Build binary (`--pkg`) chạy ở máy bạn, không chạy được trên Render free tier (không đủ
  RAM/đĩa, filesystem bị xoá mỗi lần restart) — đây là lý do `build-tool/` tách riêng khỏi
  `server/`, không tích hợp lên web được.

---

## Free hosting — đã xác minh không thẻ, không KYC (06/2026)

| | Thẻ tín dụng? | KYC? | Free tier còn? |
|---|---|---|---|
| **Render** (web service) | ❌ Không | ❌ Không | ✅ 750h/tháng |
| **Turso** (database) | ❌ Không | ❌ Không | ✅ 9GB, 500 DB |

⚠️ Hiếm gặp: 1 số tài khoản Render bị hệ thống chống gian lận đòi thẻ dù free tier — nếu
gặp, thử đăng ký bằng GitHub OAuth thay vì email.

❌ Đã loại Railway (chỉ còn $5 credit dùng 1 lần) và Fly.io (không còn free tier cho tài
khoản mới) khỏi danh sách.

## Giới hạn hosting cần biết

- Render free: ngủ sau 15 phút không traffic, cold start 30-60s. Self-ping (mặc định 5
  phút) giảm tần suất ngủ nhưng không loại bỏ hoàn toàn.
- Turso free: 9GB, 500 DB, 1 tỷ row reads/tháng — dư dùng cho quy mô vài trăm key.
