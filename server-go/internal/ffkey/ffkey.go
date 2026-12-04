// Package ffkey — RavenHub license key format v1/v2, byte-compatible with
// packages/core/src/keyfmt.js (checksums must match Node exactly).
//
//	KEY := PREFIX - BODY16 - CHK8   (v1, domain FF1|keycheck)
//	KEY := PREFIX - BODY16 - CHK16  (v2, domain FF1|keycheck2)
package ffkey

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"regexp"
	"strings"
)

var (
	keyRE   = regexp.MustCompile(`^([A-Z][A-Z0-9_-]{0,31})-([0-9A-F]{16})-([0-9A-F]{8})$`)
	keyREV2 = regexp.MustCompile(`^([A-Z][A-Z0-9_-]{0,31})-([0-9A-F]{16})-([0-9A-F]{16})$`)
	// Generate-only prefix rule (mirrors keyfmt.generateKey).
	prefixRE = regexp.MustCompile(`^([A-Z][A-Z0-9_-]{0,31})$`)
)

// Checksum — HMAC-SHA256(salt, domain)[:len] uppercased (v1 → 8, v2 → 16).
func Checksum(prefix, body string, salt []byte, version int) (string, error) {
	if salt == nil {
		return "", fmt.Errorf("check salt required")
	}
	domain := fmt.Sprintf("FF1|keycheck|%s|%s", prefix, body)
	n := 8
	if version == 2 {
		domain = fmt.Sprintf("FF1|keycheck2|%s|%s", prefix, body)
		n = 16
	}
	m := hmac.New(sha256.New, salt)
	m.Write([]byte(domain))
	return strings.ToUpper(hex.EncodeToString(m.Sum(nil))[:n]), nil
}

// Generate — new v1 key: random16-hex body + checksum. Returns the full
// key string plus its body/chk parts (issue response shape).
func Generate(prefix string, salt []byte) (key, body, chk string, err error) {
	p := strings.ToUpper(prefix)
	if !prefixRE.MatchString(p) {
		return "", "", "", fmt.Errorf("invalid key prefix")
	}
	raw := make([]byte, 8)
	if _, err := rand.Read(raw); err != nil {
		return "", "", "", err
	}
	body = strings.ToUpper(hex.EncodeToString(raw))
	chk, err = Checksum(p, body, salt, 1)
	if err != nil {
		return "", "", "", err
	}
	return p + "-" + body + "-" + chk, body, chk, nil
}

// Precheck — structural + HMAC filter. Accepts v1 and v2 (interop: a Go
// server must precheck keys issued by Node and vice versa).
// reason is "" on success, else INVALID_FORMAT | HMAC_CHECK_FAILED.
func Precheck(key string, salt []byte) (ok bool, prefix, body string, version int, reason string) {
	if key == "" {
		return false, "", "", 0, "INVALID_FORMAT"
	}
	k := strings.ToUpper(strings.TrimSpace(key))
	m := keyRE.FindStringSubmatch(k)
	version = 1
	if m == nil {
		m = keyREV2.FindStringSubmatch(k)
		version = 2
	}
	if m == nil {
		return false, "", "", 0, "INVALID_FORMAT"
	}
	prefix, body, chk := m[1], m[2], m[3]
	expect, err := Checksum(prefix, body, salt, version)
	if err != nil {
		return false, "", "", 0, "INVALID_FORMAT"
	}
	// constant-time compare (same intent as core timingEqual)
	if !hmac.Equal([]byte(expect), []byte(chk)) {
		return false, "", "", 0, "HMAC_CHECK_FAILED"
	}
	return true, prefix, body, version, ""
}
