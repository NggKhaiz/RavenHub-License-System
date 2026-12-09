package ffkey

import (
	"encoding/json"
	"os"
	"testing"
)

// TestCRLFixtureCrossLanguage — plan §B5: the SAME fixture signed by
// packages/core must verify here (Node signs → Go verifies → Swift verifies).
// Fixture: test/fixtures/crl-fixture.json (regen: scripts/gen-crl-fixture.mjs).
func TestCRLFixtureCrossLanguage(t *testing.T) {
	data, err := os.ReadFile("../../../test/fixtures/crl-fixture.json")
	if err != nil {
		t.Fatalf("fixture read: %v", err)
	}
	var fx struct {
		Purpose string      `json:"purpose"`
		Pub     string      `json:"pub"`
		Digest  string      `json:"digest"`
		Rev     CRLRevision `json:"rev"`
	}
	if err := json.Unmarshal(data, &fx); err != nil {
		t.Fatalf("fixture parse: %v", err)
	}
	if fx.Purpose != PurposeCRL {
		t.Fatalf("purpose: got %q want %q", fx.Purpose, PurposeCRL)
	}
	if !VerifyCRL(fx.Pub, fx.Rev) {
		t.Fatal("Node-signed fixture must verify in Go")
	}
	// digest parity — same canonical entries join as packages/core
	if got := entriesDigest(fx.Rev.Entries); got != fx.Digest {
		t.Fatalf("digest mismatch:\n got %q\nwant %q", got, fx.Digest)
	}
	// anti-rollback anchor
	if fx.Rev.Seq < 1 {
		t.Fatalf("fixture seq must be monotonic-ready, got %d", fx.Rev.Seq)
	}
	// tamper must fail closed
	bad := fx.Rev
	bad.Seq++
	if VerifyCRL(fx.Pub, bad) {
		t.Fatal("tampered seq must reject")
	}
	bad = fx.Rev
	bad.Entries = append([]CRLEntry{}, fx.Rev.Entries...)
	bad.Entries[0], bad.Entries[len(bad.Entries)-1] = bad.Entries[len(bad.Entries)-1], bad.Entries[0]
	if VerifyCRL(fx.Pub, bad) {
		t.Fatal("unsorted entries must reject")
	}
}

// TestKeyHashOfVector — cross-language vector (Node sha256[:8] hex).
func TestKeyHashOfVector(t *testing.T) {
	const key = "FOX-0123456789ABCDEF-01234567"
	const want = "5b7abd3963dd5052"
	if got := KeyHashOf(key); got != want {
		t.Fatalf("KeyHashOf: got %q want %q", got, want)
	}
}
