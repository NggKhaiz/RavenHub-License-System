# FOXFORGE BUGS-LOG — Nhật ký bug logic (Phase 1+)

> Kỷ luật: mọi bug tìm được khi audit/sweep → ghi tại đây → repro test RED → fix → GREEN → gates.
> Trạng thái: **Phase 1 ✅ (BUG-001..022)** · **Phase 2 ✅ (BUG-023..027)** · **Phase 3 ✅ (0 bug mới)** · **Phase 4 ✅ (BUG-028..029)** · **Phase 5 ✅ (BUG-030)** · **P8/PR31 ✅ (BUG-036..040)** · **Release cycle ✅ (BUG-041)** · **Node fuzz ✅ (BUG-042)** — mọi entry VERIFIED · repro RED→GREEN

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
- **Mô tả**: `verify(limit = 10000)` trái contract chú thích "Verify whole chain" — `/audit/verify` (ops) + `health.auditOk` (CEO dashboard) đều im lặng bỏ sót mọi tampering sau row 10k. Chain validate chạm10k trong vài ngày traffic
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

### BUG-023 · middleware/errorHandler · JSON hỏng → 500 (leak internal qua mọi route)
- **Phát hiện**: Backup/restore phase (test malformed JSON) · 2026-12-02
- **Mô tả**: body-parser ném `entity.parse.failed` (400) / `entity.too.large` (413) nhưng `errorHandler` không đọc `err.type` → rơi vào nhánh mặc định **500 INTERNAL** cho MỌI request body hỏng trên mọi route (client gõ sai JSON = lỗi server, sai semantic).
- **Root cause**: `errorHandler` chỉ map RavenError code + fallback500.
- **Fix**: `middleware/index.js` bắt `entity.parse.failed`→400 `INVALID_FORMAT`, `entity.too.large`→413 `PAYLOAD_TOO_LARGE` trước nhánh chung.
- **Regression test**: backup.test `malformed JSON body → 400`.
- **Trạng thái**: VERIFIED — backup 7/7, suite xanh

### BUG-024 · sdk-lua/FFC2 · Deterministic keystream = two-time pad (rò plaintext XOR)
- **Phát hiện**: Phase 2a constant/IV sweep · 2026-12-02
- **Mô tả**: `ks_byte(kb, i)` là hàm deterministic của cache-key + vị trí, **không IV/nonce** → 2 payload khác nhau dưới CÙNG cache key (cùng hwid+slug, license đổi…) dùng chung keystream → `ct1 XOR ct2 = pt1 XOR pt2` — attacker có2 snapshot cache (backup/shadow copy) recover phần XOR của license key mà KHÔNG cần key. Vi phạm đúng mục tiêu confidentiality của cache (đĩa-đọc-không-có-key).
- **Root cause**: `save_cache`/`load_cache` không bao giờ derive keystream từ giá trị duy nhất mỗi lần ghi.
- **Fix**: `ff.lua` — IV SIV-style `ivHex = HMAC(kmac, "FF1|cacheiv|"..pl)[1..24]`, keystream key `HMAC(khex, "FF1|cacheks|"..ivHex)`, format `FFC2|iv||enc|tag` (tag bao trùm iv — tamper-first vẫn giữ, legacy tự wipe không tính fail-lockout).
- **Regression test**: phase2a — XOR ct1⊕ct2 ≠ pt1⊕pt2 (RED deterministic → GREEN per-write keystream).
- **Trạng thái**: VERIFIED — phase2 5/5, p4 cache suite giữ nguyên

### BUG-025 · services/audit/verify · So sánh chain hash bằng `!==` (timing leak trên secret-derived value)
- **Phát hiện**: Phase 2b constant-time sweep · 2026-12-02
- **Mô tả**: `r.prev_hash !== prev || r.hash !== expect` — hash là HMAC(auditKey,…) = secret-derived; `!==` so sánh theo byte sớm → attacker có DB-write + đo được thời gian verify từng bước (co-tenant/local) leak expected hash từng byte → forge row hợp lệ mà không cần auditKey.
- **Root cause**: verify viết `!==` thẳng (đơn giản) thay vì helper constant-time đã có sẵn (`timingEqual`).
- **Fix**: `audit.js` dùng `timingEqual(r.prev_hash, prev) || timingEqual(r.hash, expect)` (import từ core/random — dummy compare khi lệch length).
- **Regression test**: phase2 source-contract (audit.js cấm `!==` trên prev_hash/hash trong verify, phải có timingSafeEqual|timingEqual).
- **Trạng thái**: VERIFIED — phase2 5/5

