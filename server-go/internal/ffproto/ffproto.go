// Package ffproto — handshake primitives, byte-compatible with
// packages/core: ECDH P-256 ephemeral (ecdh.js), HKDF-SHA256 (kdf.js),
// AES-256-GCM sealed boxes (aead.js), signed envelopes (envelope.js).
package ffproto

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"fmt"

	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/ffecdsa"
)

// ── ECDH ephemeral ──────────────────────────────────────────────

// Ephemeral is a P-256 keypair for one handshake (ecdh.js shape).
type Ephemeral struct {
	PubB64 string // SPKI DER, base64
	priv   *ecdsa.PrivateKey
}

// GenerateEphemeral — fresh P-256 pair; pub is SPKI DER base64.
func GenerateEphemeral() (*Ephemeral, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	der, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	if err != nil {
		return nil, err
	}
	return &Ephemeral{PubB64: base64.StdEncoding.EncodeToString(der), priv: key}, nil
}

// Derive — ECDH(peer) → HKDF-SHA256(shared, salt, info, len). The raw
// shared secret is discarded inside (only the derived key survives).
func (e *Ephemeral) Derive(peerB64, salt, info string, keyLen int) ([]byte, error) {
	shared, err := e.shared(peerB64)
	if err != nil {
		return nil, err
	}
	defer zero(shared)
	return hkdfSHA256(shared, []byte(salt), []byte(info), keyLen)
}

func (e *Ephemeral) shared(peerB64 string) ([]byte, error) {
	if len(peerB64) < 32 || len(peerB64) > 4096 {
		return nil, fmt.Errorf("ECDH_FAILED: invalid peer public key")
	}
	der, err := base64.StdEncoding.DecodeString(peerB64)
	if err != nil {
		return nil, fmt.Errorf("ECDH_FAILED: peer public key parse failed")
	}
	pubAny, err := x509.ParsePKIXPublicKey(der)
	if err != nil {
		return nil, fmt.Errorf("ECDH_FAILED: peer public key parse failed")
	}
	peer, ok := pubAny.(*ecdsa.PublicKey)
	if !ok {
		return nil, fmt.Errorf("ECDH_FAILED: peer curve mismatch")
	}
	if peer.Curve != elliptic.P256() {
		return nil, fmt.Errorf("ECDH_FAILED: peer curve mismatch")
	}
	// ECDH: x-coordinate of [priv]peer — fail-closed on invalid points
	x, _ := peer.ScalarMult(peer.X, peer.Y, e.priv.D.Bytes())
	if x == nil {
		return nil, fmt.Errorf("ECDH_FAILED: key agreement failed")
	}
	shared := make([]byte, 32)
	x.FillBytes(shared)
	return shared, nil
}

// hkdfSHA256 — RFC5869 extract+expand (Node hkdfSync parity). Written
// manually to pin exact semantics independent of stdlib API churn.
func hkdfSHA256(secret, salt, info []byte, keyLen int) ([]byte, error) {
	if len(secret) == 0 {
		return nil, fmt.Errorf("INVALID_ARGUMENT: ikm must be a non-empty Buffer")
	}
	if keyLen < 1 || keyLen > 255*32 {
		return nil, fmt.Errorf("INVALID_ARGUMENT: invalid hkdf length")
	}
	// extract: PRK = HMAC-SHA256(salt, secret); empty salt → zeros (RFC5869)
	if len(salt) == 0 {
		salt = make([]byte, sha256.Size)
	}
	ex := hmac.New(sha256.New, salt)
	ex.Write(secret)
	prk := ex.Sum(nil)
	// expand
	var (
		out    []byte
		prev   []byte
		counter byte = 1
	)
	for len(out) < keyLen {
		em := hmac.New(sha256.New, prk)
		em.Write(prev)
		em.Write(info)
		em.Write([]byte{counter})
		prev = em.Sum(nil)
		out = append(out, prev...)
		counter++
	}
	return out[:keyLen], nil
}

func zero(b []byte) {
	for i := range b {
		b[i] = 0
	}
}

// ── AEAD (AES-256-GCM) ─────────────────────────────────────────

// Box is the wire shape {v, iv, ct, tag} (all base64).
type Box struct {
	V  int    `json:"v"`
	Iv string `json:"iv"`
	Ct string `json:"ct"`
	Tag string `json:"tag"`
}

