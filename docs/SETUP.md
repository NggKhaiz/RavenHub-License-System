# FOXFORGE — Hướng dẫn setup đầy đủ (từ0 → chạy đủ mọi thứ)

> Mục tiêu: sau bài này bạn có **server + panel + CLI + bot + studio chạy thật**
> trên máy mình, hiểu cách cấu hình, và biết đường tới tài liệu sâu hơn.
> Deploy production → [`DEPLOY.md`](DEPLOY.md) · hosting free → [`HOSTING.md`](HOSTING.md)
> · runbook → [`OPERATIONS.md`](OPERATIONS.md).

##0. Yêu cầu trước

| Thành phần | Bắt buộc? | Ghi chú |
|---|---|---|
| **Node ≥20** (pin **22** qua `.nvmrc`) | ✅ | `node -v` — server, CLI, test đều cần |
| **npm** | ✅ | kèm `npm ci` (lockfile đã commit) |
| Toolchain build native | ✅ (máy đầu) | `better-sqlite3` cần python3 + make + g++ (Linux) / Xcode CLT (macOS) |
| **Bun** | optional | bench song song (`npm run bench` chạy cả2 nếu có) |
| **Go ≥1.21** | optional | engine Go (garble) + `server-go/` — thiếu → engine Go fail-closed, không emit |
| **Rust (cargo)** | optional | engine Rust — tương tự fail-closed |
| **Python3** | optional | chỉ để preview [`ascii/`](../ascii/) (`http.server`) |
| Telegram token | optional | bot — xem [`BOT.md`](BOT.md) |

##1. Cài đặt

```bash
git clone https://github.com/NggKhaiz/RavenHub-License-System.git
cd RavenHub-License-System
npm install                 # root: server + engines + CLI + SDK + test
```

Không có `.env` cũng được — lần boot đầu server **tự sinh** mọi bí mật
(jwtSecret · session pepper · identity ECDSA) và **seal AES-256-GCM** vào
`data/secrets.json` (chmod 600, fail-closed nếu bị sửa hỏng). Muốn tinh
chỉnh thì copy mẫu:

```bash
cp .env.example .env        # KHÔNG BAO GIỜ commit .env (đã nằm trong .gitignore)
```

Bảng biến môi trường đầy đủ: [` .env.example`](../.env.example) — tách theo
nhóm: *Môi trường* · *Đường dẫn* · *Giới hạn tải* · *Build queue* · *Federation*.

##2. Chạy lần đầu

```bash
npm start                   # → http://localhost:5000
```

1. Mở **`http://localhost:5000/panel/`** → màn **Create first admin**
   (bootstrap chỉ cho phép **đúng1 lần**, sau đó khóa vĩnh viễn).