### BUG-026 · federation · Node secret KHÔNG BAO GIỜ revoke được (thiếu DELETE)
- **Phát hiện**: Phase 2c IDOR/authorization sweep · 2026-12-02
- **Mô tả**: `fed_nodes` có secret HMAC dùng cho `/pull` nhưng API không có DELETE → node mất/leak secret vẫn pull license vĩnh viễn; chỉ sửa được bằng tay vào DB (không có shell trên Render free!). Admin JWT bị đánh cắp = attacker tạo node rồi không cách nào thu hồi.
- **Root cause**: Phase P6 chỉ build create/list — thiếu revoke.
- **Fix**: `DELETE /api/federation/nodes/:id` (JWT) — `db.tx { deleteNode + audit fed.revoke }` → pull bằng secret cũ **401 ngay**, biến mất khỏi list, chain verify ok.
- **Regression test**: phase2 `federation node revocation` (sanity pull 200 → delete 200 → pull 401 · list gone · fed.revoke trong audit · verify ok).
- **Trạng thái**: VERIFIED — phase2 5/5

### BUG-027 · audit-vs-action · Mutation commit khi audit record fail → "invisible actions"
- **Phát hiện**: Phase 2d atomicity sweep · 2026-12-02
- **Mô tả**: Mọi cặp (mutation, `audit.record`) là2 statement riêng biệt, KHÔNG transaction → crash/audit-fail giữa chừng = hành động privileged ĐÃ xảy ra nhưng KHÔNG có audit row (app.create, key.issue, license.status, customer.*, deal.*, fed.create, build.enqueue/done, bootstrap, login, refresh, totp, password…). Ngược lại khi audit table lỗi: mutation vẫn persist +500 = trạng thái không-truy-lược-được.
- **Root cause**: chưa từng có `BEGIN` trong codebase; wrapper db dual-runtime không expose transaction.
- **Fix**: wrapper `db/index.js` thêm **`tx(fn)`** (better-sqlite3 `db.transaction(fn)()` + bun:sqlite tương đương) · wrap TOÀN BỘ cặp mutation+audit: license(createApp/issueKey/setStatus/resetHwid) · crm(create/update/delete customer, deal, link key) · auth(bootstrap/login/refresh/totp setup+enable/password) · federation(create+revoke) · builds(enqueue/done/failed).
- **Regression test**: phase2 `mutation rolls back when its audit row cannot be written` (rename audit table → create app →500 + app KHÔNG tồn tại · chain verify ok sau recovery).
- **Trạng thái**: VERIFIED — phase2 5/5, suite 225 pass

### BUG-028 · panel · `withBusy` hứa loading state nhưng chỉ `disabled` (comment nói dối UI)
- **Phát hiện**: Phase4 panel sweep · 2026-12-02
- **Mô tả**: comment `app.js` dòng48-49 tuyên bố "All interactive components ship a loading state (… loading …)" nhưng `withBusy` chỉ set `btn.disabled = true` — không có visual loading, không `aria-busy`. User thấy button "tự nhiên tối đi" mà không biết đang xử lý.
- **Root cause**: helper viết vội, CSS `.loading` không tồn tại trong `styles.css`.
- **Fix**: `withBusy` thêm `classList.add('loading')` + `aria-busy=true` (finally dọn cả hai) · CSS `button.loading` spinner (`::after`, `ff-spin` keyframe) + `pointer-events:none` · `prefers-reduced-motion` → spinner tĩnh.
- **Regression test**: visual/CSS — gate gián tiếp qua copy-lint + detect; logic `withBusy` giữ nguyên (double-submit vẫn blocked, p2 tests giữ).
- **Trạng thái**: FIXED → VERIFIED (detect0 · copy-lint0 FAIL).

