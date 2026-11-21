# RavenHub License System — v1.0 (Rebuild)

> **Nền tảng bảo mật mã nguồn & hệ thống licence đa ngôn ngữ** — Node.js · Lua · LuaU · Go · Rust
> Nguyên tắc: **Bảo mật tối đa → Không bao giờ quá tải → 0đ hạ tầng → Tiện lợi**

## Đây là gì?

Dịch vụ **một người vận hành**: developer trả tiền để:
1. **Obfuscate/đóng gói** code (local CLI mặc định, server build tuỳ chọn)
2. **Nhúng key system** vào output — ô nhập key chuẩn, tự check HWID, hạn dùng, tự phá huỷ khi sai
3. Chạy trên hạ tầng **miễn phí vĩnh viễn** (Render free / Docker free)

📖 **Kế hoạch & kiến trúc chi tiết:** [`docs/REBUILD-PLAN.md`](docs/REBUILD-PLAN.md)

## Trạng thái

| Phase | Nội dung | Trạng thái |
|---|---|---|
| P0 | Dọn repo, plan, khung mới | ✅ |
| P1 | Core crypto (ECDH/ECDSA/HKDF/envelope) + test | ⏳ |
| P2 | Server central + panel admin + pen-test | ⏳ |
| P3 | SDK Node + CLI + engine Node | ⏳ |
| P4 | Engine Lua/LuaU + SDK Lua | ⏳ |
| P5 | Engine Go (garble) + Rust | ⏳ |
| P6 | Federation node + build queue | ⏳ |
| P7 | Load test + docs + deploy | ⏳ |

Code v13–v15 cũ nằm trong [`legacy/`](legacy/) (tham khảo, sẽ xoá ở Phase cuối; lịch sử git giữ đầy đủ).

## Chạy thử (sau P2)

```bash
npm install
npm start          # → http://localhost:5000
npm test           # unit + integration
npm run test:pen   # penetration suite
```

## Bảo mật

- Bí mật **không bao giờ** nằm trong git (`.gitignore` toàn bộ `data/`, `.env`)
- ⚠️ Private key cũ đã lọt lịch sử git → deployment production phải để server **sinh khoá mới** (mặc định khi xoá `data/`)
