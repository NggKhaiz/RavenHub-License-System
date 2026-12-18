# PHASE 8 — "FORGE MAX" · PLAN SIÊU DÀI (IPA · KeyEngine · DAV · Binary · TUI · Keyless)

> **Status**: PLANNED — chờ GO.
> **Branch**: `arena/9b2e8e67-ravenhub-license-system` · **Base**: main `4920b2a` (batch5 xong, audit 0, suite 248/0/3).
> **Nguyên tắc xuyên suốt**: (1) **bảo mật trước tiên** — mọi quyết định Trade-off thắng bằng bảo mật; (2) **hiệu suất + tương thích** tối ưu trong giới hạn free tier; (3) **CI-first** — code → suite xanh → push → PR → merge → gate main; (4) **100% code qua PR** trên arena branch.

---

## 0. GIẢ ĐỊNH PHẠM VI (đọc trước — sai thì sửa 1 dòng, plan điều chỉnh theo)

**IPA = iOS** — hỗ trợ license/verify cho app iOS (.ipa), gồm:
- **SDK iOS** (Swift Package `RavenHubCore`) verify license OFFLINE bằng envelope đã ký ECDSA (server không cần round-trip mỗi lần app mở → nhanh + riêng tư);
- **API contract** cho client iOS (activate/verify/device-bind);
- **Pipeline .ipa** trong `foxforge build` (inject license config + smoke-run trên macOS runner free).

> Nếu "IPA" nghĩa khác (API typo, module riêng…), báo 1 câu — các WS-B…I không đổi, chỉ WS-A đổi.

**"nhiều cái khác"** = WS-I (auto-update channel, shell completions, doctor maximize, offline cache hardening, docs). Mọi thứ free-tier-only.

---

## 1. HIỆN TRẠNG (inventory — điểm tựa thật, không đoán)

| Thành phần | Vị trí | Trạng thái |
|---|---|---|
| License key format v1/v2 | `packages/core/src/keyfmt.js` ↔ `server-go/internal/ffkey` | byte-compatible, HMAC-SHA256 checksum |
| Envelope FF1 (offline grant) | `packages/core/src/{ecdh,ecdsa,aead,envelope,kdf}.js` | ECDH P-256 + HKDF + AEAD + ECDSA domain-sep, 51/51 test |
| Device binding (hwid) | `packages/core/src/hwid.js` · `licsvc` (`hwid_salt`, `default_devices`, `hwidRE`) | có, per-app salt |
| Per-app signing keypair | `apps.sign_priv / sign_pub` (DB) | có |
| License service (Go) | `server-go/internal/licsvc/licsvc.go` (921đ) | parity Node |
| Build server (js/go/rust) | `server/src/routes/builds.js` + `services/*` + `server-go/internal/builds` | enqueue/status/artifact (BUG-034/035 fixed) |
| Backup/restore fail-closed | `server/src/routes/backup.js` + `server-go/.../backup.go` | gzip+sha256+atomic swap |
| CLI `foxforge` (Node) | `packages/cli/src/index.js` (498đ) | login·status·keys·protect·build·doctor·tui (TUI cơ bản) |
| CLI Go stub | `server-go/cmd/foxforge/main.go` (83đ) | thin wrapper |
| CI | `.github/workflows/ci.yml` | 6 jobs · test matrix 22+26 · RSS gate · Lighthouse |
| **Chưa có** | iOS/SDK · WebDAV/DAV · animation engine · cross-binary smoke · key rotation · keyless |

---

## 2. KIẾN TRÚC TỔNG (Phase 8)

```
                         ┌────────────────────────────────────────────┐
                         │              CLIENTS                       │
                         │  foxforge CLI (TUI full-color+animation)   │
                         │  RavenHubCore-Swift (iOS, offline verify)  │
                         │  Node SDK packages/core (JS/Go/Rust gate)  │
                         └───────────────┬────────────────────────────┘
                                         │ HTTPS · request-sign(HMAC+ts+nonce)
                                         ▼
   ┌──────────────────────────────────────────────────────────────────────────┐
   │                     SERVER (Node = source · Go = parity)                │
   │  ┌────────────┐ ┌──────────────┐ ┌──────────────┐ ┌──────────────────┐  │
   │  │ httpapi    │ │ licsvc       │ │ KeyEngine    │ │ backup + DAV     │  │
   │  │ (JWT+rate) │ │ activate/ver │ │ v3 rotation  │ │ push/pull cloud  │  │
   │  └────────────┘ └──────────────┘ │ dual-salt    │ │ (WebDAV, AEAD)   │  │
   │  ┌────────────┐ ┌──────────────┐ │ signed-CRL   │ └──────────────────┘  │
   │  │ builds     │ │ crm/fedsync  │ └──────────────┘                       │
   │  │ +smoke     │ │ +audit chain │                                        │
   │  └────────────┘ └──────────────┘                                        │
   └──────────────────────────────────────────────────────────────────────────┘
                                         │
              ┌──────────────────────────┼───────────────────────────┐
              ▼                          ▼                           ▼
      WebDAV cloud drive         Build artifacts              Audit chain
      (Nextcloud/iCloud/…)       100%-runs matrix             (hash-linked)
      PUT→MOVE · AEAD            linux/mac/win × x64/arm64
```

---