### BUG-029 · examples · Cả4 ví dụ coi HTTP400 của `/api/v1/validate` là "server error" (exit2)
- **Phát hiện**: Phase4 examples.test RED · 2026-12-02
- **Mô tả**: server fail-closed precheck trả **400** `{error:INVALID_KEY}` cho key sai HMAC/expired/revoked — ví dụ map mọi non-200 → exit2 (server error). Key hết hạn hiển thị "server error" = sai semantics với user.
- **Root cause**: contract400 của precheck (đúng, anti-oracle) chưa được examples phân loại.
- **Fix**: node/go/rust — status **400 → NOT LICENSED + reason từ body + exit1**; còn non-200 khác → exit2. Lua stub test không đổi (shape200).
- **Regression test**: `examples.test.js` — key sai `FOX-0000000000000000-00000000` phải exit **1** + `NOT LICENSED` (trước RED: exit2).
- **Trạng thái**: FIXED → VERIFIED (examples3/3).

### BUG-030 · test/bench · http-validate dính429 giữa run (rate-limit env cũ)
- **Phát hiện**: Phase5 chạy bench lần đầu · 2026-12-02
- **Mô tả**: `http-validate.mjs` set RATE_LIMIT_GLOBAL/IP/VALIDATE=999 nhưng run N=500 (seq) +500 (conc) +50 warmup +seed ≈1060 req từ1 IP trong <60s → vượt999 → `validate429 RATE_LIMITED` giữa conc wave, run chết.
- **Root cause**: bench viết hồi global limiter còn300 mặc định mà limit999 được chọn theo "safe cho N=500 seq" — không tính tổng seq+conc+warmup; sau đó limiter/env đã tiến hóa (validate budget `v4:ip`, global per-IP) mà bench không sync. **Bài học**: bench script phải tắt TOÀN BỘ limiter (10⁶) bất kể N.
- **Fix**: env set `RATE_LIMIT_{IP,VALIDATE,GLOBAL,FED}=1000000`, AUTH=1000 (giống test/load/server.js) + ghi chú trong comment.
- **Regression test**: chính bench là test (job CI `bench` chạy3× —429 sẽ làm JSON hỏng/exit≠0 → gate fail); phase5 suite unaffected.
- **Trạng thái**: FIXED → VERIFIED (bench pass: seq1.10ms / conc8 7.30ms).

