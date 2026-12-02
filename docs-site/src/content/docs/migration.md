---
title: Migration v1 → v2
description: What changed between key format v1 and v2, how to run both during migration, and how to phase v1 out.
---

## What changed

| | v1 | **v2 (default)** |
|---|---|---|
| Shape | `FOX-XXXXXXXX-XXXX` | `FOX-XXXXXXXXXXXXXXXX-XXXXXXXXXXXXXXXX` |
| Check | CRC-like8-hex | **HMAC-SHA256 filter,16-hex** (`FF1\|keycheck2`) |
| Brute-force surface |2³² probes |2¹²⁸ (offline filter + domain separation) |
| Issued by | `POST /api/keys/generate` with `version:1` | default (`version:2`) |

The **server accepts both forever** — v1 keys already in the field keep
validating; no data migration is required.

## Do I need to do anything?

**No**, if you only care about new keys: they are v2 already.

**Yes**, if you want to retire v1:

1. Inventory v1 keys — `GET /api/keys?…` and match the shape
   `^FOX-[0-9A-F]{8}-[0-9A-F]{4}$`.
2. Re-issue replacements as v2 (`POST /api/keys/generate`) and hand them
   to customers (or expose a "rotate" flow in your product).
3. When the v1 inventory is empty, stop accepting v1 **client-side**: your
   app's `precheck` runs against the embedded `checkSalt`; v2-only builds
   reject v1 shapes before any network call.
4. Keep the server as-is (accepting both) until you control every client.

## Client SDK notes

- **Node / embedded JS** — `precheckKey` returns `{ok, version}`; treat
  `version ===2` as preferred, `1` as legacy-acceptable during migration.
- **Lua (ff.lua)** — `FF._internal.precheck_key` accepts both shapes;
  returns `info.version`.
- **Go / Rust protect toolchains** — config injection is identical for
  both; the check lives in the embedded core, no rebuild needed to accept
  v1.

## Rollback safety

v2 keys never "become" v1 — if a client build turns out broken, ship the
previous build; key rows are untouched (formats are a property of the
string, not separate tables).
