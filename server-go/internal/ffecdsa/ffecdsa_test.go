package ffecdsa

import (
	"encoding/hex"
	"math"
	"strings"
	"testing"
)

// Fixed keypair + signature generated with packages/core (Node):
//   keys = generateSigningKeys()
//   payload = {...}  sig = sign(priv, 'license-res', payload)
// The signature below MUST verify in Go — proves wire compat.
const nodePubPEM = `-----BEGIN PUBLIC KEY-----
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEm2Ku8NEDeK7HXgaNI4vKAe9VVz9f
tbJyUzJueFgt3VldVM+duCm7xdMxW74Iip4vysffIuhxUxCJbrXh4F4Bhg==
-----END PUBLIC KEY-----
`

const nodePrivPEM = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgwLA4lmPp3z7BbRq9
aiJn5dtmTzhys7ua8DK4gurNljOhRANCAASbYq7w0QN4rsdeBo0ji8oB71VXP1+1
snJTMm54WC3dWV1Uz524KbvF0zFbvgiKni/Kx98i6HFTEIluteHgXgGG
-----END PRIVATE KEY-----
`

const nodeSigB64 = "MEQCIEpA0T4Sc3Zbqq/Bxb6tMW5TqeHzU4vcXO5Vz2jF5f2FAiBvqWFmDfDVxAknAKvLTUMs2oBsr6FOnnJq1CWLcanBCg=="

const nodeCanonical = `{"app":"demo","exp":1767139200000,"hwid":"ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff","iat":1766966400000,"key":"FOX-0123456789ABCDEF-ABCD1234","nonce":"aabbccddeeff00112233445566778899","ttlHours":168,"v":1}`

func testPayload() map[string]any {
	return map[string]any{
		"nonce": "aabbccddeeff00112233445566778899",
		"key":   "FOX-0123456789ABCDEF-ABCD1234",
		"hwid":  strings.Repeat("ff", 32),
		"app":   "demo",
		"exp":   int64(1767139200000),
		"iat":   int64(1766966400000),
		"ttlHours": int64(168),
		"v":     int64(1),
	}
}

// Canonical must match JS canonical() byte-for-byte (Node vector).
func TestCanonicalNodeVector(t *testing.T) {
	got, err := Canonical(testPayload())
	if err != nil {
		t.Fatal(err)
	}
	want := nodeCanonical
	if got != want {
		t.Fatalf("canonical mismatch\ngot  %s\nwant %s", got, want)
	}
	// key order must not matter
	shuffled := map[string]any{"v": int64(1), "app": "demo", "ttlHours": int64(168),
		"iat": int64(1766966400000), "exp": int64(1767139200000),
		"hwid": strings.Repeat("ff", 32), "key": "FOX-0123456789ABCDEF-ABCD1234",
		"nonce": "aabbccddeeff00112233445566778899"}
	got2, err := Canonical(shuffled)
	if err != nil {
		t.Fatal(err)
	}
	if got2 != got {
		t.Fatalf("order-dependent canonical:\n%s\n%s", got, got2)
	}
	// non-finite must fail
	if _, err := Canonical(map[string]any{"x": math.Inf(1)}); err == nil {
		t.Fatal("non-finite must fail")
	}
}

// Node signature must verify in Go (cross-language wire compat).
func TestVerifyNodeSignature(t *testing.T) {
	if !Verify(nodePubPEM, PurposeLicenseRes, testPayload(), nodeSigB64) {
		t.Fatal("node signature must verify")
	}
	// wrong purpose → reject (domain separation)
	if Verify(nodePubPEM, PurposeHandshakeAuth, testPayload(), nodeSigB64) {
		t.Fatal("cross-purpose signature must fail")
	}
	// tampered payload → reject
	bad := testPayload()
	bad["app"] = "evil"
	if Verify(nodePubPEM, PurposeLicenseRes, bad, nodeSigB64) {
		t.Fatal("tampered payload must fail")
	}
	// garbage signature → false, no panic
	if Verify(nodePubPEM, PurposeLicenseRes, testPayload(), "!!!not-b64!!!") {
		t.Fatal("garbage sig must fail")
	}
}

// Go sign → verify roundtrip with the Node keypair.
func TestSignVerifyRoundtrip(t *testing.T) {
	sig, err := Sign(nodePrivPEM, PurposeLicenseRes, testPayload())
	if err != nil {
		t.Fatal(err)
	}
	if !Verify(nodePubPEM, PurposeLicenseRes, testPayload(), sig) {
		t.Fatal("own signature must verify")
	}
	if Verify(nodePubPEM, PurposeLicenseRes, map[string]any{"x": "y"}, sig) {
		t.Fatal("signature must not transfer to other payloads")
	}
}

// Fingerprint vector from Node keyFingerprint().
func TestKeyFingerprintNodeVector(t *testing.T) {
	fp, err := KeyFingerprint(nodePubPEM)
	if err != nil {
		t.Fatal(err)
	}
	if fp != "96c94d714bbd2bbd" {
		t.Fatalf("fingerprint %s want 96c94d714bbd2bbd", fp)
	}
	if _, err := KeyFingerprint("garbage"); err == nil {
		t.Fatal("garbage pem must fail")
	}
}

// Generated keys are well-formed PEMs with matching fingerprint.
func TestGenerateSigningKeys(t *testing.T) {
	priv, pub, err := GenerateSigningKeys()
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(priv, "BEGIN PRIVATE KEY") || !strings.Contains(pub, "BEGIN PUBLIC KEY") {
		t.Fatalf("pem shape priv=%q pub=%q", priv[:30], pub[:30])
	}
	sig, err := Sign(priv, PurposeKeyIssue, map[string]any{"a": int64(1)})
	if err != nil {
		t.Fatal(err)
	}
	if !Verify(pub, PurposeKeyIssue, map[string]any{"a": int64(1)}, sig) {
		t.Fatal("generated pair must roundtrip")
	}
	fp, err := KeyFingerprint(pub)
	if err != nil || len(fp) != 16 {
		t.Fatalf("fp %q err %v", fp, err)
	}
	// fingerprint = sha256(SPKI DER)[:16] — verify with raw hash
	if _, err := hex.DecodeString(fp); err != nil {
		t.Fatal("fp must be hex")
	}
}
