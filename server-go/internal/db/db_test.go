package db

import (
	"database/sql"
	"errors"
	"path/filepath"
	"testing"
)

// Migrate creates every table + the additive customer_id column; a second
// run is a no-op (IF NOT EXISTS), like Node.
func TestMigrateIdempotent(t *testing.T) {
	path := filepath.Join(t.TempDir(), "x.db")
	sdb, err := Open(path)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	defer sdb.Close()
	if err := Migrate(sdb); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	if err := Migrate(sdb); err != nil {
		t.Fatalf("re-migrate: %v", err)
	}
	var n int
	if err := sdb.QueryRow("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN ('apps','licenses','customers','deals','admins','nonces','refresh_tokens','audit','settings','fed_nodes','builds','fed_state')").Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 12 {
		t.Fatalf("expected12 core tables, got %d", n)
	}
	// customer_id exists after migration
	var cols int
	if err := sdb.QueryRow("SELECT COUNT(*) FROM pragma_table_info('licenses') WHERE name='customer_id'").Scan(&cols); err != nil {
		t.Fatal(err)
	}
	if cols != 1 {
		t.Fatal("licenses.customer_id missing")
	}
	// Phase5 hot indexes exist
	var idx int
	if err := sdb.QueryRow("SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name IN ('idx_audit_ts_action','idx_licenses_status_expiry')").Scan(&idx); err != nil {
		t.Fatal(err)
	}
	if idx != 2 {
		t.Fatalf("hot indexes missing (%d)", idx)
	}
}

// Tx commits on success, rolls back on error (BUG-027 contract:
// mutation + audit row commit or roll back together).
func TestTxCommitAndRollback(t *testing.T) {
	path := filepath.Join(t.TempDir(), "x.db")
	sdb, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer sdb.Close()
	if err := Migrate(sdb); err != nil {
		t.Fatal(err)
	}

	// commit path
	if err := Tx(sdb, func(tx *sql.Tx) error {
		_, err := tx.Exec("INSERT INTO customers (name, email, company, status, notes, created_at, updated_at) VALUES ('a','','','lead','',1,1)")
		return err
	}); err != nil {
		t.Fatalf("commit tx: %v", err)
	}
	var n int
	if err := sdb.QueryRow("SELECT COUNT(*) FROM customers").Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 1 {
		t.Fatalf("committed row missing (n=%d)", n)
	}

	// rollback path
	boom := errors.New("boom")
	if err := Tx(sdb, func(tx *sql.Tx) error {
		if _, err := tx.Exec("INSERT INTO customers (name, email, company, status, notes, created_at, updated_at) VALUES ('b','','','lead','',1,1)"); err != nil {
			return err
		}
		return boom
	}); !errors.Is(err, boom) {
		t.Fatalf("want boom wrapped, got %v", err)
	}
	if err := sdb.QueryRow("SELECT COUNT(*) FROM customers").Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 1 {
		t.Fatalf("rollback failed (n=%d)", n)
	}
}
