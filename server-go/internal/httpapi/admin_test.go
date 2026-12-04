package httpapi

import (
	"encoding/json"
	"strconv"
	"strings"
	"testing"

	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/ffecdsa"
	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/ffkey"
)

// bootstrapToken — create the first admin and return its JWT.
func bootstrapToken(t *testing.T, s *Server) string {
	t.Helper()
	rec := do(t, s, "POST", "/api/auth/bootstrap",
		`{"username":"boss","password":"Super-Secret-77321!"}`, nil)
	if rec.Code != 200 {
		t.Fatalf("bootstrap %d: %s", rec.Code, rec.Body.String())
	}
	return decode(t, rec)["token"].(string)
}

// Full slice3 flow: apps → keys → simple validate → policy errors →
// status/reset → public-key/bundle-config, with JWT + audit assertions.
func TestAppsKeysValidateFlow(t *testing.T) {
	s := newAuthServer(t)
	token := bootstrapToken(t, s)
	auth := map[string]string{"Authorization": "Bearer " + token}

	// unauthenticated admin →401
	if rec := do(t, s, "GET", "/api/apps", "", nil); rec.Code != 401 {
		t.Fatalf("no-token apps %d", rec.Code)
	}

	// create app (slug derived from name)
	rec := do(t, s, "POST", "/api/apps", `{"name":"Demo App","defaultDevices":2}`, auth)
	if rec.Code != 200 {
		t.Fatalf("create app %d: %s", rec.Code, rec.Body.String())
	}
	body := decode(t, rec)
	if body["slug"] != "demo-app" {
		t.Fatalf("slug %v", body["slug"])
	}
	// defaultDevices must persist (device-slot budget for issued keys)
	rec = do(t, s, "GET", "/api/apps", "", auth)
	apps := decode(t, rec)["apps"].([]any)
	if apps[0].(map[string]any)["default_devices"] != float64(2) {
		t.Fatalf("default_devices %v", apps[0].(map[string]any)["default_devices"])
	}

	// duplicate slug →400 INVALID_FORMAT
	rec = do(t, s, "POST", "/api/apps", `{"name":"Other","slug":"demo-app"}`, auth)
	if rec.Code != 400 || !strings.Contains(rec.Body.String(), "INVALID_FORMAT") {
		t.Fatalf("dup slug %d: %s", rec.Code, rec.Body.String())
	}
	// invalid name/slug/devices →400
	for _, bad := range []string{
		`{"name":"  "}`,
		`{"name":"x","slug":"Bad_Slug"}`,
		`{"name":"x","defaultDevices":0}`,
	} {
		if rec := do(t, s, "POST", "/api/apps", bad, auth); rec.Code != 400 {
			t.Fatalf("%s → %d", bad, rec.Code)
		}
	}

	// list
	rec = do(t, s, "GET", "/api/apps", "", auth)
	if rec.Code != 200 || len(decode(t, rec)["apps"].([]any)) != 1 {
		t.Fatalf("list apps %d %s", rec.Code, rec.Body.String())
	}

	// bundle-config (salts hex + pub, JWT required)
	rec = do(t, s, "GET", "/api/apps/demo-app/bundle-config", "", auth)
	if rec.Code != 200 {
		t.Fatalf("bundle-config %d: %s", rec.Code, rec.Body.String())
	}
	cfg := decode(t, rec)
	if cfg["v"] != float64(1) || cfg["keyPrefix"] != "FOX" {
		t.Fatalf("cfg %v", cfg)
	}
	if cs, _ := cfg["checkSalt"].(string); len(cs) != 64 {
		t.Fatalf("checkSalt %v", cfg["checkSalt"])
	}
	if !strings.Contains(cfg["publicKey"].(string), "PUBLIC KEY") {
		t.Fatalf("pubkey %v", cfg["publicKey"])
	}
	// missing app →404
	if rec := do(t, s, "GET", "/api/apps/nope/bundle-config", "", auth); rec.Code != 404 {
		t.Fatalf("missing bundle %d", rec.Code)
	}

	// issue2 keys
	rec = do(t, s, "POST", "/api/keys/generate",
		`{"slug":"demo-app","expiry":"daily","count":2,"note":"n1"}`, auth)
	if rec.Code != 200 {
		t.Fatalf("issue %d: %s", rec.Code, rec.Body.String())
	}
	created := decode(t, rec)["created"].([]any)
	if len(created) != 2 {
		t.Fatalf("created %d", len(created))
	}
	k0 := created[0].(map[string]any)
	key0 := k0["key"].(string)
	if !strings.HasPrefix(key0, "FOX-") {
		t.Fatalf("key %q", key0)
	}
	if k0["expiry_type"] != "daily" {
		t.Fatalf("expiry %v", k0["expiry_type"])
	}
	key1 := created[1].(map[string]any)["key"].(string)
	id0 := int64(k0["id"].(float64))

	// unknown app / bad expiry →400
	if rec := do(t, s, "POST", "/api/keys/generate", `{"slug":"nope","expiry":"daily"}`, auth); rec.Code != 400 {
		t.Fatalf("unknown app %d", rec.Code)
	}
	if rec := do(t, s, "POST", "/api/keys/generate", `{"slug":"demo-app","expiry":"never"}`, auth); rec.Code != 400 {
		t.Fatalf("bad expiry %d", rec.Code)
	}

	// list keys
	rec = do(t, s, "GET", "/api/keys?app=demo-app", "", auth)
	if rec.Code != 200 || len(decode(t, rec)["keys"].([]any)) != 2 {
		t.Fatalf("keys list %d %s", rec.Code, rec.Body.String())
	}

	// ── simple validate ──
	hwid1 := strings.Repeat("ab", 32)
	hwid2 := strings.Repeat("cd", 32)
	hwid3 := strings.Repeat("ef", 32)
	vbody, _ := json.Marshal(map[string]string{"slug": "demo-app", "key": key0, "hwid": hwid1})
	rec = do(t, s, "POST", "/api/v1/validate", string(vbody), nil)
	if rec.Code != 200 {
		t.Fatalf("validate %d: %s", rec.Code, rec.Body.String())
	}
	res := decode(t, rec)
	if res["valid"] != true {
		t.Fatalf("valid %v", res["valid"])
	}
	// signature verifies against the app pubkey (BUG-006 payload shape)
	payload := res["payload"].(map[string]any)
	sig := res["signature"].(string)
	pub := res["pub"].(string)
	// json numbers arrive as float64 — rebuild payload as Go-native for verify
	native := map[string]any{}
	for k, v := range payload {
		native[k] = v
	}
	// exp/iat/ttlHours/v must be whole numbers; canonical uses int path for
	// whole float64s — float64(168) marshals as168 ✓
	if !ffecdsa.Verify(pub, ffecdsa.PurposeLicenseRes, native, sig) {
		t.Fatalf("signature must verify: payload=%v", native)
	}
	if payload["app"] != "demo-app" || payload["hwid"] != hwid1 {
		t.Fatalf("payload %v", payload)
	}

	// legacy path + second device (max_devices=2 → ok)
	if rec := do(t, s, "POST", "/api/validate", string(vbody), nil); rec.Code != 200 {
		t.Fatalf("legacy validate %d", rec.Code)
	}
	// second issued key validates independently (fresh license row)
	vkey1, _ := json.Marshal(map[string]string{"slug": "demo-app", "key": key1, "hwid": hwid1})
	if rec := do(t, s, "POST", "/api/v1/validate", string(vkey1), nil); rec.Code != 200 {
		t.Fatalf("key1 validate %d: %s", rec.Code, rec.Body.String())
	}
	vbody2, _ := json.Marshal(map[string]string{"slug": "demo-app", "key": key0, "hwid": hwid2})
	if rec := do(t, s, "POST", "/api/v1/validate", string(vbody2), nil); rec.Code != 200 {
		t.Fatalf("device2 %d: %s", rec.Code, rec.Body.String())
	}
	// third device → DEVICE_LIMIT
	vbody3, _ := json.Marshal(map[string]string{"slug": "demo-app", "key": key0, "hwid": hwid3})
	if rec := do(t, s, "POST", "/api/v1/validate", string(vbody3), nil); rec.Code != 400 ||
		!strings.Contains(rec.Body.String(), "DEVICE_LIMIT") {
		t.Fatalf("device3 %d: %s", rec.Code, rec.Body.String())
	}

	// wrong key shapes
	badHwid := strings.Repeat("AB", 32) // uppercase → invalid (Node parity)
	vbad, _ := json.Marshal(map[string]string{"slug": "demo-app", "key": key0, "hwid": badHwid})
	if rec := do(t, s, "POST", "/api/v1/validate", string(vbad), nil); rec.Code != 400 ||
		!strings.Contains(rec.Body.String(), "INVALID_FORMAT") {
		t.Fatalf("upper hwid %d: %s", rec.Code, rec.Body.String())
	}
	// structurally fine key, wrong checksum → HMAC_CHECK_FAILED
	vhmac, _ := json.Marshal(map[string]string{"slug": "demo-app",
		"key": "FOX-0123456789ABCDEF-ABCD1234", "hwid": hwid1})
	if rec := do(t, s, "POST", "/api/v1/validate", string(vhmac), nil); rec.Code != 400 ||
		!strings.Contains(rec.Body.String(), "HMAC_CHECK_FAILED") {
		t.Fatalf("hmac %d: %s", rec.Code, rec.Body.String())
	}
	// valid format, unknown key → INVALID_KEY
	vunk, _ := json.Marshal(map[string]string{"slug": "demo-app",
		"key": unknownKey(t, s, "demo-app"), "hwid": hwid1})
	if rec := do(t, s, "POST", "/api/v1/validate", string(vunk), nil); rec.Code != 400 ||
		!strings.Contains(rec.Body.String(), "INVALID_KEY") {
		t.Fatalf("unknown key %d: %s", rec.Code, rec.Body.String())
	}
	// unknown app →400
	vapp, _ := json.Marshal(map[string]string{"slug": "nope", "key": key0, "hwid": hwid1})
	if rec := do(t, s, "POST", "/api/v1/validate", string(vapp), nil); rec.Code != 400 {
		t.Fatalf("unknown app validate %d", rec.Code)
	}

	// ── status → suspended → LICENSE_SUSPENDED ──
	if rec := do(t, s, "POST", "/api/keys/generate",
		`{"slug":"demo-app","expiry":"monthly","count":1}`, auth); rec.Code != 200 {
		t.Fatal("issue second batch")
	}
	rec = do(t, s, "POST", "/api/keys/generate",
		`{"slug":"demo-app","expiry":"monthly","count":1}`, auth)
	created2 := decode(t, rec)["created"].([]any)
	key2 := created2[0].(map[string]any)["key"].(string)
	id2 := int64(created2[0].(map[string]any)["id"].(float64))

	if rec := do(t, s, "POST", "/api/keys/"+itoa64(id0)+"/status", `{"status":"bogus"}`, auth); rec.Code != 400 {
		t.Fatalf("bogus status %d", rec.Code)
	}
	if rec := do(t, s, "POST", "/api/keys/999999/status", `{"status":"revoked"}`, auth); rec.Code != 404 {
		t.Fatalf("missing status %d", rec.Code)
	}
	if rec := do(t, s, "POST", "/api/keys/"+itoa64(id2)+"/status", `{"status":"suspended"}`, auth); rec.Code != 200 {
		t.Fatalf("suspend %d: %s", rec.Code, rec.Body.String())
	}
	vsusp, _ := json.Marshal(map[string]string{"slug": "demo-app", "key": key2, "hwid": hwid1})
	if rec := do(t, s, "POST", "/api/v1/validate", string(vsusp), nil); rec.Code != 400 ||
		!strings.Contains(rec.Body.String(), "LICENSE_SUSPENDED") {
		t.Fatalf("suspended %d: %s", rec.Code, rec.Body.String())
	}

	// ── reset-hwid frees slots ──
	if rec := do(t, s, "POST", "/api/keys/"+itoa64(id0)+"/reset-hwid", `{}`, auth); rec.Code != 200 {
		t.Fatalf("reset %d: %s", rec.Code, rec.Body.String())
	}
	if rec := do(t, s, "POST", "/api/v1/validate", string(vbody3), nil); rec.Code != 200 {
		t.Fatalf("after reset device3 %d: %s", rec.Code, rec.Body.String())
	}
	if rec := do(t, s, "POST", "/api/keys/999999/reset-hwid", `{}`, auth); rec.Code != 404 {
		t.Fatalf("missing reset %d", rec.Code)
	}

	// ── public key ──
	rec = do(t, s, "GET", "/api/v1/public-key/demo-app", "", nil)
	if rec.Code != 200 {
		t.Fatalf("public-key %d", rec.Code)
	}
	pk := decode(t, rec)
	if pk["slug"] != "demo-app" || pk["algo"] != "ECDSA prime256v1 SHA256" || pk["v"] != float64(1) {
		t.Fatalf("pk %v", pk)
	}
	if rec := do(t, s, "GET", "/api/v1/public-key/nope", "", nil); rec.Code != 404 {
		t.Fatalf("missing public-key %d", rec.Code)
	}

	// method parity: wrong method →404
	if rec := do(t, s, "POST", "/api/apps", `{}`, nil); rec.Code != 401 {
		t.Fatalf("apps POST no token %d", rec.Code) // rate/JWT first (Node: JWT guard)
	}
}

// unknownKey — structurally valid key (correct HMAC) that was never
// issued → the DB lookup must reject it with INVALID_KEY.
func unknownKey(t *testing.T, s *Server, slug string) string {
	t.Helper()
	app, err := s.Lic.GetAppBySlug(slug)
	if err != nil || app == nil {
		t.Fatalf("app %v %v", app, err)
	}
	key, _, _, err := ffkey.Generate(app.KeyPrefix, app.KeyCheckSalt)
	if err != nil {
		t.Fatal(err)
	}
	return key
}

func itoa64(v int64) string { return strconv.FormatInt(v, 10) }
