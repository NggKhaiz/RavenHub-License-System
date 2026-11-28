# FOXFORGE documentation

Everything you need to license and protect an application: the FF1
handshake, the HTTP surface, the CLI, and the rules the server enforces on
every request. Version `v1.0.0`, protocol `FF1`.

Open the [control panel](/panel/) to issue your first key, or jump straight
to the [API reference](api.md).

## Getting started

Two pieces ship in this repository:

- **Control server**: Node.js 20+ (or Bun), SQLite storage, zero external
  services. Serves this site at `/docs/`, the admin panel at `/panel/`, and
  the validation API under `/api`.
- **`foxforge` CLI**: protects source files on your machine. The license
  system embeds into the artifact; keys never leave your workstation.

```bash
npm install
npm start

# panel  → /panel/
# docs   → /docs/
# health → /api/health
```

First run opens the bootstrap screen: create the first admin account, then
issue an app and its first key from the panel. Rate limits, origin checks
and the audit chain are active from the first request.

## What the server guarantees

| Guarantee | Mechanism |
|---|---|
| Keys cannot be forged | HMAC checksum in the key format itself, checked offline before any state is allocated |
| Licenses cannot be replayed | Single-use nonces persisted across restarts |
| Devices stay bounded | Hardware ID binding with a fixed slot count per key |
| Admin actions are traceable | HMAC-keyed audit chain, re-verified on every dashboard load |
| Free hardware stays responsive | Rate budgets, batched federation sync, builds isolated from validation |

## CLI quickstart

```bash
foxforge protect ./src/main.lua --lang luau --profile standard
```

Profiles: `lite`, `standard`, `extreme`. The local build never uploads
source; see [SDK & CLI](sdk.md) for the full client order of trust.

## Where to go next

- [FF1 protocol](protocol.md): the handshake, message by message.
- [API reference](api.md): every route the server exposes.
- [Error codes](errors.md): the uniform `{"error":"CODE"}` contract.
- [SDK & CLI](sdk.md): client order of trust and `foxforge protect`.
- [Security model](security.md): threat model and the twelve layers.
