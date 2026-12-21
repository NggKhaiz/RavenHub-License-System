# FOXFORGE — Design (hệ thống thiết kế + nguyên tắc)

> Tài liệu này trả lời "design trông thế nào, vì sao thế, và giữ bằng cách nào".
> Setup → [`SETUP.md`](SETUP.md) · chuẩn code → [`STANDARDS.md`](STANDARDS.md).

##1. Nguyên tắc cốt lõi

1. **Dark-only, một thế giới duy nhất** — toàn bộ bề mặt (landing · panel ·
   docs · studio) sống trong cùng một "vũ trụ" Catppuccin Mocha; không có
   light mode nửa vời, không trộn theme.
2. **Zero dependency cho UI** — không React/Vue/Tailwind/CDN. Panel là
   HTML+CSS+JS thường; landing **zero-JS**; assets tự host (favicon/og/logo
   trong `panel/assets/`). Không có gì gọi ra ngoài → CSP chặt được
   (`script-src 'self'`), lighthouse cao, không supply-chain UI.
3. **Accessibility là floor, không phải feature** — skip-link ở mọi trang,
   focus visible (`:focus-visible`), label thật cho mọi input, contrast
   Catppuccin AA+, `aria-*` đúng chỗ (busy states, table labels).
4. **Performance là ràng buộc thiết kế** — ảnh ≤64KB class, landing không
   chạy JS, docs weight budget ≤5MB (CI `scripts/docs-weight.mjs`),
   Lighthouse job trong CI là gate thị giác-điểm-số.
5. **Tiếng Anh cho UI public** (landing/panel/docs-site) · **Tiếng Việt cho
   tài liệu vận hành** (`docs/`, README) — đúng audience từng lớp.

##2. Design tokens (nguồn sự thật: CSS của từng surface)

**Primitive → Semantic → Component** —3 tầng, đúng thứ tự; component
không bao giờ hardcode màu primitive.

```css
/* Catppuccin Mocha primitive (bản dùng chung) */
--m-base: #1e1e2e;   --m-mantle: #181825;  --m-crust: #11111b;
--m-surface0: #313244; --m-surface1: #45475a;
--m-text: #cdd6f4;   --m-subtext0: #a6adc8; --m-overlay2: #9399b2;
--m-peach: #fab387;  /* accent chính (CTA, caret) */
--m-mauve: #cba6f7;  /* accent phụ */
--m-green: #a6e3a1;  /* ok */  --m-red: #f38ba8; /* bad */
--m-yellow: #f9e2af; /* warn */
```

| Semantic | Gán vào | Dùng cho |
|---|---|---|
| `--bg` / `--bg-alt` / `--bg-deep` | base / mantle / crust | nền trang · panel · section xen kẽ |
| `--ink` / `--ink-2` / `--ink-3` | text / subtext0 / overlay2 | chữ chính · phụ · meta |
| `--accent` | peach | CTA primary, caret, selection |
| `--accent-2` | mauve | link/hi-light thứ cấp |
| `--ok` / `--bad` / `--warn` | green / red / yellow | pill status, toast lỗi |

Component: `--font` (system sans) · `--mono` (system mono cho key/log) ·
`--r-sm:8px` `--r-md:12px` (radius) · `--shadow:0 12px 32px -14px rgba(0,0,0,.6)`.

> Panel prefix `--m-*`, landing prefix `--mocha-*` — cùng giá trị, tránh
> đụng độ khi asset ghép trang. **Thay đổi màu = thay đổi token, không
> thay đổi component.**

##3. Từng surface

###3.1 Landing (`site/`) — "Persuade mode"
- **Zero-JS** tuyệt đối (test `landing.test.js` chốt) — mọi tương tác là
  anchor/CSS; CSP của server tự nhiên sạch.
- Thế giới "security manifest vẽ bằng ASCII" — icon **authored SVG**
  (không emoji-icon, không icon-font), **không gradient text**, **không
  card-grid scaffolding**, **không eyebrow trên heading** (craft floor ghi
  ngay đầu `landing.css`).
