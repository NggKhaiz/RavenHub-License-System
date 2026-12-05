// Package ffecdsa — ECDSA P-256 signatures with mandatory domain separation,
// byte-compatible with packages/core/src/ecdsa.js + canonical.js:
//
//	message := "FF1|<purpose>|<canonical-json>"   (UTF-8)
//	signature := base64(DER/ASN.1 SHA256 signature)
package ffecdsa

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"math"
	"sort"
	"strings"
)

// PURPOSES — mirrors core PURPOSES. Cross-purpose signatures are useless.
const (
	PurposeLicenseRes   = "license-res"
	PurposeHandshakeAuth = "handshake-auth"
	PurposeKeyIssue     = "key-issue"
	PurposeNodeFrame    = "node-frame"
	PurposeBuildJob     = "build-job"
	PurposePermit       = "permit"
	PurposeAudit        = "audit"
)

// GenerateSigningKeys — P-256 keypair as PEM (PKCS8 private / SPKI public).
func GenerateSigningKeys() (privPEM, pubPEM string, err error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return "", "", err
	}
	privDER, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return "", "", err
	}
	pubDER, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	if err != nil {
		return "", "", err
	}
	privPEM = string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: privDER}))
	pubPEM = string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: pubDER}))
	return privPEM, pubPEM, nil
}

// Canonical — deterministic JSON: recursively sorted keys, no HTML escaping,
// rejects non-finite numbers. Mirrors core canonical() for the types we sign.
func Canonical(v any) (string, error) {
	var b strings.Builder
	if err := canonicalWrite(&b, v); err != nil {
		return "", err
	}
	return b.String(), nil
}

func canonicalWrite(b *strings.Builder, v any) error {
	switch t := v.(type) {
	case nil:
		b.WriteString("null")
	case bool:
		if t {
			b.WriteString("true")
		} else {
			b.WriteString("false")
		}
	case string:
		writeJSONString(b, t)
	case float64:
		if math.IsNaN(t) || math.IsInf(t, 0) {
			return fmt.Errorf("non-finite number")
		}
		writeJSONNumber(b, t)
	case float32:
		return canonicalWrite(b, float64(t))
	case int:
		fmt.Fprintf(b, "%d", t)
	case int32:
		fmt.Fprintf(b, "%d", t)
	case int64:
		fmt.Fprintf(b, "%d", t)
	case uint:
		fmt.Fprintf(b, "%d", t)
	case uint64:
		fmt.Fprintf(b, "%d", t)
	case []any:
		b.WriteByte('[')
		for i, e := range t {
			if i > 0 {
				b.WriteByte(',')
			}
			if e == nil {
				b.WriteString("null")
				continue
			}
			if err := canonicalWrite(b, e); err != nil {
				return err
			}
		}
		b.WriteByte(']')
	case map[string]any:
		keys := make([]string, 0, len(t))
		for k, val := range t {
			if val == nil {
				// JS: undefined values are dropped; JSON null stays. Go maps
				// cannot hold undefined — nil here came from JSON null or Go
				// nil, both serialize as null (signed payloads never use null).
				_ = val
			}
			keys = append(keys, k)
		}
		sort.Strings(keys)
		b.WriteByte('{')
		for i, k := range keys {
			if i > 0 {
				b.WriteByte(',')
			}
			writeJSONString(b, k)
			b.WriteByte(':')
			if err := canonicalWrite(b, t[k]); err != nil {
				return err
			}
		}
		b.WriteByte('}')
	default:
		return fmt.Errorf("cannot serialize type %T", v)
	}
	return nil
}

// writeJSONString — JSON escaping identical to JS JSON.stringify for the
// characters that matter (no HTML escaping, unlike encoding/json defaults).
func writeJSONString(b *strings.Builder, s string) {
	b.WriteByte('"')
	for _, r := range s {
		switch {
		case r == '"':
			b.WriteString(`\"`)
		case r == '\\':
			b.WriteString(`\\`)
		case r == '\n':
			b.WriteString(`\n`)
		case r == '\r':
			b.WriteString(`\r`)
		case r == '\t':
			b.WriteString(`\t`)
		case r < 0x20:
			fmt.Fprintf(b, `\u%04x`, r)
		default:
			b.WriteRune(r)
		}
	}
	b.WriteByte('"')
}

