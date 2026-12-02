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
- **Trạng thái**: FIXED → chờ CI VERIFIED

_(các bug tiếp theo append tại đây)_

