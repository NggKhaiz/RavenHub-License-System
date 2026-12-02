---
title: Troubleshooting
description: Boot failures,401/403/429 meaning, restore rejections, build and federation faults — symptom → cause → fix.
---

## Server refuses to boot (`[foxforge] FATAL`)

| Log says | Meaning | Fix |
|---|---|---|
| `master key corrupt (need32 bytes)` | the instance master key file is damaged | Restore from a backup bundle (it ships the master key + sealed secrets as a matched pair) |
| `file is not a database` | SQLite file garbage | Restore from backup — fail-closed on purpose; it will never serve on a corrupt DB |
| `identity missing` | sealed secrets incomplete | Same: restore a full bundle; don't hand-edit `data/` |

After any restore the process exits on purpose — Render restarts it on the
restored data.

## API returns401 on everything

- Access JWT expired (short TTL) → call `POST /api/auth/refresh` (cookie
  rotates) or log in again.
- Restored a bundle from **another instance** → secrets changed → all old
  tokens die. Log in with the admin from the bundle.
- `FED_AUTH` on `/api/federation/pull` → node secret revoked or wrong:
  re-issue the node (`POST /api/federation/nodes`), update the node side.

## API returns403

- `ORIGIN_REJECTED` → non-browser client must send `Origin` matching the
  Host (browsers do this automatically; curl needs `-H "Origin: https://…"`).
- `SETUP_LOCKED` → bootstrap already ran (by design, one-shot).

## API returns429

- `RATE_LIMITED` + `Retry-After` → per-IP budget (auth10/min, validate
  failures15/min). Wait the header seconds. Sustained hits from one IP =
  brute-force — see [Security](security.md).
- `QUEUE_FULL` → build queue at `BUILD_QUEUE_MAX`; drain or raise the env.

## Restore rejected with400

| `error` mentions | Cause | Fix |
|---|---|---|
| `checksum` / `gzip` / `size` | bundle file corrupted in transit | Re-download the backup |
| `secrets pair invalid` | master key and sealed secrets don't match | Use the complete bundle; never mix files across bundles |
| `audit chain mismatch` | db and secrets are from **different** instances | Use the pair from the same download |
| `missing …` | truncated bundle | Re-download |

Nothing is swapped on a rejected restore — the running instance keeps its
data and does **not** restart.

## Keys stop validating after a redeploy

Data reset happened without a restore → licenses are gone (see FAQ free
tier). Restore your backup; if you have none, re-issue keys — there is no
recovery path by design.

## Build jobs stick in `pending` / `running`

- `running` after a crash → automatically re-queued on next boot
  (`q.recover`).
- Permanently `pending` → worker busy with an earlier job or queue paused
  (`POST` admin pause/drain endpoints; check `GET /api/stats`).
- `failed` with `TOOLCHAIN_MISSING` → Go/Rust protect needs the toolchain
  on the build host; install it or use `js`/`lua` builds.

## Federation node stops receiving updates

1. `GET /api/federation/nodes` → is the node listed? (revoked nodes vanish)
2. Central clock vs node clock — HMAC window is **±300 s**.
3. Node got HTTP429 → it must back off (the bundled node sync stops on429
   by design; it resumes on the next interval).
4. `SLUG_MISMATCH` → node configured with the wrong app slug.

## Audit `verify` reports `ok:false`

Chain broken at `brokenAt` row → the DB was edited/deleted without the
secrets. Treat as incident: restore the newest backup you trust
([Operations runbook](https://github.com/NggKhaiz/RavenHub-License-System/blob/main/docs/OPERATIONS.md)).

## Panel looks stale after deploy

Static assets cache5 minutes (`max-age=300`). Hard-refresh
(Ctrl/Cmd+Shift+R). Data views re-fetch on every navigation.
