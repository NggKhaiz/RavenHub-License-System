---
title: WebDAV backup drive
description: Push and pull encrypted backup bundles to any WebDAV endpoint — FFENC2 encryption, HTTPS enforcement, atomic PUT→MOVE, certificate pinning.
---

FoxForge can mirror its encrypted backup bundle to a WebDAV folder you
control — Nextcloud, ownCloud, Apache, or any standards-compliant server.
Everything that leaves the machine is re-encrypted first; the DAV server
only ever sees opaque `FFENC2` blobs.

## Configure

```http
POST /api/dav/test        { "endpoint", "username", "appPassword", "basePath" }
PUT  /api/dav/config      { …same…, "pinSha256": "", "schedule": null }
```

- **HTTPS required** in production — plain HTTP is accepted only for
  loopback development (`http://127.0.0.1`), never for a public host.
- Credentials are stored as an `FFENC2` envelope (scrypt N=2¹⁵ + AES-256-GCM)
  under a key derived from the server's `jwtSecret` — a stolen database row
  without the keyring decrypts to nothing.
- Optional `pinSha256` pins the endpoint's certificate (fail-closed on
  mismatch).

## Push → list → download

```http
POST /api/dav/push      # HEAD length-check → MOVE atomic rename → prune keep-7
GET  /api/dav/backups   # remote listing (names only)
GET  /api/dav/download?name=backup-….ffenc2
POST /api/restore       # replay the downloaded bundle through the normal
                        # fail-closed restore path
```

- Filenames must match `backup-[A-Za-z0-9._-]+\.ffenc2` — anything else is
  rejected before it reaches the network.
- Uploads are written to a temporary name and `MOVE`d into place, so a
  crash mid-push never leaves a half-written bundle that restore could pick.
- Schedules fail soft: a missed window logs and retries; it never blocks
  the main backup job.

All routes require JWT **and** a signed request (`X-FF-Auth` HMAC + timestamp
+ nonce — the same replay-safe contract as the rest of the admin API) and sit
behind the admin rate budget.

## Operations

- **Test first**: `POST /api/dav/test` validates endpoint, credentials, and
  PROPFIND access without saving anything.
- **Restore anywhere**: download the `.ffenc2` file from any machine and
  `POST /api/restore` — the passphrase envelope travels with the bundle.
- **Prune**: keep-7 is applied remotely after every successful push.
