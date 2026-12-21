# FOXFORGE — Multi-Language License & Source-Protection System

[![CI](https://github.com/NggKhaiz/RavenHub-License-System/actions/workflows/ci.yml/badge.svg)](https://github.com/NggKhaiz/RavenHub-License-System/actions/workflows/ci.yml)
[![CodeQL](https://github.com/NggKhaiz/RavenHub-License-System/actions/workflows/codeql.yml/badge.svg)](https://github.com/NggKhaiz/RavenHub-License-System/actions/workflows/codeql.yml)
[![Release](https://github.com/NggKhaiz/RavenHub-License-System/actions/workflows/release.yml/badge.svg)](https://github.com/NggKhaiz/RavenHub-License-System/releases)
[![Docs](https://github.com/NggKhaiz/RavenHub-License-System/actions/workflows/pages.yml/badge.svg)](https://nggkhaiz.github.io/RavenHub-License-System/)

> **Rèn giáp cho code của bạn** — obfuscate + nhúng key system + tự vận hành trên
> hạ tầng **0đ**. Protocol **FF1** · CLI `foxforge` · Runtime Bun primary, Node ≥20 floor.
>
> Nguyên tắc: **Bảo mật tối đa → Không bao giờ quá tải → 0đ hạ tầng → Tiện lợi**

**Mục lục**: [Đây là gì?](#đây-là-gì) · [Trạng thái](#trạng-thái--p0--p7-hoàn-tất) ·
[Quickstart](#quickstart) · [Tài liệu](#-tài-liệu) · [Triển khai](#triển-khái-0đ) ·
[Studio](#-local-studio--obfuscate-local-source-không-rời-máy) · [Bot](#-telegram-bot-quản-lý-qua-chat) ·
[Bảo mật](#bảo-mật) · [Repo](#repo)

## 🖥 ASCII design studio (mới)

Bộ **web ASCII design** tự chứa trong [`ascii/`](ascii/) — hero **WebGPU**
(glyph poster / halftone dither / plasma / matrix), fallback Canvas2D,
3 tool client-side (image→ASCII, PFP, banner) + chú thích **toolbox các project
ASCII best-of** để tái sử dụng. Preview + quick start: [`ascii/README.md`](ascii/README.md).

```bash
python3 -m http.server 8080 --directory ascii
```

## Đây là gì?

Dịch vụ **một người vận hành** (self-host, free forever): developer trả tiền để:

1. **Obfuscate/đóng gói** code — local CLI mặc định, server build tuỳ chọn
2. **Nhúng key system FF1** vào output: ô nhập key chuẩn, check HWID, hạn dùng,
   fail-closed khi sai (client **không bao giờ** tự "mở" khi mất mạng — gate
   offline/online theo profile)
3. Chạy trên **Render free / Docker free** vĩnh viễn
4. **🆓 Get key (free tier cho người học)** — chủ app bật bằng
   `POST /api/apps/<slug>/free-claim {"mode":"open"}` (hoặc bot
   `/freectl <slug> on`), learner gọi `POST /v1/keys/claim {slug, hwid}` →
   key **daily · 1 thiết bị · HWID-bind · idempotent** (claim lại trả cùng
   key, không stacking) · **6 claim/ph/IP** · audit `key.claim` · thu hồi
   bất cứ lúc nào — chi phí owner ≈ 0, hết hạn tự funnel sang key trả phí

## 📚 Tài liệu

| Bạn cần | Đọc |
|---|---|
| **Setup từ0 → chạy đủ mọi thứ** | [`docs/SETUP.md`](docs/SETUP.md) |
| Design system + kiến trúc | [`docs/DESIGN.md`](docs/DESIGN.md) |
| Deploy Render/Docker | [`docs/DEPLOY.md`](docs/DEPLOY.md) |
| Hosting free (không thẻ) | [`docs/HOSTING.md`](docs/HOSTING.md) |
| Runbook monitor/backup | [`docs/OPERATIONS.md`](docs/OPERATIONS.md) |
| Bot · iOS | [`docs/BOT.md`](docs/BOT.md) · [`docs/IOS.md`](docs/IOS.md) |
| Threat model + hardening | [`SECURITY.md`](SECURITY.md) |
| Kế hoạch & benchmark evidence | [`docs/REBUILD-PLAN.md`](docs/REBUILD-PLAN.md) |
| Public docs (API · SDK · protocol) | `https://nggkhaiz.github.io/RavenHub-License-System/` · trong app: `/docs/` |

Mỗi module có README riêng: [`server/`](server/README.md) ·
[`server-go/`](server-go/README.md) · [`packages/core`](packages/core/README.md) ·
[`packages/engines`](packages/engines/README.md) · [`cli`](packages/cli/README.md) ·
[`sdk-node`](packages/sdk-node/README.md) · [`sdk-lua`](packages/sdk-lua/README.md) ·
[`bot/`](bot/README.md) · [`panel/`](panel/README.md) · [`studio/`](studio/README.md) ·
[`ios/`](ios/README.md) · [`docs-site/`](docs-site/README.md) · [`ascii/`](ascii/README.md)

## Trạng thái — P0 → P7 hoàn tất

| Phase | Nội dung | Trạng thái |
|---|---|---|
| P0 | Dọn repo (xoá v1 rác), plan v2, khung mới | ✅ |
| P1 | Core crypto FF1 (ECDH P-256 · ECDSA · HKDF · envelope) + test | ✅ |
| P2 | Server central + panel admin + pen-test | ✅ |
| P3 | SDK Node + CLI + engine Node (esbuild+obf+bytenode) | ✅ |
| P4 | Engine Lua/LuaU (anti-devmirt) + SDK Lua (FFC2) + hardening 12 lớp | ✅ |
| P5 | Engine Go (garble) + Rust (CFG/obf) — fail-closed thiếu toolchain | ✅ |
| P6 | Federation node sync theo lô + build queue 429 + panel stats | ✅ |
| P7 | Load test (budget §2.3) · persistent build worker · Docker/Render · docs | ✅ |

**Update2026-12 — Go rewrite + ASCII**: server Go song song (`server-go/`,
59 tests, `Dockerfile.go` single-binary, CI health cả2 image) · Node = spec
giữ246 test · landing restyle ASCII zero-JS · studio [`ascii/`](ascii/)
(WebGPU + Canvas2D, txt/ANSI/PNG).

Bench (§2.1): handshake full **256µs trên Bun** (budget ≤300µs) · Zig accelerator
**không ship** (thua ECDSA/ECDH — chỉ bench thắng mới viết, crypto không thắng).
Load test thật: **API p95 ≤5ms · RSS ≤105–116MB · build không bao giờ block validate**.

## Hỗ trợ ngôn ngữ

| Ngôn ngữ | Engine protect | SDK runtime | Server build | Ghi chú |
|---|---|---|---|---|
| **Lua / LuaU** | ✅ anti-devirt (checksum env, watermark, limbo, VM gate) | ✅ FFC2 Encrypt-then-MAC + lockout | ✅ | hot-path chính |
| **Node.js / JS** | ✅ esbuild + obfuscator + bytenode (`.jsc`) | ✅ AEAD cache HWID-bound | ✅ | |
| **Go** | ✅ garble (shell toolchain khách) | ✅ gate init/pre-main | ✅ (cần `go` trên máy build) | thiếu toolchain → không emit binary |
| **Rust** | ✅ CFG obfuscation (cargo) | ✅ gate | ✅ (cần `cargo`) | fail-closed `os.Exit(3)` |

## Quickstart

Toàn bộ **setup + cấu hình + tour + gates** → [`docs/SETUP.md`](docs/SETUP.md).

```bash
npm install
npm start                 # → http://localhost:5000/panel  (bootstrap admin lần đầu)
npm test                  # unit + integration (459 tests: 456 pass / 3 skip)
npm run test:load         # budget gate §2.3 — p95/RSS/anti-stall
npm run fuzz              # seeded fuzz §177 — canonical/keyfmt/cookie/hwid/crl/
                          #   envelope/ecdsa/aead/ecdh/luaprotect (crash → corpus + exit1)
node scripts/sqlite-cve-gate.mjs  # embedded-SQLite CVE gate (CI: vuln-scan.yml)
npm run bench             # handshake/crypto bench (node + bun nếu có)
npm run test:soak         #30' anti-leak (RSS trend ≤×1.15, zero bad)
npm run bot               # Telegram bot (cần TELEGRAM_BOT_TOKEN — xem docs/BOT.md)
```

CLI build local (mặc định — không đụng server):

```bash
npm run protect -- --help
# foxforge protect <file> --lang lua|js|go|rust --key <LICENSE_KEY> --out dist/
```

Server build (tuỳ chọn, queue có bound 429):

```bash
POST /api/builds { "slug": "myapp", "lang": "js", "source": "..." }
GET  /api/builds/:id      # pending → running → done (artifact qua JWT ACL)
```

## Binary release (không cần Node)

Mỗi tag `v*` tự build 5 target (linux/darwin/windows · amd64+arm64) và
publish kèm `SHA256SUMS` — xem [Releases](https://github.com/NggKhaiz/RavenHub-License-System/releases):

```bash
gh release download v1.0.0 --pattern 'foxforge-*' --pattern 'SHA256SUMS'
sha256sum -c SHA256SUMS          # checksum khớp = binary nguyên vẹn
./foxforge-1.0.0-linux-amd64 --version && ./foxforge-1.0.0-linux-amd64 doctor
```

CI chạy `--version` + `doctor` trên **chính artifact đã upload** (native +
arm64 qua qemu) trước khi release được publish — binary tải về là binary
đã chạy xanh.

## Triển khai (0đ)

**Docker** (khuyến nghị):

```bash
docker compose up -d          # build local, volume foxforge-data → /app/data
# hoặc
docker build -t foxforge . && docker run -p 5000:5000 -v ff-data:/app/data foxforge
```

**Render free**: [`render.yaml`](render.yaml) — `healthCheckPath: /api/health`,
secrets **tự sinh + seal** vào `data/secrets.json` (gắn Render Disk `/app/data`
để persist; thiếu disk = ephemeral → secrets mới mỗi deploy).

> ⚠️ SQLite = 1 writer. Một instance mỗi volume.

Chi tiết **free hosting không thẻ/không SMS** (Render · SnapDeploy ·
Bonto · Bot-Hosting · GoDaddy zip · Cloudzyro …), **multi-server
federation** và bẫy free-tier → [`docs/HOSTING.md`](docs/HOSTING.md).

## 🏠 Local Studio — obfuscate local, source không rời máy

Web UI trên `127.0.0.1` để kéo-thả `.lua/.luau` → protect (lite/standard/
max) → tải về. Server **chỉ bind loopback**, từ chối peer không phải
`127.0.0.1` + mọi cross-origin, **không log / không ghi disk / không
outbound** — source vĩnh viễn ở trong máy bạn.

```bash
npm run studio              # → http://127.0.0.1:7331
npm run studio:bundle       # → dist/foxforge-studio.mjs (~110KB, ZERO deps)
node dist/foxforge-studio.mjs   #1 file tự chạy ở bất kỳ đâu có Node ≥22
```

## 🤖 Telegram bot (quản lý qua chat)

Quản lý license **ngay trong Telegram** — list/gen/revoke key, audit, CEO
snapshot, health. Zero dependency mới (fetch thuần), **long-polling** nên
không cần public URL → chạy được trên mọi host Node (kể cả free tier).

```bash
#1. tạo bot qua @BotFather → lấy token
#2. lấy Telegram user ID của bạn (vd @userinfobot)
#3a. embedded (khuyên dùng — chạy cùng server,0 process thêm):
TELEGRAM_BOT_TOKEN=123:ABC   TELEGRAM_ADMIN_IDS=12345678 \
FOXFORGE_ADMIN_USER=admin    FOXFORGE_ADMIN_PASS=...  npm start

#3b. hoặc standalone (process riêng, trỏ vào server đang chạy):
FOXFORGE_URL=http://127.0.0.1:5000 TELEGRAM_BOT_TOKEN=123:ABC \
TELEGRAM_ADMIN_IDS=12345678 FOXFORGE_ADMIN_USER=admin FOXFORGE_ADMIN_PASS=... npm run bot
```

Lệnh: `/status` `/apps` `/keys` `/gen` `/revoke` `/suspend` `/activate`
`/reset` `/audit` `/verify` `/customers` `/ceo` `/health` `/help`.
Bảo mật: **private chat only** · allowlist `TELEGRAM_ADMIN_IDS` · rate-limit
30/phút/user · destructive cần `confirm` · token/env không bao giờ log.
Chi tiết → [`docs/BOT.md`](docs/BOT.md).

## Kiến trúc 1 dòng

- **MODE=central**: web app gốc — panel, key/audit, nhận build, serve validate.
- **MODE=node**: server riêng của khách (self-host) — **sync theo lô** từ central
  (HMAC pull ±300s, 429 → dừng ngay) rồi validate local → central **không bao giờ
  bị hammer**.
- **Build worker**: engine chạy trong worker thread persistent (warm engines),
  idle-TTL trả RAM → queue build không bao giờ block API.

## Bảo mật

- **Đọc [`SECURITY.md`](SECURITY.md)** — threat model T1–T10 + 12 lớp hardening + checklist deploy.
- Bí mật **không bao giờ** nằm trong git (`data/` + `.env` ignore); secrets seal AES-256-GCM.
- ⚠️ Private key v1 từng lọt lịch sử git cũ → production: để server sinh identity mới (mặc định khi `data/` trống).
- Vòng **MAX-HARDEN**: TOTP anti-replay · refresh-reuse kill-switch · login throttle theo username · CSP `/site` · production secret gate · Lua const 5-shape + hex · junk range-fact guards (xem SECURITY.md §2).

## Repo

- `server/` — central/node service (Express, SQLite WAL, FF1 routes) → [`README`](server/README.md)
- `server-go/` — Go rewrite (giữ tên module) → [`README`](server-go/README.md)
- `packages/core|engines|sdk-node|sdk-lua|cli` — crypto, 4 engine, SDK, CLI → README từng gói
- `panel/` — web admin (Catppuccin Mocha) → [`README`](panel/README.md)
- `studio/` · `ascii/` · `bot/` · `ios/` — local studio, terminal studio, bot, Swift SDK → README riêng
- `test/` — unit · integration · **load (budget)** · **fuzz (seeded)** · **bench** · pen
- `docs/` — SETUP · DESIGN · DEPLOY · HOSTING · OPERATIONS · roadmap/evidence
- `docs-site/` — Starlight public docs → [`README`](docs-site/README.md)
