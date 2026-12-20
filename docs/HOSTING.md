# HOSTING — Free (không thẻ, không SMS) + Multi-server + Local Studio

> Mục tiêu: chạy FoxForge **hoàn toàn free**, không credit card, không SMS
> OTP, và biết rõ **khi nào cần connect nhiều server** với nhau.
> Nguồn: crawl trực tiếp (Render / SnapDeploy / Bonto / Bot-Hosting /
> Back4App / GoDaddy / Cloudzyro / Cloudflare / Vercel …) — kiểm chứng
> tháng 11/2026. Điều kiện free-tier thay đổi nhanh — re-check trước khi
> chốt.

## 0. Chọn nhanh (TL;DR)

| Bạn cần | Dùng | Free? | Ghi chú |
|---|---|---|---|
| **Server license đầy đủ** (panel + API + bot + build) | **Render** (Blueprint `render.yaml`) | ✅750h/th, không thẻ | Best choice — xem `docs/DEPLOY.md` |
| Dự phòng Render (git push) | **SnapDeploy** hoặc **Bonto** | ✅100h / 75h mỗi tháng | Sleep sau15 phút idle |
| Server **24/7 không sleep** | **Bot-Hosting** | ✅ nhưng phải **Gia hạn mỗi4 ngày** | Không thẻ, không SMS |
| **Zip1 file** lên host cho chạy (kiểu preview) | **GoDaddy Node preview** | ✅2 preview, không hạn kỳ | Tự cài `package.json` cho bạn |
| **Studio obfuscate** chạy local, không cần host | **Local Studio** (`npm run studio`) | ✅100% local | Source **không bao giờ** rời máy |
| Obfuscate dạng **MỘT FILE zero-dep** để upload host nào cũng chạy | `npm run studio:bundle` → `dist/foxforge-studio.mjs` | ✅ |110KB, `node file.mjs` là chạy |
| Kiểm tra license ở **edge** (tách khỏi server chính) | Cloudflare Workers | ✅100k req/ngày | Chỉ proxy/check — không có Node API |
| Docs/landing tĩnh | Cloudflare Pages / Netlify Drop | ✅ | Upload folder/zip, không cần card |
| **Nhiều server** xử lý license trải đều | **Federation** (central + node) | ✅ | Mục4 dưới đây |

**Loại tuyệt đối (cần thẻ/billing):** Oracle Always Free (yêu cầu card +
bị cắt mạnh2026), Koyeb / Northflank (giữ $29), Fly.io (mới: cần card),
Google Cloud Run / Azure (cần billing), Railway **sau** trial $5 (còn
$1/tháng tối thiểu — không free lâu dài), Zeabur ($5 credit/tháng).
**Tránh theo yêu cầu "no SMS":** fps.ms (cần gắn số điện thoại).

---

##1. Bảng platform free đã crawl (không thẻ, không SMS)

| Platform | Giới hạn free | Sleep | Ghi chú |
|---|---|---|---|
| **Render** |750h/th ·512MB ·5GB BW ·2 domain Hobby | Sau15 phút idle, wake ~1-2 phút | Region **Singapore** (gần VN) — đã có `render.yaml` |
| **SnapDeploy** |4 service ·100h/th mỗi service ·512MB | Sau15 phút, wake60-90s | Git push deploy |
| **Bonto** |75h/th ·512MB · Node22/24/26 | Sau15 phút | Git push deploy |
| **Back4App** |1 container ·256MB · ~600h (không chính thức) | — | Deploy ~60 phút |
| **Bot-Hosting** |256MB · **24/7 không sleep** | Không sleep | ⚠️ ** Renew mỗi4 ngày** (vào dashboard bấm) |
| **GoDaddy Node preview** |2 preview app · zip ≤100MB · không hết hạn | Persistent (không serverless) | **Tự detect framework + cài dependency** — trả lời đúng kiểu "upload1 file là chạy" |
| **Cloudzyro Launch** | Node app ·512MB/1CPU ·100GB/th · domain+HTTPS | Persistent | ⚠️ **Không có disk bền** (file ghi ra bị xóa mỗi deploy → dùng DB ngoài: Supabase/Neon) · cấm proxy/VPN |
| **Cloudflare Workers** |100k req/ngày · V8 isolate | Luôn chạy | **Không có Node API** (không fs, không better-sqlite3) |
| **Cloudflare Pages / Netlify Drop** | Tĩnh (HTML/JS/CSS) | Luôn chạy | Upload folder/zip → link ngay |
| **Vercel** | Functions/static | — | ⚠️ Free = **phi thương mại** — không hợp bán key |

