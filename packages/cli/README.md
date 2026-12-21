# packages/cli — `foxforge` CLI

Một binary cho **issue · protect · doctor** — offline-safe tối đa:
không gì destructive chạy thiếu argument, network fail-closed.

## Chạy

```bash
npm run protect -- --help      # qua npm (root)
# binary thật (không cần Node) — mỗi tag v* tự build5 target:
gh release download v1.0.0 --pattern 'foxforge-*' --pattern 'SHA256SUMS'
```

## Lệnh

`init · login · logout · status · activate · keyless · keys (list/gen/revoke/
status/reset) · protect · build · doctor (--fix) · tui · completion · update · version`

- **`protect`** — build artifact local (default: **không đụng server**),
  profile `lite|standard|max`, nhúng license config qua `cfgMac`.
- **`keyless`** — local-only mode: không account, không network.
- **`tui`** — dashboard tương tác (`src/tui/`), màu + animation.
- **`update`** — check/apply từ GitHub Releases, verify `SHA256SUMS`.

## Cấu trúc

`src/index.js` (command router) · `src/sign.js` (X-FF-* signing — parity
với server middleware) · `src/tui/`.

## Test

`test/unit/cli-*.test.js` (sign · tui · update) · integration
`cli-activate.test.js` · release-smoke chạy `--version` + `doctor` trên
chính artifact đã upload.

Docs: [CLI reference](https://nggkhaiz.github.io/RavenHub-License-System/cli/) ·
[`../docs/SETUP.md`](../docs/SETUP.md) §4.2.
