# bot/ — Telegram bot

Quản lý license **ngay trong Telegram**: list/gen/revoke/suspend key,
audit, CEO snapshot, health — **long-polling** nên không cần public URL,
chạy được trên mọi host Node (kể cả free tier).

## Chạy

```bash
# embedded (khuyên dùng — cùng process với server):
TELEGRAM_BOT_TOKEN=… TELEGRAM_ADMIN_IDS=… FOXFORGE_ADMIN_USER=… FOXFORGE_ADMIN_PASS=… npm start

# standalone (process riêng, trỏ vào server đang chạy):
FOXFORGE_URL=http://127.0.0.1:5000 TELEGRAM_BOT_TOKEN=… TELEGRAM_ADMIN_IDS=… \
FOXFORGE_ADMIN_USER=… FOXFORGE_ADMIN_PASS=… npm run bot
```

## Lệnh

`/status` `/apps` `/keys` `/gen` `/revoke` `/suspend` `/activate` `/reset`
`/audit` `/verify` `/customers` `/ceo` `/health` `/freectl` `/help`.

## Bảo mật (bất biến)

- **Private chat only** · allowlist `TELEGRAM_ADMIN_IDS` (sai = im lặng).
- Rate-limit **30/phút/user** · destructive cần `/confirm` có hạn.
- Token/env **không bao giờ** log · credential đi qua env, không CLI arg.

## Cấu trúc & test

`src/commands.js` (bảng lệnh) · `src/index.js` (poll loop + budget).
Test: `test/unit/bot.test.js` (25+) · `test/integration/bot.test.js`.

Docs: [`../docs/BOT.md`](../docs/BOT.md).
