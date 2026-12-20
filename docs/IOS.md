# iOS Integration — 15 Minutes

Ship RavenHub license checks in an iOS/macOS app using `ios/RavenHubCore`
(SwiftPM, no third-party dependencies — CryptoKit + Foundation only).

> Free plan: everything below runs on the free tier. There is no paid SKU.

## 1. Add the package (1 min)

`Package.swift` of your app:

```swift
dependencies: [
  .package(path: "../RavenHub-License-System/ios/RavenHubCore")
],
targets: [
  .target(name: "YourApp", dependencies: ["RavenHubCore"])
]
```

Or in Xcode: *File → Add Package Dependencies… → Add Local…* → select
`ios/RavenHubCore`.

## 2. Fetch the app public key (2 min)

Each app has a long-lived Ed25519/P-256 **license public key** (SPKI PEM):

```bash
curl -s https://YOUR-SERVER/api/v1/license-key/app/<slug> | jq -r .key
```

Embed it in your bundle (it is a public key — safe to ship).

## 3. Verify on launch (5 min)

```swift
import RavenHubCore

let appSlug   = "my-app"                       // slug from /api/apps
let deviceHWID = HWIDProvider.deviceKey()       // stable per-install id
let pubKey    = Bundle.main.licensePublicKey    // your PEM loader

// 1) fetch a license (signed JSON) from your server / your sync channel
let resp: LicenseResponse = try await fetchLicense()

// 2) verify — throws on ANY failure (fail-closed)
let lic = try RavenHub.verify(
    resp,
    appSlug: appSlug,
    deviceHWID: deviceHWID,
    now: Date()
)
// 3) gate features
if lic.validated { unlockProFeatures() }
```

`RavenHub.verify` checks, in order: canonical re-encoding of the payload
against the signature (ECDSA P-256, SHA-256), `purpose == "license"`, `app`
match, `ttlHours > 0`, expiry vs `now`, `v >= 1`, and — when you pass a
`deviceHWID` — the `device` claim or an unbound license.

**Fail-closed**: malformed JSON, unsupported JSON types, bad base64, unknown
curve, tampered payload → throw. Never catch-and-continue around verify.

## 4. HWID rules

- `^[0-9a-f]{64}$` — 32 random bytes as lowercase hex.
- Generate ONCE per install (`Keychain`-stored), never from
  `identifierForVendor` alone (it resets on app reinstall — a legit user
  would burn device slots).
- Keep it out of logs and crash reports.

## 5. Tests (2 min)

```bash
cd ios/RavenHubCore && swift test
```

The suite covers canonical parity (fixtures in
`Tests/RavenHubCoreTests/Fixtures/`), signature tampering, expiry, device
mismatch, the CRL flow and the protection layer (`ProtectionTests`).
CI runs it on `macos-latest` and fails if fewer than 8 tests execute.

---

## 6. Protection layer — obf + hardening (2 min)

`Protection.swift` adds three opt-in layers on top of the pure-crypto
verifier:

| Check | What it does |
| --- | --- |
| `Protection.isDebuggerAttached()` | `sysctl(P_TRACED)` — detects lldb/gdb tracing of your process. |
| `Protection.isJailbroken()` | iOS-only path probes (Cydia/Sileo/…, sandbox-write test). `#if os(iOS)` so macOS dev runs and CI never false-positive on `/bin/bash`. |
| `Protection.selfTest()` | Known-answer vectors for `canonical()`/`jsonString()` computed against the JS crypto core — a patched binary fails before any license is trusted. |

Enable the fail-closed gate with `strict:` (default `false` keeps the v1
API byte-compatible):

```swift
try RavenHub.verify(response,
                    appSlug: appSlug,
                    deviceHWID: deviceHWID,
                    strict: true)   // debugger / jailbreak / patched-binary → throw
```

**String obfuscation**: structural literals (`"license-res"`, `"crl"`,
`"FF1|"`) are XOR-masked at rest via `Obf.d(_:key:)` and decode once on
first use — they never appear as plaintext in the binary; the decoded
values are byte-identical to what every server signature was made with.

---

## Threat model (iOS)

| Threat | Defense in `RavenHubCore` |
| --- | --- |
| Attacker edits `expiresAt` in a stolen license | Signature covers the canonical payload — 1-byte tamper ⇒ `.badSignature`. |
| Attacker swaps `app` to reuse a license elsewhere | `appSlug` is bound into the verify call and checked against `payload.app`. |
| Attacker replays an old expired license | `now` vs `expiresAt` (+ `ttlHours` freshness) checked on every launch. |
| Attacker binds their own device onto your license | `deviceHWID` must match `payload.device` or the license must be unbound. |
| Attacker crafts their own "valid" JSON | They cannot produce a signature without the app's **private** key (server-side only). |
| Server key compromise / leaked license key | Rotate the app key pair, revoke outstanding keys server-side, ship the new public key; CRL (`RavenCRL.verify`) lets already-shipped builds reject individual keys by hash without an app update. |
| Jailbreak hook patches your check in memory | `verify(..., strict: true)` runs `Protection.assertSecure()` (debugger + jailbreak probes + canonicalizer KAT) before trusting a license; without `strict` the SDK still makes forged *licenses* impossible, but a live-patched binary is only detected in strict mode. Server-side attestation/receipt checks remain the next layer. |
| Downgrade to an old SDK with a known bug | Keep `payload.v >= 1` and treat unknown versions as invalid — bump `v` when the contract changes. |

**Private key custody**: the license signing key lives only in the server
environment (`LICENSE_SIGN_KEY`). It must never appear in the app bundle,
logs, or this repository.