2. Tạo App → issue key → validate thử (panel có sẵn flow, hoặc xem
   [API reference](https://nggkhaiz.github.io/RavenHub-License-System/api/)).
3. Health check: `curl localhost:5000/api/health` → `{"status":"online",...}`.

Các điểm trên cùng origin:

| Đường | Là gì |
|---|---|
| `/panel/` | admin panel (CSP self-only, token trong RAM) |
| `/site/` + `/` | landing tĩnh, zero-JS |
| `/docs/` | redirect302 → GitHub Pages (Starlight) |
| `/api/*` | HTTP API (Origin-check + rate-limit2 tầng) |
| `/api/health` | health cho uptime monitor |

##3. Cấu hình

- **Production bắt buộc**: `NODE_ENV=production` + secret env ≥32 ký tự
  (ngắn hơn → **fail-closed boot**, chỉ báo độ dài — xem SECURITY.md §2 B5).
  Render free đọc `render.yaml` sẵn (PORT/HOST/TRUST_PROXY/PUBLIC_BASE).
- **Giới hạn tải**: mặc định an toàn cho Render free512MB
  (`RATE_LIMIT_*`, `BUILD_QUEUE_MAX`…) — chi tiết trong `.env.example`.
- **MODE**: `central` (mặc định — web app gốc) · `node` (self-host sync
  theo lô từ central, HMAC ±300s — thấy [`HOSTING.md`](HOSTING.md) §federation).
- Bí mật **không bao giờ** nằm trong git; backup/restore bundle chứa
  master key + sealed secrets theo cặp → [`OPERATIONS.md`](OPERATIONS.md) §3.

##4. Tour từng thành phần

###4.1 Panel (web admin) — `panel/`

Không cần cài thêm gì — served bởi server (`npm start`).
UI: Catppuccin Mocha, CSP `script-src 'self'`, không framework,
mọi output qua `esc()`. Design system → [`DESIGN.md`](DESIGN.md).

###4.2 CLI `foxforge` — `packages/cli/`

```bash
npm run protect -- --help           # chạy qua npm
# hoặc binary không cần Node (mỗi tag v* tự build5 target):
gh release download v1.0.0 --pattern 'foxforge-*' --pattern 'SHA256SUMS'
sha256sum -c SHA256SUMS && ./foxforge-*-linux-amd64 doctor
```

Lệnh chính: `init · login · activate · keyless · keys · protect · build ·
doctor · tui · completion · update` — bảng đầy đủ →
[CLI reference](https://nggkhaiz.github.io/RavenHub-License-System/cli/).

###4.3 Local Studio (obfuscate local, source không rời máy) — `studio/`

```bash
npm run studio              # → http://127.0.0.1:7331
npm run studio:bundle       # → dist/foxforge-studio.mjs (~110KB, ZERO deps)
node dist/foxforge-studio.mjs   #1 file tự chạy bất kỳ đâu có Node ≥22
```

Server **chỉ bind loopback**, từ chối peer != `127.0.0.1` + mọi
cross-origin · không log / không ghi disk / không outbound.

###4.4 Telegram bot — `bot/`

```bash
TELEGRAM_BOT_TOKEN=123:ABC  TELEGRAM_ADMIN_IDS=12345678 \
FOXFORGE_ADMIN_USER=admin   FOXFORGE_ADMIN_PASS=...  npm run bot
# (hoặc embedded1-process cùng server: chạy npm start với đúng bộ env trên)
```

Long-polling → **không cần public URL**. Lệnh + bảo mật → [`BOT.md`](BOT.md).

###4.5 ASCII design studio — `ascii/`

```bash
python3 -m http.server 8080 --directory ascii   # → http://localhost:8080
```

WebGPU (glyph/halftone/plasma/matrix) + fallback Canvas2D — preview &
quick start → [`ascii/README.md`](../ascii/README.md).

###4.6 SDK — `packages/sdk-node/` · `packages/sdk-lua/`

- **Node**: `import { ... } from '@foxforge/sdk-node'` (local path) —
  AEAD cache HWID-bound, TTL, wipe-on-tamper.
- **Lua/LuaU**: FFC2 Encrypt-then-MAC + lockout3 tag-fail/60s.
- Handshake/validate contract → [SDK & CLI](https://nggkhaiz.github.io/RavenHub-License-System/sdk/)
  và [protocol](https://nggkhaiz.github.io/RavenHub-License-System/protocol/).

###4.7 Server Go song song — `server-go/`

Binary single-file (Dockerfile.go),59 tests — dùng khi muốn bỏ Node runtime:

```bash
cd server-go && go test ./...     # cần Go trên máy
docker build -f Dockerfile.go -t foxforge-go .
```

Node vẫn là **spec** (246 test) — khác biệt hành vi = bug, báo cáo như nhau.

###4.8 iOS SDK — `ios/RavenHubCore/`

Swift Package: verify offline, XOR strings, strict tamper gates —
`swift test` (CI chạy; local cần Xcode). Chi tiết → [`IOS.md`](IOS.md).

##5. Chất lượng — chạy gì trước khi ship

```bash
npm test                 # unit + integration (toàn bộ, ~10-25 phút)
npm run test:unit        # nhanh (unit-only)
npm run test:pen         # pen-test subset (p2 + harden)
npm run test:load        # budget gate: p95 ≤5ms · RSS ≤120MB · anti-stall
npm run fuzz             # seeded fuzz (crash → corpus + exit1)
node scripts/sqlite-cve-gate.mjs   # embedded-SQLite CVE gate
npm run bench            # handshake/crypto (node + bun nếu có)
npm run test:soak        #30' anti-leak (RSS trend ≤×1.15)
npm run docs:build       # build docs-site (CI: weight budget ≤5MB)
```

CI (`.github/workflows/ci.yml`) chạy hầu hết các lệnh trên ở mỗi PR —
xanh = đủ điều kiện merge. Checklist an toàn trước release →
[`SECURITY.md`](../SECURITY.md) §7.

##6. Deploy production (0đ)

```bash
docker compose up -d              # khuyến nghị: volume foxforge-data → /app/data
# hoặc Render free: New + → Blueprint → render.yaml (1-click)
```

- **Render**: [`DEPLOY.md`](DEPLOY.md) (blueprint, boot đầu, checklist sau deploy).
- **Hosting free khác** (không thẻ/không SMS): [`HOSTING.md`](HOSTING.md).
- **Monitoring/incident/backup**: [`OPERATIONS.md`](OPERATIONS.md).

> ⚠️ SQLite = **1 writer** — một instance mỗi volume.

##7. Sự cố thường gặp

| Triệu chứng | Nhanh |
|---|---|
| Boot fatal (master key/DB) | restore backup bundle — [`OPERATIONS.md`](OPERATIONS.md) §3 |
|401 mọi nơi | JWT hết hạn → refresh/re-login · secrets đổi sau restore |
|429 | rate budget có chủ đích — xem `Retry-After`; login sai ×10/phút/username cũng429 |
| build queue429 | `BUILD_QUEUE_MAX` đầy → chờ hoặc tăng env |
| docs build lỗi local | chỉ CI gate env — đừng downgrade Astro |

Bảng đầy đủ symptom → cause → fix →
[Troubleshooting](https://nggkhaiz.github.io/RavenHub-License-System/troubleshooting/).

##8. Bản đồ tài liệu

| Bạn cần | Đọc |
|---|---|
| Setup (nơi này) | [`SETUP.md`](SETUP.md) |
| Kiến trúc + design system | [`DESIGN.md`](DESIGN.md) |
| Deploy Render/Docker | [`DEPLOY.md`](DEPLOY.md) |
| Hosting free đủ kiểu | [`HOSTING.md`](HOSTING.md) |
| Runbook monitor/incident/backup | [`OPERATIONS.md`](OPERATIONS.md) |
| Bot | [`BOT.md`](BOT.md) · iOS [`IOS.md`](IOS.md) |
| Threat model + hardening | [`../SECURITY.md`](../SECURITY.md) |
| Chuẩn code/review | [`STANDARDS.md`](STANDARDS.md) |
| Public docs (API/SDK/protocol) | https://nggkhaiz.github.io/RavenHub-License-System/ |
