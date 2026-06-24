# 🦅 ravenhubz License System v3

Hệ thống license chuyên nghiệp với web dashboard, TUI check key, obfuscation maximum, anti-debug/anti-hook, auto upload catbox.moe, và đóng gói multi-platform.

## ✨ Tính năng nổi bật

### 🔐 Bảo mật cực đại
- **Ed25519 signatures** - Chữ ký số không thể giả mạo
- **HWID binding** - Khóa license theo phần cứng máy
- **Obfuscation maximum** - Mã hóa code ở mức cao nhất
- **Anti-debug detection** - Phát hiện debugger, Cheat Engine, Frida, Xposed
- **Anti-hook protection** - Chặn các công cụ hook, injection
- **Timing-based detection** - Phát hiện phân tích qua thời gian thực thi
- **Self-defending** - Tự bảo vệ khỏi modification

### 🎨 Giao diện đẹp
- **Catppuccin Mocha theme** - Theme màu tím sang trọng
- **TUI check key** - Giao diện nhập key với animation đẹp
- **Bye Bye animation** - Hiển thị thông báo đẹp khi key hết hạn/thu hồi
- **Watermark định kỳ** - In bản quyền góc màn hình

### 🌐 Web Dashboard
- Tạo/revoke/unrevoke key dễ dàng
- Bulk actions (chọn nhiều key cùng lúc)
- Trash system (thùng rác, có thể khôi phục)
- Audit log (ghi lại mọi hành động)
- Stats dashboard (thống kê chi tiết)
- HWID reset từ xa

### 🛠 Build Tool
- Đóng gói Node.js sang binary (.exe, linux, macos)
- 2 modes: Bake key sẵn hoặc Prompt key qua TUI
- Auto upload lên catbox.moe sau build
- Obfuscation tự động với mức độ tùy chọn
- Hỗ trợ multi-platform cùng lúc

### ⚡ Tối ưu cho Render Free
- Self-ping chống sleep (5 phút/lần)
- Rate limiting chống brute-force
- Brute-force protection với lockout
- SQLite/Turso DB support

---

## 📦 Cài đặt

### Yêu cầu
- Node.js >= 18.0.0
- npm hoặc pnpm

### Cài đặt nhanh
```bash
cd /workspace
npm install
```

### Biến môi trường (cho server)
```bash
# Bắt buộc
TURSO_URL="libsql://your-db.turso.io"
TURSO_TOKEN="eyJ..."

# Tùy chọn
PORT=4170
ADMIN_SECRET="your-secret-key"
OFFLINE_GRACE_HOURS=72
SELF_PING_URL="https://your-app.onrender.com/api/v1/health"
SELF_PING_INTERVAL_MS=300000
```

---

## 🚀 Sử dụng

### 1. Khởi động server
```bash
npm start
```

Server sẽ chạy tại `http://localhost:4170`

### 2. Truy cập dashboard
```
http://localhost:4170/admin/dashboard
```

### 3. Tạo license key
- Vào dashboard → Nhập thông tin khách hàng
- Chọn tool ID, số activations, thời hạn
- Click "Create Key" → Copy key gửi cho khách

### 4. Build tool với license protection

#### Mode 1: Bake key sẵn (cho 1 khách cụ thể)
```bash
node build-tool/build-protected.cjs \
  --input mytool.cjs \
  --output mytool \
  --server https://your-app.onrender.com \
  --tool my_tool_id \
  --key RVHZ-XXXX-XXXX-XXXX-XXXX \
  --copyright "@nggkhaiz" \
  --contact "t.me/yourhandle" \
  --obfuscate maximum \
  --self-defend \
  --anti-hook \
  --pkg linux,win,macos \
  --upload-catbox \
  --outdir ./dist
```

#### Mode 2: Generic binary (khách tự nhập key)
```bash
node build-tool/build-protected.cjs \
  --input mytool.cjs \
  --output mytool \
  --server https://your-app.onrender.com \
  --tool my_tool_id \
  --prompt-key \
  --copyright "@nggkhaiz" \
  --obfuscate maximum \
  --self-defend \
  --anti-hook \
  --pkg linux,win,macos \
  --upload-catbox \
  --outdir ./dist
```

