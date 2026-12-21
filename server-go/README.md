# server-go/ — Central service (Go song song)

Bản **Go single-binary** của cùng service (thay Node runtime khi muốn
deploy nhẹ hơn): `Dockerfile.go` build ra1 file, health/validate/panel
giữ nguyên contract với bản Node.

## Chạy & test

```bash
go test ./...          # cần Go trên máy (CI chạy mỗi PR)
go build ./cmd/...     # hoặc
docker build -f Dockerfile.go -t foxforge-go .
```

> **Node = spec**: `server/src` giữ246 test làm chuẩn hành vi. Khác biệt
> hành vi giữa2 bản = bug — báo cáo/fix cả2 phía.

## Cấu trúc

| Đường | Vai trò |
|---|---|
| `cmd/` | binary entry (central/node) |
| `internal/httpapi/` | routes + middleware (JWT, sign, rate) — parity FF1 |
| `internal/ffkey/` · `ffecdsa/` · `ffproto/` | key format · crypto · protocol |
| `internal/licsvc/` · `authn/` · `crm/` · `fedsync/` | license svc · auth · CRM · federation |
| `internal/ratelimit/` · `config/` | budget · cấu hình |
| `engines/` | bridge gọi engine (cùng output với Node) |

Fuzz (`FuzzKeyFormat`, `FuzzChecksum`) + `gofmt` notice chạy trong CI.
Docs: [`../docs/SETUP.md`](../docs/SETUP.md) §4.7 ·
[`../SECURITY.md`](../SECURITY.md).