## 3. WS-A — IPA / iOS (mục tiêu: app iOS verify license offline, an toàn tuyệt đối)

### A1 · RavenHubCore — Swift Package (offline verify)

**Thiết kế**: server cấp **license file** (JSON đã ký ECDSA P-256, domain-separation `FF1|lic|<app>|<key>|<hwid>`), SDK verify LOCAL — không network mỗi launch. Online activate (đổi máy, revocation check) là bước riêng, optional.

```swift
// Sources/RavenHubCore/LicenseVerifier.swift
import Foundation
import CryptoKit

public struct RavenLicense: Codable, Sendable {
    public let v: Int            // envelope version (1 = FF1)
    public let app: String       // app slug
    public let key: String       // license key (FORMAT v2)
    public let hwid: String?     // bound device (nil = unbound)
    public let exp: Double?      // unix expiry (nil = perpetual)
    public let feats: [String]   // feature flags
    public let payload: String   // base64 AEAD-encrypted claims (SDK-openable)
    public let sig: String       // base64 ECDSA P-256 sig (over canonical)
}

public enum VerifyError: Error {
    case badSignature, expired, deviceMismatch, wrongApp, malformed
}

public enum RavenHub {
    /// Xác thực license OFFLINE. `pubP256` = apps.sign_pub (base64) của app.
    /// Fail-closed: mọi lỗi → throw, KHÔNG bao giờ trả "valid" khi mơ hồ.
    public static func verify(_ lic: RavenLicense,
                             appSlug: String,
                             deviceHWID: String?,
                             pubP256: String) throws {
        guard lic.v == 1, lic.app == appSlug else { throw VerifyError.wrongApp }
        guard let pub = try? P256.Signing.PublicKey(rawRepresentation:
                  Data(base64Encoded: pubP256)) else { throw VerifyError.malformed }

        // Canonical bytes = stable JSON (key-sorted) TRƯỚC khi đóng dấu —
        // parity với packages/core/src/canonical.js (RFC8785-subset).
        let canonical = try canonicalJSON(lic, exclude: ["sig"])
        guard let sig = Data(base64Encoded: lic.sig),
              try pub.isValidSignature(Data(canonical.utf8), using: sig) else {
            throw VerifyError.badSignature            // constant-path: 1 throw duy nhất
        }
        if let exp = lic.exp, Date().timeIntervalSince1970 > exp {
            throw VerifyError.expired
        }
        if let bound = lic.hwid, let want = deviceHWID, bound != want {
            throw VerifyError.deviceMismatch
        }
        // payload: AEAD mở bằng app-derived key (HKDF từ install-time secret)
        // → attacker sửa feats không được dù sửa file (sig đã chặn) — defense-in-depth.
    }
}
```

**Test (macOS runner, free)**:

```swift
// Tests/RavenHubCoreTests/LicenseTests.swift
import XCTest
@testable import RavenHubCore

final class LicenseTests: XCTestCase {
    func testTamperedExpFails() throws {
        let lic = Fixtures.validLicense()
        var bad = lic; bad.exp = 4102444800  // năm 2100
        XCTAssertThrowsError(try RavenHub.verify(bad, appSlug: "demo",
            deviceHWID: Fixtures.hwid, pubP256: Fixtures.pub)) { e in
            XCTAssertEqual(e as? VerifyError, .badSignature)
        }
    }
    func testWrongDeviceFails() throws {
        let lic = Fixtures.validLicense()
        XCTAssertThrowsError(try RavenHub.verify(lic, appSlug: "demo",
            deviceHWID: String(repeating: "0", count: 64), pubP256: Fixtures.pub))
    }
}
```

### A2 · API contract iOS (activate / revoke-check)

```
POST /api/v1/ios/activate     { key, hwid, device_name }  → { license, expires, feats }
                             - rate: 10/ip/5m (ratelimit service)
                             - hwidRE ^[0-9a-f]{64}$ — reject trước khi chạm DB
                             - device cap = apps.default_devices → 409 DEVICE_LIMIT
GET  /api/v1/ios/revoke?k=<keyprefix>  → { revoked: bool }   (ETag + 60s CDN cache)
```

- **Không** route trả `sign_priv` — SDK chỉ nhận `sign_pub` (lấy 1 lần khi build/config).
- Response license = envelope đã ký (A1) — client cache được, verify local.

### A3 · Pipeline .ipa trong `foxforge build`

- `foxforge build --target ios` → **KHÔNG** tự codesign (cần Apple cert) mà:
  1. generate `License.plist` (key placeholder + hwid mode) vào bundle payload;
  2. emit `FoxForge.ipa` = zip payload + manifest (sha256, min iOS, entitlements cần);
  3. **smoke**: macOS runner giải nén + chạy `plutil -lint` + verify fixture license bằng SDK (đảm bảo "build ra100% chạy được" — phiên bản iOS:100% cài/parse được).
- CI job `ios` trên `macos-14` (free cho public repo): `swift test` + `plutil` gate.

### A4 · Gates WS-A

- [x] `swift test` xanh — done: `LicenseTests.swift` (12 tests) + CI gate `Executed N ≥ 8` (anti-0-test).
- [x] Contract test Node→Swift — done: shared `crl-fixture.json` + `license-fixture.json` verify in Swift; tampered seq/sig ⇒ FAIL (Swift + Go tests).
- [x] Docs: `docs/IOS.md` — done: 15-minute integration + threat model table.

