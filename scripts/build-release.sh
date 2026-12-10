#!/usr/bin/env bash
# P8.5 / F — cross-build every release target + SHA256SUMS.
# Fail-closed: missing toolchain or a broken target aborts (no partial manifest).
# Runnability is asserted separately by the CI release-smoke matrix (native run).
set -euo pipefail
cd "$(dirname "$0")/.."

OUTDIR=dist
mkdir -p "$OUTDIR"
: > "$OUTDIR/SHA256SUMS"

# The Go module lives in server-go/ (go.mod is NOT at the repo root) — build
# from inside it or `go build ./server-go/cmd/foxforge` dies with
# "directory prefix ... does not contain main module". This script had never
# run to completion before the first tag (release.yml only fires on tags).
cd server-go
OUTDIR="../dist"
# package.json is one level up FROM HERE (running it at the root with
# '../package.json' escaped the repo and silently fell back to "dev")
VERSION=$(node -p "require('../package.json').version" 2>/dev/null || echo dev)

TARGETS=(
  linux-amd64
  linux-arm64
  darwin-amd64
  darwin-arm64
  windows-amd64
)

command -v go >/dev/null || { echo "::error title=build-release::go toolchain missing"; exit 1; }

for t in "${TARGETS[@]}"; do
  os=${t%%-*}
  arch=${t##*-}
  ext=""
  [ "$os" = "windows" ] && ext=".exe"
  out="$OUTDIR/foxforge-${VERSION}-${t}${ext}"
  echo "::notice title=build::${t} → ${out}"
  GOOS=$os GOARCH=$arch CGO_ENABLED=0 go build \
    -trimpath \
    -ldflags "-s -w -X main.version=${VERSION}" \
    -o "$out" ./cmd/foxforge
  # every artifact must at least be a non-empty executable file
  [ -s "$out" ] || { echo "::error title=build-release::empty artifact ${out}"; exit 1; }
  # SHA256SUMS is USER-FACING: bare filenames only. Hashing "$out" would
  # embed the "../dist/" prefix, so a user who downloads the assets and runs
  # `sha256sum -c SHA256SUMS` would fail looking outside their directory.
  sum=$(basename "$out")
  if command -v sha256sum >/dev/null; then
    (cd "$OUTDIR" && sha256sum "$sum") >> "$OUTDIR/SHA256SUMS"
  else
    (cd "$OUTDIR" && shasum -a 256 "$sum") >> "$OUTDIR/SHA256SUMS"
  fi
done

echo "::notice title=build-release::$(wc -l < "$OUTDIR/SHA256SUMS") targets built"
cat "$OUTDIR/SHA256SUMS"
