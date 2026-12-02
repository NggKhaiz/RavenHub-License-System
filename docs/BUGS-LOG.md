# FOXFORGE BUGS-LOG — Nhật ký bug logic (Phase 1+)

> Kỷ luật: mọi bug tìm được khi audit/sweep → ghi tại đây → repro test RED → fix → GREEN → gates.
> Trạng thái: **Phase 1 SWEEP HOÀN THÀNH** — 22 bug (BUG-001..022, bỏ 011 theoretical) · mọi entry VERIFIED · repro RED→GREEN

## Định dạng mục

```
### BUG-XXX · <module> · <mô tả ngắn>
- **Phát hiện**: <phase/audit nào> · <ngày>
- **Mô tả**: <symptom> · <expected vs actual>
- **Root cause**: <nguyên nhân gốc trong code>
- **Fix**: <thay đổi gì, file nào>
- **Regression test**: <test file + case>
- **Trạng thái**: OPEN → FIXED → VERIFIED (gates xanh)
```

## Mục

### BUG-001 · engines/go · Gate template Go có fragment syntax rác → `go build` fail
- **Phát hiện**: Phase 0 (CI đầu tiên) · 2026-12-02 — CI chạy test mà local **skip** (sandbox thiếu `go`)
- **Mô tả**: `real build + gate behavior` FAIL trên CI · expected build+gate OK, actual `go build failed`
- **Root cause**: template `ff_license.go` trong `packages/engines/go/src/index.js` thừa 2 dòng sau khi đóng `ffOnline`: `\treturn out.Valid` + `}` thừa → Go parser báo syntax error (`out` là map, không có field `.Valid`; return nằm ngoài hàm). Local luôn skip test này nên chưa bao giờ bị bắt.
- **Fix**: xóa 2 dòng rác — `ffOnline` kết thúc ở `return ok && v }` đúng.
- **Regression test**: `test/integration/p5.test.js` → `engine go · real build + gate behavior` (CI có `go` → chạy thật; local skip khi thiếu toolchain — fail-closed giữ nguyên).
- **Trạng thái**: VERIFIED — CI xanh liên tiếp sau fix (go test chạy thật trên runner)

### BUG-002 · test/p7 · Budget p95 ≤5ms machine-relative → CI flaky red
- **Phát hiện**: Phase 0 (CI) · 2026-12-02 — commit giống nhau: run fail p95, run sau pass (runner shared jitter)
- **Mô tả**: `API p95 ≤5ms` fail ngẫu nhiên trên GitHub Actions · expected ổn định, actual đỏ/xanh luân phiên
- **Root cause**: §2.3 budget (≤5ms, stall<200ms) được calibrate theo bench box; runner 2-core shared vượt ngưỡng khi steal-time cao. Gate flaky = gate mất uy tín.
- **Fix**: `runLoad` thêm param `stallMaxMs`; p7 detect **`GITHUB_ACTIONS`** (KHÔNG dùng `CI` — shell dev export `CI=true` sẵn) → CI: p95 ≤50ms sanity ceiling + stall <2000ms, vẫn strict `bad=0 · RSS≤120 · build done`; local giữ nguyên ≤5ms/200ms (standing gate).
- **Regression test**: p7 suite · local strict (verify) + CI3 lần liên tiếp xanh.
- **Trạng thái**: VERIFIED — CI xanh ×3 liên tiếp (push +2 dispatch), local strict 14/14 + suite 178 pass

### BUG-003 · license/simpleValidate · App bị disable (federation) vẫn validate được
- **Phát hiện**: Phase 1a audit · 2026-12-02
- **Mô tả**: central đẩy `status` app sang non-active → `fedsync` ghi vào node · handshake (`init`/`verify`) chặn nhưng `simpleValidate` chỉ check `!app` → app disabled vẫn `valid:true` (Go/Rust online validate dùng đúng endpoint này)
- **Root cause**: thiếu `app.status !== 'active'` trong nhánh simple
- **Fix**: `server/src/services/license.js` — mirror handshake: `if (!app || app.status !== 'active') → INVALID_FORMAT`
- **Regression test**: `phase1.test.js` BUG-003 (control: handshake vẫn chặn)
- **Trạng thái**: VERIFIED — phase1 10/10, suite 188 pass