---

## 4. WS-B — SERVER KEY ENGINE ("server key phải thật sự tốt")

### B1 · Key hierarchy (master → derive → per-app)

```
MASTER (env SECRET_MASTER, 32B random, KHÔNG BAO GIỜ lưu DB)
  ├─ HKDF-SHA256(info="ffkey:v3:check")   → key_check_salt_v3     (verify checksum)
  ├─ HKDF-SHA256(info="ffkey:v3:hwid")    → hwid_salt_v3          (device bind)
  ├─ HKDF-SHA256(info="ffkey:v3:sign")    → app.sign_priv wrapping key
  └─ HKDF-SHA256(info="ffkey:v3:crl")     → revocation-list signing key
```

**Quy tắc bất biến**:
1. Master chỉ nằm trong env (Render env var) — **không** trong backup bundle plaintext (bundle encrypt bằng passphrase-derived key, xem WS-E);
2. Mọi derive = HKDF với `info` domain-separated — không key dùng 2 mục đích;
3. Per-app salts (`key_check_salt`, `hwid_salt`) GIỮ NGUYÊN để backward-compat — v3 = thêm lớp, không đổi v1/v2 format (client cũ không vỡ).

### B2 · Rotation (dual-window, không downtime)

```go
// server-go/internal/ffkey/rotate.go
package ffkey

// RotationRecord — metadata cho dual-verify window.
type RotationRecord struct {
    Version  int    `json:"v"`        // 3
    IssuedAt int64  `json:"iat"`      // unix
    RetireAt int64  `json:"retire"`   // khi này key cũ停止 verify
    SaltB64  string `json:"salt"`
}

// VerifyChecksumDual — thử salt MỚI trước, rồi salt CŨ trong window.
// constant-time: luôn tính cả 2, chỉ so sánh ở cuối (subtle.ConstantTimeCompare).
func VerifyChecksumDual(prefix, body, chk string, cur, prev []byte, ver int) bool {
    okNew := VerifyChecksum(prefix, body, chk, cur, ver)
    okOld := false
    if prev != nil {
        okOld = VerifyChecksum(prefix, body, chk, prev, ver)
    }
    return okNew || okOld
}

// Rotate — export salt mới + ghi retirement schedule (audit + config row).
// Prev salt GIỮ lại đến retire_at → key đang lưu trên client vẫn verify được.
func Rotate(nowUnix int64, windowSecs int64) (cur, prev RotationRecord, err error) {
    s := make([]byte, 32)
    if _, err = rand.Read(s); err != nil { return }
    cur = RotationRecord{Version: 3, IssuedAt: nowUnix,
        RetireAt: nowUnix + windowSecs, SaltB64: base64(s)}
    return
}
```

```go
// server-go/internal/ffkey/rotate_test.go
func TestDualWindowAcceptsOldSaltUntilRetire(t *testing.T) {
    old, _ := genSalt(); fresh, _ := genSalt()
    chk := Checksum("FF", "0123456789ABCDEF", old, 2)
    if !VerifyChecksumDual("FF", "0123456789ABCDEF", chk, fresh, old, 2) {
        t.Fatal("old salt must verify during window")
    }
    if VerifyChecksumDual("FF", "0123456789ABCDEF", chk, fresh, nil, 2) {
        t.Fatal("after retire, old salt must fail")
    }
}
```

### B3 · Signed revocation (CRL nhỏ, offline-verify)

- `GET /api/v1/crl` → `{ seq, entries:[{key_prefix, reason, at}], sig }` — ký bằng `ffkey:v3:crl` key; client SDK cache + verify signature → offline也知道 revocation (TTL 24h, refresh khi online).
- Sequence chống rollback: client từ chối `seq` < seq đã thấy (anti-rollback parity với envelope cache).

### B4 · Activation flow hardening

```
activate(key, hwid):
  1. rate-limit key:<hash(key)> 5/5m  + ip-limit song song
  2. constant-time checksum verify (không early-exit theo byte)
  3. hwid format gate (^[0-9a-f]{64}$) → KHAO DB
  4. device cap: SELECT count(*) WHERE key_id=? AND active=1 → 409 nếu vượt
  5. INSERT binding (unique(key_id, hwid) → conflict = đã bind, idempotent OK)
  6. audit: {evt:"lic.activate", key_prefix, hwid8, ip} — KHÔNG log key đầy đủ
  7. trả license envelope đã ký (chỉ chứa prefix, không salt/checksum nội bộ)
```

### B5 · Gates WS-B

- [x] Rotation test — done: `phase1b.test.js` BUG-007 (rotate chain + replay dies) + key-format fuzz (`test/fuzz/run.mjs` keyfmt target + Go `FuzzKeyFormat`).
- [x] CRL verify test — done: Node `crl.test.js`10/10 · Go `crl_fixture_test.go`+vector · Swift `CRLTests.swift`7 — ONE shared `test/fixtures/crl-fixture.json`.
- [x] Activation abuse — done: `activation-abuse.test.js` (6th→429+Retry-After, budget=5) · `validate-gates.test.js` (counting-DB:0 queries on malformed input) + hwid reorder in `license.js`.

---

## 5. WS-C — BẢO MẬT TỚI RĂNG (checklist + code, mỗi thứ 1 PR-able slice)

