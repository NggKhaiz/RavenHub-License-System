package ffproto

import (
	"crypto/ecdsa"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"strings"
	"testing"

	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/ffecdsa"
)

// ── Node vectors (generated with packages/core) ─────────────────

// Node ephemeral private key + its pubkey; HKDF outputs derived against
// the slice3 peer key for salt=nonce, info=FF1|dir|{c2s,s2c}|demo.
const nodeEphPriv = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgJ0z8MUyftJHCXlu2
TyCQ9oUNM/lL6SVupW6fgRu0xQ2hRANCAATWmXBN16gHNU/f574hHRfKaFd+rXys
nnTKX0nA3tObgn1lUsAzQmiXGc1NhjAbzeO4+N5IPu0CUtmIbcVzaMrIe
-----END PRIVATE KEY-----
`

const nodeEphPubB64 = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE1plwTdeoBzVP3+e+IR0XymhXfq18rJ0yl9JwN7Tm4J9ZVLAM0JolxnNTYYwG83juPjeSD7tAlLZiG3Fc2jKyHg=="

const slice3PeerPEM = `-----BEGIN PUBLIC KEY-----
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEm2Ku8NEDeK7HXgaNI4vKAe9VVz9f
tbJyUzJueFgt3VldVM+duCm7xdMxW74Iip4vysffIuhxUxCJbrXh4F4Bhg==
-----END PUBLIC KEY-----
`

const slice3PrivPEM = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgwLA4lmPp3z7BbRq9
aiJn5dtmTzhys7ua8DK4gurNljOhRANCAASbYq7w0QN4rsdeBo0ji8oB71VXP1+1
snJTMm54WC3dWV1Uz524KbvF0zFbvgiKni/Kx98i6HFTEIluteHgXgGG
-----END PRIVATE KEY-----
`

const (
	nodeKC2S = "1bbbf65bbda282be265377fa4eae6ee6fc1f7fde5824b2c17bc54e9c04f0ca32"
	nodeKS2C = "a3f51bae878520abc080b808e906db1a99609eaf2efcddb0a7911078c10d3eff"
	hsNonce  = "aabbccddeeff00112233445566778899"
)

func pemDER(t *testing.T, pemStr string) []byte {
	t.Helper()
	block, _ := pem.Decode([]byte(pemStr))
	if block == nil {
		t.Fatal("bad pem")
	}
	return block.Bytes
}

func pubPEMToDERB64(t *testing.T, pemStr string) string {
	t.Helper()
	return base64.StdEncoding.EncodeToString(pemDER(t, pemStr))
}

// ephemeralFromPEM — rebuild an Ephemeral from a Node-generated keypair.
func ephemeralFromPEM(t *testing.T, privPEM, pubB64 string) *Ephemeral {
	t.Helper()
	block, _ := pem.Decode([]byte(privPEM))
	if block == nil {
		t.Fatal("bad priv pem")
	}
	k, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		t.Fatal(err)
	}
	return &Ephemeral{PubB64: pubB64, priv: k.(*ecdsa.PrivateKey)}
}

// TestNodeECDHVector — Node ephemeral × Node HKDF must reproduce byte
// -identical session keys in Go (ECDH + HKDF cross-compat).
func TestNodeECDHVector(t *testing.T) {
	eph := ephemeralFromPEM(t, nodeEphPriv, nodeEphPubB64)
	peer := pubPEMToDERB64(t, slice3PeerPEM)

	kC2S, err := eph.Derive(peer, hsNonce, "FF1|dir|c2s|demo", 32)
	if err != nil {
		t.Fatal(err)
	}
	if hex.EncodeToString(kC2S) != nodeKC2S {
		t.Fatalf("kC2S %x want %s", kC2S, nodeKC2S)
	}
	kS2C, err := eph.Derive(peer, hsNonce, "FF1|dir|s2c|demo", 32)
	if err != nil {
		t.Fatal(err)
	}
	if hex.EncodeToString(kS2C) != nodeKS2C {
		t.Fatalf("kS2C %x want %s", kS2C, nodeKS2C)
	}

	// different peer → different key
	otherPub, _, err := ffecdsa.GenerateSigningKeys()
	if err != nil {
		t.Fatal(err)
	}
	k2, err := eph.Derive(pubPEMToDERB64(t, otherPub), hsNonce, "FF1|dir|c2s|demo", 32)
	if err != nil {
		t.Fatal(err)
	}
	if hex.EncodeToString(k2) == nodeKC2S {
		t.Fatal("different peer must derive a different key")
	}

	// garbage peer → ECDH_FAILED (fail-closed)
	if _, err := eph.Derive("!!!not-b64!!!", hsNonce, "FF1|dir|c2s|demo", 32); err == nil ||
		!strings.Contains(err.Error(), "ECDH_FAILED") {
		t.Fatalf("garbage peer: %v", err)
	}
}