| BUG-031 | Set-Cookie header set inside tx before commit — on commit failure a500 carries a useless (not-in-DB) refresh cookie | httpapi issueSession/handleRefresh | cosmetic, fail-closed (cookie never validates) — client retries login; **FIXED slice7**: `issueSession` returns the cookie value, all 3 call sites (bootstrap/login/refresh) set `Set-Cookie` only after commit |
| BUG-032 | Go ratelimit.Check panicked (`arr[0]` on empty hits) when limit<=0 — Node equivalent just429-blocks | server-go ratelimit.go:90 | FIXED: empty-arr guard → fail-closed full-window Retry-After · found by slice3 E2E |
| BUG-033 | Go rewrite defects found by slice4 E2E: (a) customer UPDATE dropped `updated_at` from SET while args still carried `now` → driver binds first-n → WHERE got timestamp → silent zero-row no-op; (b) cleanTitle(nil) via fmt.Sprintf became `"<nil>"` (Node `String(v ?? '')` → ''); (c) keys subtree POST-only guard rejected PATCH /:id/customer | server-go crm.go + admin.go | ALL FIXED in `b6f69d2` — lesson: dynamic SET must count placeholders, nil→"" not "<nil>", method parity per-case |
| BUG-034 | Node `SAFE_REL` (builds.js) allows `..` segments → path traversal `builds/../../evil` inside artifact/src paths | server/src/services/builds.js (spec) | **FIXED (Node)**: segment-safe `safeRel()` — regex + reject `.`/`..`/empty segments, exact Go parity · regression test `backup.test.js` (RED→GREEN) · Go đã safe từ slice6b |
| BUG-035 | Node `GET /builds/:id/artifact` on js/go/rust builds: engine `out` is a dist FOLDER → `res.download(EISDIR)` →500 while `hasArtifact:true` (lua file download works) | server/src/services/builds.js artifactPath + routes/builds.js | **FIXED (Node)**: `services/zip.js` (zero-dep, deflate, CRC32) zips dir in-memory →200 `<id>.zip` · regression test `p6.test.js` (RED500→GREEN PK) · Go đã zip từ slice6c |
| BUG-036 | ios CI job ran an EMPTY suite green: `LicenseTests.swift` never shipped in ecdb991 while `ci.yml` only *printed* `Executed N tests` — a missing test target =0 tests = pass (DoD "swift test xanh" was hollow) | ios/RavenHubCore tests + .github/workflows/ci.yml | **FIXED (PR31)**: real `LicenseTests.swift` (12: canonical parity, verify, tamper, expiry, device) + fail-closed CI gate `Executed ≥8` · lesson: a test gate must assert execution, not display it |
| BUG-037 | ios step `swift test \| tee \|\| {…}` never entered the annotation branch (tee exits 0), then the EXECUTED grep died under `set -e` — every swift failure surfaced as bare "exit code 1" while run-log blobs EOF'd (4 debug rounds blind) | ci.yml ios step | **FIXED**: `PIPESTATUS[0]` owns the status; on failure each `error:`/`XCTAssert` line ships as a `::error` annotation (readable via checks API) |
| BUG-038 | `LicenseVerifier.decodeSPKI` assumed raw-base64 pub — fixtures/servers ship PEM → `Data(base64Encoded:)` nil → **every** verify died at `malformedPayload` (masked expired/deviceMismatch/badSignature expectations) | ios LicenseVerifier.swift | **FIXED**: `decodeSPKI` strips PEM headers, still accepts raw b64 · found by first real ios run (PR31) |
| BUG-039 | CRL canonical payload carried `seq/iat` as **Int64** — Swift `canonical()` matches `case let n as Int` only (Int64 ≠ Int in Any) → throws → `try?` → verify always false | ios CRLVerifier.swift | **FIXED**: `Int(rev.seq/iat)`; `entries` stays the comma-joined digest string (Node signCRL/Go parity — an intermediate "array" guess was itself wrong and reverted same PR) · Swift `CRLTests` green |
| BUG-040 | `simpleValidate` queried `appBySlug` (DB) BEFORE the hwid format gate — malformed device input cost a query (plan §B4: "400 không chạm DB"); handshakeVerify had the same ordering | server/src/services/license.js | **FIXED**: pure input gates (slug/key/hwid type+format) run first; hwid gate before license lookup in handshakeVerify · counting-DB test `validate-gates.test.js` proves ZERO queries (control case proves counter works) |
| BUG-041 | release.yml upload-verify ran the re-downloaded binary as a BARE filename (`BIN=$(ls …)`) → bash PATH-lookup → `exit127 command not found`, while `test -x` (cwd-relative) passed — mystery spanned PR34/35/36 (3 tag cycles) because local smokes always used full `$GITHUB_WORKSPACE/…` paths | .github/workflows/release.yml verify step | **FIXED (PR44)**: `case "$BIN" in /*) ;; *) BIN="./$BIN" ;; esac` · lesson: debug capture (BIN + shell's own error text) nailed it in ONE run after3 blind cycles — instrument, don't guess |
| BUG-042 | `readCookie` ran `decodeURIComponent` on the RAW cookie value — a client sending `ff_rt=%zz` (malformed percent-encoding) made it throw `URIError` → refresh/logout answered **500** instead of401/ok (client-controlled input, fail-open-to-crash) | server/src/middleware/index.js readCookie | **FIXED**: try/catch → undecodable cookie = `null` (= no cookie, existing401 paths) · found by NEW Node fuzz suite (`test/fuzz/run.mjs`, cookie target, iteration 2) · regression `test/unit/cookie.test.js`4/4 |