### C1 · Request signing (anti-replay, chống giả mạo route)

```
Header:  X-FF-Auth: HMAC-SHA256(secret, method|path|ts|nonce|sha256(body))
         X-FF-Ts:   unix seconds        (±120s window)
         X-FF-Nonce: 16B hex            (cache 5m, replay → 401 REPLAY)
```

```go
// server-go/internal/httpapi/sign.go
func (s *Server) checkRequestSign(r *http.Request, body []byte) error {
    ts, _ := strconv.ParseInt(r.Header.Get("X-FF-Ts"), 10, 64)
    if math.Abs(float64(time.Now().Unix()-ts)) > 120 { return errStale }
    nonce := r.Header.Get("X-FF-Nonce")
    if s.nonces.Seen(nonce) { return errReplay }          // LRU 10k, TTL 5m
    mac := hmac.New(sha256.New, s.signSecret)
    fmt.Fprintf(mac, "%s|%s|%d|%s|%x",
        r.Method, r.URL.Path, ts, nonce, sha256.Sum256(body))
    if !hmac.Equal([]byte(r.Header.Get("X-FF-Auth")), mac.Sum(nil)) {
        return errBadSign
    }
    return nil
}
```

- **Áp dụng**: mọi route admin + builds + backup + DAV-config (không áp cho public verify — client thường không có secret; public route dùng rate-limit + JWT-less design như hiện tại).
- CLI tự động ký (middleware trong `api()` của `packages/cli`).

### C2 · Backup bundle encryption (trước khi đẩy DAV)

```
bundle_v2 = scrypt(passphrase, salt, N=2^15, r=8, p=1) → key
          → AES-256-GCM(chunked 1MiB, AAD = header||index)
          → file: FFENC2 | salt | nonce | ciphertexts… | gcm-tag-final
```

- **Fail-closed** parity: tag sai 1 byte → reject TOÀN BỘ (đã có pattern gzip+sha256 — thêm lớp encrypt ở outer).
- Passphrase KHÔNG lưu server (nhập khi bật DAV, giữ trong RAM session / env `DAV_PASSPHRASE` cho cron).
- Scrypt params đủ mạnh trên Render free (CPU 0.1 core → N=2^15 ≈ 100ms, chấp nhận được cho backup job).

### C3 · Secrets hygiene (mỗi thứ đã có, siết thêm)

| Mục | Trạng thái | P8 làm thêm |
|---|---|---|
| AEAD secrets at rest | ✅ `aead.js` | passphrase-encrypt master trong bundle (C2) |
| JWT | ✅ HS256 + aud/iss/exp | thêm `jti` revocation list (đăng xuất = kill token) |
| Rate limit | ✅ per-IP | + per-key cho activate/verify |
| Audit chain | ✅ hash-linked | + mọi sự kiện security (rotation, dav.connect, crl.push) |
| Headers | ✅ nosniff/frame/denied | + `Permissions-Policy`, HSTS preload list |
| Constant-time | một phần | audit toàn bộ compare (checksum, hmac, password) → `subtle.ConstantTimeCompare` |
| Panic/recovery | ✅ | Go: recover → 500 + audit `panic` (không leak stack ra client) |
| Dependency | audit 0 ✓ | CI job `npm audit --omit=dev` gate (fail khi >0) |

### C4 · Threat model table (P8 mới)

| Threat | Đối sách | Gate |
|---|---|---|
| Replay activate | nonce cache + ts window (C1) | test replay → 401 |
| Key quota abuse | per-key rate + device cap | test 429 |
| Stolen license file | hwid bind + sig + payload AEAD | Swift tamper tests |
| CRL rollback | seq monotonic | test reject lower seq |
| DAV endpoint MITM | HTTPS-only + cert pin option (SHA-256 pin trong config) | test http:// reject |
| Bundle tamper ở DAV | GCM tag + sha256 inner | test flip-byte → reject |
| Master leak qua backup | master KHÔNG nằm plaintext trong bundle | test bundle-scan |
| Admin token leak | jti revocation + short TTL | test revoke → 401 |

---

## 6. WS-D — HIỆU SUẤT + TƯƠNG THÍCH

### D1 · Performance (free tier: 0.1 vCPU, 512MB)

1. **SQLite**: bật `PRAGMA journal_mode=WAL; synchronous=NORMAL; busy_timeout=5000` (kiểm đã có chưa — thêm nếu thiếu); prepared-statement cache cho hot paths (activate/verify).
2. **HTTP**: keep-alive server-wide, `compression` cho JSON >1KB, ETag cho `/crl` + `/apps/:slug/pubkey` (client revalidate rẻ).
3. **Cold-start**: budget <2s (đã có boot asserts) — thêm metric log `boot_ms`.
4. **Bench**: `bench` job CI giữ — thêm scenario `activate-1k` (p50 <20ms local).
5. **CLI**: lazy-import module nặng (obfuscator chỉ load khi `protect`) → startup <150ms.

### D2 · Tương thích (tăng tối đa)