### BUG-004 · license/simpleValidate · hwids corrupt (non-array) → 500 TypeError
- **Phát hiện**: Phase 1a audit · 2026-12-02
- **Mô tả**: `hwids` DB là JSON number (corruption/tamper) → `JSON.parse('5')=5` → `5.includes(...)` TypeError → 500 INTERNAL (handshakeVerify đã có guard, simple thì không)
- **Fix**: parse giống handshakeVerify — `if (!Array.isArray(hwids)) hwids = []` → graceful rebind
- **Regression test**: phase1 BUG-004
- **Trạng thái**: VERIFIED

### BUG-005 · admin keys/:id · {ok:true} phantom cho id KHÔNG TỒN TẠI + audit giả
- **Phát hiện**: Phase 1a audit · 2026-12-02
- **Mô tả**: `setStatus`/`resetHwid` chạy `UPDATE` (changes=0 khi id thiếu) rồi vẫn `audit.record` + route trả 200 `{ok:true}` → admin panel báo thành công cho thao tác không xảy ra
- **Fix**: service check `info.changes === 0` → `RavenError('NOT_FOUND')` → middleware map 404 · audit chỉ ghi khi thao tác thật
- **Regression test**: phase1 BUG-005/005b (kèm assert audit count không tăng)
- **Trạng thái**: VERIFIED

### BUG-006 · license/simpleValidate · Signature ký 4-field subset ≠ contract docs (payload trọn)
- **Phát hiện**: Phase 1a audit · 2026-12-02
- **Mô tả**: docs `api.md` hiển thị `payload` (7 field) + `signature` (ngụ ý ký payload) nhưng server ký `{key,hwid,app,exp}` → verifier làm đúng docs sẽ FAIL. p2/p6 đang assert theo subset (accidental contract)
- **Root cause**: implementation ký trước, docs viết sau, không sync
- **Fix**: ký **trọn payload** (đúng docs + nhất quán handshake path) · cập nhật p2/p6 assert theo `payload` · docs thêm dòng rõ "signature covers exactly the payload object" + example `verify(pub,'license-res',payload,signature)`
- **Regression test**: phase1 BUG-006 · p2 · p6
- **Trạng thái**: VERIFIED — suite 188 pass

