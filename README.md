# 🌊 RavenHubz License System

**Branch:** Beta  
**Theme:** Tokyo Ocean Developer (Catppuccin Mocha Variant)  
**Status:** Production Ready

---

## 🔐 Overview

Hệ thống cấp phép Node.js toàn diện với bảo mật cực cao, tích hợp Web Dashboard để build & upload tự động lên Catbox.moe.

### Core Features

- **Ed25519 Digital Signatures** - Xác thực token không thể giả mạo
- **HWID Binding** - Khóa license theo phần cứng máy (Mainboard/CPU)
- **Maximum Obfuscation** - String Array Encoding, Control Flow Flattening, Dead Code Injection
- **Anti-Debug/Anti-Hook** - Phát hiện debugger, process lạ, timing anomalies
- **Real-time Monitoring** - Check license status mỗi 30s, security scan mỗi 10s
- **Auto Build & Upload** - Inject → Obfuscate → Package → Upload Catbox.moe

---

## 🏗️ Architecture

```
┌─────────────────┐      ┌──────────────────┐      ┌─────────────────┐
│  Web Dashboard  │─────▶│   Server API     │─────▶│   Turso/SQLite  │
│  (Build Tool)   │      │  (Node.js)       │      │   Database      │
└─────────────────┘      └──────────────────┘      └─────────────────┘
                                │
                                ▼
                        ┌──────────────────┐
                        │  Binary Builder  │
                        │  (pkg + obf)     │
                        └──────────────────┘
                                │
                                ▼
                        ┌──────────────────┐
                        │   Catbox.moe     │
                        │   (File Host)    │
                        └──────────────────┘
```

---

## 🚀 Quick Start

### 1. Installation

```bash
git clone -b Beta https://github.com/NggKhaiz/RavenHub-License-System.git
cd RavenHub-License-System
npm install
```

### 2. Configuration

Tạo file `.env` hoặc set environment variables:

```bash
RAVEN_SERVER_URL=http://localhost:4100
RAVEN_ADMIN_SECRET=ravenhub-admin-secret-2024
DATABASE_URL=./dev.db
PORT=4100
```

### 3. Run Server

```bash
node server.cjs
```

Server sẽ chạy tại `http://localhost:4100`

### 4. Access Dashboard

Mở trình duyệt: `http://localhost:4100/admin/dashboard`

- **Server URL:** `http://localhost:4100`
- **Admin Secret:** `ravenhub-admin-secret-2024`

---

## 🛠️ Usage

### A. Tạo License Key

1. Đăng nhập dashboard
2. Vào tab "Licenses"
3. Click "Create New License"
4. Điền thông tin:
   - **Tool ID:** Tên tool cần bảo vệ
   - **Expires:** Thời hạn (ISO date hoặc empty cho vĩnh viễn)
   - **HWID:** (Optional) Khóa theo máy cụ thể
   - **Plan:** Loại license (Standard/Premium/Enterprise)

### B. Build Protected Binary

1. Vào tab "🔨 Build Tool"
2. Paste source code Node.js (.js/.cjs) vào textarea
3. Nhập **Tool ID**
4. Chọn **Target OS:** Linux / Windows (.exe) / macOS
5. Chọn **Obfuscation Level:** Low / Medium / High / Maximum
6. (Optional) Tick "Bake License Key" nếu muốn embed sẵn key
7. Click "🔨 Build & Upload to Catbox"

**Quy trình build:**
```
[1/5] Validating source code...
[2/5] Injecting license client...
[3/5] Obfuscating code (level: maximum)...
[4/5] Packaging binary with pkg...
[5/5] Uploading to Catbox.moe...
✅ Complete! Download: https://catbox.moe/xxx.zip
```

### C. Chạy Binary

Người dùng cuối tải binary về và chạy:

```bash
# Linux/macOS
chmod +x mytool-linux && ./mytool-linux

# Windows
mytool.exe
```

Nếu không bake sẵn license, TUI sẽ yêu cầu nhập key:
```
🌊 RavenHubz License System
Tool ID: my-awesome-tool
HWID: a1b2c3d4e5f6...
--------------------------------
⚠️  No baked license found.
Enter License Key: [user inputs here]
```

---

## 🛡️ Security Features