| Mặt | P8 |
|---|---|
| **OS/arch** | linux-x64, linux-arm64, darwin-x64, darwin-arm64, win-x64 (build matrix WS-F) |
| **Windows terminal** | ANSI auto-enable (Windows 10+ VT) — `process.stdout.isTTY` + fallback plain khi unsupported; emoji-safe width (east-asian width table cho box-drawing) |
| **Node floor** | giữ ≥22 (đã set) — SDK core compile-check bằng `node --check` trên 22 + 26 |
| **Go** | go1.22+ (CI setup-go v7), static binary (CGO_ENABLED=0) |
| **IPv6 / proxy** | CLI tôn trọng `HTTPS_PROXY`/`NO_PROXY` (undici EnvHttpProxyAgent) |
| **TLS** | min TLS 1.2 server; CLI reject self-signed (trừ khi `--insecure-dev`) |
| **NO_COLOR / CI** | mọi output tôn trọng `NO_COLOR` + `TERM=dumb` |
| **Locale** | số/dùng `.` decimal, không locale-dependent parse |

---

## 7. WS-E — WEBDAV CLOUD DRIVE (backup sống trên free tier)

### E1 · Config & security posture

```jsonc
// POST /api/admin/dav  (JWT + request-sign C1)
{
  "endpoint": "https://cloud.example.com/remote.php/dav/files/user/",  // HTTPS BẮT BUỘC
  "username": "foxforge-backup",
  "appPassword": "xxxx-xxxx-xxxx",      // app-specific password (KHÔNG dùng password chính)
  "basePath": "foxforge/backups",
  "pinSha256": "optional-cert-pin",     // MITM resistance
  "passphrase": "…",                    // encrypt bundle (C2) — chỉ nhận 1 lần, không lưu
  "schedule": { "onBoot": true, "intervalH": 24, "onDeploy": true }
}
```

- Validate: URL parse → scheme **phải** `https` (trừ loopback khi dev); credentials **không bao giờ** log (redact `Authorization`);
- Store: `appPassword` + passphrase AEAD-encrypted bằng master-derived key (đã có `aead.js` pattern).

### E2 · Push (atomic, verified)

```js
// server/src/services/dav.js — parity: server-go/internal/dav/dav.go
export async function pushBundle(cfg, bundlePath) {
  const name = `backup-${Date.now()}.ffenc2`;
  const tmp  = `${cfg.basePath}/.tmp-${name}`;
  const body = await fs.promises.readFile(bundlePath);   // đã AEAD (C2)

  // 1) PUT to temp  2) verify ETag/length  3) MOVE → final (atomic-ish)
  await davPut(cfg, tmp, body, { 'Content-Type': 'application/octet-stream' });
  const head = await davHead(cfg, tmp);
  if (Number(head['content-length']) !== body.length) {
    await davDelete(cfg, tmp); throw new Error('DAV_VERIFY_LEN');
  }
  await davMove(cfg, tmp, `${cfg.basePath}/${name}`);    // Destination header
  // 3) prune: giữ N gần nhất (default 7) — xóa từ xa có audit
  await pruneRemote(cfg, cfg.basePath, /*keep*/ 7);
  return { name, bytes: body.length };
}
```

- **Retry**: 3 lần exponential backoff (1s/4s/16s) — network flaky trên free;
- **Pull/restore**: list → tải bản mới nhất → verify GCM+sha256 → reuse **restore fail-closed** hiện có (`backup.js` validate toàn bộ trước khi swap) — không viết lại logic nguy hiểm;
- **Go parity**: service + routes mirror (đã có pattern `backup.go` ↔ `backup.js`).

### E3 · Schedule (free-tier friendly)

- `onBoot` + `onDeploy` (Webhook từ Render? free = poll deploy hook qua env) + `intervalH` (setInterval trong process, jitter ±10%);
- **Fail-soft**: DAV lỗi KHÔNG được crash server (try/catch + audit `dav.push.fail` + metric) — backup không được là single point of failure;
- Throttle: tối đa 1 push/giờ (tránh rate-limit từ provider).

### E4 · Tests WS-E

- Unit: URL-scheme reject · redact log · prune đúng N · retry logic (mock fetch).
- Integration (mock DAV server trong test — `node:http` + basic auth): PUT→MOVE flow · length-mismatch → delete tmp + error · restore round-trip bundle đã encrypt.
- Security: http:// endpoint → 400 · passphrase sai → GCM fail-closed · password không xuất hiện trong audit log (assert).

---

## 8. WS-F — BINARY "BUILD RA = 100% CHẠY ĐƯỢC"

### F1 · Build matrix (foxforge build + CI)

```
targets:  linux-x64  linux-arm64  darwin-x64  darwin-arm64  windows-x64
engines:  go (CGO_ENABLED=0, -trimpath -ldflags "-s -w -X main.version=…")
          node-sea (single executable app — prepackaged)
default:  host triple (mặc định chạy được NGAY trên máy user)
```

```bash
#!/usr/bin/env bash
# scripts/build-release.sh — build MỌI target + SMOKE từng binary
set -euo pipefail
VERSION=$(node -p "require('./package.json').version")
for t in linux-x64 linux-arm64 darwin-x64 darwin-arm64 windows-x64; do
  out="dist/foxforge-${VERSION}-${t}"
  GOOS=${t%%-*} GOARCH=${t##*-} CGO_ENABLED=0 go build \
    -trimpath -ldflags "-s -w -X main.version=${VERSION}" \
    -o "${out}${t == windows* && echo .exe || echo ''}" ./server-go/cmd/foxforge
  sha256sum "$out"* >> dist/SHA256SUMS
done
```

