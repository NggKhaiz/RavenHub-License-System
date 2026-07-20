# 🌊 RavenHubz License System

**Version:** 3.0.0  
**Status:** Production Ready (After Security Fixes)  
**Theme:** Catppuccin Mocha  

[![License](https://img.shields.io/badge/license-ISC-blue.svg)](LICENSE)
[![Node Version](https://img.shields.io/badge/node-%3E%3D18.0.0-green.svg)](https://nodejs.org/)
[![Tests](https://img.shields.io/badge/tests-22%20passing-brightgreen.svg)](#testing)

---

## 📋 Table of Contents

- [Overview](#overview)
- [Features](#features)
- [Architecture](#architecture)
- [Quick Start](#quick-start)
- [Usage Guide](#usage-guide)
- [API Documentation](#api-documentation)
- [Security](#security)
- [Testing](#testing)
- [Deployment](#deployment)
- [Troubleshooting](#troubleshooting)

---

## 🔐 Overview

RavenHubz License System is a comprehensive Node.js license management solution with maximum security features, including Ed25519 digital signatures, HWID binding, advanced obfuscation, and automated binary building with Catbox.moe upload integration.

### Key Capabilities

- **🔏 Ed25519 Digital Signatures** - Cryptographically secure token signing
- **💻 HWID Binding** - Hardware fingerprinting locks licenses to machines
- **🎭 Maximum Obfuscation** - Multi-layer code protection
- **🛡️ Anti-Debug/Anti-Hook** - Real-time detection of analysis tools
- **⚡ Real-time Monitoring** - License validation every 30 seconds
- **🔨 Auto Build & Upload** - Complete build pipeline to Catbox.moe

---

## ✨ Features

### Server Features
| Feature | Description |
|---------|-------------|
| Ed25519 Signing | Asymmetric cryptography for tokens |
| HWID Fingerprinting | Cross-platform machine identification |
| Rate Limiting | Per-endpoint rate limits |
| Brute-force Protection | IP-based lockout |
| Audit Logging | Complete action history |
| Soft Delete | Trash system for recovery |
| Bulk Operations | Manage multiple keys |
| Web Dashboard | Catppuccin-themed admin UI |

### Client Protection Features
| Feature | Description |
|---------|-------------|
| Offline Grace | Cached tokens work offline |
| Real-time Check | 30-second heartbeat |
| Anti-Debug Scan | Continuous monitoring |
| TUI Input | Animated license entry |
| Bye Bye Animation | Clear exit on revocation |

### Build Tool Features
| Feature | Description |
|---------|-------------|
| Source Injection | Automatic client embedding |
| Multi-level Obfuscation | Low/Medium/High/Maximum |
| Self-defending | Anti-tampering |
| Multi-platform | Linux, Windows, macOS |
| Auto-upload | Catbox.moe integration |
| Key Baking | Optional pre-embedded keys |

---

## 🏗️ Architecture

```
┌─────────────────────┐      ┌──────────────────┐      ┌─────────────────┐
│  Client Apps        │─────▶│   Server API     │─────▶│   Turso/SQLite  │
│  (Protected)        │      │   (Node.js)      │      │   Database      │
└─────────────────────┘      └──────────────────┘      └─────────────────┘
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

### Prerequisites
- Node.js >= 18.0.0
- npm or pnpm
- Turso Account (production) or local SQLite

### Installation

```bash
git clone https://github.com/NggKhaiz/RavenHub-License-System.git
cd RavenHub-License-System
npm install
node crypto-keys.cjs
```

### Configuration

Create `.env` file:
```bash
PORT=4170
NODE_ENV=development
ADMIN_SECRET=<generate-with-openssl-rand-base64-32>
TURSO_URL=file:./dev.db
```

### Start Server

```bash
npm start          # Production
npm run dev        # Development with auto-reload
npm test           # Run tests
```

Access dashboard: `http://localhost:4170/admin/dashboard`

---

## 📖 Usage Guide

### Create License Keys

**Via Dashboard:**
1. Navigate to `/admin/dashboard`
2. Fill in Tool ID, Customer Name, Max Activations, Expiry Days
3. Click "+ Tạo" and copy the key immediately

**Via CLI:**
```bash
npm run admin -- create --tool my-tool --customer "John" --max 2 --days 30
npm run admin -- list
npm run admin -- stats
```

### Build Protected Binaries

**Via Dashboard:**
1. Go to "🔨 Build Tool" tab
2. Paste source code
3. Configure options (OS, obfuscation level, optional key baking)
4. Click build and download from Catbox

**Via CLI:**
```bash
node build-tool/build-protected.cjs \
  --input mytool.cjs \
  --output mytool \
  --server https://your-server.com \
  --tool my-tool \
  --obfuscate maximum \
  --pkg linux,win \
  --upload-catbox
```

### Run Protected Apps

```bash
# Linux/macOS
chmod +x mytool-linux && ./mytool-linux

# Windows
mytool.exe
```

---

## 📡 API Documentation

### Public Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/v1/health` | Health check |
| GET | `/api/v1/public-key` | Get public key (PEM) |
| POST | `/api/v1/activate` | Activate license |
| POST | `/api/v1/validate` | Validate activation |
| POST | `/api/v1/reset-hwid` | Reset HWID |

### Admin Endpoints

Requires `x-admin-secret` header.

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/admin/stats` | System statistics |
| GET | `/admin/keys` | List active keys |
| GET | `/admin/keys/trash` | List trashed keys |
| POST | `/admin/keys` | Create new key |
| POST | `/admin/keys/revoke` | Revoke key |
| POST | `/admin/keys/unrevoke` | Unrevoke key |
| POST | `/admin/keys/bulk` | Bulk operations |
| POST | `/admin/clean-all` | ⚠️ Delete all data |
| GET | `/admin/audit-log` | View audit logs |
| POST | `/admin/build` | Build protected binary |

---

## 🔒 Security

### Implemented Measures

✅ **Cryptographic Security**
- Ed25519 digital signatures
- SHA-256 hashing
- Timing-safe comparison

✅ **Access Control**
- Admin secret authentication
- IP-based brute-force protection
- Rate limiting

✅ **Network Security**
- HTTPS redirect (production)
- Security headers (Helmet)
- CORS configuration

✅ **Data Protection**
- Hashed license keys
- Parameterized SQL queries
- Soft delete with recovery

### Security Recommendations

⚠️ **Before Production:**
1. Set ADMIN_SECRET via ENV only (no file fallback)
2. Enable HTTPS
3. Configure proper CORS
4. Run `npm audit` regularly
5. Encrypt database backups
6. Monitor audit logs

See [`SECURITY_AUDIT.md`](SECURITY_AUDIT.md) for detailed analysis.

---

## 🧪 Testing

```bash
npm test
```

### Test Coverage
- ✅ HWID Generation (2 tests)
- ✅ Key Generation Format (4 tests)
- ✅ Key Hashing (3 tests)
- ✅ Token Structure (5 tests)
- ✅ Rate Limiter Logic (3 tests)
- ✅ Admin Secret Validation (1 test)
- ✅ Input Validation (2 tests)
- ✅ Error Response Format (2 tests)

**Total: 22 passing tests**

---

## 🚢 Deployment

### Deploy to Render

1. Push to GitHub
2. Create Web Service on Render
3. Set environment variables:
   ```
   NODE_ENV=production
   PORT=4170
   ADMIN_SECRET=<secure-random>
   TURSO_URL=libsql://your-db.turso.io
   TURSO_TOKEN=<your-token>
   PRIVATE_KEY_PEM=<from-crypto-keys-output>
   PUBLIC_KEY_PEM=<from-crypto-keys-output>
   ```
4. Build: `npm install`
5. Start: `node server.cjs`

### Docker Deployment

```dockerfile
FROM node:20-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --only=production
COPY . .
EXPOSE 4170
CMD ["node", "server.cjs"]
```

---

## 🐛 Troubleshooting

### Common Issues

**❌ ADMIN_SECRET not set**
```bash
export ADMIN_SECRET=$(openssl rand -base64 32)
```

**❌ TURSO_TOKEN not set**
```bash
turso db tokens create <db-name>
export TURSO_TOKEN=<copied-token>
```

**❌ Build fails on Windows**
```bash
npm install --global windows-build-tools
```

**❌ License validation fails**
- Check Tool ID matches exactly
- Verify HWID hasn't changed
- Ensure license isn't revoked/expired
- Check network connectivity

---

## 📄 License

**RavenHubz License System** © 2024  
Licensed under ISC License

---

## 📞 Support

- **Dashboard**: `/admin/dashboard`
- **Security Report**: [`SECURITY_AUDIT.md`](SECURITY_AUDIT.md)
- **GitHub Issues**: https://github.com/NggKhaiz/RavenHub-License-System/issues

---

*Built with ❤️ by RavenHubz Team*  
*Theme: Catppuccin Mocha*
