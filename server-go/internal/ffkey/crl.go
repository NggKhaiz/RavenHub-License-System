package ffkey

import (
	"crypto/sha256"
	"encoding/hex"
	"sort"
	"strconv"
	"strings"

	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/ffecdsa"
)

// PurposeCRL — domain separation for revocation-list signatures
// (parity: core PURPOSES.CRL = "crl" → "FF1|crl|<canonical>".
const PurposeCRL = "crl"

// CRLEntry — one revoked license. KeyHash = sha256(full key)[:8] hex:
// the list NEVER carries raw keys (CRL is public-cacheable).
type CRLEntry struct {
	KeyHash string `json:"kh"`   // 16-hex
	Reason  string `json:"reason"` // revoked | expired | compromised
	At      int64  `json:"at"`     // unix seconds
}

// CRLRevision — signed revocation snapshot. Seq is MONOTONIC: clients
// reject any revision with seq < the highest they have seen (anti-rollback).
type CRLRevision struct {
	Seq      int64      `json:"seq"`
	IssuedAt int64      `json:"iat"`
	Entries  []CRLEntry `json:"entries"`
	Sig      string     `json:"sig"`
}

// KeyHashOf — deterministic revocation lookup hash for a full license key.
func KeyHashOf(key string) string {
	sum := sha256.Sum256([]byte(key))
	return hex.EncodeToString(sum[:8])
}

// SignCRL — canonical, sorted, ECDSA-signed revision. Deterministic:
// same (seq, iat, entries) → same message (sorted by KeyHash).
func SignCRL(privPEM string, seq, iat int64, entries []CRLEntry) (CRLRevision, error) {
	sorted := make([]CRLEntry, len(entries))
	copy(sorted, entries)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i].KeyHash < sorted[j].KeyHash })
	rev := CRLRevision{Seq: seq, IssuedAt: iat, Entries: sorted}
	payload := map[string]any{
		"seq":     seq,
		"iat":     iat,
		"entries": entriesDigest(sorted),
	}
	sig, err := ffecdsa.Sign(privPEM, PurposeCRL, payload)
	if err != nil {
		return CRLRevision{}, err
	}
	rev.Sig = sig
	return rev, nil
}

// entriesDigest — deterministic string form of entries for the canonical
// JSON signer (ffecdsa.Canonical handles scalars only, not slices).
// Format: "kh:reason:at,kh:reason:at,…" (already sorted by KeyHash).
func entriesDigest(entries []CRLEntry) string {
	parts := make([]string, len(entries))
	for i, e := range entries {
		parts[i] = e.KeyHash + ":" + e.Reason + ":" + strconv.FormatInt(e.At, 10)
	}
	return strings.Join(parts, ",")
}

// VerifyCRL — signature valid + entries sorted (canonical form). A client
// MUST reject before applying any entry.
func VerifyCRL(pubPEM string, rev CRLRevision) bool {
	if rev.Sig == "" || pubPEM == "" {
		return false
	}
	// canonical = sorted by KeyHash (reject non-canonical to avoid two
	// valid encodings of the same logical list)
	for i := 1; i < len(rev.Entries); i++ {
		if rev.Entries[i-1].KeyHash >= rev.Entries[i].KeyHash {
			return false
		}
	}
	payload := map[string]any{
		"seq":     rev.Seq,
		"iat":     rev.IssuedAt,
		"entries": entriesDigest(rev.Entries),
	}
	return ffecdsa.Verify(pubPEM, PurposeCRL, payload, rev.Sig)
}

// RevokedIn — linear scan (CRLs are small by design; cap enforced at route).
func (rev CRLRevision) RevokedIn(key string) bool {
	h := KeyHashOf(key)
	for _, e := range rev.Entries {
		if e.KeyHash == h {
			return true
		}
	}
	return false
}
