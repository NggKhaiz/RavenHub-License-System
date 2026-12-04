// Package db — SQLite access for the FoxForge Go server.
// Same schema, pragmas and fail-closed migration as server/src/db/index.js.
package db

import (
	"database/sql"
	"errors"
	"fmt"

	_ "github.com/mattn/go-sqlite3"
)

// Open opens the SQLite database with the Node-equivalent pragmas:
// WAL, synchronous=NORMAL, foreign_keys=ON, mmap 256MB, cache 16MB.
func Open(path string) (*sql.DB, error) {
	dsn := fmt.Sprintf("file:%s?_busy_timeout=100&_journal_mode=WAL&_synchronous=NORMAL&_foreign_keys=on", path)
	sdb, err := sql.Open("sqlite3", dsn)
	if err != nil {
		return nil, err
	}
	// single writer connection — matches better-sqlite3 serialized access
	sdb.SetMaxOpenConns(1)
	pragmas := []string{
		"PRAGMA journal_mode = WAL",
		"PRAGMA synchronous = NORMAL",
		"PRAGMA foreign_keys = ON",
		"PRAGMA mmap_size = 268435456",
		"PRAGMA cache_size = -16000",
	}
	for _, p := range pragmas {
		if _, err := sdb.Exec(p); err != nil {
			sdb.Close()
			return nil, fmt.Errorf("[db] %s: %w", p, err)
		}
	}
	return sdb, nil
}

// SCHEMA is the Node SCHEMA verbatim (the duplicated idx_builds_status
// line from the Node source is collapsed — IF NOT EXISTS made it a no-op).
const SCHEMA = `
CREATE TABLE IF NOT EXISTS apps (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  slug           TEXT    NOT NULL UNIQUE,
  name           TEXT    NOT NULL,
  status         TEXT    NOT NULL DEFAULT 'active',
  key_prefix     TEXT    NOT NULL,
  key_check_salt BLOB    NOT NULL,
  hwid_salt      BLOB    NOT NULL,
  sign_priv      TEXT    NOT NULL,
  sign_pub       TEXT    NOT NULL,
  created_at     INTEGER NOT NULL,
  default_devices INTEGER  NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS licenses (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id           INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  key              TEXT    NOT NULL,
  expiry_type      TEXT    NOT NULL,
  expires_at       INTEGER NOT NULL,
  max_devices      INTEGER NOT NULL,
  hwids            TEXT    NOT NULL DEFAULT '[]',
  status           TEXT    NOT NULL DEFAULT 'active',
  note             TEXT    NOT NULL DEFAULT '',
  created_at       INTEGER NOT NULL,
  last_validated_at INTEGER,
  validation_count INTEGER NOT NULL DEFAULT 0,
  UNIQUE (app_id, key)
);

CREATE TABLE IF NOT EXISTS customers (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT    NOT NULL,
  email      TEXT    NOT NULL DEFAULT '',
  company    TEXT    NOT NULL DEFAULT '',
  status     TEXT    NOT NULL DEFAULT 'lead',
  notes      TEXT    NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_customers_status ON customers(status, created_at);

CREATE TABLE IF NOT EXISTS deals (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id  INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  title        TEXT    NOT NULL,
  amount_cents INTEGER NOT NULL DEFAULT 0,
  currency     TEXT    NOT NULL DEFAULT 'USD',
  status       TEXT    NOT NULL DEFAULT 'open',
  created_at   INTEGER NOT NULL,
  closed_at    INTEGER
);
CREATE INDEX IF NOT EXISTS idx_deals_status ON deals(status, created_at);
CREATE INDEX IF NOT EXISTS idx_deals_customer ON deals(customer_id);

CREATE TABLE IF NOT EXISTS admins (
  username     TEXT PRIMARY KEY,
  password_hash TEXT   NOT NULL,
  totp_secret  TEXT,
  totp_enabled INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS nonces (
  nonce      TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_nonces_created ON nonces(created_at);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id_hash    TEXT PRIMARY KEY,
  username   TEXT    NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked    INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS audit (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  ts        INTEGER NOT NULL,
  actor     TEXT    NOT NULL,
  action    TEXT    NOT NULL,
  subject   TEXT    NOT NULL DEFAULT '',
  detail    TEXT    NOT NULL DEFAULT '{}',
  prev_hash TEXT    NOT NULL,
  hash      TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS fed_nodes (
  id           TEXT PRIMARY KEY,
  app_id       INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  name         TEXT NOT NULL DEFAULT '',
  secret       TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  last_seen_at INTEGER
);

CREATE TABLE IF NOT EXISTS builds (
  id          TEXT PRIMARY KEY,
  slug        TEXT NOT NULL,
  lang        TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending',
  error       TEXT NOT NULL DEFAULT '',
  artifact    TEXT NOT NULL DEFAULT '',
  src_path    TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL,
  started_at  INTEGER,
  finished_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_builds_status ON builds(status, created_at);
CREATE INDEX IF NOT EXISTS idx_audit_ts_action ON audit(ts, action);
CREATE INDEX IF NOT EXISTS idx_licenses_status_expiry ON licenses(status, expires_at);

CREATE TABLE IF NOT EXISTS fed_state (
  slug       TEXT PRIMARY KEY,
  cursor     INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
`

// Migrate applies the schema and the additive customer_id migration.
func Migrate(sdb *sql.DB) error {
	if _, err := sdb.Exec(SCHEMA); err != nil {
		return fmt.Errorf("[db] schema: %w", err)
	}
	cols, err := sdb.Query("PRAGMA table_info(licenses)")
	if err != nil {
		return err
	}
	hasCustomerID := false
	for cols.Next() {
		// PRAGMA table_info columns: cid, name, type, notnull, dflt_value, pk
		var cid, notnull, pk int
		var name, ctype string
		var dflt sql.NullString
		if err := cols.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk); err != nil {
			cols.Close()
			return err
		}
		if name == "customer_id" {
			hasCustomerID = true
		}
	}
	cols.Close()
	if !hasCustomerID {
		if _, err := sdb.Exec("ALTER TABLE licenses ADD COLUMN customer_id INTEGER"); err != nil {
			return fmt.Errorf("[db] migrate customer_id: %w", err)
		}
	}
	return nil
}

// Tx runs fn inside BEGIN/COMMIT — mutation + audit commit or roll back
// together (the Node db.tx contract, BUG-027).
func Tx(sdb *sql.DB, fn func(tx *sql.Tx) error) error {
	tx, err := sdb.Begin()
	if err != nil {
		return err
	}
	if err := fn(tx); err != nil {
		if rbErr := tx.Rollback(); rbErr != nil && !errors.Is(rbErr, sql.ErrTxDone) {
			return fmt.Errorf("%w (rollback: %v)", err, rbErr)
		}
		return err
	}
	return tx.Commit()
}
