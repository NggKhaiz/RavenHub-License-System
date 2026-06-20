# ravenhubz License System v2 — Free Hosting Edition

Chạy được trên hosting Node.js miễn phí (Render) — không cần VPS, không cần thẻ tín dụng.

## ✅ $0 thật, không thẻ, không KYC — đã kiểm tra (06/2026)

| | Yêu cầu thẻ tín dụng? | Yêu cầu KYC/giấy tờ? | Free tier còn không? |
|---|---|---|---|
| **Render** (web service) | ❌ Không | ❌ Không (chỉ email/GitHub login) | ✅ Còn — 750h/tháng |
| **Turso** (database) | ❌ Không | ❌ Không | ✅ Còn — 9GB, 500 DB |

Stack đề xuất ở dưới (Render + Turso) **đáp ứng đúng yêu cầu** không bỏ tiền, không thẻ, không KYC.

⚠️ Lưu ý nhỏ: một số tài khoản Render bị hệ thống chống gian lận của họ yêu cầu thẻ dù
đang ở free tier (gặp ở 1 số case lẻ trên forum của Render, có vẻ liên quan vùng địa lý/IP
khi đăng ký). Nếu gặp tình huống này: thử đăng ký bằng GitHub OAuth thay vì email, hoặc dùng
VPN sang region khác lúc đăng ký. Đa số người dùng không gặp vấn đề này.

❌ **Đã loại bỏ khỏi danh sách:** Railway (giờ chỉ có $5 credit dùng 1 lần, hết là phải trả
thẻ) và Fly.io (không còn free tier cho tài khoản mới, bắt buộc thẻ ngay từ đầu) — cả hai
từng free nhưng đã đổi chính sách, nhiều bài hướng dẫn cũ trên mạng vẫn ghi free nên dễ gây nhầm.


