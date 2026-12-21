# PLAN-MAX-HARDEN — "mọi thứ hoàn hảo nhất, bảo mật maximum"

**STATUS: ✅ A ✅ B ✅ C ✅ D — suite 486/483/0/3 exit0 · fuzz5×10 clean · audits 0/0
· tests mới auth-max 7/7 + lua-maxshapes 8/8 · p2+phase1b 28/28.**

Request: code hoàn thiện hoàn toàn (design · backend · frontend), bảo mật tối đa,
tham khảo thật nhiều GitHub obf tool. Research vòng này:

| Nguồn | Lấy được gì | Quyết định |
|---|---|---|
| **zeusssz/hercules-obfuscator** (clone `/tmp/hercules`) | pipeline module-based · antitamper native-identity · opaque predicates `n%n==0`-style · StringToExpressions · compressor (= whitespace minifier) · function inliner (text-based) | **Lấy**: predicate đa-dạng (range-fact shapes) · **Bỏ**: native-identity guard (bắt hook SAU khi capture → không chặn analysis-time; rủi ro compat) · inliner text-based quá mong manh · compressor chỉ là minifier |
| **prometheus-lua/Prometheus** (clone `/tmp/prometheus`) | NumbersToExpressions (add/sub/mod shapes) · NumberRepresentationMutation (hex/scientific/normal) · ConstantArray · Vmify≈CFF · AntiTamper presets | **Lấy**: number-shape đa-dạng + **hex representation mutation** (lexer đã hỗ trợ `0x` sẵn) · **Bỏ**: ConstantArray (pool table = dump được, weaker hơn inline wrap của mình) · modulo-shape (cần `n < divisor` → không chắc đúng với mọi n; `/` shape rò float-type trên Lua 5.3 → `tostring` đổi) |
| **Quan3s/ironbrew3** (web) | per-function encoding · handler morphing · two-table keystream · integrity checksum · env guard (setfenv) · VM layers · `--license-check-stub` | **Đã có tương đương**: per-fn salt · BST+perm build-unique · XOR keystream · envelope watermark+hash · license stub = L4 prefix · **Bỏ**: setfenv guard (fengari=5.3 không có setfenv, như quyết định getfenv cũ) |
| LennyObf (fork Prometheus) — web | cùng Prometheus | không thêm |
| (cũ) Luraph · Immortal · Luarmor | dispatch · char-table · key_days | đã ship |

## A — Lua obf upgrades

- **A1 `const.js` — 5-shape seeded mutation** (thay vì1 shape `(n+oz)-oz`):
  `(n+oz)-oz` · `(n-oz)+oz` · `oz+(n-oz)` · `oz-(oz-n)` · double-wrap `((n+oz)-oz)+oz)-oz`.
  **Chỉ add/sub** — giữ integer-type-exact trên Lua 5.3 (fengari oracle):
  `/`-shape rò `5.0` vs `5` → `tostring()` đổi → fail equivalence. `oz ∈ [3,99]`
  (cùng seed formula ở const.js và decl ở protect.js:249) → mọi shape int-exact cho `|n| < 2^53`.
- **A2 hex representation mutation**: const đánh dấu `_hex` cho `0 < n ≤ 0xFFFFFF`
  (seeded ~30%) → printer in `0x…`. Lexer đã parse `0x` sẵn (lexer.js:162), hex literal
  là INTEGER trên mọi target (5.1/5.3/LuaJIT/Luau) → type+value giữ nguyên.
- **A3 `junk.js` — range-fact opaque predicates** (Hercules-style nhưng dùng fact
  `oz ∈ [3,99]` thay vì literal dễ fold): `oz < 100` (always TRUE) · `oz >= 100`
  (always FALSE) · `while oz >= 100` (never) — song song với parity-guard hiện có.

## B — Backend max-security (audit-derived)

Audit kết luận baseline đã mạnh (scrypt+timingSafeEqual · alg-pinned JWT · dummy-hash
login path · rotating refresh · TOTP ±1 · Origin-check · 2-layer rate · backup
segment-traversal fix BUG-034 · federation HMAC ±300s · builds = worker thread, không shell).
Còn hở:
- **B1 TOTP replay** — cùng code dùng lại được trong ±1 window (4 call sites).
  → `totpClaim()`: verify rồi **claim counter** (in-memory, per tag, prune theo expiry).
- **B2 refresh reuse detection** — cookie cũ sau rotation chỉ 401; attacker giữ cookie
  không bị phát hiện. → token revoked + còn hạn bị present → `revokeAll(user)` + audit
  `auth.refresh-reuse` (OAuth-style). Kèm **panel single-flight refresh** (concurrent
  401 không đụng nhau).
- **B3 per-username login throttle** — IP rate có rồi; thêm fail-counter theo username
  (≥10 fail / 10min → 429 + Retry-After + audit), chống brute-force phân tán vào1 account.
- **B4 `/site` CSP + static `dotfiles:'ignore'`** — site mount hiện không có CSP.
- **B5 production secret strength** — env `JWT_SECRET`/`SESSION_PEPPER` < 32 ký tự
  → fail-closed boot ở `NODE_ENV=production` (secrets-file random vẫn mạnh sẵn;
  CI không set NODE_ENV=production → không vỡ CI).

## C — Frontend

- **C1** panel keys table: `esc(label)` (status pill còn interpolate raw — server enum
  nhưng الدفاع phải layered).
- **C2** panel `api()` refresh single-flight (đồng bộ với B2).
- Audit còn lại: toast=textContent ✓ · esc() đủ chỗ khác ✓ · ascii `rel=noopener` ✓ ·
  studio textContent-only ✓ · site zero-JS ✓.

## D — Tests

unit: const 5-shape (giá trị+type qua eval fengari) · hex roundtrip · junk predicates
(always/never qua eval) · totpClaim replay · refresh reuse · login throttle · CSP `/site`
· secret-strength. Rồi: full suite · fuzz5 · audits 0/0 · PR.

## SKIP (đã cân nhắc, giữ nguyên)

hex-float · goto · getfenv/setfenv · buffer · key_days · ConstantArray ·
native-identity anti-tamper · function inliner · compressor/minifier ·
mul-div number shape (float-type leak 5.3).
