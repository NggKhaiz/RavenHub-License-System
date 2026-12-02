# FOXFORGE BUGS-LOG — Nhật ký bug logic (Phase 1+)

> Kỷ luật: mọi bug tìm được khi audit/sweep → ghi tại đây → repro test RED → fix → GREEN → gates.
> Trạng thái: **OPEN** (0 mục — Phase 1 bắt đầu)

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

_(các bug tiếp theo append tại đây)_

