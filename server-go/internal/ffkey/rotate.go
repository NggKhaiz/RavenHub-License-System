// Package ffkey — P8.2 key rotation (B2): dual-window checksum verify.
//
// Rotation NEVER invalidates keys in the wild: a fresh salt is issued, the
// previous salt keeps verifying until RetireAt passes. VerifyChecksumDual
// always evaluates BOTH candidates (no early-exit on the first match) so
// timing does not reveal which salt matched.
package ffkey

import (
	"crypto/hmac"
	"crypto/rand"
	"encoding/base64"
	"fmt"
)

// RotationRecord — serialized salt generation metadata (audit + config row).
type RotationRecord struct {
	Version  int    `json:"v"`      // key-format version this salt signs (1|2|3)
	IssuedAt int64  `json:"iat"`    // unix seconds
	RetireAt int64  `json:"retire"` // unix seconds — prev salt stops verifying here
	SaltB64  string `json:"salt"`   // base64(std) 32-byte salt
}

// Rotate — mint a fresh salt record. windowSecs is how long the PREVIOUS
// salt stays valid (dual window); default 30 days when <= 0.
func Rotate(nowUnix, windowSecs int64, version int) (RotationRecord, error) {
	if version < 1 || version > 3 {
		return RotationRecord{}, fmt.Errorf("invalid key version %d", version)
	}
	if windowSecs <= 0 {
		windowSecs = 30 * 24 * 3600
	}
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return RotationRecord{}, err
	}
	return RotationRecord{
		Version:  version,
		IssuedAt: nowUnix,
		RetireAt: nowUnix + windowSecs,
		SaltB64:  base64.StdEncoding.EncodeToString(raw),
	}, nil
}

// Salt — decoded salt bytes.
func (r RotationRecord) Salt() ([]byte, error) {
	return base64.StdEncoding.DecodeString(r.SaltB64)
}

// Expired — retire time passed → this record must no longer be offered
// as a verify candidate.
func (r RotationRecord) Expired(nowUnix int64) bool {
	return r.RetireAt > 0 && nowUnix >= r.RetireAt
}

// VerifyChecksumDual — accept cur, else prev (while prev != nil).
// Both branches always run: constant-work regardless of match side.
func VerifyChecksumDual(prefix, body, chk string, cur, prev []byte, ver int) bool {
	okNew := false
	if len(cur) > 0 {
		if expect, err := Checksum(prefix, body, cur, ver); err == nil {
			okNew = hmac.Equal([]byte(expect), []byte(chk))
		}
	}
	okOld := false
	if len(prev) > 0 {
		if expect, err := Checksum(prefix, body, prev, ver); err == nil {
			okOld = hmac.Equal([]byte(expect), []byte(chk))
		}
	}
	return okNew || okOld
}