- Sections: System · Workflow · Quickstart · Security · iOS · Keyless —
  nav anchor + CTA `/panel/`.

###3.2 Panel (`panel/`) — "Operate mode"
- SPA **không framework**: `index.html` (~293 dòng) + `app.js` (~770) +
  `styles.css`; state trong RAM (token **không** bao giờ vào localStorage).
- **Bảo mật là một phần của design**:
  - mọi output nguyên tử qua `esc()` (5 ký tự `&<>"'`) — innerHTML chỉ
    nhận chuỗi đã escape;
  - `ERROR_COPY` map code → thông điệp thân thiện, **không** lộ message server;
  - `withBusy(btn)` + `aria-busy` cho mọi nút — double-click không nhân bản;
  - toast `textContent` (không HTML) · refresh **single-flight**.
- Bảng dense (audit/keys) dùng `col-hide` responsive thay vì cuộn ngang.

###3.3 Docs (`docs-site/`) — Starlight
- Theme Mocha qua `custom.css` + logo/og tự host; sidebar3 nhóm
  *Start here · Reference · Help*; edit-link trỏ về repo.
- Weight budget ≤5MB (CI) — pagefind search giữ index mảnh.

###3.4 Studio local (`studio/`)
- "Workbench" — form kéo-thả tối giản; cùng tokens với panel (nhập lại
  1 block `:root` nhỏ, cô lập vì bundle ZERO deps, tách origin).

###3.5 ASCII studio (`ascii/`) — "REIGN"
- Khác hẳn hướng kia: **WebGPU** hero (glyph poster · halftone · plasma ·
  matrix) → fallback Canvas2D;3 tool client-side + toolbox best-of.
- Đây là sân chơi nghệ thuật — không bị ràng buộc design system, chỉ giữ
  cùng dark background cho không trôi màu.

##4. Kiến trúc (design ở mức hệ thống)

```
                 ┌──────────── central (MODE=central) ────────────┐
 browser ──► panel/site/docs (static + CSP)      API /api/* ──► │
 CLI/bot/studio ──► JWT + Origin-check + rate2 tầng ──► routes ──► SQLite WAL
                                                                    │
 SDK (node/lua) ── handshake/init·verify ── validate ◄── federation │
                                              (MODE=node: sync LÔ HMAC ±300s)
 build queue ──► worker thread persistent (warm engines, idle-TTL)
```

- **Fail-closed ở mọi biên**: thiếu secret/toolchain/tag/MAC → từ chối
  (không "chạy tiếp với warning") — envelope limbo, engine gate, restore gate.
- **Layering giữ nguyên**: `middleware` (headers/origin/JWT) → `routes`
  (validate business) → `services` (db/ratelimit/audit) → `db` (prepared
  statements, WAL) — route không đụng SQL trực tiếp.
- **Audit = design feature**: mọi mutation cặp `db.tx()` với `audit.record`
  nguyên tử + chain HMAC → hành vi "invisible" là bug (xem SECURITY.md §2).
- **Biết mình là spec**: Node = spec (246 test), `server-go` là bản song
  song59 test — khác hành vi = bug.

##5. Quy tắc duy trì design

1. Token mới = thêm vào primitive → semantic → component (không nhảy tầng).
2. Component không hardcode hex/px cho màu/radius — chỉ qua `var()`.
3. Nội dung động vào DOM **chỉ** qua `esc()` (panel) hoặc `textContent`.
4. Icon = SVG authored inline; ảnh = assets có thật, không hotlink.
5. Thay đổi UI phải giữ: skip-link · focus-visible · label · contrast ·
   Lighthouse job xanh · landing vẫn zero-JS.
6. Tương tác nặng (drag, WebGL) chỉ nằm ở surface đã khai báo
   (`ascii/`); panel/landing không kéo theo.
