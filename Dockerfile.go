# FOXFORGE Go — single-binary image for server-go/ (Phase 7 rewrite).
# Same contract as the Node image (PORT/HOST/DATA_DIR, /api/health,
# VOLUME /app/data) so Render can switch runtimes without redesign.
# CGO is required by mattn/go-sqlite3 → musl toolchain in both stages.
FROM golang:alpine AS build
RUN apk add --no-cache gcc musl-dev
WORKDIR /src
COPY server-go/go.mod server-go/go.sum ./
COPY server-go/ ./
# tidy AFTER the full source copy — it must see authn/ imports (x/crypto
# for scrypt) and the tidied go.mod/go.sum must NOT be stomped by a later
# COPY of the pre-tidy files (CI-first sandbox cannot fetch to commit them).
RUN go mod tidy \
  && CGO_ENABLED=1 go build -trimpath -ldflags="-s -w" -o /out/foxforge ./cmd/foxforge

FROM alpine:3.22
RUN apk add --no-cache ca-certificates tini \
  && adduser -D -H -u 10001 foxforge
WORKDIR /app

# application surface only (tests/bench/docs stay out of the image)
COPY --from=build /out/foxforge /app/foxforge
COPY panel ./panel
COPY site ./site

# persistent state (SQLite + secrets/identity + build artifacts) — mount a volume
RUN mkdir -p /app/data && chown -R foxforge:foxforge /app
USER foxforge
VOLUME ["/app/data"]

ENV HOST=0.0.0.0 \
    PORT=5000 \
    DATA_DIR=/app/data \
    RAVEN_ROOT=/app

EXPOSE 5000

# k8s/Render-style probe against the real health endpoint
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT:-5000}/api/health" || exit 1

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["/app/foxforge"]