// Seal — AES-256-GCM, random12-byte IV, mandatory AAD.
func Seal(key []byte, plaintext []byte, aad string) (*Box, error) {
	if len(key) != 32 {
		return nil, fmt.Errorf("INVALID_ARGUMENT: aead key must be a 32-byte Buffer")
	}
	if aad == "" {
		return nil, fmt.Errorf("INVALID_ARGUMENT: aad is required")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	iv := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(iv); err != nil {
		return nil, err
	}
	ct := gcm.Seal(nil, iv, plaintext, []byte(aad))
	// ct = ciphertext || tag (Go appends tag)
	tag := ct[len(ct)-16:]
	body := ct[:len(ct)-16]
	return &Box{
		V:   1,
		Iv:  base64.StdEncoding.EncodeToString(iv),
		Ct:  base64.StdEncoding.EncodeToString(body),
		Tag: base64.StdEncoding.EncodeToString(tag),
	}, nil
}

// Open — fail-closed: any tamper/wrong key/wrong AAD → AEAD_AUTH_FAILED.
func Open(key []byte, box *Box, aad string) ([]byte, error) {
	if len(key) != 32 {
		return nil, fmt.Errorf("INVALID_ARGUMENT: aead key must be a 32-byte Buffer")
	}
	if box == nil {
		return nil, fmt.Errorf("INVALID_FORMAT: invalid ciphertext object")
	}
	if aad == "" {
		return nil, fmt.Errorf("INVALID_ARGUMENT: aad is required")
	}
	iv, err := base64.StdEncoding.DecodeString(box.Iv)
	if err != nil {
		return nil, fmt.Errorf("AEAD_AUTH_FAILED: authentication failed")
	}
	ct, err := base64.StdEncoding.DecodeString(box.Ct)
	if err != nil {
		return nil, fmt.Errorf("AEAD_AUTH_FAILED: authentication failed")
	}
	tag, err := base64.StdEncoding.DecodeString(box.Tag)
	if err != nil {
		return nil, fmt.Errorf("AEAD_AUTH_FAILED: authentication failed")
	}
	if len(iv) != 12 || len(tag) != 16 {
		return nil, fmt.Errorf("INVALID_FORMAT: invalid iv/tag length")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, fmt.Errorf("AEAD_AUTH_FAILED: authentication failed")
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("AEAD_AUTH_FAILED: authentication failed")
	}
	full := append(append([]byte{}, ct...), tag...)
	pt, err := gcm.Open(nil, iv, full, []byte(aad))
	if err != nil {
		return nil, fmt.Errorf("AEAD_AUTH_FAILED: authentication failed")
	}
	return pt, nil
}

// ── signed envelope ────────────────────────────────────────────

// Envelope — {v, kid, p, d, s} (envelope.js).
type Envelope struct {
	V    int    `json:"v"`
	Kid  string `json:"kid"`
	P    string `json:"p"`
	D    string `json:"d"`
	S    string `json:"s"`
}

// Pack — sign canonical payload under purpose AND kid:
//	msg = "FF1|env|<purpose>|<kid>|<canonical payload>"
func Pack(privPEM, purpose, kid string, payload any) (*Envelope, error) {
	if purpose == "" {
		return nil, fmt.Errorf("INVALID_ARGUMENT: purpose required")
	}
	if kid == "" || len(kid) > 64 {
		return nil, fmt.Errorf("INVALID_ARGUMENT: kid required")
	}
	d, err := ffecdsa.Canonical(payload)
	if err != nil {
		return nil, err
	}
	msg := []byte("FF1|env|" + purpose + "|" + kid + "|" + d)
	sig, err := ffecdsa.SignMessage(privPEM, msg)
	if err != nil {
		return nil, err
	}
	return &Envelope{V: 1, Kid: kid, P: purpose, D: d, S: sig}, nil
}

// Unpack — verify then parse; expect purpose/kid when non-empty.
// Error strings carry the wire codes (ENVELOPE_VERSION, PURPOSE_MISMATCH,
// KID_MISMATCH, INVALID_SIGNATURE, INVALID_FORMAT).
func Unpack(pubPEM string, env *Envelope, expectPurpose, expectKid string) (map[string]any, error) {
	if env == nil {
		return nil, fmt.Errorf("INVALID_FORMAT: invalid envelope")
	}
	if env.V != 1 {
		return nil, fmt.Errorf("ENVELOPE_VERSION: unsupported envelope version")
	}
	if expectPurpose != "" && env.P != expectPurpose {
		return nil, fmt.Errorf("PURPOSE_MISMATCH: purpose mismatch")
	}
	if expectKid != "" && env.Kid != expectKid {
		return nil, fmt.Errorf("KID_MISMATCH: kid mismatch")
	}
	if env.P == "" || env.Kid == "" || env.D == "" || env.S == "" {
		return nil, fmt.Errorf("INVALID_FORMAT: malformed envelope")
	}
	msg := []byte("FF1|env|" + env.P + "|" + env.Kid + "|" + env.D)
	if !ffecdsa.VerifyMessage(pubPEM, msg, env.S) {
		return nil, fmt.Errorf("INVALID_SIGNATURE: envelope signature invalid")
	}
	var payload map[string]any
	if err := json.Unmarshal([]byte(env.D), &payload); err != nil {
		return nil, fmt.Errorf("INVALID_FORMAT: payload not JSON")
	}
	return payload, nil
}
