---
title: CLI reference
description: foxforge command reference — login, keys, protect, doctor, completions, update channel and local-only mode.
---

`foxforge` is the single binary for issuance, protection, and diagnostics.
Every command is offline-safe where it can be: nothing destructive runs
without an explicit argument, and network failures fail closed.

## Commands

| Command | What it does |
| --- | --- |
| `foxforge init` | Create `foxforge.json` in the current directory. |
| `foxforge login` | Authenticate (`--server= --user= --pass= --totp=`). |
| `foxforge logout` | Clear stored credentials. |
| `foxforge status` | Whoami + live stats. |
| `foxforge activate [KEY]` | Animated key-request flow (`--app= --server=`). |
| `foxforge keyless` | Local-only mode — no account, no network. |
| `foxforge keys …` | `list · gen · revoke · status · reset`. |
| `foxforge protect <entry>` | Build a protected artifact (`--app= --out= --profile=`). |
| `foxforge build` | Protect using `foxforge.json`. |
| `foxforge doctor` | Full environment scan (`--fix` repairs what it can). |
| `foxforge tui` | Interactive dashboard (↑↓ enter q). |
| `foxforge completion bash\|zsh\|fish` | Print a shell completion script. |
| `foxforge update [--check]` | Check/apply GitHub Releases updates with SHA256SUMS verification. |
| `foxforge version` | Print version. |

## Doctor

`foxforge doctor` reports OS/arch, Node version, ANSI/NO_COLOR state, proxy
and custom-CA environment, free disk space, optional toolchains (`go`,
`rustc`, `python3`), dependency presence, login/mode, server reachability,
and home-directory writability — green/amber/red per line.
`--fix` attempts the repairs it can perform safely (e.g. recreating a
missing home directory).

## Update channel

```bash
foxforge update --check   # report only — never touches disk
foxforge update           # download → verify SHA256SUMS → atomic replace
```

- The release's `SHA256SUMS` must contain the exact platform asset
  (`foxforge-<os>-<arch>[.exe]`); a missing entry or a digest mismatch
  **aborts without replacing anything**.
- Standalone binaries replace themselves with a rename dance
  (`binary → .new → binary`), so a crash leaves either the old or the new
  file — never a truncated one.
- npm-managed installs stage the verified artifact under
  `~/.foxforge/foxforge-update/` with instructions instead of overwriting
  the package bin.

## Shell completions

```bash
source <(foxforge completion bash)    # bash
source <(foxforge completion zsh)     # zsh
foxforge completion fish | source     # fish
```

Generated from the same command table the help text uses — a new command
shows up in completions the day it ships.

## Local-only mode (keyless)

```bash
foxforge keyless    # writes ~/.foxforge/keyless, banner switches to local
```

Account-dependent commands print a clear notice instead of crashing. See
[Keyless modes](./keyless/) for the server-side counterpart.
