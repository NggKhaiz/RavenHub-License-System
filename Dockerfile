# FOXFORGE — FF1 license gate + build service
# https://github.com/NggKhaiz/RavenHub-License-System
# Plan §2.4: Node ≥22 = compatibility floor (better-sqlite3@13 engines);
# image tracks current LTS line (node:26-alpine) — CI boots it + health gate;
# multi-stage keeps the runtime image free of compilers/caches. Non-root + tini.
FROM node:26-alpine AS deps

# better-sqlite3 native build toolchain
RUN apk add --no-cache python3 make g++
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev --no-audit --no-fund \
  || npm install --omit=dev --no-audit --no-fund

FROM node:26-alpine AS runtime
RUN apk add --no-cache tini
WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=5000

# native modules built against the same base image ABI
COPY --from=deps /app/node_modules ./node_modules
COPY package.json package-lock.json* ./

# application surface only (tests/bench/docs/legacy stay out of the image)
COPY server ./server
COPY packages ./packages
COPY panel ./panel

# persistent state (SQLite WAL + build artifacts + identity) — mount a volume here
RUN mkdir -p data && chown -R node:node /app
USER node
VOLUME ["/app/data"]

EXPOSE 5000

# k8s/Render-style probe against the real health endpoint
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "require('http').get('http://127.0.0.1:'+(process.env.PORT||5000)+'/api/health',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "server/src/index.js"]