// writeJSONNumber — JS JSON.stringify semantics: integers without decimals.
func writeJSONNumber(b *strings.Builder, f float64) {
	if f == math.Trunc(f) && math.Abs(f) < 1e21 {
		fmt.Fprintf(b, "%d", int64(f))
		return
	}
	// shortest round-trip representation
	s := json.Number(fmt.Sprintf("%.17g", f))
	_ = s
	// use strconv-free path: Go's %g with -1 precision gives shortest
	fmt.Fprintf(b, "%s", strings.TrimSuffix(strings.TrimSuffix(fmt.Sprintf("%v", f), "0"), "."))
}

// domainMessage — "FF1|<purpose>|<canonical(payload)>".
func domainMessage(purpose string, payload any) ([]byte, error) {
	if purpose == "" {
		return nil, fmt.Errorf("purpose required")
	}
	c, err := Canonical(payload)
	if err != nil {
		return nil, err
	}
	return []byte("FF1|" + purpose + "|" + c), nil
}

// Sign — base64(DER SHA256 signature over the domain-separated message).
func Sign(privPEM, purpose string, payload any) (string, error) {
	msg, err := domainMessage(purpose, payload)
	if err != nil {
		return "", err
	}
	key, err := parsePriv(privPEM)
	if err != nil {
		return "", err
	}
	digest := sha256.Sum256(msg)
	der, err := ecdsa.SignASN1(rand.Reader, key, digest[:])
	if err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(der), nil
}

// SignMessage — raw pre-domain-separated message (envelope.js signBuffer).
func SignMessage(privPEM string, msg []byte) (string, error) {
	key, err := parsePriv(privPEM)
	if err != nil {
		return "", err
	}
	digest := sha256.Sum256(msg)
	der, err := ecdsa.SignASN1(rand.Reader, key, digest[:])
	if err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(der), nil
}

// VerifyMessage — raw message verify (verifyBuffer parity); false = reject.
func VerifyMessage(pubPEM string, msg []byte, sigB64 string) bool {
	if sigB64 == "" {
		return false
	}
	pub, err := parsePub(pubPEM)
	if err != nil {
		return false
	}
	der, err := base64.StdEncoding.DecodeString(sigB64)
	if err != nil {
		return false
	}
	digest := sha256.Sum256(msg)
	return ecdsa.VerifyASN1(pub, digest[:], der)
}

// Verify — never panics; false always means reject.
func Verify(pubPEM, purpose string, payload any, sigB64 string) bool {
	if sigB64 == "" {
		return false
	}
	msg, err := domainMessage(purpose, payload)
	if err != nil {
		return false
	}
	pub, err := parsePub(pubPEM)
	if err != nil {
		return false
	}
	der, err := base64.StdEncoding.DecodeString(sigB64)
	if err != nil {
		return false
	}
	digest := sha256.Sum256(msg)
	return ecdsa.VerifyASN1(pub, digest[:], der)
}

// KeyFingerprint — sha256(SPKI DER).hex[:16] (kid), safe to expose.
func KeyFingerprint(pubPEM string) (string, error) {
	pub, err := parsePub(pubPEM)
	if err != nil {
		return "", err
	}
	der, err := x509.MarshalPKIXPublicKey(pub)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(der)
	return fmt.Sprintf("%x", sum)[:16], nil
}

func parsePriv(pemStr string) (*ecdsa.PrivateKey, error) {
	block, _ := pem.Decode([]byte(pemStr))
	if block == nil {
		return nil, fmt.Errorf("invalid private key")
	}
	// PKCS8 (our format) or raw SEC1 (defensive)
	if k, err := x509.ParsePKCS8PrivateKey(block.Bytes); err == nil {
		if ek, ok := k.(*ecdsa.PrivateKey); ok {
			return ek, nil
		}
		return nil, fmt.Errorf("invalid private key")
	}
	if k, err := x509.ParseECPrivateKey(block.Bytes); err == nil {
		return k, nil
	}
	return nil, fmt.Errorf("invalid private key")
}

func parsePub(pemStr string) (*ecdsa.PublicKey, error) {
	block, _ := pem.Decode([]byte(pemStr))
	if block == nil {
		return nil, fmt.Errorf("invalid public key")
	}
	k, err := x509.ParsePKIXPublicKey(block.Bytes)
	if err != nil {
		return nil, fmt.Errorf("invalid public key")
	}
	ek, ok := k.(*ecdsa.PublicKey)
	if !ok {
		return nil, fmt.Errorf("invalid public key")
	}
	return ek, nil
}