### 5. Admin CLI (quản lý qua command line)
```bash
# Tạo key
npm run admin -- create --customer "John Doe" --tool my_tool --max-act 1 --days 30

# Revoke key
npm run admin -- revoke RVHZ-XXXX-XXXX-XXXX-XXXX

# Reset HWID
npm run admin -- reset-hwid RVHZ-XXXX-XXXX-XXXX-XXXX --hwid abc123

# Xem danh sách key
npm run admin -- list
```

---

## 🔧 Tích hợp vào tool của bạn

### Bước 1: Nhúng license client vào code
```javascript
// Đầu file main của tool
const { protect } = require('./client/license-client.cjs');
const fs = require('fs');
const path = require('path');

// Đọc public key từ server (hoặc hardcode)
const publicKeyPem = fs.readFileSync(path.join(__dirname, 'public-key.pem'), 'utf8');

// Gọi protect() ngay đầu tiên
protect({
  serverUrl: 'https://your-app.onrender.com',
  toolId: 'my_tool_id',
  publicKeyPem: publicKeyPem,
  copyrightName: '@nggkhaiz',
  contact: 't.me/yourhandle',
  refreshIntervalMs: 30000, // Check mỗi 30 giây
  watermark: true,
  enableAntiHook: true, // Bật anti-debug/anti-hook
}).catch(err => {
  console.error('License check failed:', err);
  process.exit(1);
});

// Code chính của tool bắt đầu từ đây...
console.log('Tool đang chạy...');
```

### Bước 2: Build với obfuscation
```bash
node build-tool/build-protected.cjs \
  --input your-tool.cjs \
  --output protected-tool \
  --server https://your-app.onrender.com \
  --tool your_tool_id \
  --prompt-key \
  --obfuscate maximum \
  --pkg win \
  --upload-catbox
```

---

## 🛡️ Cơ chế bảo mật

### Anti-Debug Detection
Phát hiện các dấu hiệu:
- Debug flags (`--inspect`, `--debug`)
- Suspicious modules (Frida, Xposed, Cheat Engine)
- Environment variables đáng ngờ
- Timing anomalies (debugger làm chậm execution)

### Real-time License Check
- Check với server mỗi **30 giây** (có thể tùy chỉnh)
- Nếu key bị revoke/expired → Tool tự động đóng với "Bye Bye" animation
- Offline grace: Vẫn hoạt động khi không có mạng (với token cache)

### Obfuscation Levels
| Level | Mô tả |
|-------|-------|
| `low` | String encoding cơ bản |
| `medium` | Control flow flattening |
| `high` | Dead code injection |
| `maximum` | Tất cả + self-defending |

---

## 📁 Cấu trúc project

```
/workspace
├── server.cjs              # Server chính (Express + Turso DB)
├── db.cjs                  # Database helpers
├── crypto-keys.cjs         # Ed25519 key generation & signing
├── dashboard.html          # Web dashboard (Catppuccin theme)
├── admin-cli.cjs           # Command-line admin tool
├── client/
│   └── license-client.cjs  # License client (nhúng vào tool)
├── build-tool/
│   └── build-protected.cjs # Build tool với obfuscation
├── render.yaml             # Render.com deployment config
└── README.md               # File này
```

---

## 🌍 Deploy lên Render (Free Tier)

