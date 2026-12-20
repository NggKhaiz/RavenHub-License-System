# PLAN — OBF-MAX / iOS-SHIELD / FREE-GETKEY (2026-09-24)

> **STATUS: A ✅ `7be226e` · B ✅ `638bd6a` · C ✅ (free-claim 10/10) · D = full
> suite + fuzz5 + audits + PR.** All design decisions below were executed as
> written; test touchpoints were rewritten with intent preserved (p4 29/29,
> hardening 29/29, fuzz 10/10).

Three-part request on branch `arena/f2a399d4-ravenhub-license-system` (from `212c904`):
1. **Lua obfuscation → MAX**, studied from real Luraph v14.7–v15.2 outputs
   (66 files, clone at `/tmp/immortal`) + lura.ph feature list + Luarmor docs.
2. **iOS = obf + protection** for `ios/RavenHubCore`.
3. **Get-key feature** — free keys for learners, designed to benefit the owner.

## A. Lua obfuscation (Luraph parity)

Reference: Luraph output uses (from corpus study):
`setmetatable({[43]=unpack,…})` numeric lib table · BST dispatch
`if s<=130 then if s<=129 …` · opaque `Rv(6,O,4)` predicate calls ·
repeat-until state machine CFF · metamethod constant folding ·
`for I=0,255 do G[I]=V(I)` char-table · encrypted `LPH$` payload blob +
`loadstring` · `getfenv` sanity checks · hex-float/big-int literals.

| # | Upgrade | File | Why it beats current |
|---|---------|------|----------------------|
| A1 | **BST dispatch** (random-pivot interval tree over opcode ids, `_bad(op)` hoisted leaf fallback) instead of linear shuffled `if/elseif` chain | `vm/emit.js` | O(log n) + structure unreadable statically; Luraph signature |
| A2 | **Outer payload wrap (max only)**: whole assembled program → xor+base64 blob, decoded by `_S` at load, gated `if _G and _G._FF_LIC==1 then (loadstring or load)(…) end` | `protect.js` | static analysis sees ZERO structure; license gate now outside the program (even the decoder is invisible without a license) |
| A3 | **Opaque parity junk-guard**: `(_oz*_oz+_oz) % 2 == 1` (oz(oz+1) always even → guard always false; needs number-theory to fold, vs `(_oz-_oz)~=0` which folds instantly) | `transforms/junk.js` | defeats constant-folding deobfuscators; keeps `_oz` (lua-hardening:304 pin) |
| A4 | **Char-table decode**: lazy 256-entry `string.char` table inside `_S`, `_C[_bx(…)]` instead of `string.char(_bx(…))` per byte | `strings.js` | Luraph pattern + faster hot path (one table build, indexed lookup) |
| A5 | **CFF opaque conditions**: `if _dp(_s, id, k)` where `local function _dp(a,b,k) return a==b and (k*k+k)%2==0 end` (2nd conjunct always true) | `transforms/cff.js` | hides `_s == <id>` fingerprint behind a call + opaque arithmetic |

Slot map (disjoint ranges, decoder memoizes per slot):
strings `8*counter+0..6 <900000` · **payload `500000+seed%99991`** ·
envelope `900000+seed%99991` · VM K-pool `≥2_000_000` (+13/str).

Constraints honored:
- **License gate**: standard/lite equivalence runs WITHOUT `_FF_LIC` → wrap is
  **max-only**; standard profile stays printable (hardening decoder pins).
- `_FF_LIC` is set by `packages/sdk-lua/src/ff.lua` on successful validate —
  outer gate uses the same flag the VM gate already required.
- Fengari (oracle) is Lua 5.3: no `loadstring` → emit `(loadstring or load)`;
  no `getfenv` → **skip getfenv checks** (false-positive risk on sandboxes).
- base64 decode loop: v*64+d stays < 2^13 → fengari imul-safe.
- fuzz contract: wrapper is plain Lua → `parse(code)` ✓, self-host ✓,
  same-seed byte-identical ✓.