### F2 · Smoke gate — "100% chạy được" là ASSERT, không hy vọng

```yaml
# .github/workflows/ci.yml (job mới: release-smoke)
  smoke:
    runs-on: ${{ matrix.os }}
    strategy:
      matrix:
        os: [ubuntu-latest, ubuntu-24.04-arm, macos-latest, windows-latest]
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-go@v7
        with: { go-version: "stable" }
      - name: build host target
        run: ./scripts/build-release.sh --host-only
      - name: RUN IT (exit 0 bắt buộc)
        shell: bash
        run: |
          bin=$(ls dist/foxforge-* | grep -v SHA256 | grep -v '\.exe\.')
          [ "${{ matrix.os }}" = "windows-latest" ] && bin="${bin}.exe"
          "$bin" --version && "$bin" doctor --json
```

- **Cross-arch**: linux-arm64 build chạy thử bằng `qemu-aarch64-static` (ubuntu runner có sẵn) → assert `--version` exit 0;
- **Node SEA path**: `npx postject` flow đã chuẩn hóa trong script — smoke tương tự;
- **Fail-closed**: thiếu toolchain → script EXIT 1 (theo discipline hiện có: "không bao giờ emit binary khi thiếu toolchain");
- Artifact chỉ upload KHI smoke pass (draft release free).

### F3 · Compatibility contract

- Binary in ra `foxforge doctor` kiểm: OS, arch, glibc/musl (ldd check), TLS store, TTY/ANSI support → user thấy NGAY vì sao cái gì không hỗ trợ (thay vì crash mơ hồ).

---

## 9. WS-G — ASCII TUI TỐI ĐA MÀU + ANIMATION MƯỢT (yêu cầu key)

### G1 · Renderer engine (design — không dependency ngoài, giữ zero-dep philosophy)

