package ffkey

import (
	"encoding/hex"
	"strings"
	"testing"
)

var testSalt, _ = hex.DecodeString(strings.Repeat("aa", 32))

// Vectors generated with packages/core/src/keyfmt.js (Node) + python hmac —
// these pin byte-compat with the Node server.
func TestChecksumNodeVectors(t *testing.T) {
	got, err := Checksum("FOX", "0123456789ABCDEF", testSalt, 1)
	if err != nil {
		t.Fatal(err)
	}
	if got != "59B3F330" {
		t.Fatalf("v1 checksum %s want 59B3F330", got)
	}
	got2, err := Checksum("FOX", "0123456789ABCDEF", testSalt, 2)
	if err != nil {
		t.Fatal(err)
	}
	if got2 != "4B5813753EB4A204" {
		t.Fatalf("v2 checksum %s want 4B5813753EB4A204", got2)
	}
	if _, err := Checksum("FOX", "BODY", nil, 1); err == nil {
		t.Fatal("missing salt must fail")
	}
}

func TestGenerateAndPrecheck(t *testing.T) {
	key, body, chk, err := Generate("fox", testSalt)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(key, "FOX-") || len(body) != 16 || len(chk) != 8 {
		t.Fatalf("shape %q %q %q", key, body, chk)
	}
	// roundtrip (lowercase input must normalize)
	ok, prefix, _, version, reason := Precheck(strings.ToLower(key), testSalt)
	if !ok || prefix != "FOX" || version != 1 || reason != "" {
		t.Fatalf("precheck ok=%v prefix=%s v=%d reason=%s", ok, prefix, version, reason)
	}
	// exact Node-issued key (chk 59B3F330)
	ok, _, _, _, reason = Precheck("FOX-0123456789ABCDEF-59B3F330", testSalt)
	if !ok || reason != "" {
		t.Fatalf("node key must pass: ok=%v reason=%s", ok, reason)
	}
	// wrong chk → HMAC_CHECK_FAILED
	ok, _, _, _, reason = Precheck("FOX-0123456789ABCDEF-ABCD1234", testSalt)
	if ok || reason != "HMAC_CHECK_FAILED" {
		t.Fatalf("bad chk: ok=%v reason=%s", ok, reason)
	}
	// structural garbage → INVALID_FORMAT
	for _, bad := range []string{"", "nope", "FOX-short-ABCD1234", "fox-0123456789abcdef-ABCD1234!"} {
		ok, _, _, _, reason = Precheck(bad, testSalt)
		if ok || reason != "INVALID_FORMAT" {
			t.Fatalf("%q: ok=%v reason=%s", bad, ok, reason)
		}
	}
	// v2 key (CHK16) must also precheck (Node-issued interop)
	v2 := "FOX-0123456789ABCDEF-" + "4B5813753EB4A204"
	ok, _, _, version, _ = Precheck(v2, testSalt)
	if !ok || version != 2 {
		t.Fatalf("v2 key: ok=%v v=%d", ok, version)
	}
	// wrong salt → HMAC failure (per-app isolation)
	other := make([]byte, 32)
	for i := range other {
		other[i] = 0xbb
	}
	ok, _, _, _, reason = Precheck("FOX-0123456789ABCDEF-59B3F330", other)
	if ok || reason != "HMAC_CHECK_FAILED" {
		t.Fatalf("wrong salt: ok=%v reason=%s", ok, reason)
	}
}

func TestGenerateRejectsBadPrefix(t *testing.T) {
	for _, p := range []string{"", "1FOX", "FOX!", strings.Repeat("A", 33)} {
		if _, _, _, err := Generate(p, testSalt); err == nil {
			t.Fatalf("prefix %q must fail", p)
		}
	}
}