// TestNodeAEADVector — Node-sealed box opens in Go; tamper fails closed.
func TestNodeAEADVector(t *testing.T) {
	key, _ := hex.DecodeString(strings.Repeat("11", 32))
	box := &Box{
		V:   1,
		Iv:  "g51L9Gl74vg7tPRp",
		Ct:  "LC81O8L0Tld6GCs2eDo=",
		Tag: "OXrIenWG3sCFaWP8ykQbGA==",
	}
	pt, err := Open(key, box, "FF1|"+hsNonce+"|c2s")
	if err != nil {
		t.Fatal(err)
	}
	if string(pt) != "hello foxforge" {
		t.Fatalf("plaintext %q", pt)
	}
	bad := *box
	bad.Tag = base64.StdEncoding.EncodeToString(make([]byte, 16))
	if _, err := Open(key, &bad, "FF1|"+hsNonce+"|c2s"); err == nil ||
		!strings.Contains(err.Error(), "AEAD_AUTH_FAILED") {
		t.Fatalf("tamper must fail closed: %v", err)
	}
	if _, err := Open(key, box, "FF1|other|c2s"); err == nil {
		t.Fatal("wrong aad must fail")
	}
	// Go seal → open roundtrip
	sealed, err := Seal(key, []byte("roundtrip payload"), "FF1|x|s2c")
	if err != nil {
		t.Fatal(err)
	}
	out, err := Open(key, sealed, "FF1|x|s2c")
	if err != nil || string(out) != "roundtrip payload" {
		t.Fatalf("roundtrip %q %v", out, err)
	}
}

// TestNodeEnvelopeVector — Node-packed envelope verifies in Go; purpose
// and payload tampering fail closed; Go pack roundtrips.
func TestNodeEnvelopeVector(t *testing.T) {
	envJSON := `{"v":1,"kid":"96c94d714bbd2bbd","p":"license-res","d":"{\"app\":\"demo\",\"exp\":1767139200000,\"hwid\":\"ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff\",\"iat\":1766966400000,\"key\":\"FOX-0123456789ABCDEF-59B3F330\",\"nonce\":\"aabbccddeeff00112233445566778899\",\"ttlHours\":168,\"v\":1}","s":"MEUCIGv3r0bsbcTREclYtpgks25C/7gqEcceazxAjPwNX7ZlAiEAxxIa8KvfTaU63uWMEg4JU3/KWUJ//BTGSelopmVKQ/g="}`
	var e Envelope
	if err := json.Unmarshal([]byte(envJSON), &e); err != nil {
		t.Fatal(err)
	}
	payload, err := Unpack(slice3PeerPEM, &e, "license-res", "96c94d714bbd2bbd")
	if err != nil {
		t.Fatal(err)
	}
	if payload["app"] != "demo" || payload["nonce"] != hsNonce {
		t.Fatalf("payload %v", payload)
	}
	if _, err := Unpack(slice3PeerPEM, &e, "handshake-auth", ""); err == nil ||
		!strings.Contains(err.Error(), "PURPOSE_MISMATCH") {
		t.Fatalf("purpose mismatch: %v", err)
	}
	e2 := e
	e2.D = strings.Replace(e2.D, `"app":"demo"`, `"app":"evil"`, 1)
	if _, err := Unpack(slice3PeerPEM, &e2, "license-res", ""); err == nil ||
		!strings.Contains(err.Error(), "INVALID_SIGNATURE") {
		t.Fatalf("tamper: %v", err)
	}
	// Go pack → unpack roundtrip (slice3 keypair)
	kid, err := ffecdsa.KeyFingerprint(slice3PeerPEM)
	if err != nil {
		t.Fatal(err)
	}
	ge, err := Pack(slice3PrivPEM, "license-res", kid, map[string]any{"a": int64(1), "b": "x"})
	if err != nil {
		t.Fatal(err)
	}
	back, err := Unpack(slice3PeerPEM, ge, "license-res", kid)
	if err != nil {
		t.Fatal(err)
	}
	if back["b"] != "x" {
		t.Fatalf("roundtrip %v", back)
	}
}