---

##2. Công thức deploy (recipe)

### R1 — Render (khuyên dùng cho server chính)
Xem **`docs/DEPLOY.md`** (1-click Blueprint). Tóm tắt: connect GitHub →
Apply `render.yaml` → tạo admin đầu tiên ở `/panel/` → issue key thử.
⚠️ Free **không có disk**: mỗi redeploy reset `data/` (mất DB + secrets).
Backup đều qua **WebDAV** (`docs/OPERATIONS.md`) hoặc nâng Starter.

### R2 — SnapDeploy / Bonto (dự phòng, git push)
1. Tạo account (GitHub login — không thẻ).
2. New service → repo `NggKhaiz/RavenHub-License-System` → branch `main`.
3. Build: `npm ci --omit=dev` · Start: `npm start` · Health: `/api/health`.
4. Set env (mục3) → deploy → truy cập `https://<ten>.<domain>/panel/`.

### R3 — Bot-Hosting (24/7, không sleep)
1. Đăng ký (Discord/email — **không** cần SMS).
2. Tạo app Node22+ → nạp repo hoặc zip (loại `node_modules`).
3. Env y như mục3 → Start `npm start`.
4. ⚠️ **Nhớ bấm Renew mỗi4 ngày** — hết hạn app bị tạm dừng.

### R4 — GoDaddy Node preview (kiểu "upload1 file zip là chạy")
1. Vào `godaddy.com/hosting/nodejs` → **no plan, no card**.
2. Upload zip ≤100MB **không kèm `node_modules`** (GoDaddy cài từ
   `package.json` tự động — đúng triết lý "package tự điều vô").
3. Preview link riêng (private,2 app cùng lúc, không hết hạn).
4. Muốn public + MySQL → cần plan Web Hosting (trả phí — ghi rõ).

### R5 — Cloudzyro (Node app free, domain riêng)
1. Sign up bằng GitHub/Google — không thẻ.
2. Upload folder/zip hoặc Git connect → chạy thật (persistent process).
3.⚠️ **Không có disk bền**: đặt `DATA_DIR` ra ngoài không được → chỉ dùng
   DB ngoài (Supabase/Neon) — server FoxForge dùng SQLite local
   (`data/foxforge.db`) nên platform này **chỉ hợp** khi bạn chấp nhận
   DB reset mỗi deploy + backup qua WebDAV, hoặc chạy dưới dạng stateless
   node (mục4).

### R6 — Static (docs/landing): Cloudflare Pages hoặc Netlify Drop
Upload `docs-site/dist/` (build bằng `npm run docs:build` trên CI) →
link HTTPS ngay, không card.

---

##3. Env bắt buộc cho server chính (dùng chung mọi platform)

```bash
NODE_ENV=production
NODE_VERSION=26            # floor: better-sqlite3@13 cần Node ≥22
HOST=0.0.0.0               # platform proxy chặn thẳng loopback
TRUST_PROXY=1              # X-Forwarded-For đúng hop (rate limit + HSTS)
PUBLIC_BASE=https://<url-cua-ban>
RATE_LIMIT_GLOBAL=300
BUILD_QUEUE_MAX=10
# secrets — TỰ sinh ở boot đầu (data/secrets.json, chmod600) hoặc set:
#   TELEGRAM_BOT_TOKEN, TELEGRAM_ADMIN_IDS        → bot (docs/BOT.md)
#   FOXFORGE_ADMIN_USER / FOXFORGE_ADMIN_PASS     → admin đầu (nếu dùng)
# KHÔNG BAO GIỜ commit giá trị secret vào repo.
```

**Danh mục7 package production** (khi host bắt "điều từng tên" thủ công —
đúng thứ tự, đúng version):

