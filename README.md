# 🦅 ravenhubz License System v3

Hệ thống license chuyên nghiệp với **web dashboard**, **TUI check key**, **obfuscation maximum**, **auto upload catbox.moe**, theme **Catppuccin Mocha**.

![Catppuccin Mocha](https://img.shields.io/badge/Theme-Catppuccin%20Mocha-brightgreen)
![Security](https://img.shields.io/badge/Security-Maximum-red)
![Node](https://img.shields.io/badge/Node-%3E%3D18-green)

---

## ✨ Tính Năng

### 🔐 Bảo Mật Cực Đại
- **Ed25519 Signatures** - Chữ ký số không thể giả mạo
- **HWID Binding** - Khóa license theo phần cứng máy
- **Obfuscation Maximum** - JavaScript Obfuscator với:
  - String Array Encoding
  - Control Flow Flattening  
  - Dead Code Injection
  - Self-Defending (chống debugger)
  - Anti-Hook detection
- **Encrypted Strings** - Tất cả string được mã hóa runtime
- **Domain Lock** - Tùy chọn khóa theo domain

### 🎨 Giao Diện
- **Catppuccin Mocha Theme** - Màu sắc hiện đại, dễ nhìn
- **TUI đẹp** - Animation spinner, box border
- **Bye Bye Animation** - Hiển thị khi key hết hạn/thu hồi
- **3 lần thử** - Nhập key sai tối đa 3 lần

### 🌐 Web Dashboard
- Tạo key với thời hạn tùy chọn
- Revoke/Unrevoke key
- Bulk actions (chọn nhiều)
- Trash system (khôi phục được)
- Audit log chi tiết
- Stats tổng hợp
- Responsive design

### 📦 Build Tool
- Đóng gói Node.js sang binary (.exe, linux, macos)
- Auto upload lên **catbox.moe** sau build
- Multi-platform build cùng lúc
- Nhúng license client tự động

### ⚡ Tối Ưu Render Free
- Self-ping chống sleep
- SQLite local hoặc Turso DB
- Rate limiting
- Brute-force protection

---

## 🚀 Cài Đặt Nhanh

### 1. Clone & Install

```bash
git clone <repo-url>
cd ravenhubz-license-system
npm install
```

### 2. Cấu Hình Environment

Tạo file `.env` hoặc set biến môi trường:

```bash
# Database (chọn 1 trong 2)
TURSO_URL=file:./dev.db                    # Local dev
# TURSO_URL=libsql://xxx.turso.io          # Production
# TURSO_TOKEN=your_token                   # Chỉ cần cho libsql://

# Admin Secret (tự động tạo nếu không set)
ADMIN_SECRET=your_super_secret_key_here

# Server config
PORT=4170
OFFLINE_GRACE_HOURS=72
SELF_RESET_LIMIT=2

# Self-ping (cho Render free tier)
# SELF_PING_URL=https://your-app.onrender.com/api/v1/health
# SELF_PING_INTERVAL_MS=300000
```

### 3. Chạy Server

```bash
npm start
```

Truy cập:
- **Server**: http://localhost:4170
- **Dashboard**: http://localhost:4170/admin/dashboard
- **Health Check**: http://localhost:4170/api/v1/health
- **Public Key**: http://localhost:4170/api/v1/public-key

---

## 📱 Sử Dụng Web Dashboard

### Tạo License Key

1. Truy cập `/admin/dashboard`
2. Nhập admin secret (xem trong `admin-secret.local` hoặc env `ADMIN_SECRET`)
3. Click **"Tạo Key Mới"**
4. Điền thông tin:
   - **Customer Name**: Tên khách hàng (optional)
   - **Tool ID**: Identifier của tool (vd: `m2_tool`)
   - **Max Activations**: Số máy tối đa (thường là 1)
   - **Expires In Days**: Số ngày hết hạn (để trống = vĩnh viễn)
5. Copy key dạng `RVHZ-XXXX-XXXX-XXXX-XXXX` gửi cho khách

### Quản Lý Key

- **Revoke**: Thu hồi key (tool sẽ dừng chạy)
- **Unrevoke**: Khôi phục key đã thu hồi
- **Trash**: Chuyển vào thùng rác (ẩn khỏi danh sách chính)
- **Restore**: Khôi phục từ thùng rác
- **Delete Forever**: Xóa vĩnh viễn (không thể khôi phục)
- **Bulk Actions**: Chọn nhiều key để action hàng loạt

---

## 🔨 Build Tool Với License Protection

### Chuẩn Bị

```bash
cd build-tool
npm install
```

### Mode 1: Bake Key Sẵn (Cho 1 Khách Cụ Thể)

```bash
node build-protected.cjs \
  --input ../mytool.cjs \
  --output mytool_protected \
  --server https://your-app.onrender.com \
  --tool m2_tool \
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

### Mode 2: Generic Binary (Khách Tự Nhập Key)

```bash
node build-protected.cjs \
  --input ../mytool.cjs \
  --output mytool_generic \
  --server https://your-app.onrender.com \
  --tool m2_tool \
  --prompt-key \
  --copyright "@nggkhaiz" \
  --obfuscate maximum \
  --self-defend \
  --pkg linux,win,macos \
  --upload-catbox \
  --outdir ./dist
```

### Tham Số Build

| Tham số | Mô tả | Bắt buộc |
|---------|-------|----------|
| `--input` | File Node.js gốc (.cjs/.mjs/.js) | ✅ |
| `--output` | Tên output binary | ✅ |
| `--server` | URL license server | ✅ |
| `--tool` | Tool ID (khớp với key) | ✅ |
| `--key` | License key bake sẵn | ❌ (hoặc --prompt-key) |
| `--prompt-key` | Chế độ hỏi key khi chạy | ❌ (hoặc --key) |
| `--copyright` | Tên hiển thị banner | ✅ |
| `--contact` | Thông tin liên hệ | ❌ |
| `--obfuscate` | none/minimal/medium/high/maximum | ❌ |
| `--self-defend` | Bật self-defending | ❌ |
| `--anti-hook` | Bật anti-hook detection | ❌ |
| `--pkg` | Nền tảng: linux,win,macos (comma-separated) | ❌ |
| `--upload-catbox` | Auto upload lên catbox.moe | ❌ |
| `--outdir` | Thư mục output | ❌ (default: ./dist) |

---

## 🖥️ Deploy Lên Render (Free Tier)

### Bước 1: Tạo Database Turso

```bash
# Install Turso CLI
curl -sSfL https://get.tur.so/install.sh | bash

# Tạo database
turso db create ravenhubz-db

# Lấy URL
turso db show ravenhubz-db

# Tạo token
turso db tokens create ravenhubz-db
```

### Bước 2: Deploy Lên Render

1. Push code lên GitHub
2. Vào [render.com](https://render.com) → New Web Service
3. Connect repo GitHub
4. Config:
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
   - **Environment Variables**:
     ```
     TURSO_URL=libsql://your-db.turso.io
     TURSO_TOKEN=eyJ... (token dài từ bước 1)
     ADMIN_SECRET=your_secret_here
     SELF_PING_URL=https://your-app.onrender.com/api/v1/health
     SELF_PING_INTERVAL_MS=300000
     ```
5. Deploy!

### Bước 3: Test

```bash
curl https://your-app.onrender.com/api/v1/health
# {"ok":true,"ts":1234567890}
```

---

## 🛠️ Admin CLI

Quản lý key qua command line:

```bash
# Xem danh sách key
node admin-cli.cjs list

# Tạo key mới
node admin-cli.cjs create --customer "John Doe" --tool m2_tool --days 30

# Revoke key
node admin-cli.cjs revoke RVHZ-XXXX-XXXX-XXXX-XXXX

# Xem audit log
node admin-cli.cjs audit

# Cleanup expired activations
node admin-cli.cjs cleanup
```

---

## 📁 Cấu Trúc Project

```
ravenhubz-license-system/
├── server.cjs              # Express server + API
├── db.cjs                  # Database layer (Turso/SQLite)
├── crypto-keys.cjs         # Ed25519 key generation
├── dashboard.html          # Web dashboard (Catppuccin theme)
├── admin-cli.cjs           # Command-line admin tool
├── package.json            # Dependencies
├── render.yaml             # Render deploy config
├── client/
│   └── license-client.cjs  # License client (nhúng vào binary)
└── build-tool/
    ├── build-protected.cjs # Build tool với obfuscation
    └── package.json        # Build dependencies
```

---

## 🔒 Security Best Practices

1. **Admin Secret**: Luôn set `ADMIN_SECRET` env var, không dùng file local trên production
2. **HTTPS**: Dùng HTTPS cho server (Render tự động có)
3. **Token Rotation**: Đổi admin secret định kỳ
4. **Database Backup**: Sao lưu Turso DB thường xuyên
5. **Rate Limiting**: Đã tích hợp sẵn, không cần config thêm
6. **Brute-Force Protection**: Admin login bị lock sau 10 lần sai

---

## 🎨 Catppuccin Mocha Colors

| Color | Hex | Usage |
|-------|-----|-------|
| Rosewater | #f5e0dc | Text accents |
| Flamingo | #f2cdcd | Highlights |
| Pink | #f5c2e7 | Errors |
| Mauve | #cba6f7 | Primary |
| Red | #f38ba8 | Critical |
| Peach | #fab387 | Warnings |
| Yellow | #f9e2af | Info |
| Green | #a6e3a1 | Success |
| Teal | #94e2d5 | Secondary |
| Sky | #89dceb | Links |
| Sapphire | #74c7ec | Buttons |
| Blue | #89b4fa | Headers |
| Lavender | #b4befe | Copyright |

---

## 📞 Support

- **Telegram**: t.me/nggkhaiz
- **GitHub**: Issues tab
- **Email**: contact@ravenhubz.com

---

## 📄 License

© ravenhubz - All Rights Reserved

---

## 🙏 Credits

- **Catppuccin Theme**: https://github.com/catppuccin/catppuccin
- **JavaScript Obfuscator**: https://github.com/javascript-obfuscator/javascript-obfuscator
- **Pkg**: https://github.com/vercel/pkg
- **Turso**: https://turso.tech
- **Render**: https://render.com

---

**Made with ❤️ by ravenhubz**
