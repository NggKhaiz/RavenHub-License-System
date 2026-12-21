# panel/ — Web admin (SPA)

Admin panel self-hosted tại **`/panel/`** — Catppuccin Mocha, **không
framework**, không CDN, CSP `script-src 'self'` do server set.

## Thành phần

| File | Vai trò |
|---|---|
| `index.html` |2 view (login ↔ console) + template bảng |
| `app.js` | state · `api()` (refresh **single-flight**) · render · forms |
| `styles.css` | tokens primitive→semantic→component (xem [`../docs/DESIGN.md`](../docs/DESIGN.md)) |
| `assets/` | favicon · logo · og image (self-host, không hotlink) |

## Bất biến bảo mật

- **Token trong RAM** — không localStorage/sessionStorage.
- Mọi output nguyên tử qua **`esc()`** (`&<>"'`) — innerHTML chỉ nhận
  chuỗi đã escape; toast dùng `textContent`.
- `ERROR_COPY` map code → thông điệp thân thiện, không lộ message server.
- Nút bận = `withBusy` + `aria-busy` (double-click không nhân bản request).
- Login quên/2FA dùng chung view; `Retry-After` từ server được tôn trọng.

## Chạy

Panel được serve bởi server chính — [`../docs/SETUP.md`](../docs/SETUP.md) §2.
Không có build step (plain files, `maxAge:5m`, `dotfiles:'ignore'`).

## Test

`test/integration/landing.test.js` (headers/CSP) · `phase1*` (session,
2FA, password) · `settings.test.js` · lighthouse job trong CI.
