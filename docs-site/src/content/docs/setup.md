---
title: Setup guide
description: From clone to a running server, panel, CLI, bot and studio — prerequisites, first boot, configuration and the quality gates to run before you ship.
---

From zero to a running FOXFORGE stack on your own machine, then onward to
production. Deeper pages: [deployment](./troubleshooting/) ·
[FAQ](./faq/) · [security model](./security/).

## Prerequisites

| Component | Required? | Notes |
| --- | --- | --- |
| **Node ≥20** (repo pins **22** via `.nvmrc`) | yes | server, CLI and the whole test suite |
| **npm** | yes | install with `npm ci` (lockfile committed) |
| Native build tools | first machine only | the embedded SQLite driver needs python3 + make + g++ (Linux) or Xcode CLT (macOS) |
| **Bun** | no | runs the parallel benchmark when present |
| **Go** / **cargo** | no | Go and Rust engines fail closed without their toolchain — no artifact is emitted |
| Telegram token | no | only for the chat bot |

## Install

```bash
git clone https://github.com/NggKhaiz/RavenHub-License-System.git
cd RavenHub-License-System
npm install
```

No configuration file is required for a first run: the server generates
its own secrets on boot (signing secret, session pepper, ECDSA identity)
and seals them with AES-256-GCM into the data directory (mode `600`,
fail-closed if tampered). To customize, copy `.env.example` to `.env` —
it documents every variable in themed groups (environment, paths, rate
budgets, build queue, federation). Never commit `.env`.

## First boot

```bash
npm start                 # → http://localhost:5000
```

1. Open **`/panel/`** and create the first admin — bootstrap runs
   **exactly once**, then locks permanently.
2. Create an app, issue a key, run a validation (the [API
   reference](./api/) lists every endpoint).
3. Health check: `GET /api/health` returns `{"status":"online",…}`.

| Path | What it is |
| --- | --- |
| `/panel/` | admin panel — strict CSP, in-memory token |
| `/` and `/site/` | static landing page, zero JavaScript |
| `/docs/` |302 redirect to this documentation site |
| `/api/*` | HTTP API — origin checks and two-layer rate limiting |
| `/api/health` | health endpoint for uptime monitors |

## Configuration essentials

- **Production requires strength**: with `NODE_ENV=production`, any
  environment-provided secret shorter than32 characters fails the boot on
  purpose (the error reports only the length).
- **Rate budgets** default to what a free512MB host can carry — tune the
  `RATE_LIMIT_*` family in `.env.example`.
- **Modes**: `central` (default — the full web app) or `node` (a
  self-hosted validator that syncs in batches from a central instance
  over HMAC-signed pulls).
- Secrets never live in git; backup bundles ship the master key and the
  sealed secrets as a matched pair.

## Components at a glance

| Component | Command | Notes |
| --- | --- | --- |
| Server + panel | `npm start` | panel at `/panel/` |
| CLI | `npm run protect -- --help` | or the prebuilt binary from [Releases](https://github.com/NggKhaiz/RavenHub-License-System/releases) — verify with `SHA256SUMS` |
| Local studio | `npm run studio` | drag-and-drop protection on `127.0.0.1` only; source never leaves the machine |
| Telegram bot | `npm run bot` | long polling — no public URL needed |
| ASCII studio | `python3 -m http.server8080 --directory ascii` | WebGPU hero with Canvas2D fallback |
| Go service | `cd server-go && go test ./...` | single-binary alternative; Node remains the spec |

SDKs ship in `packages/sdk-node` (AEAD cache, hardware-bound) and
`packages/sdk-lua` (Encrypt-then-MAC with lockout) — see
[SDK & CLI](./sdk/).

## Quality gates before you ship

```bash
npm test                 # full unit + integration suite
npm run test:load        # latency/RSS budget gate
npm run fuzz             # seeded fuzz — a crash writes a corpus file and exits1
npm run bench            # handshake/crypto benchmark
node scripts/sqlite-cve-gate.mjs   # embedded-SQLite CVE gate
npm run docs:build       # this documentation site (CI enforces a5MB budget)
```

CI runs the same gates on every pull request — green means mergeable.

## Production

```bash
docker compose up -d     # recommended: named volume for the data directory
```

Or one-click on a free host via the `render.yaml` blueprint at the repo
root. Follow the [troubleshooting](./troubleshooting/) tables if a boot
fails, and the [FAQ](./faq/) for the common design questions.
