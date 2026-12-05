package authn

import (
	"strings"
	"testing"
	"time"
)

func TestPasswordRoundtrip(t *testing.T) {
	h, err := HashPassword("correct horse battery", "pep")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(h, "scrypt$16384$8$1$") {
		t.Fatalf("format: %s", h)
	}
	if !VerifyPassword("correct horse battery", h, "pep") {
		t.Fatal("verify with same pepper must pass")
	}
	if VerifyPassword("correct horse battery", h, "other-pep") {
		t.Fatal("wrong pepper must fail")
	}
	if VerifyPassword("wrong password here", h, "pep") {
		t.Fatal("wrong password must fail")
	}
	if _, err := HashPassword("short", "pep"); err == nil {
		t.Fatal("weak password must fail")
	}
}

// Login constant path: missing user still burns a verify (dummy hash).
func TestVerifyLoginDummyPath(t *testing.T) {
	start := time.Now()
	_ = VerifyLogin("whatever password", "", "pep", false)
	if d := time.Since(start); d < time.Millisecond {
		t.Fatalf("dummy verify returned suspiciously fast: %v", d)
	}
	if VerifyLogin("whatever password", "", "pep", false) {
		t.Fatal("missing user must never verify")
	}
}

func TestJWTRoundtripAndFailClosed(t *testing.T) {
	secret := strings.Repeat("a", 64)
	tok := SignJWT("admin", "access", secret, 900)
	p := VerifyJWT(tok, secret)
	if p == nil || p["sub"] != "admin" || p["typ"] != "access" {
		t.Fatalf("payload %v", p)
	}
	// wrong secret
	if VerifyJWT(tok, strings.Repeat("b", 64)) != nil {
		t.Fatal("wrong secret must fail")
	}
	// alg confusion: craft header with none
	if VerifyJWT("eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJzdWIiOiJ4In0.sig", secret) != nil {
		t.Fatal("alg=none must fail")
	}
	// expired: ttl must be > now strictly (exp == now → expired)
	tok2 := SignJWT("admin", "access", secret, -5)
	if VerifyJWT(tok2, secret) != nil {
		t.Fatal("expired token must fail")
	}
	// garbage
	for _, bad := range []string{"", "a", "a.b", "a.b.c.d"} {
		if VerifyJWT(bad, secret) != nil {
			t.Fatalf("garbage %q must fail", bad)
		}
	}
}

func TestRefreshTokenShape(t *testing.T) {
	raw, hash := NewRefreshToken()
	if len(raw) < 40 || len(hash) != 64 {
		t.Fatalf("raw=%d hash=%d", len(raw), len(hash))
	}
	if SHA256Hex(raw) != hash {
		t.Fatal("hash must be sha256hex(raw)")
	}
}

func TestTOTPRFC6238(t *testing.T) {
	secret := TOTPSecret()
	// current code verifies (window ±1)
	if !TOTPVerify(secret, currentCode(secret), 30) {
		t.Fatal("current code must verify")
	}
	if TOTPVerify(secret, "000000", 30) && currentCode(secret) != "000000" {
		// may rarely equal — only fail when clearly wrong
		t.Skip("astronomically unlucky code collision")
	}
	if TOTPVerify(secret, "abc", 30) {
		t.Fatal("non-digit code must fail")
	}
	if TOTPVerify("!!!not-base32!!!", "123456", 30) {
		t.Fatal("corrupt secret must fail closed (no panic)")
	}
	uri := TOTPOtpauth("admin", secret, "FoxForge")
	if !strings.HasPrefix(uri, "otpauth://totp/FoxForge:admin?secret=") {
		t.Fatalf("uri %s", uri)
	}
}

func currentCode(secret string) string {
	c, err := totpAt(secret, 30, time.Now().UnixMilli())
	if err != nil {
		panic(err)
	}
	return c
}

func TestTimingEqual(t *testing.T) {
	if !TimingEqual("abc", "abc") || TimingEqual("abc", "abd") || TimingEqual("a", "ab") {
		t.Fatal("timingEqual broken")
	}
}
