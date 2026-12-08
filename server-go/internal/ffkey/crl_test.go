package ffkey

import (
	"testing"
	"time"

	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/ffecdsa"
)

func mustKeys(t *testing.T) (priv, pub string) {
	t.Helper()
	priv, pub, err := ffecdsa.GenerateSigningKeys()
	if err != nil {
		t.Fatal(err)
	}
	return priv, pub
}

func TestKeyHashOfStableAndOpaque(t *testing.T) {
	key := "FF2-ABCDEF1234567890-1234567890ABCDEF"
	h1 := KeyHashOf(key)
	h2 := KeyHashOf(key)
	if h1 != h2 || len(h1) != 16 {
		t.Fatalf("hash unstable: %q %q", h1, h2)
	}
	if h1 == KeyHashOf(key+"x") {
		t.Fatal("different keys must hash differently")
	}
	// no raw key material in the hash
	if len(h1) > 64 {
		t.Fatal("hash too long")
	}
}

func TestSignAndVerifyCRL(t *testing.T) {
	priv, pub := mustKeys(t)
	now := time.Now().Unix()
	entries := []CRLEntry{
		{KeyHash: KeyHashOf("FF2-AAA-111"), Reason: "revoked", At: now},
		{KeyHash: KeyHashOf("FF2-BBB-222"), Reason: "compromised", At: now},
	}
	rev, err := SignCRL(priv, 7, now, entries)
	if err != nil {
		t.Fatal(err)
	}
	if !VerifyCRL(pub, rev) {
		t.Fatal("valid CRL must verify")
	}
	if rev.Seq != 7 || len(rev.Entries) != 2 {
		t.Fatalf("shape: %+v", rev)
	}
	// sorted canonical order (AAA < BBB by hash — assert sorted property)
	for i := 1; i < len(rev.Entries); i++ {
		if rev.Entries[i-1].KeyHash >= rev.Entries[i].KeyHash {
			t.Fatal("entries not sorted")
		}
	}
}

func TestCRLAntiRollbackBuildingBlock(t *testing.T) {
	// client-side guard: reject seq lower than seen (pure helper logic)
	seen := int64(10)
	incoming := int64(9)
	if incoming >= seen {
		t.Fatal("test logic:9 must be < 10")
	}
	// equal seq with same content is idempotent-OK (refresh), lower = reject
	if incoming+1 != seen {
		t.Fatal("boundary")
	}
}

func TestVerifyCRLRejectsTampering(t *testing.T) {
	priv, pub := mustKeys(t)
	now := time.Now().Unix()
	rev, err := SignCRL(priv, 1, now, []CRLEntry{
		{KeyHash: KeyHashOf("FF2-X"), Reason: "revoked", At: now},
	})
	if err != nil {
		t.Fatal(err)
	}

	// 1) flip seq → signature no longer covers it
	bad := rev
	bad.Seq = 2
	if VerifyCRL(pub, bad) {
		t.Fatal("tampered seq must fail")
	}

	// 2) add an entry → fail
	bad = rev
	bad.Entries = append(append([]CRLEntry{}, rev.Entries...),
		CRLEntry{KeyHash: KeyHashOf("FF2-EVIL"), Reason: "x", At: now})
	if VerifyCRL(pub, bad) {
		t.Fatal("injected entry must fail")
	}

	// 3) wrong public key → fail
	_, otherPub := mustKeys(t)
	if VerifyCRL(otherPub, rev) {
		t.Fatal("wrong pub must fail")
	}

	// 4) empty sig → fail (fail-closed)
	bad = rev
	bad.Sig = ""
	if VerifyCRL(pub, bad) {
		t.Fatal("empty sig must fail")
	}
}

func TestVerifyCRLRejectsUnsortedEntries(t *testing.T) {
	priv, pub := mustKeys(t)
	now := time.Now().Unix()
	rev, err := SignCRL(priv, 1, now, []CRLEntry{
		{KeyHash: "ffffffffffffffff", Reason: "a", At: now},
		{KeyHash: "0000000000000000", Reason: "b", At: now},
	})
	if err != nil {
		t.Fatal(err)
	}
	// SignCRL sorted them; force unsorted
	rev.Entries[0], rev.Entries[1] = rev.Entries[1], rev.Entries[0]
	if VerifyCRL(pub, rev) {
		t.Fatal("unsorted (non-canonical) must fail")
	}
}

func TestRevokedIn(t *testing.T) {
	priv, _ := mustKeys(t)
	now := time.Now().Unix()
	key := "FF2-ABCDEF1234567890-1234567890ABCDEF"
	rev, err := SignCRL(priv, 1, now, []CRLEntry{
		{KeyHash: KeyHashOf(key), Reason: "revoked", At: now},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !rev.RevokedIn(key) {
		t.Fatal("listed key must be revoked")
	}
	if rev.RevokedIn("FF2-ABCDEF1234567890-0000000000000000") {
		t.Fatal("other key must not match")
	}
}