### BUG-007 · auth/refresh · Rotation revoke old nhưng KHÔNG issue cookie mới → session chết sau 1 refresh
- **Phát hiện**: Phase 1b audit · 2026-12-02
- **Mô tả**: contract docs = "Rotate the refresh cookie" nhưng code revoke old rồi trả access token không kèm `Set-Cookie` → panel boot refresh ×1 → JWT hết hạn (15') → forced re-login mỗi ~15 phút
- **Fix**: `routes/auth.js` refresh — issue `newRefreshToken()` + insert + `Set-Cookie` (sliding 7d) sau khi revoke
- **Regression test**: phase1b BUG-007 (3 lần refresh liên tiếp + replay cookie cũ → 401)
- **Trạng thái**: VERIFIED — phase1b 5/5, suite 193 pass

### BUG-008 · auth/totp/setup · Stolen token tắt được 2FA (MFA downgrade)
- **Phát hiện**: Phase 1b audit · 2026-12-02
- **Mô tả**: `POST /totp/setup` khi `totp_enabled=1` chạy `setTotp` (enabled=0) KHÔNG cần proof → attacker có access token (15') âm thầm hạ 2FA rồi login bằng password ở phiên sau. Panel ẩn nút khi enabled nhưng API gọi trực tiếp được
- **Fix**: setup khi enabled phải có `code` hợp lệ của phiên hiện tại → `401 TOTP_INVALID` + audit `totp.setup-denied` · thêm `express.json` cho route
- **Regression test**: phase1b BUG-008 (attack 401 + 2FA vẫn on + legit re-enroll với code → 200)
- **Trạng thái**: VERIFIED

### BUG-009 · services/auth · JWT nhận exp == now (RFC 7519 vi phạm)
- **Phát hiện**: Phase 1b audit · 2026-12-02
- **Mô tả**: `verifyJWT` check `exp < now` → token sống thêm1 giây tại boundary; RFC7519 yêu cầu now < exp. License expiry đã dùng `<=` (strict) — JWT lệch
- **Fix**: `exp <= now → null`
- **Regression test**: phase1b BUG-009 (unit: exp=now → null, exp+60 → valid)
- **Trạng thái**: VERIFIED

### BUG-010 · services/auth · totpVerify THROW trên secret corrupt → 500 ở login
- **Phát hiện**: Phase 1b audit · 2026-12-02
- **Mô tả**: `base32Decode` ném 'bad base32' khi secret DB hỏng → login/enable throw → 500 (cùng lớp BUG-004: corrupt DB data không được 500)
- **Fix**: `totpVerify` bọc try/catch → fail-closed `false`
- **Regression test**: phase1b BUG-010 (secret '!!!' → false không ném)
- **Trạng thái**: VERIFIED

### BUG-012 · auth/password · Đổi password khi 2FA ON không cần mã → lockout vĩnh viễn
- **Phát hiện**: Phase 1b audit · 2026-12-02
- **Mô tả**: không có recovery flow (không email reset) → stolen session + phished password đổi được password → revokeAll → admin thật không bao giờ login lại (biết TOTP nhưng không biết password mới). Attacker cũng không login được (TOTP chặn) = mutual lockout/vĩnh viễn
- **Fix**: server — khi `totp_enabled` yêu cầu `totp` body hợp lệ sau khi verify current password (`401 TOTP_INVALID` + audit `auth.password-totp-fail`) · panel — field "2FA code" trong form password (ẩn khi 2FA off, required khi on) + toast riêng cho TOTP_INVALID
- **Regression test**: phase1b BUG-012 (no-code 401 · wrong-pw 401 UNAUTHORIZED trước · full 200 · login new-pass+totp 200)
- **Trạng thái**: VERIFIED

> BUG-011 (bootstrap race → unique violation) bị LOẠI: handler bootstrap sync toàn bộ trên single-thread Node → check+insert nguyên tử, race không thể xảy ra trong kiến trúc hiện tại.

### BUG-013 · crm/cleanAmount · Type coercion trên field tiền (`true` → 1 cent, `"5000"` → 5000)
- **Phát hiện**: Phase 1c audit · 2026-12-02
- **Mô tả**: `Number(v)` trước khi check integer → boolean/string lọt qua whitelist "integer cents" — `amountCents: true` tạo deal $0.01
- **Fix**: `typeof v !== 'number'` → 400 (JSON numbers only)
- **Regression test**: phase1c BUG-013 (true→400 · '5000'→400 · 5000→200)
- **Trạng thái**: VERIFIED — phase1c 3/3, crm cũ 9/9, suite 196 pass

### BUG-014 · crm/updateCustomer · PATCH `{status:''}` reset im lặng về 'lead'
- **Phát hiện**: Phase 1c audit · 2026-12-02
- **Mô tả**: `cleanStatus` dùng default 'lead' cho CREATE (đúng) nhưng updateCustomer gọi cùng hàm → payload `status:''` (typo/clear) biến churned/active → lead. `updateDeal` đã default về `deal.status` — chỉ customer path hardcode
- **Fix**: update — empty/null/undefined status = field vắng mặt (no-op) · invalid enum vẫn 400
- **Regression test**: phase1c BUG-014
- **Trạng thái**: VERIFIED

### BUG-015 · crm/linkKeyToCustomer · PATCH thiếu field `customerId` = unlink im lặng
- **Phát hiện**: Phase 1c audit · 2026-12-02
- **Mô tả**: `undefined` bị coi như `null` → body `{}` gỡ liên kết key↔customer + audit 'key.customer' null — destructive default trên field vắng mặt
- **Fix**: `undefined` → `400 INVALID_ARGUMENT` ('customerId required (null to unlink)') · explicit null vẫn unlink ✓
- **Regression test**: phase1c BUG-015 (bare patch 400 + link giữ nguyên + null/id control)
- **Trạng thái**: VERIFIED

### BUG-016 · fedsync/upsert · Sync WIPES device bindings node → device-limit bypass
- **Phát hiện**: Phase 1d audit · 2026-12-02
- **Mô tả**: `ON CONFLICT … hwids=excluded.hwids` — central hầu như luôn có `'[]'` (client validate ở node, central không thấy) → mỗi lần sync xóa sạch hwids local → `max_devices=1` có slot mới mỗi sync (bypass) + device legit bị đá phải rebind
- **Root cause**: device bindings tích lũy ở NODE (nơi validate xảy ra) nhưng upsert coi central là nguồn duy nhất
- **Fix**: `fedsync.js` — `mergeHwids()` union cả hai phía · corrupt một bên không phá bên kia · upsert nhận hwids đã merge (lookup `licByAppKey`)
- **Regression test**: phase1d BUG-016 (local sống sót · union central · corrupt 'not-json' giữ local)
- **Trạng thái**: VERIFIED — phase1d 2/2, p6 8/8, suite 198 pass

### BUG-017 · fedsync/syncOnce · Central thiếu `next_cursor` → crash NOT NULL mỗi cycle
- **Phát hiện**: Phase 1d audit · 2026-12-02
- **Mô tả**: `cursor = data.next_cursor` (undefined) → `setState` bind undefined → `NOT NULL constraint failed: fed_state.cursor` ném ra ngoài syncOnce — interval nuốt lỗi im lặng, caller manual crash lặp lại
- **Fix**: `cursor = data.next_cursor ?? cursor` — state không bị poison, re-pull an toàn (upsert idempotent)
- **Regression test**: phase1d BUG-017 (sync resolve + cursor integer + lần chạy thứ 2 khỏe)
- **Trạng thái**: VERIFIED

> **Hardening note (không phải bug)**: federation chưa có API thu hồi node (`DELETE /federation/nodes/:id`) — secret rò rỉ thì sống mãi cho tới khi xóa tay DB. Đề xuất Phase 2 security: route revoke (JWT) + audit.

### BUG-018 · builds/setPaused · Pause không chặn job enqueue SAU pause (pump đang chạy)
- **Phát hiện**: Phase 1e audit · 2026-12-02
- **Mô tả**: `setPaused` chỉ chặn pump ENTRY — pump đang active vẫn drain tiếp → job enqueue sau `setPaused(true)` vẫn chạy (maintenance/drain contract hỏng). p6 chỉ test pause khi idle nên không bắt
- **Fix**: check `paused` đầu mỗi vòng lặp pump → break, job sau pause ở lại pending tới khi resume
- **Regression test**: phase1e BUG-018 (A chạy → pause → B sau pause phải pending → resume → done)
- **Trạng thái**: VERIFIED — phase1e 2/2, p6 queue 8/8, suite 200 pass

### BUG-019 · builds/pump · Source file `.src` không bao giờ bị xóa → rò rỉ disk vô hạn
- **Phát hiện**: Phase 1e audit · 2026-12-02
- **Mô tả**: header cam kết "bounded (never unbounded RAM/disk)" nhưng `${id}.src` nằm lại vĩnh viễn sau mỗi job (done hay failed) — artifact giữ đúng (product), source thì không
- **Fix**: unlink `job.src_path` sau khi job settle (cả nhánh done + failed) · artifact vẫn download được
- **Regression test**: phase1e BUG-019 (failed path js-unknown-app + done path lua · artifact còn file)
- **Trạng thái**: VERIFIED

> **Defensive fix (không có repro unit)**: worker identity guard trong `ensureWorker` — stale `error`/`exit` từ isolate đã terminate (timeout path) không được kill job của worker mới hay làm rò reference (worker leak). Không repro được vì cần timing sau BUILD_TIMEOUT 180s → sửa theo guard `worker !== w` + verify qua p6 queue suite.

### BUG-020 · audit/verify · Chỉ verify 10 000 dòng đầu → tamper beyond phát hiện không được
- **Phát hiện**: Phase 1f audit · 2026-12-02
- **Mô tả**: `verify(limit = 10000)` trái contract chú thích "Verify whole chain" — `/audit/verify` (ops) + `health.auditOk` (CEO dashboard) đều im lặng bỏ sót mọi tampering sau row 10k. Chain validate达到 10k trong vài ngày traffic
- **Fix**: default `Infinity` → scan toàn chain (SQL conditional theo `Number.isFinite(limit)`) · finite limit vẫn available cho spot-check có chủ đích
- **Regression test**: phase1f BUG-020 (chain 10 002 row · tamper row #10002 → detect + brokenAt đúng)
- **Trạng thái**: VERIFIED — phase1f 2/2, harden+p2 38/38, suite 202 pass

### BUG-021 · auth/bootstrap-denied · Ghi raw IP vào audit subject (vi phạm contract "never raw IPs")
- **Phát hiện**: Phase 1f audit · 2026-12-02
- **Mô tả**: `audit.record(..., req.socket.remoteAddress)` — header audit.js cam kết "Entries never contain raw IPs or secrets" nhưng IP thật ('127.0.0.1') nằm trong chain
- **Fix**: subject `''` — action name đã mang ngữ nghĩa · detail không IP
- **Regression test**: phase1f BUG-021 (403 SETUP_LOCKED + subject rỗng + detail không chứa IP)
- **Trạng thái**: VERIFIED

> **Perf note**: full-chain verify chạy mỗi lần load CEO dashboard — chains hiện tại nhỏ (ms). Nếu Phase 3 soak thấy chain lớn (100k+), thêm incremental checkpoint (verify từ cursor + periodic full scan) — đừng quay lại limit prefix vì "tiết kiệm".

### BUG-022 · ratelimit/ipOf + render.yaml · XFF leftmost-forgable + prod thiếu TRUST_PROXY (shared bucket + mất HSTS)
- **Phát hiện**: Phase 1g audit · 2026-12-02
- **Mô tả**: (a) `ipOf` với `TRUST_PROXY=1` đọc **leftmost** XFF — Render APPEND (nhiều nguồn xác nhận) → leftmost do client viết → mỗi forged IP =1 bucket mới → bypass toàn bộ per-IP auth/validate budget. (b) `render.yaml` KHÔNG set `TRUST_PROXY` → production: mọi client dùng chung1 bucket socket (attacker đốt auth10/min + validate failure budget của TOÀN BỘ users = availability DoS) + HSTS không bao giờ emit (check `x-forwarded-proto` sau cùng flag)
- **Fix**: `ipOf` walk **right→left, skip private hops** (rightmost PUBLIC = client thật do proxy append; forged nằm bên trái, không bao giờ tới) · fallback all-private → rightmost hop · `render.yaml` thêm `TRUST_PROXY=1`
- **Regression test**: phase1g 6 test (forged-leftmost · private-skip · v6 · socket fallback · render.yaml contract · HSTS path)
- **Trạng thái**: VERIFIED — phase1g 6/6, suite 208 pass

_(các bug tiếp theo append tại đây)_