### 1. Ed25519 Signature

Mỗi license key được ký bằng private key của server. Client xác thực bằng public key để chống giả mạo.

### 2. HWID Binding

License khóa theo:
- **Windows:** Mainboard Serial + CPU ID
- **macOS:** IOPlatformSerialNumber
- **Linux:** Machine-ID + CPU Serial

Hash SHA256 được sử dụng để ẩn thông tin gốc.

### 3. Obfuscation Levels

| Level | Features |
|-------|----------|
| Low | Basic string encoding |
| Medium | + Control flow flattening |
| High | + Dead code injection |
| Maximum | + Self-defending, anti-tamper |

### 4. Anti-Debug Detection

Phát hiện:
- Debugger flags (`--inspect`, `--debug`)
- Suspicious environment variables
- Breakpoints qua timing analysis
- Process lạ: Cheat Engine, Frida, x64dbg, IDA, Ghidra, Wireshark, v.v.

### 5. Real-time Heartbeat

- Mỗi **30 giây**: Gọi API check trạng thái key
- Nếu key bị revoke/expired trên server → Hiển thị animation "Bye Bye" và exit
- Mỗi **10 giây**: Quét anti-debug/anti-hook

---

## 📁 Project Structure

```
RavenHub-License-System/
├── server.cjs              # Main API server
├── db.cjs                  # Database layer (SQLite)
├── crypto-keys.cjs         # Ed25519 key pair generator
├── admin-cli.cjs           # Command-line admin tool
├── dashboard.html          # Web dashboard (single file)
├── client/
│   └── license-client.cjs  # License validation runtime
├── build-tool/
│   └── build-protected.cjs # Source wrapper for build
├── README.md               # This file
└── package.json            # Dependencies
```

---

## 🔧 API Endpoints

### Public

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/validate` | Validate license key |
| POST | `/api/heartbeat` | Heartbeat check |

### Admin (Requires `x-admin-secret` header)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/admin/stats` | Get system stats |
| GET | `/admin/keys` | List all licenses |
| POST | `/admin/key` | Create new license |
| PUT | `/admin/key/:keyId` | Update license |
| DELETE | `/admin/key/:keyId` | Revoke/delete license |
| POST | `/admin/build` | Build protected binary |
| GET | `/admin/logs` | Get audit logs |

---

## 🌐 Deploy to Render

### 1. Prepare Repository

Đảm bảo branch `Beta` đã push lên GitHub.

### 2. Create Render Blueprint

1. Truy cập https://render.com
2. Create new **Web Service**
3. Connect repository GitHub
4. Chọn branch: `Beta`

### 3. Configure Environment

```
NODE_ENV=production
PORT=4100
RAVEN_ADMIN_SECRET=<your-secret-key>
DATABASE_URL=https://<your-turso-db-url>
```

### 4. Build & Start Commands

```bash
# Build
npm install

# Start
node server.cjs
```

### 5. Prevent Sleep (Free Tier)

Sử dụng service như UptimeRobot hoặc cronjob để ping endpoint `/health` mỗi 5 phút.

---

## 🐛 Troubleshooting

### Lỗi: "Branch update was rejected"

```bash
git fetch origin
git reset --hard origin/Beta
git push origin Beta --force
```

### Lỗi: "fetch is not defined"

Đảm bảo Node.js version >= 18 (có built-in fetch). Hoặc install `node-fetch`:

```bash
npm install node-fetch
```

### Lỗi: HWID mismatch khi di chuyển máy

License binding theo HWID nên sẽ không hoạt động trên máy khác. Cần:
1. Revoke key cũ trên dashboard
2. Tạo key mới với HWID của máy mới (hoặc để empty cho multi-device)

### Lỗi: Build failed trên Windows

Đảm bảo đã cài đặt:
- Python 3.x (cho node-gyp)
- Visual Studio Build Tools
- `npm install --global windows-build-tools`

---

## 📄 License

**RavenHubz License System** © 2024  
Developed with 🌊 by RavenHubz Team  
Theme: Tokyo Ocean Developer

---

## 📞 Support

- **Dashboard:** `/admin/dashboard`
- **API Docs:** See above
- **Issues:** GitHub Issues tab

---

*Built for developers who demand security and style.*
