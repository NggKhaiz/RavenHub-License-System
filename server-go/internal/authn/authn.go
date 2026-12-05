// Package authn — auth primitives, zero surprises: scrypt password
// hashing, JWT HS256 (alg pinned), rotating opaque refresh tokens,
// TOTP RFC6238 + base32. Port of server/src/services/auth.js.
package authn

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base32"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	"golang.org/x/crypto/scrypt"
)

const (
	scryptN    = 16384
	scryptR    = 8
	scryptP    = 1
	scryptKey  = 64
)

// dummyHash is the constant-path verify target when the user does not
// exist (timing parity with Node's hardcoded scrypt$16384$8$1$AAAA...).
const dummyHash = "scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=="

// HashPassword — scrypt(password+pepper, salt16,64) in Node's wire format.
func HashPassword(password, pepper string) (string, error) {
	if len(password) < 10 {
		return "", errors.New("password too short")
	}
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	dk, err := scrypt.Key([]byte(password+pepper), salt, scryptN, scryptR, scryptP, scryptKey)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("scrypt$%d$%d$%d$%s$%s",
		scryptN, scryptR, scryptP,
		base64.StdEncoding.EncodeToString(salt),
		base64.StdEncoding.EncodeToString(dk)), nil
}

// VerifyPassword — fail-closed, constant-time compare.
func VerifyPassword(password, stored, pepper string) bool {
	parts := strings.Split(stored, "$")
	if len(parts) != 6 || parts[0] != "scrypt" {
		return false
	}
	n, err1 := strconv.Atoi(parts[1])
	r, err2 := strconv.Atoi(parts[2])
	p, err3 := strconv.Atoi(parts[3])
	if err1 != nil || err2 != nil || err3 != nil {
		return false
	}
	salt, err := base64.StdEncoding.DecodeString(parts[4])
	if err != nil {
		return false
	}
	expect, err := base64.StdEncoding.DecodeString(parts[5])
	if err != nil || len(expect) == 0 {
		return false
	}
	got, err := scrypt.Key([]byte(password+pepper), salt, n, r, p, len(expect))
	if err != nil {
		return false
	}
	return subtle.ConstantTimeCompare(got, expect) == 1
}

// VerifyLogin runs the constant-path verify (dummy hash when missing user).
func VerifyLogin(password, stored, pepper string, userExists bool) bool {
	if !userExists {
		stored = dummyHash
	}
	return VerifyPassword(password, stored, pepper)
}

// ── JWT HS256 ──────────────────────────────────────────────────────────

type jwtHeader struct {
	Alg string `json:"alg"`
	Typ string `json:"typ"`
}

type jwtPayload struct {
	Sub string `json:"sub"`
	Typ string `json:"typ"`
	Iat int64  `json:"iat"`
	Exp int64  `json:"exp"`
}

func b64u(b []byte) string { return base64.RawURLEncoding.EncodeToString(b) }

// SignJWT mirrors Node signJWT: {sub, typ} + iat/exp, HS256, base64url.
func SignJWT(sub, typ, secret string, ttlSec int) string {
	now := time.Now().Unix()
	head, _ := json.Marshal(jwtHeader{Alg: "HS256", Typ: "JWT"})
	body, _ := json.Marshal(jwtPayload{Sub: sub, Typ: typ, Iat: now, Exp: now + int64(ttlSec)})
	data := b64u(head) + "." + b64u(body)
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(data))
	return data + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

// VerifyJWT returns the payload map or nil — fail-closed, alg pinned.
// RFC7519: exp == now is EXPIRED (strict >).
func VerifyJWT(token, secret string) map[string]any {
	if token == "" || len(token) > 8192 {
		return nil
	}
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return nil
	}
	h, d, s := parts[0], parts[1], parts[2]
	var head jwtHeader
	hb, err := base64.RawURLEncoding.DecodeString(h)
	if err != nil || json.Unmarshal(hb, &head) != nil {
		return nil
	}
	if head.Alg != "HS256" || head.Typ != "JWT" {
		return nil
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(h + "." + d))
	expect := mac.Sum(nil)
	got, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil || subtle.ConstantTimeCompare(got, expect) != 1 {
		return nil
	}
	db, err := base64.RawURLEncoding.DecodeString(d)
	if err != nil {
		return nil
	}
	var payload map[string]any
	if err := json.Unmarshal(db, &payload); err != nil {
		return nil
	}
	exp, ok := payload["exp"].(float64)
	if !ok {
		return nil
	}
	if int64(exp) <= time.Now().Unix() {
		return nil
	}
	if _, ok := payload["sub"].(string); !ok {
		return nil
	}
	return payload
}