### Test touchpoints (rewrite with intent preserved)
- `p4:102` integrity tamper → corrupt the **outer blob** (was: slot+1 in
  decoded watermark) — same contract: good prints `hello fox`, tampered limbo.
- `p4:142` bc-tamper → corrupt outer blob (bc blob no longer visible) —
  same contract: never the right answer.
- `p4:169` anti-deobf → raw max has NO dispatch/string-array/static-table
  signatures (stronger now: it's all in the blob) + **new unit test** on
  `emitChunk` asserting BST shape `if op <= \d+ then`.
- `lua-hardening:547` skeleton: `cond.left.name==='_s'` → Call-shape check.
- `lua-hardening:304` `_oz` pin — A3 keeps `_oz` in the guard.

## B. iOS — obf + protection (`ios/RavenHubCore`)

- **NEW `Sources/RavenHubCore/Protection.swift`**:
  - `isDebuggerAttached()` — sysctl `P_TRACED` (iOS + macOS).
  - `isJailbroken()` — `#if os(iOS)` path probes (Cydia/Sileo/etc.); returns
    false on macOS so CI (`swift test` on macos) never false-positives.
  - `selfTest()` — known-answer vectors for `canonical()`/`jsonString()`
    (computed against our JS reference) → detects patched binaries.
  - `assertSecure()` throws `LicenseError.protectionFailed` (new case).
- **`verify(..., strict: Bool = false)`** — strict runs protection checks
  first; default unchanged → existing 19 Swift tests stay green.
- **Obfuscated strings**: XOR-decoded `purpose`/domain fragments via `Obf`
  helper (same public values — API-compatible, literals hidden in binary).
- Tests: `ProtectionTests.swift` (KAT pass, debugger false on CI, strict
  verify on fixture) — Swift is CI-verified (no local toolchain).

## C. Get-key — free claim for learners (owner-beneficial)

`POST /v1/keys/claim` {slug, hwid} → free key. Owner-benefit economics:
- **Per-app opt-in** `apps.free_claim` TEXT default `'off'` (modes off|open),
  toggled by `POST /api/apps/:slug/free-claim` (audited, mirrors keyless
  toggle at admin.js:56) — owner decides which apps grant free keys.
- Free keys: `expiry='daily'` · `maxDevices=1` · `note='free-claim'` ·
  HWID bound at birth → device-locked, no sharing.
- **Idempotent per device**: an active free key for (app, hwid) is RE-RETURNED,
  never stacked → no farming via re-claim.
- **Per-IP rate limit** (5/hour, in-memory window) + public `budget` +
  `jsonBodyBytes` — abuse cap. Audit `key.claim` (hwid prefix).
- Revocable via existing `POST /keys/:id/status` · expires in 24h →
  funnel to paid. Cost to owner ≈ 0 (existing infrastructure).
- Route pattern copied from validate.js:71 (budget + json + logOp).
- Tests: new `test/integration/free-claim.test.js` (harness mirrors
  keyless.test.js): off→reject, open→claim+validate, idempotent hwid,
  rate-limit trip, audit row, admin toggle.

## D. Debug + CVE + ship (standing mandate)

suite `npm test` (baseline 459/456/0/3) · fuzz ≥5 seeds ·
`npm audit` root + docs · sqlite-cve-gate 6/6 · STANDARDS/README/PLAN updates ·
PR → merge → main Default.

## Decisions (skip, with reason)

- hex-float literals — lexer doesn't lex `0x1.5p3` (roundtrip risk).
- goto state machines — parser rejects goto; emit would break reparse fuzz.
- getfenv sanity — getfenv is nil on fengari/5.3; gating risks false limbo.
- Luau `buffer` decode — not in fengari oracle (must run everywhere).
- key_days (Luarmor first-use timer) — requires schema change; claim-then-use
  flow makes issuance-time expiry equivalent for v1.