```
better-sqlite3@13.2.0   # native — cần prebuilt binary (tự tải khi npm install)
express@^5.3.0
express-rate-limit@^8.7.6
fengari@^0.1.5          # Lua5.3 oracle cho build/verify
javascript-obfuscator@^5.12.0
bytenode@^2.2.0
esbuild@^0.28.2         # bundle (cũng là tool cho studio:bundle)
```

> `better-sqlite3` là native module: host nào **không** cho `npm install`
> (chỉ chạy đúng1 file `.js`) thì **không chạy được server chính** —
> dùng Render/SnapDeploy/Bonto/GoDaddy (cài deps tự động), hoặc chạy
> **Local Studio** (mục5, zero-dep).

---

##4. Multi-server — connect nhiều server để xử lý (Federation)

Kiến trúc sẵn có trong repo (`server/src/routes/federation.js` +
`services/fedsync.js`):

```
                 ┌────────────────────────────┐
                 │  CENTRAL (MODE=central)    │  ← Nguồn sự thật:
                 │  Render free               │    issue key, panel, bot,
                 │  data/foxforge.db          │    audit chain, build
                 └──────────▲─────────────────┘
                            │  pull batch (HMAC-SHA256, outbound)
            ┌───────────────┼──────────────────┐
            │               │                  │
   ┌────────┴───────┐ ┌─────┴────────┐ ┌───────┴──────┐
   │ NODE (Singapore)│ │ NODE (Hà Nội)│ │ NODE (EU)    │
   │ SnapDeploy     │ │ Bonto        │ │ Cloudzyro    │
   │ MODE=node      │ │ MODE=node    │ │ MODE=node    │
   │ validate local │ │ validate …   │ │ validate …   │
   └────────────────┘ └──────────────┘ └──────────────┘
```

**Nguyên tắc:** central giữ **duy nhất** nguồn phát key + audit; node
**pull outbound** (không cần open port inbound, hoạt động xuyên cả khi
host sleep — request đầu tiên sẽ wake central). Node cache license +
app signing keys (`sign_priv/sign_pub`, salt) nên **validate local
không cần mạng** sau mỗi lần sync.

### Bước setup

**1) Central (đã deploy theo R1) — tạo node:**

```bash
# đăng nhập lấy JWT (admin session) rồi:
curl -s -X POST https://<central>/api/federation/nodes \
  -H "Authorization: Bearer <JWT>" -H "Content-Type: application/json" \
  -d '{"slug":"myapp","name":"node-sgp"}'
# → {"id":"fed_xxxxxxxx","secret":"<64 hex>","slug":"myapp"}   ← secret LẤY MỘT LẦN
```

Quản lý: `GET /api/federation/nodes` (danh sách + last_seen) ·
`DELETE /api/federation/nodes/<id>` (**revoke ngay** — pull bằng secret cũ
→401).

**2) Node — env:**

```bash
MODE=node
FED_CENTRAL_URL=https://<central>
FED_ID=fed_xxxxxxxx          # id trả về ở bước1
FED_SECRET=<64 hex>          # secret ở bước1 (SECRET — không commit)
FED_SLUG=myapp
SYNC_INTERVAL_MS=60000       # mỗi60s;0 = tắt; max3600000 (1h)
```

**3) Verify:**

```bash
curl -s https://<node>/api/health
# central: GET /api/federation/nodes → last_seen_at cập nhật là pull chạy
# curl -s -X POST https://<node>/api/v1/validate -d '{"key":"..."}' → valid:true (local)
```

### Chi tiết kỹ thuật (đã test trong suite)
- Ký: `HMAC-SHA256(secret, "FF1|fed|POST|/api/federation/pull|<ts>|<sha256(body)>")`
  → header `x-ff-node` / `x-ff-ts` / `x-ff-sig`; lệch giờ >ngưỡng →401.
- Batch ≤100 license/lần, cursor tăng dần, rate-limit riêng theo node
  (`Retry-After` khi429) — central free512MB không bao giờ bị dồn ép.
- Revoke = xóa row → mọi node mất quyền pull **ngay lần sau**; key đã
  cache trên node vẫn bị validate theo status (revoke/expire xử lý qua
  batch kế tiếp + status field).
- Node **outbound-only**: phù hợp host free behind NAT/sleep — không cần
  mở port, không cần IP tĩnh.

