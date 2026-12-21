# studio/ — Local Studio (source không rời máy)

Web UI **local** để kéo-thả `.lua/.luau` → protect (`lite/standard/max`)
→ tải về. Server **chỉ bind loopback**, từ chối mọi peer != `127.0.0.1`
và mọi cross-origin — **không log / không ghi disk / không outbound**.

## Chạy

```bash
npm run studio              # → http://127.0.0.1:7331
npm run studio:bundle       # → dist/foxforge-studio.mjs (~110KB, ZERO deps)
node dist/foxforge-studio.mjs   #1 file tự chạy ở bất kỳ đâu có Node ≥22
```

## Thành phần

| File | Vai trò |
|---|---|
| `server.js` | HTTP loopback-only · origin gate · CSP · no-store · readBody1MB |
| `app.js` | UI — **textContent only** (không innerHTML với dữ liệu user) |
| `index.html` · `style.css` | layout + tokens |

## Bất biến

- Bundle ZERO deps (esbuild dính engine + server vào1 file).
- Cross-origin request → từ chối tuyệt đối (không có "cho localhost lạ").
- Source code **không bao giờ** chạm disk/log/network của studio.

## Test

`test/integration/studio.test.js` — loopback bind · origin gate · CSP ·
bundle chạy được.