```js
// packages/cli/src/tui/render.js
export const PALETTE = {           // Catppuccin Mocha (craft standard)
  base:'#1e1e2e', surface:'#313244', text:'#cdd6f4',
  peach:'#fab387', mauve:'#cba6f7', green:'#a6e3a1', red:'#f38ba8',
  blue:'#89b4fa', overlay:'#6c7086',
};
const hex = (h, s) => `\x1b[38;2;${parseInt(h.slice(1,3),16)};${parseInt(h.slice(3,5),16)};${parseInt(h.slice(5,7),16)}m${s}\x1b[0m`;

export const tty = {
  color: process.stdout.isTTY && !process.env.NO_COLOR,
  width: () => Math.min(process.stdout.columns || 80, 100),
  motion: !process.env.NO_MOTION && !process.env.CI,   // reduced-motion
};
```

### G2 · ASCII logo FOXFORGE (truecolor, đúng palette)

```
╔══════════════════════════════════════════════════════════╗
║  ███████╗ ██████╗ ███████╗ ██████╗██╗  ██╗              ║
║  ██╔════╝██╔═══██╗██╔════╝██╔════╝╚██╗██╔╝   FORGE     ║
║  █████╗  ██║   ██║█████╗  ██║      ╚███╝   ██╗ v8.0.0 ║
║  ██╔══╝  ██║   ██║██╔══╝  ██║      ██╔██╗   ██║        ║
║  ██║     ╚██████╔╝██║     ╚██████╗██╔╝ ██╗  ██║        ║
║  ╚═╝      ╚═════╝ ╚═╝      ╚═════╝╚═╝  ╚═╝  ╚═╝        ║
╚══════════════════════════════════════════════════════════╝
   peach ████  mauve FORGE  ·  secure by default
```

- Logo render qua helper `banner()` (đổi màu từng cụm, shimmer animation G3);
- Fallback ASCII thuần khi `NO_COLOR`/`TERM=dumb` (độ rộng giữ nguyên — không vỡ layout).

### G3 · Animation system (frame clock + easing, mượt mà)

```js
// packages/cli/src/tui/anim.js
const FPS = 30;                                  // 30fps đủ mượt, đỡ CPU
const easeOutCubic = t => 1 - Math.pow(1 - t, 3);

export class Anim {
  constructor(frames, { loop = false, dur = 800 } = {}) {
    this.frames = frames; this.loop = loop; this.dur = dur; this.t0 = null;
  }
  *tick(now) {                                   // generator — render loop hút frames
    if (this.t0 === null) this.t0 = now;
    let p = (now - this.t0) / this.dur;
    if (p >= 1) { if (!this.loop) { yield this.frames.at(-1); return; } this.t0 = now; p = 0; }
    const i = Math.floor(easeOutCubic(p) * (this.frames.length - 1));
    yield this.frames[i];
  }
}
export const spinners = {
  dots:   ['⠋','⠙','⠹','⠸','⠼','⠴','⠦','⠧','⠇','⠏'],
  forge:  ['▖','▘','▝','▗'],                      // 4-frame forge block
  bar:    p => '█'.repeat(Math.round(p*24)) + '░'.repeat(24-Math.round(p*24)),
};
// main loop: rAF-less — setTimeout(1000/FPS) + clearLine + cursorUp (CI-safe khi tắt)
```

- **Rules**: (1) mọi animation DỪNG ngay khi `!tty.motion` (hiện frame cuối/static); (2) không nháy >30fps; (3) spinner + progress LUÔN có text mô tả (screen-reader/CI log vẫn hiểu); (4) cleanup cursor khi exit (signal handler `exit` → show cursor).

### G4 · KEY REQUEST FLOW (màn hình "nhập key" — trọng tâm user yêu cầu)

```
 ┌─ ACTIVATE ─────────────────────────────────────────────┐
 │  ████ banner FOXFORGE (shimmer)                        │
 │                                                        │
 │  Nhập license key  (FF2-XXXXXXXXXXXXXXXX-XXXXXXXXXXXX)│
 │  ┌──────────────────────────────────────────────────┐  │
 │  │ FF2-A1B2…                                ◄ typing │  │
 │  └──────────────────────────────────────────────────┘  │
 │  ⣾  verifying signature…                    (dots)    │
 │                                                        │
 │  ✔ device bound · 3 seats left · expires 2027-01-01    │
 │  [ENTER] activate   [L] paste from clipboard   [K] keyless │
 └────────────────────────────────────────────────────────┘
```

- Trạng thái machine: `idle → typing → validating(spinner) → bound(success banner + confetti-ASCII 🎉 = `*·.··.·*`) | error(shake3 frame + lý do đỏ)`;
- **Validate local trước** (format regex + checksum v2) → tránh round-trip vô nghĩa → spinner chỉ ~300ms;
- Lỗi server render NGUYÊN `error` code + suggestion (429 → "thử lại sau Ns" có countdown);
- Paste (`L`) dọn whitespace/newline tự động (user hay paste lỗi).

### G5 · TUI menu tối giản (giữ 498đ → ~900đ, không bloat)

```
main menu (↑↓/j/k + Enter):
  ▸ keys      — mint/bulk/revoke (wizard nhiều bước, mỗi bước 1 panel)
  ▸ protect   — obfuscate (progress bar theo % file)
  ▸ build     — target picker (matrix OS/arch với badge ✓ host)
  ▸ doctor    — environment scan (green/amber/red per row)
  ▸ dav       — connect cloud drive (WS-E setup wizard)
  ▸ keyless   — local-only mode (WS-H)
```

---

## 10. WS-H — KEYLESS (2 nghĩa, làm cả 2)

### H1 · CLI keyless (offline, không cần login)

- `foxforge --keyless` hoặc auto-detect: không có `creds.json` → chuyển **local mode**:
  - ✅ `protect`, `build` (local engines), `doctor`, `tui` offline — **100% chạy**;
  - ⚠️ `keys`, `sync`, `publish` → banner "keyless: cần login" (không crash, không exit red);
- Local build KHÔNG gọi server → không leak gì (privacy win);
- Config `foxforge.json` có `"mode": "keyless" | "online"` — default tự suy luận.

### H2 · Server keyless license (device-bound, gõ key 1 lần / không gõ)

- **Fingerprint mode**: thay key typed bằng `hwid`-based grant — app activation = "máy này" (đã có hwid binding): `POST /ios/activate {hwid}` với policy `keyless:true` per-app (admin bật);
- **First-run key**: key chỉ cần 1 lần (bind device) → các lần sau offline grant (đã có envelope) — user cảm nhận "keyless" sau setup;
- **Policy per-app**: `keyless: off | fingerprint | first-run` — admin CRM toggle, audit mọi thay đổi.

---

## 11. WS-I — "NHIỀU CÁI KHÁC" (tối đa hóa)

1. **Auto-update channel**: `foxforge update` → check GitHub Releases (draft→published), verify SHA256SUMS (GPG-less: sig bằng key engine CRL key), self-replace binary atomically (rename dance), `--check` chỉ báo.
2. **Shell completions**: `foxforge completion bash|zsh|fish` → generate từ command table (1 file, zero-dep).
3. **Doctor maximize**: scan = OS/arch · TLS store · ANSI · proxy env · disk space · Go/Node toolchain versions · network reachability đến server (HEAD /health) → bảng màu green/amber/red + `--fix` cho cái sửa được (ví dụ bật WAL).
4. **Offline cache hardening** (SDK): grace window 72h cho grant đã verify + monotonic counter chống rollback (đã có pattern — mở rộng docs + Swift parity).
5. **Docs site**: trang `IPA` + `DAV` + `CLI` (Starlight, copy-lint pass).
6. **Metrics không-invasively**: log structured (`ts, evt, dur_ms`) — không external service (free tier).

---

## 12. TEST PLAN (mỗi WS có gate riêng — "xanh mới merge")

| WS | Unit | Integration | E2E/Smoke |
|---|---|---|---|
| A iOS | Swift verify (8+ case) | Node fixture → Swift PASS/FAIL | macos runner `swift test` + `plutil` |
| B Key | rotation dual-window · CRL seq · activation rate | Node↔Go↔Swift fixture parity | fuzz prefix/body (go test -fuzz 30s) |
| C Sec | replay · sign middleware · constant-time audit | tamper mọi header | red-team checklist (manual, docs) |
| D Perf | statement cache hit | activate-1k bench (CI) | boot_ms budget assert |
| E DAV | scheme/redact/prune | mock-DAV PUT/MOVE/restore | restore round-trip encrypted bundle |
| F Binary | build script unit | cross smoke matrix | qemu-arm64 run · windows run |
| G TUI | anim easing · palette · NO_COLOR | snapshot output (pinned TTY) | manual: paste flow, error shake |
| H Keyless | offline detect | server fingerprint policy | fresh-machine simulate |
| I Misc | completion generation | update check (mock GH) | doctor full scan |

- **Suite hiện tại**: 248 Node + 59 Go + 8 Swift (mới) → target ≥ **330 tests**;
- Discipline: `timeout1500 npm test` + `go test ./...` + `swift test` — **tất cả xanh trước push**.

---

## 13. CI PLAN (free tier — GitHub Actions)

```yaml
# additions to .github/workflows/ci.yml
  ios:            # WS-A
    runs-on: macos-14
    steps: [checkout, swift test, plutil fixtures]
  release-smoke:  # WS-F
    runs-on: ${{ matrix.os }}   # ubuntu / ubuntu-arm / macos / windows
    steps: [checkout, setup-go, build --host-only, RUN --version + doctor]
  audit-gate:     # WS-C
    runs-on: ubuntu-latest
    steps: [checkout, setup-node 26, npm ci, npm audit --omit=dev --audit-level=high]
  dav-integration:# WS-E (mock server trong test → chạy trong job test thường, không cần job riêng)
```

- Jobs song song, tổng wall-time giữ <20p;
- Draft release automation (free): tag `v*` → build matrix → smoke → upload artifacts + SHA256SUMS.

---

## 14. PHASING (mỗi phase = 1..n PR, gate riêng — merge khi xanh)

| Phase | Nội dung | PR slice | Gate |
|---|---|---|---|
| **P8.0** | Foundations: anim engine + palette + NO_COLOR + CLI refactor (G1-G3) | 1 | suite giữ248 + TUI snapshot test |
| **P8.1** | Key request flow + keyless CLI (G4, H1) | 1 | e2e key flow test |
| **P8.2** | KeyEngine v3: hierarchy + rotation + CRL (B1-B3) | 2 | parity Node/Go + fuzz |
| **P8.3** | Request signing + jti revocation + audit events (C1, C3) | 1 | replay/abuse tests |
| **P8.4** | WebDAV service + routes + encrypt bundle (E, C2) | 2 | mock-DAV integration |
| **P8.5** | Binary matrix + smoke gate + release pipeline (F) | 1 | 4-OS smoke green |
| **P8.6** | iOS: Swift SDK + contract + macos CI (A) | 2 | swift tests green |
| **P8.7** | Keyless server policy + IPA docs + site pages (H2, I5) | 1 | docs gates + policy tests |
| **P8.8** | Polish: doctor-max, completions, update channel, bench, hardening pass (I1-I4, D) | 1-2 | full matrix + audit0 + RSS gate |

**Thứ tự an toàn**: P8.0→P8.3 trước (nền tảng key/security) → P8.4 DAV (cần C2) → P8.5 binary (cần nothing) → P8.6 iOS (cần B key engine) → P8.7-8 polish.

---

## 15. RISK REGISTER

| Rủi ro | Xác suất | Giảm thiểu |
|---|---|---|
| IPA hiểu sai nghĩa | thấp | Section 0 — sửa 1 dòng, WS khác độc lập |
| macOS runner free排队 | thấp | ios job chỉ chạy khi path liên quan (paths filter) |
| Scrypt chậm trên Render free | trung bình | N=2^15 benchmark trước, fallback N=2^14 nếu >500ms |
| TUI vỡ ở CI/no-TTY | cao (đã từng) | NO_COLOR/CI snapshot tests bắt ngay |
| WebDAV provider khác nhau (MOVE header) | trung bình | chỉ hỗ trợ RFC4918 standard; docs list tested providers (Nextcloud, Box, …) |
| Key rotation làm invalid key cũ | thấp (design dual-window) | test retire window + rollback plan (prev salt giữ 30d) |
| Scope quá lớn 1 phiên | cao | phasing P8.0-8.8 — mỗi phase merge được ngay, không "all or nothing" |

---

## 16. ACCEPTANCE CRITERIA (Definition of Done Phase 8)

1. **IPA**: `swift test` xanh trên macos CI · docs IOS.md · contract fixture Node/Go/Swift cùng PASS.
2. **Key thật sự tốt**: rotation dual-window có test · CRL ký + anti-rollback · activation abuse bị chặn (429/400) · master không nằm plaintext trong backup.
3. **Bảo mật tới răng**: request-sign + replay test · bundle AEAD · audit mọi event mới · `npm audit` 0 · constant-time audit pass.
4. **Performance/compat**: boot <2s · activate p50 <20ms (bench CI) · 5 target build · Windows ANSI · NO_COLOR full.
5. **DAV**: connect→push→pull→restore round-trip encrypted · HTTPS-only enforced · fail-soft không crash server.
6. **Binary 100%**: 4-OS smoke green · qemu-arm64 run pass · thiếu toolchain → fail-closed.
7. **TUI**: banner full-color + shimmer · spinner/progress mượt 30fps · key flow animate đúng state machine · reduced-motion tôn trọng.
8. **Keyless**: CLI offline 100% command local · server policy `fingerprint|first-run` có audit.
9. **Suite**: ≥330 tests (248 Node + 59 Go + 8 Swift + mới), 0 fail · CI 100% green trên main.

---

*Tổng ước lượng: ~14-18 PR theo phasing · mỗi PR có gate riêng · không phase nào được merge khi đỏ.*
