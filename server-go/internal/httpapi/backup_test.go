package httpapi

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// decodeBundle — GET /api/backup → bundle map.
func decodeBundle(t *testing.T, s *Server, token string) map[string]any {
	t.Helper()
	rec := do(t, s, "GET", "/api/backup", "", map[string]string{"Authorization": "Bearer " + token})
	if rec.Code != 200 {
		t.Fatalf("backup %d: %s", rec.Code, rec.Body.String())
	}
	return decode(t, rec)
}

// TestBackupRestoreRoundtrip — backup → restore same bundle → server keeps
// serving, restore.apply lands in the audit trail, secrets pair synthesized.
func TestBackupRestoreRoundtrip(t *testing.T) {
	s := newAuthServer(t)
	token := bootstrapToken(t, s)
	auth := map[string]string{"Authorization": "Bearer " + token}
	// seed an app so we can prove the db survives the swap
	if rec := do(t, s, "POST", "/api/apps", `{"name":"BK","slug":"bk-app"}`, auth); rec.Code != 200 {
		t.Fatalf("seed app %d", rec.Code)
	}
	// a build artifact on disk
	buildsDir := filepath.Join(s.Cfg.DataDir, "builds")
	if err := os.MkdirAll(buildsDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(buildsDir, "a.txt"), []byte("artifact"), 0o600); err != nil {
		t.Fatal(err)
	}

	b := decodeBundle(t, s, token)
	if b["v"] != float64(1) || b["app"] != "foxforge" {
		t.Fatalf("bundle shape %v", b)
	}
	files := b["files"].(map[string]any)
	for _, n := range []string{"db", "secrets", "master", "builds/a.txt"} {
		if _, ok := files[n]; !ok {
			t.Fatalf("missing component %s", n)
		}
	}

	// restore the same bundle
	raw, err := json.Marshal(map[string]any{"bundle": b})
	if err != nil {
		t.Fatal(err)
	}
	rec := do(t, s, "POST", "/api/restore", string(raw), auth)
	if rec.Code != 200 {
		t.Fatalf("restore %d: %s", rec.Code, rec.Body.String())
	}
	if res := decode(t, rec); res["ok"] != true || res["restarting"] != true {
		t.Fatalf("restore result %v", res)
	}

	// server still serves from the swapped db
	if rec := do(t, s, "GET", "/api/apps", "", auth); rec.Code != 200 {
		t.Fatalf("post-restore apps %d", rec.Code)
	}
	// restore.apply inside the (restored) audit trail
	var n int
	if err := s.DB.QueryRow("SELECT COUNT(*) FROM audit WHERE action='restore.apply'").Scan(&n); err != nil || n != 1 {
		// breadcrumbs for CI-only debugging
		if fi, e := os.Stat(s.Cfg.DBPath); e == nil {
			t.Logf("dbPath=%s size=%d", s.Cfg.DBPath, fi.Size())
		} else {
			t.Logf("dbPath=%s MISSING: %v", s.Cfg.DBPath, e)
		}
		t.Logf("dbPath=%s err=%v", s.Cfg.DBPath, err)
		t.Fatalf("restore.apply rows=%d err=%v", n, err)
	}
	// build artifact survived
	got, err := os.ReadFile(filepath.Join(s.Cfg.DataDir, "builds", "a.txt"))
	if err != nil || string(got) != "artifact" {
		t.Fatalf("build artifact %q %v", got, err)
	}
}

// TestRestoreRejectsTamperedBundle — checksum flip →400, live untouched.
func TestRestoreRejectsTamperedBundle(t *testing.T) {
	s := newAuthServer(t)
	token := bootstrapToken(t, s)
	auth := map[string]string{"Authorization": "Bearer " + token}
	if rec := do(t, s, "POST", "/api/apps", `{"name":"T","slug":"tam-app"}`, auth); rec.Code != 200 {
		t.Fatalf("seed %d", rec.Code)
	}
	b := decodeBundle(t, s, token)
	files := b["files"].(map[string]any)
	dbMeta := files["db"].(map[string]any)
	dbMeta["sha256"] = strings.Repeat("0", 64)
	raw, _ := json.Marshal(map[string]any{"bundle": b})
	if rec := do(t, s, "POST", "/api/restore", string(raw), auth); rec.Code != 400 {
		t.Fatalf("tampered %d", rec.Code)
	}
	// live db untouched
	if rec := do(t, s, "GET", "/api/apps", "", auth); rec.Code != 200 {
		t.Fatalf("live after reject %d", rec.Code)
	}
}

// TestRestoreRejectsMixedInstance — A's db + B's secrets → chain mismatch.
func TestRestoreRejectsMixedInstance(t *testing.T) {
	s := newAuthServer(t)
	token := bootstrapToken(t, s)
	bundle := decodeBundle(t, s, token)

	// foreign instance's secrets pair (different jwtSecret) + its own master
	master := make([]byte, 32)
	for i := range master {
		master[i] = byte(i + 1)
	}
	sealed, err := sealSecretsV2(master, []byte(`{"jwtSecret":"`+strings.Repeat("ee", 32)+`"}`))
	if err != nil {
		t.Fatal(err)
	}
	files := bundle["files"].(map[string]any)
	files["secrets"] = map[string]any{
		"b64": mustGzipB64(t, sealed), "sha256": sha256hex(sealed), "size": len(sealed),
	}
	files["master"] = map[string]any{
		"b64": mustGzipB64(t, master), "sha256": sha256hex(master), "size": len(master),
	}

	raw, _ := json.Marshal(map[string]any{"bundle": bundle})
	rec := do(t, s, "POST", "/api/restore", string(raw), map[string]string{"Authorization": "Bearer " + token})
	if rec.Code != 400 {
		t.Fatalf("mixed instance %d: %s", rec.Code, rec.Body.String())
	}
	// HTTP body only carries the code (Node parity) — assert the mismatch
	// via the in-process debug slot instead of the response text.
	if dbg, _ := lastRestoreDebug.Load().(string); !strings.Contains(dbg, "chain mismatch") {
		t.Fatalf("expected chain mismatch, got debug=%q body=%s", dbg, rec.Body.String())
	}
}

// mustGzipB64 — test helper wrapping gzipB64.
func mustGzipB64(t *testing.T, raw []byte) string {
	t.Helper()
	g, err := gzipB64(raw)
	if err != nil {
		t.Fatal(err)
	}
	return g
}

// TestRestoreRejectsShapeErrors — missing component + illegal file name.
func TestRestoreRejectsShapeErrors(t *testing.T) {
	s := newAuthServer(t)
	token := bootstrapToken(t, s)
	auth := map[string]string{"Authorization": "Bearer " + token}
	b := decodeBundle(t, s, token)
	files := b["files"].(map[string]any)
	delete(files, "secrets")
	raw, _ := json.Marshal(map[string]any{"bundle": b})
	if rec := do(t, s, "POST", "/api/restore", string(raw), auth); rec.Code != 400 {
		t.Fatalf("missing secrets %d", rec.Code)
	}

	b = decodeBundle(t, s, token)
	files = b["files"].(map[string]any)
	files["builds/../../evil"] = files["db"] // path traversal attempt
	raw, _ = json.Marshal(map[string]any{"bundle": b})
	if rec := do(t, s, "POST", "/api/restore", string(raw), auth); rec.Code != 400 {
		t.Fatalf("illegal name %d", rec.Code)
	}
}