### Bước 1: Chuẩn bị
1. Tạo tài khoản [Render](https://render.com)
2. Tạo database trên [Turso](https://turso.tech) (free)
3. Lấy `TURSO_URL` và `TURSO_TOKEN`

### Bước 2: Deploy
1. Connect GitHub repo với Render
2. Chọn "Web Service"
3. Cấu hình:
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
   - **Environment Variables**:
     ```
     TURSO_URL=libsql://...
     TURSO_TOKEN=eyJ...
     ADMIN_SECRET=your-secret
     SELF_PING_URL=https://your-app.onrender.com/api/v1/health
     ```

### Bước 3: Chống sleep
Render free tier sleep sau 15 phút không hoạt động. Đã tích hợp self-ping:
- Set `SELF_PING_URL` env var
- Server tự ping mỗi 5 phút
- Không bao giờ sleep!

---

## 🎯 API Endpoints

### Public APIs
| Endpoint | Method | Mô tả |
|----------|--------|-------|
| `/api/v1/health` | GET | Health check |
| `/api/v1/public-key` | GET | Lấy public key PEM |
| `/api/v1/activate` | POST | Kích hoạt license mới |
| `/api/v1/validate` | POST | Validate license (refresh) |
| `/api/v1/reset-hwid` | POST | Reset HWID (tự động) |

### Admin APIs (yêu cầu `x-admin-secret` header)
| Endpoint | Method | Mô tả |
|----------|--------|-------|
| `/admin/keys` | POST/GET | Tạo/list keys |
| `/admin/keys/revoke` | POST | Revoke key |
| `/admin/keys/unrevoke` | POST | Unrevoke key |
| `/admin/keys/trash` | GET | Xem thùng rác |
| `/admin/keys/bulk` | POST | Bulk actions |
| `/admin/audit-log` | GET | Xem audit log |
| `/admin/stats` | GET | Thống kê |

---

## 🔑 License Key Format

```
RVHZ-XXXX-XXXX-XXXX-XXXX
```

Ví dụ: `RVHZ-A1B2-C3D4-E5F6-G7H8`

### Key properties:
- **toolId**: Chỉ dùng được cho 1 tool cụ thể
- **maxActivations**: Số máy tối đa kích hoạt
- **expiresAt**: Thời hạn (null = vĩnh viễn)
- **status**: `active` | `revoked`
- **hwid**: Gắn với phần cứng máy

---

## 🎨 Catppuccin Mocha Theme

Dashboard và TUI sử dụng theme Catppuccin Mocha với màu sắc:

| Màu | Hex | Usage |
|-----|-----|-------|
| Base | `#1e1e2e` | Background |
| Text | `#cdd6f4` | Text chính |
| Mauve | `#cba6f7` | Accent |
| Green | `#a6e3a1` | Success |
| Red | `#f38ba8` | Error |
| Yellow | `#f9e2af` | Warning |

---

## 📝 Lưu ý quan trọng

### Bảo mật
1. **Không share ADMIN_SECRET** - Đây là chìa khóa admin
2. **Đặt TURSO_TOKEN làm env var** - Không commit vào git
3. **Sử dụng HTTPS** - Luôn dùng HTTPS cho production
4. **Backup database thường xuyên** - Export dữ liệu định kỳ

### Performance
1. **Rate limiting** - Đã tích hợp, không cần config thêm
2. **Connection pooling** - Turso DB tự động optimize
3. **Cache token** - Giảm tải cho server

### Legal
- Hệ thống này chỉ dùng cho mục đích hợp pháp
- Tôn trọng bản quyền phần mềm
- Không sử dụng để crack/phá license người khác

---

## 🆘 Troubleshooting

### Lỗi: "Cannot connect to Turso database"
```bash
# Kiểm tra env vars
echo $TURSO_URL
echo $TURSO_TOKEN

# Test kết nối
curl -H "Authorization: Bearer $TURSO_TOKEN" $TURSO_URL
```

### Lỗi: "ADMIN_SECRET invalid"
```bash
# Tạo secret mới
openssl rand -base64 24

# Hoặc đọc từ file
cat admin-secret.local
```

### Lỗi: "Key không hợp lệ"
- Kiểm tra key đúng format `RVHZ-XXXX-...`
- Đảm bảo key chưa bị revoke
- Kiểm tra toolId khớp với key

### Tool bị phát hiện debug false positive
- Disable anti-hook: `enableAntiHook: false`
- Kiểm tra environment variables
- Timing threshold có thể điều chỉnh trong code

---

## 📞 Support

- **Telegram**: [@nggkhaiz](https://t.me/nggkhaiz)
- **GitHub Issues**: [ravenhubz/license-system](https://github.com/ravenhubz/license-system)

---

## 📄 License

© 2024 ravenhubz. All rights reserved.

Hệ thống này được bảo vệ bởi Ed25519 cryptographic signatures.
Mọi hành vi sao chép, phân phối trái phép sẽ bị xử lý theo pháp luật.

---

**Made with ❤️ by @nggkhaiz**
