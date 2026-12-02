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

_(các bug tiếp theo append tại đây)_

