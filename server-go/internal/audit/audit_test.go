package audit

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/db"
)

func newSvc(t *testing.T) *Service {
	t.Helper()
	path := filepath.Join(t.TempDir(), "x.db")
	sdb, err := db.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Migrate(sdb); err != nil {
		t.Fatal(err)
	}
	svc, err := New(sdb, strings.Repeat("aa", 32))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		svc.Stop()
		sdb.Close()
	})
	return svc
}

// Chain: entries verify; any tamper breaks at the right row.
func TestChainVerifyAndTamper(t *testing.T) {
	svc := newSvc(t)
	for i := 0; i < 5; i++ {
		if _, err := svc.Record("admin", "test.action", "s", map[string]any{"i": i}); err != nil {
			t.Fatal(err)
		}
	}
	ok, checked, broken := svc.Verify()
	if !ok || checked != 5 || broken != 0 {
		t.Fatalf("verify: ok=%v checked=%d broken=%d", ok, checked, broken)
	}
	// tamper with row3's detail
	if _, err := svc.db.Exec("UPDATE audit SET detail='{\"evil\":true}' WHERE id=3"); err != nil {
		t.Fatal(err)
	}
	ok, checked, broken = svc.Verify()
	if ok || broken != 3 {
		t.Fatalf("tamper must break at3: ok=%v checked=%d broken=%d", ok, checked, broken)
	}
}

// Genesis: empty chain verifies with0 rows.
func TestEmptyChain(t *testing.T) {
	svc := newSvc(t)
	ok, checked, _ := svc.Verify()
	if !ok || checked != 0 {
		t.Fatalf("empty: ok=%v checked=%d", ok, checked)
	}
}

// Deferred telemetry drains FIFO before immediate records.
func TestDeferredFIFO(t *testing.T) {
	svc := newSvc(t)
	svc.RecordDeferred("client", "license.validate.ok", "k1", nil)
	svc.RecordDeferred("client", "license.validate.ok", "k2", nil)
	if _, err := svc.Record("admin", "admin.action", "", nil); err != nil {
		t.Fatal(err)
	}
	entries, err := svc.Recent(10)
	if err != nil {
		t.Fatal(err)
	}
	// Recent is DESC: [0]=newest= admin.action, then k2, k1
	if len(entries) != 3 {
		t.Fatalf("len=%d", len(entries))
	}
	if entries[0].Action != "admin.action" || entries[1].Subject != "k2" || entries[2].Subject != "k1" {
		t.Fatalf("order: %s / %s / %s", entries[0].Action, entries[1].Subject, entries[2].Subject)
	}
	ok, _, _ := svc.Verify()
	if !ok {
		t.Fatal("chain must verify after drain")
	}
}

// Recent clamps to1..500.
func TestRecentClamp(t *testing.T) {
	svc := newSvc(t)
	if _, err := svc.Record("a", "x", "", nil); err != nil {
		t.Fatal(err)
	}
	if got, _ := svc.Recent(0); len(got) != 1 {
		t.Fatalf("clamp low: %d", len(got))
	}
	if got, _ := svc.Recent(9999); len(got) != 1 {
		t.Fatalf("clamp high: %d", len(got))
	}
}

// New fails closed without a key.
func TestKeyRequired(t *testing.T) {
	path := filepath.Join(t.TempDir(), "x.db")
	sdb, err := db.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer sdb.Close()
	if err := db.Migrate(sdb); err != nil {
		t.Fatal(err)
	}
	if _, err := New(sdb, ""); err == nil {
		t.Fatal("missing key must fail")
	}
	if _, err := New(sdb, "zz"); err == nil {
		t.Fatal("non-hex key must fail")
	}
}
