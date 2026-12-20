# 🤖 FoxForge Telegram Bot

Quản lý license server **ngay trong Telegram**: xem stats, gen/revoke key,
audit, CEO snapshot — không cần mở panel.

## Vì sao Telegram (không phải Discord)

| | Telegram (chọn) | Discord |
|---|---|---|
| API | HTTP thuần → **zero dependency mới** | cần thư viện gateway (WebSocket, ~hàng trăm MB deps) |
| Hosting | **long-polling** — không cần public URL | cần kết nối gateway liên tục |
| Free tier | chạy tốt trên mọi host Node free | nặng hơn cho free RAM |
| Thêm sau | core tách adapter → thêm Discord =1 file | — |

Kiến trúc: `bot/src/` tách **core** (commands · auth · API client) khỏi
**adapter** (Telegram). Server embed bot trong-process khi có
`TELEGRAM_BOT_TOKEN` (khuyên dùng), hoặc chạy độc lập với `npm run bot`.

## Setup3 bước

1. **Tạo bot**: chat với `@BotFather` → `/newbot` → lấy token
   (dạng `123456789:AA...`).
2. **Lấy user ID của bạn**: nhắn `@userinfobot` → số ID (vd `111222333`).
3. **Chạy** — env vars:

| Var | Bắt buộc | Ý nghĩa |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | ✅ | token từ @BotFather |
| `TELEGRAM_ADMIN_IDS` | ✅ | danh sách ID admin, phân cách `,` (vd `111,222`) |
| `FOXFORGE_ADMIN_USER` | ✅ | username admin (dùng cho panel) |
| `FOXFORGE_ADMIN_PASS` | ✅ | mật khẩu admin (≥8 ký tự) |
| `FOXFORGE_ADMIN_TOTP_SECRET` | ❌ | base32 TOTP — chỉ cần khi admin bật2FA |
| `FOXFORGE_URL` | standalone | URL server (embedded tự trỏ loopback) |
| `BOT_RATE_PER_MIN` | ❌ | rate limit mỗi user (mặc định `30`) |
| `BOT_POLL_TIMEOUT` | ❌ | long-poll giây (mặc định `30`) |
| `BOT_API_TIMEOUT_MS` | ❌ | timeout gọi API server (mặc định `10000`) |

**Chạy embedded** (khuyên dùng —1 process, cùng server):

```bash
TELEGRAM_BOT_TOKEN=... TELEGRAM_ADMIN_IDS=111 \
FOXFORGE_ADMIN_USER=admin FOXFORGE_ADMIN_PASS=... npm start
```

**Chạy standalone** (process riêng):

```bash
FOXFORGE_URL=http://127.0.0.1:5000 TELEGRAM_BOT_TOKEN=... \
TELEGRAM_ADMIN_IDS=111 FOXFORGE_ADMIN_USER=admin FOXFORGE_ADMIN_PASS=... npm run bot
```

**Docker**: thêm các var trên vào `environment` của service `foxforge`
(xem `docker-compose.yml` — đã có dòng mẫu comment).

## Lệnh

| Lệnh | Thao tác |
|---|---|
| `/help` | danh sách lệnh |
| `/status` | stats + health (licenses, builds, validations24h, federation) |
| `/health` | liveness nhanh |
| `/apps` | danh sách app |
| `/keys [slug] [limit]` | danh sách key (mặc định25, max100) |
| `/gen <slug> [expiry] [count] [note]` | cấp key — expiry: `hourly\|daily\|weekly\|monthly\|lifetime` (mặc định `monthly`), count1..100 |
| `/freectl <slug> on\|off` | bật/tắt free-claim (learner get-key: `POST /v1/keys/claim`, key daily 1-device HWID-bound, 6 claim/ph/IP) |
| `/revoke <id> confirm` | thu hồi (bắt buộc `confirm`) |
| `/suspend <id>` | tạm dừng (hoàn tác được) |
| `/activate <id>` | bật lại |
| `/reset <id> confirm` | xóa HWID đã bind (bắt buộc `confirm`) |
| `/audit [limit]` |20 dòng audit mới nhất (max100) |
| `/verify` | kiểm tra chuỗi audit (hash chain) |
| `/customers [limit]` | CRM customers |
| `/ceo` | CEO snapshot (doanh số, deals, license) |

Ví dụ:

```
/gen myapp monthly3 khách-acme   →3 key monthly, note "khách-acme"
/revoke 42 confirm                → thu hồi key #42
/keys myapp10                     →10 key của myapp
```

## Bảo mật (mô hình đe dọa)

1. **Allowlist nghiêm ngặt** — `TELEGRAM_ADMIN_IDS` phải có mặt, sai →
   từ chối khởi động (fail-closed). Người lạ nhận `⛔ Unauthorized`,
   **không dữ liệu**.
2. **Private chat only** — lệnh trong group/channel bị bỏ qua (không bao
   giờ key rơi vào group).
3. **Rate limit**30 lệnh/phút/user (áp cả người lạ — chống dò).
4. **Destructive cần `confirm`** — `/revoke` và `/reset` phải gõ đúng
   `confirm`, có audit server-side cho mọi thay đổi.
5. **Không lộ secret** — token/mật khẩu không bao giờ xuất hiện trong log
   hay thông báo lỗi; lỗi upstream chỉ trả về **mã lỗi** (VD
   `RATE_LIMITED`), không stack.
6. **Escape HTML** — mọi giá trị động qua escape trước khi gửi (chống
   injection Telegram HTML).
7. **Timeout mọi HTTP** — bot không bao giờ treo vô hạn (mặc định10s).
8. **Không dependency mới** — không có supply-chain surface thêm.

### TOTP /2FA

Nếu admin **đã bật2FA**, đặt `FOXFORGE_ADMIN_TOTP_SECRET` (chuỗi base32
lúc setup) — bot tự sinh mã khi login. Không có secret → bot báo rõ ràng
thay vì loop sai mật khẩu. Khuyến nghị: dùng **tài khoản admin riêng**
cho bot nếu có thể.

### Xung đột poller

Chỉ được chạy **một** tiến trình bot cho mỗi token — Telegram trả `409`
nếu trùng; bot thoát với thông báo rõ ràng (server vẫn chạy bình thường).

## Troubleshooting

| triệu chứng | nguyên nhân / fix |
|---|---|
| bot im lặng khi nhắn | sai `TELEGRAM_ADMIN_IDS` (phải là ID **số**, không phải @username) |
| `FATAL: TELEGRAM_BOT_TOKEN is required` | thiếu env khi start |
| `TOTP_REQUIRED` | đặt `FOXFORGE_ADMIN_TOTP_SECRET` hoặc tắt2FA cho tài khoản đó |
| `FATAL:409 conflict` | đang có tiến trình khác dùng cùng token — dừng cái kia |
| `⚠️ UNAUTHORIZED` khi gọi lệnh | refresh cookie hết hạn7 ngày + login lại thất bại — kiểm tra lại user/pass |
| bot start rồi stop | xem log server/embed — mọi lỗi bot đều được bắt, **không** giết server |

## Test

```bash
node --test test/unit/bot.test.js test/unit/bot-totp.test.js   #30 tests
npm test                                                        # toàn bộ (407)
```

Cover: config fail-closed · parser · guard stack (private/rate/allowlist) ·
mọi command với mock API (validate trước khi gọi mạng) · API client
(login→refresh→retry) · TOTP theo vector RFC6238 · escape HTML.
