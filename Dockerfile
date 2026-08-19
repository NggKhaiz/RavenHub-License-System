# CYPHER-SHIELD v9.0 — RavenHub-License-System
# https://github.com/NggKhaiz/RavenHub-License-System
# Standardized Sovereign Compiler — Node.js v20.20.2 pinned to prevent bytenode Invalid bytecode
# Supports: DATABASE_URL (Supabase/Neon PG) ↔ SQLite fallback, Cloaking Stealth, ECDH Tunnel
# Render/Railway free tier: ephemeral disk → use remote PG for persistence

FROM node:20.20.2-alpine

# Build deps for better-sqlite3 (alpine needs python3/make/g++)
RUN apk add --no-cache python3 make g++ && rm -rf /var/cache/apk/*

WORKDIR /app

# Copy package files first for cache
COPY package.json package-lock.json* ./
RUN npm install --omit=dev --no-audit --no-fund || npm install --no-audit --no-fund

# Copy source
COPY . .

# Ensure data/dist exist and permissions
RUN mkdir -p data dist && chmod 700 data

# Env — Render/Railway will override PORT dynamically (must be process.env.PORT || 5000)
ENV NODE_ENV=production
ENV PORT=5000
ENV HOST=0.0.0.0

# Healthcheck (for Render/Railway) — uses dynamic PORT
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "const port=process.env.PORT||5000; require('http').get('http://localhost:'+port+'/api/health', r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"

EXPOSE 5000

# Persistent volume hint (Render Disk at /data)
VOLUME ["/app/data"]

CMD ["node", "server/server.js"]