**Thay đổi so với v1:**
| | v1 (VPS) | v2 (Free hosting) |
|---|---|---|
| Database | `node:sqlite` (file local) | [Turso](https://turso.tech) (SQLite cloud, free 500 DB / 9GB) |
| Ed25519 keypair | Lưu file trên đĩa | Lưu trong **env vars** (đa số free host không giữ filesystem qua lần deploy) |
| Quản lý key | Chỉ có CLI | **Web dashboard** (`/admin/dashboard`) + CLI vẫn dùng được song song |
| Giữ server thức | Không cần (VPS luôn chạy) | Self-ping mỗi 14 phút (free tier Render ngủ sau 15p không traffic) |
| Dọn dẹp DB | Thủ công | Tự động xoá activation của key hết hạn/revoked mỗi 6h |

---

## Bước 1 — Tạo database Turso (free, 2 phút)

```bash
curl -sSfL https://get.tur.so/install.sh | bash
turso auth signup          # hoặc: turso auth login
turso db create rvhz-license
turso db show rvhz-license --url        # → TURSO_URL
turso db tokens create rvhz-license     # → TURSO_TOKEN
```

## Bước 2 — Sinh Ed25519 keypair

```bash
cd server
npm install
node crypto-keys.cjs
```
In ra `PRIVATE_KEY_PEM` và `PUBLIC_KEY_PEM` — copy cả hai, dùng ở bước 3.
⚠️ Lưu `PRIVATE_KEY_PEM` riêng ở chỗ an toàn (password manager). Mất là mất hết, không phục hồi được.

## Bước 3 — Deploy lên Render (free tier)

1. Push code này lên GitHub repo riêng.
2. Render → **New +** → **Blueprint** → chọn repo (đã có sẵn `render.yaml`).
3. Sau khi service tạo xong, vào **Environment** điền:
   - `TURSO_URL`, `TURSO_TOKEN` (bước 1)
   - `PRIVATE_KEY_PEM`, `PUBLIC_KEY_PEM` (bước 2)
   - `ADMIN_SECRET` Render tự sinh sẵn — copy lại để dùng cho dashboard/CLI
4. Sau khi có URL thật (vd `https://rvhz-license.onrender.com`), quay lại Environment thêm:
   - `SELF_PING_URL=https://rvhz-license.onrender.com/api/v1/health`
   → tránh service bị sleep do free tier không hoạt động 15 phút.
5. Redeploy.

**Không dùng Render?** Các lựa chọn khác **đã xác nhận còn miễn phí, không cần thẻ** tính đến
06/2026: Cloudflare Workers / Deno Deploy (chạy được nhưng cần sửa `server.cjs` sang mô hình
serverless vì không hỗ trợ `setInterval` chạy nền liên tục — phức tạp hơn, chỉ nên đổi nếu
Render thực sự không dùng được). Tránh Railway và Fly.io — cả hai đã bỏ free tier thật sự,
chỉ còn credit dùng thử rồi bắt buộc thẻ.

## Bước 4 — Mở Web Dashboard

```
https://<your-app>.onrender.com/admin/dashboard
```
Nhập Server URL + Admin Secret (lưu trong `sessionStorage`, mất khi đóng tab — không lưu lâu dài
trên trình duyệt để tránh lộ nếu máy bị truy cập trái phép).

Từ dashboard: tạo key, xem danh sách, thu hồi/kích hoạt lại, xem số máy đã kích hoạt, dọn DB —
không cần SSH hay CLI.

> **Vì sao revoke/unrevoke phải nhập lại key đầy đủ?** Server chỉ lưu **hash** của key, không
> bao giờ lưu plaintext — kể cả dashboard cũng không đọc lại được key gốc sau khi tạo. Đây là
> thiết kế bảo mật cố ý (giống cách GitHub/Stripe hiện token). Bạn cần tự lưu key đã giao cho
> từng khách (CRM, spreadsheet riêng...) để revoke khi cần.

CLI vẫn dùng được song song nếu thích scripting:
```bash
export ADMIN_SECRET=...
export LICENSE_SERVER_URL=https://your-app.onrender.com
node server/admin-cli.cjs create --tool m2_tool --customer "A" --max 1 --days 365
```

## Bước 5 — Nhúng vào tool

Giống hệt v1 — copy `client/license-client.cjs` vào source tool, gọi trước khi chạy logic chính:

```javascript
const license = require('./license-client.cjs');
await license.protect({
  serverUrl: 'https://your-app.onrender.com',
  toolId: 'm2_tool',
  licenseKey: 'RVHZ-XXXX-XXXX-XXXX-XXXX',
  publicKeyPem: `-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----`,  // từ bước 2
});
```

## Giới hạn cần biết khi dùng free tier

- **Render free**: ngủ sau 15 phút không traffic → request đầu tiên sau khi ngủ chậm
  (cold start ~30-50s). Self-ping giảm tần suất ngủ nhưng Render vẫn có thể giới hạn
  giờ chạy/tháng (~750h free — đủ chạy 24/7 cho 1 service).
- **Turso free**: 500 databases, 9GB tổng dung lượng, 1 tỷ row reads/tháng — với quy mô
  vài trăm key + vài nghìn lượt validate/ngày thì dư sức dùng lâu dài.
- Vẫn nên có HTTPS (Render tự cấp free SSL cho domain `.onrender.com`) — không cần tự cấu hình.

## File structure

```
render.yaml              ← Render Blueprint (1-click deploy)
server/
  server.cjs               API + dashboard route + auto-cleanup + self-ping
  db.cjs                    Turso/libsql layer (async)
  crypto-keys.cjs           Ed25519 keypair, env-var based (không lưu file)
  admin-cli.cjs             CLI quản lý key (giống v1, không đổi)
  dashboard.html            Web điều khiển — 1 file, không cần build step
  .env.example
client/
  license-client.cjs        Nhúng vào tool cần bảo vệ (không đổi so với v1)
```
