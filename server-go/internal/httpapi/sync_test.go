package httpapi

import (
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/config"
	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/db"
	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/ffecdsa"
	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/fedsync"
)

// newModeServer — like newAuthServer but with mode + fed overrides.
func newModeServer(t *testing.T, mode string, fed config.Fed) *Server {
	t.Helper()
	t.Setenv("TRUST_PROXY", "")
	t.Setenv("NODE_ENV", "test")
	priv, pub, err := ffecdsa.GenerateSigningKeys()
	if err != nil {
		t.Fatal(err)
	}
	cfg := &config.Config{
		Root:          mustAbs(t, "../../.."),
		Mode:          mode,
		Env:           "test",
		AuditKey:      deriveAuditKeyHex(strings.Repeat("cd", 32)), // production invariant: HKDF(jwtSecret)
		JWTSecret:     strings.Repeat("cd", 32),
		SessionPepper: "pepper-test",
		Fed:           fed,
		Identity:      &config.Identity{PrivateKeyPem: priv, PublicKeyPem: pub},
		Limits: config.Limits{
			RateGlobalPerMin:   1_000_000,
			RateIpPerMin:       1_000_000,
			RateAuthPerMin:     1_000_000,
			RateValidatePerMin: 1_000_000,
			RateFedPerMin:      1_000_000,
			JWTTTLsec:          900,
			RefreshTTLsec:      604800,
			JSONBodyBytes:      65536,
		},
	}
	dbPath := filepath.Join(t.TempDir(), "x.db")
	cfg.DBPath = dbPath
	cfg.DataDir = filepath.Dir(dbPath)
	sdb, err := db.Open(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Migrate(sdb); err != nil {
		t.Fatal(err)
	}
	s, err := New(cfg, sdb)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		s.Stop()
		sdb.Close()
	})
	return s
}

// TestNodeSyncFlow — MODE=node client pulls from an in-process central:
// first sync materializes app+license, second is a no-op, hwids merge
// keeps local bindings (BUG-016), sync route is JWT-guarded.
func TestNodeSyncFlow(t *testing.T) {
	// central: app + key + fed node
	central := newAuthServer(t)
	ctrToken := bootstrapToken(t, central)
	ctrAuth := map[string]string{"Authorization": "Bearer " + ctrToken}
	if rec := do(t, central, "POST", "/api/apps", `{"name":"Sync App","slug":"sync-app"}`, ctrAuth); rec.Code != 200 {
		t.Fatalf("central app %d", rec.Code)
	}
	rec := do(t, central, "POST", "/api/keys/generate",
		`{"slug":"sync-app","expiry":"monthly","count":1}`, ctrAuth)
	if rec.Code != 200 {
		t.Fatalf("central issue %d", rec.Code)
	}
	centralKey := decode(t, rec)["created"].([]any)[0].(map[string]any)["key"].(string)
	// prove the issued key validates on central before syncing it out
	if rec := do(t, central, "POST", "/api/v1/validate",
		`{"slug":"sync-app","key":"`+centralKey+`","hwid":"`+strings.Repeat("cd", 32)+`"}`, nil); rec.Code != 200 {
		t.Fatalf("central precheck %d: %s", rec.Code, rec.Body.String())
	}
	rec = do(t, central, "POST", "/api/federation/nodes",
		`{"slug":"sync-app","name":"n1"}`, ctrAuth)
	if rec.Code != 201 {
		t.Fatalf("central node %d", rec.Code)
	}
	nodeID := decode(t, rec)["id"].(string)
	secret := decode(t, rec)["secret"].(string)

	// wrap central in httptest (Server implements http.Handler)
	ts := httptest.NewServer(central)
	defer ts.Close()

	// node server (MODE=node) pointed at central
	node := newModeServer(t, "node", config.Fed{
		CentralURL: ts.URL,
		NodeID:     nodeID,
		Secret:     secret,
		Slug:       "sync-app",
	})
	nodeToken := bootstrapToken(t, node)
	nodeAuth := map[string]string{"Authorization": "Bearer " + nodeToken}

	// sync route requires JWT
	if rec := do(t, node, "POST", "/api/sync", "", nil); rec.Code != 401 {
		t.Fatalf("sync no token %d", rec.Code)
	}

	// first sync → pulls the license + app material
	rec = do(t, node, "POST", "/api/sync", "", nodeAuth)
	if rec.Code != 200 {
		t.Fatalf("sync1 %d: %s", rec.Code, rec.Body.String())
	}
	res := decode(t, rec)
	if res["ok"] != true || res["synced"] != float64(1) || res["batches"] != float64(1) {
		t.Fatalf("sync1 result %v", res)
	}
	// license landed on the node
	var n int
	if err := node.DB.QueryRow("SELECT COUNT(*) FROM licenses").Scan(&n); err != nil || n != 1 {
		t.Fatalf("node licenses %d err %v", n, err)
	}
	// app salts materialized (precheck must work locally)
	var slug string
	if err := node.DB.QueryRow("SELECT slug FROM apps").Scan(&slug); err != nil || slug != "sync-app" {
		t.Fatalf("node app %q %v", slug, err)
	}

	// second sync → cursor advanced, nothing new
	rec = do(t, node, "POST", "/api/sync", "", nodeAuth)
	if rec.Code != 200 {
		t.Fatalf("sync2 %d", rec.Code)
	}
	if res := decode(t, rec); res["synced"] != float64(0) || res["ok"] != true {
		t.Fatalf("sync2 result %v", res)
	}

	// local hwid binding must survive a later central pull (BUG-016):
	// fake a central-side change (touch note) + local hwid, re-sync
	if _, err := node.DB.Exec(
		"UPDATE licenses SET hwids = ?", `["`+strings.Repeat("ab", 32)+`"]`,
	); err != nil {
		t.Fatal(err)
	}
	// bump cursor to0 to force a re-pull of the same row
	if _, err := node.DB.Exec("UPDATE fed_state SET cursor = 0 WHERE slug = 'sync-app'"); err != nil {
		t.Fatal(err)
	}
	rec = do(t, node, "POST", "/api/sync", "", nodeAuth)
	if rec.Code != 200 || decode(t, rec)["synced"] != float64(1) {
		t.Fatalf("sync3 %d: %s", rec.Code, rec.Body.String())
	}
	var hwids string
	if err := node.DB.QueryRow("SELECT hwids FROM licenses").Scan(&hwids); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(hwids, strings.Repeat("ab", 32)) {
		t.Fatalf("local hwid lost after re-sync: %s", hwids)
	}
}

// TestMergeHwids — union + corrupt-side safety (BUG-016 unit).
func TestMergeHwids(t *testing.T) {
	a := `["aa","bb"]`
	b := `["bb","cc"]`
	if got := fedsync.MergeHwids(a, b); got != `["aa","bb","cc"]` {
		t.Fatalf("union %s", got)
	}
	if got := fedsync.MergeHwids("corrupt", b); got != b {
		t.Fatalf("local corrupt → central %s", got)
	}
	if got := fedsync.MergeHwids(a, "not-json"); got != a {
		t.Fatalf("central corrupt → local %s", got)
	}
	if got := fedsync.MergeHwids("x", "y"); got != "[]" {
		t.Fatalf("both corrupt %s", got)
	}
}