**Khi nào cần federation?** (a) client ở nhiều region muốn validate
gần (mỗi node pull1 lần/p phút thay vì mọi client gọi central);
(b) tách blast-radius — central chết thì node vẫn validate từ cache;
(c) vượt giới hạn free của1 host (mỗi nền tảng1 service free → split
ra nhiều nền tảng). **Không cần** khi chỉ1 app,1 vùng, traffic nhỏ —
1 Render free là đủ.

---

##5. Local Studio — không cần hosting, source không rời máy

```bash
npm run studio            # → http://127.0.0.1:7331   (bind127.0.0.1 cứng)
```

- Web UI kéo-thả `.lua/.luau` → chọn profile (lite/standard/max) →
  obfuscate → tải về. Toàn bộ chạy **trong máy bạn**: server chỉ lắng
  nghe loopback, từ chối mọi peer không phải127.0.0.1 và mọi request
  cross-origin; **không** log, **không** ghi disk, **không** outbound.
- **Một file zero-dep** cho host kiểu "upload1 file là tự chạy":

```bash
npm run studio:bundle     # → dist/foxforge-studio.mjs (~110KB)
node dist/foxforge-studio.mjs    # chạy ở BẤT KỲ đâu có Node ≥22
```

Bundle nhúng cả UI (html/css/js) + toàn bộ engine parser/transform/VM —
không có `node_modules`, không native module → phù hợp GoDaddy preview,
host zip-preview, hoặc chạyoffline bằng `node`.

---

##6. Bẫy free-tier (bắt buộc biết)

| Bẫy | Xử lý |
|---|---|
| Sleep sau15 phút idle → request đầu chậm60-90s | Client retry; bot/federation là **outbound polling** nên tự wake; health-check poll |
| **Ephemeral disk** (Render free) → redeploy reset `data/` | Backup WebDAV định kỳ (`docs/OPERATIONS.md`) · cân nhắc Starter khi production |
| Hết giờ/tháng (750h Render,100h SnapDeploy…) | Đặt calendar nhắc; split sang2 nền tảng free (federation) |
| Renew thủ công (Bot-Hosting4 ngày, fps.ms hàng ngày) | Calendar nhắc — quên = app dừng |
| Cloudzyro: file ghi ra bị xóa mỗi deploy | SQLite không bền ở đó → chỉ dùng làm node (cache) + WebDAV backup |
| Free = phi thương mại (Vercel) | Đã loại khỏi bảng — dùng Render/GoDaddy/Cloudzyro (business use OK) |
| Secret lộ qua repo | Chỉ set qua env/dashboard; `data/secrets.json` chmod600; rotate bằng cách xóa file (boot tự sinh lại) |

##7. Checklist bảo mật khi host free

- [ ] `PUBLIC_BASE` đúng HTTPS (đằng sau proxy: `TRUST_PROXY=1`).
- [ ] Secrets chỉ nằm ở env/dashboard — **không** commit, không trong log.
- [ ] Admin tạo xong → đổi mật khẩu + bật TOTP (`docs/BOT.md`).
- [ ] `GET /api/audit/verify` → `{"ok":true}` định kỳ.
- [ ] Revoked node/federation: `DELETE /api/federation/nodes/<id>` khi
      đổi máy.
- [ ] Studio chỉ dùng `127.0.0.1` — không bao giờ tunnel ra internet
      (nếu cần chia sẻ: tự dựng tunnel với awareness — source sẽ đi qua
      tunnel, vi phạm "source không rời máy").
- [ ] Free host lạ: đọc điều khoản — không upload gì vi phạm ToS
      (Cloudzyro cấm proxy/VPN; FoxForge là license server bình thường).

---

##8. Tham chiếu
- Render chi tiết + rủi ro free: `docs/DEPLOY.md`
- Vận hành, backup WebDAV, monitoring: `docs/OPERATIONS.md`
- Telegram bot (chạy cùng process central): `docs/BOT.md`
- Tiêu chuẩn code/gates: `docs/STANDARDS.md`
- Local studio source: `studio/server.js` (loopback + CSP + no-store)
- Federation source: `server/src/routes/federation.js`,
  `server/src/services/fedsync.js`
