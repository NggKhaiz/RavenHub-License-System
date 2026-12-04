package config

import (
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

// Secrets roundtrip: first Load seals a fresh identity; second Load opens
// the same files and returns the identical jwtSecret (Node parity).
func TestSecretsSealRoundtrip(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("DATA_DIR", dir)
	t.Setenv("DB_PATH", filepath.Join(dir, "x.db"))
	t.Setenv("JWT_SECRET", "")
	t.Setenv("SESSION_PEPPER", "")

	c1, err := Load(true)
	if err != nil {
		t.Fatalf("first load: %v", err)
	}
	if c1.Identity == nil || c1.Identity.PrivateKeyPem == "" {
		t.Fatal("identity not generated")
	}
	if len(c1.JWTSecret) != 64 {
		t.Fatalf("jwtSecret must be32-byte hex, got len %d", len(c1.JWTSecret))
	}
	// auditKey = HKDF(hex-decoded jwtSecret) —64 hex chars
	if len(c1.AuditKey) != 64 {
		t.Fatalf("auditKey must be32-byte hex, got len %d", len(c1.AuditKey))
	}
	if _, err := hex.DecodeString(c1.AuditKey); err != nil {
		t.Fatalf("auditKey not hex: %v", err)
	}

	c2, err := Load(true)
	if err != nil {
		t.Fatalf("second load: %v", err)
	}
	if c2.JWTSecret != c1.JWTSecret {
		t.Fatal("jwtSecret changed across loads")
	}
	if c2.Identity.PrivateKeyPem != c1.Identity.PrivateKeyPem {
		t.Fatal("identity changed across loads")
	}
	// sealed on disk: file must parse as v2 box, not plaintext
	raw, err := os.ReadFile(filepath.Join(dir, "secrets.json"))
	if err != nil {
		t.Fatal(err)
	}
	var box sealedBox
	if err := json.Unmarshal(raw, &box); err != nil || box.V != 2 {
		t.Fatalf("secrets.json not sealed v2 (v=%d err=%v)", box.V, err)
	}
}

// Fail-closed: corrupt master key refuses to boot.
func TestCorruptMasterRefusesBoot(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("DATA_DIR", dir)
	t.Setenv("DB_PATH", filepath.Join(dir, "x.db"))
	if _, err := Load(true); err != nil {
		t.Fatalf("seed load: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, ".ffmaster"), []byte("short"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(true); err == nil {
		t.Fatal("corrupt master must refuse boot")
	}
}

// Env validation fails closed (Node int() contract).
func TestEnvValidation(t *testing.T) {
	t.Setenv("PORT", "not-a-number")
	dir := t.TempDir()
	t.Setenv("DATA_DIR", dir)
	if _, err := Load(false); err == nil {
		t.Fatal("bad PORT must fail")
	}
	t.Setenv("PORT", "5000")
	t.Setenv("MODE", "sideways")
	if _, err := Load(false); err == nil {
		t.Fatal("bad MODE must fail")
	}
	t.Setenv("MODE", "")
}