// ── refresh tokens ─────────────────────────────────────────────────────

// NewRefreshToken → raw base64url + sha256hex hash for storage.
func NewRefreshToken() (raw, hash string) {
	b := make([]byte, 32)
	_, _ = rand.Read(b)
	raw = base64.RawURLEncoding.EncodeToString(b)
	return raw, SHA256Hex(raw)
}

// SHA256Hex is the storage hash for refresh tokens.
func SHA256Hex(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

// TimingEqual — constant-time string compare (chain hashes are keyed).
func TimingEqual(a, b string) bool {
	if len(a) != len(b) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1
}

// ── TOTP RFC6238 ───────────────────────────────────────────────────────

var b32 = base32.StdEncoding.WithPadding(base32.NoPadding)

// TOTPSecret → new base32 secret (20 random bytes, Node parity).
func TOTPSecret() string {
	b := make([]byte, 20)
	_, _ = rand.Read(b)
	return b32.EncodeToString(b)
}

func b32Decode(s string) ([]byte, error) {
	s = strings.ToUpper(strings.TrimRight(strings.ReplaceAll(s, " ", ""), "="))
	return b32.DecodeString(s)
}

// totpAt computes the6-digit code at time t (ms).
func totpAt(secret string, timeStepSec int64, tMs int64) (string, error) {
	key, err := b32Decode(secret)
	if err != nil {
		return "", err
	}
	counter := uint64(tMs / 1000 / timeStepSec)
	buf := make([]byte, 8)
	for i := 7; i >= 0; i-- {
		buf[i] = byte(counter)
		counter >>= 8
	}
	mac := hmac.New(sha1.New, key)
	mac.Write(buf)
	sum := mac.Sum(nil)
	off := int(sum[len(sum)-1] & 0xf)
	bin := (int(sum[off]&0x7f)<<24 | int(sum[off+1])<<16 | int(sum[off+2])<<8 | int(sum[off+3]))
	return fmt.Sprintf("%06d", bin%1_000_000), nil
}

// TOTPCode exposes the current (or at tMs)6-digit code — tests + tools.
func TOTPCode(secret string, tMs int64) (string, error) {
	return totpAt(secret, 30, tMs)
}

var sixDigits = regexp.MustCompile(`^\d{6}$`)

// TOTPVerify — ±1 window, constant-time per candidate, never throws.
func TOTPVerify(secret, code string, timeStepSec int64) bool {
	if !sixDigits.MatchString(code) {
		return false
	}
	t := time.Now().UnixMilli()
	ok := false
	for w := int64(-1); w <= 1; w++ {
		expect, err := totpAt(secret, timeStepSec, t+w*timeStepSec*1000)
		if err != nil {
			return false // corrupt secret → never500 at login
		}
		if subtle.ConstantTimeCompare([]byte(expect), []byte(code)) == 1 {
			ok = true // no early exit
		}
	}
	return ok
}

// TOTPOtpauth builds the otpauth:// provisioning URI (JS encodeURIComponent
// semantics — unreserved chars stay literal).
func TOTPOtpauth(username, secret, issuer string) string {
	esc := func(s string) string {
		var out strings.Builder
		for i := 0; i < len(s); i++ {
			c := s[i]
			if c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' ||
				c == '-' || c == '_' || c == '.' || c == '!' || c == '~' || c == '*' || c == '\'' || c == '(' || c == ')' {
				out.WriteByte(c)
			} else {
				fmt.Fprintf(&out, "%%%02X", c)
			}
		}
		return out.String()
	}
	return fmt.Sprintf("otpauth://totp/%s:%s?secret=%s&issuer=%s&algorithm=SHA1&digits=6&period=30",
		esc(issuer), esc(username), secret, esc(issuer))
}
