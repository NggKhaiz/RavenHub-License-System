package httpapi

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/ffecdsa"
	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/ffproto"
	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/ratelimit"
)

// handshakeSetup — admin + app with2 device slots; returns token/app state.
type hsState struct {
	token string
	auth  map[string]string
	slug  string
	key   string
	hwid  string
}

func handshakeSetup(t *testing.T, s *Server) *hsState {
	t.Helper()
	token := bootstrapToken(t, s)
	auth := map[string]string{"Authorization": "Bearer " + token}
	if rec := do(t, s, "POST", "/api/apps", `{"name":"HS App","slug":"hs-app","defaultDevices":2}`, auth); rec.Code != 200 {
		t.Fatalf("create app %d: %s", rec.Code, rec.Body.String())
	}
	rec := do(t, s, "POST", "/api/keys/generate",
		`{"slug":"hs-app","expiry":"monthly","count":1}`, auth)
	if rec.Code != 200 {
		t.Fatalf("issue %d: %s", rec.Code, rec.Body.String())
	}
	key := decode(t, rec)["created"].([]any)[0].(map[string]any)["key"].(string)
	return &hsState{
		token: token, auth: auth, slug: "hs-app", key: key,
		hwid: strings.Repeat("ab", 32),
	}
}

// TestHandshakeFlow — full FF1 INIT→VERIFY with Go crypto on both sides,
// authSig check, envelope open, single-use nonce replay protection.
func TestHandshakeFlow(t *testing.T) {
	s := newAuthServer(t)
	st := handshakeSetup(t, s)

	// client ephemeral
	client, err := ffproto.GenerateEphemeral()
	if err != nil {
		t.Fatal(err)
	}

	// INIT
	initBody, _ := json.Marshal(map[string]any{
		"slug": st.slug, "clientPub": client.PubB64, "v": 1,
	})
	rec := do(t, s, "POST", "/api/v1/handshake/init", string(initBody), nil)
	if rec.Code != 200 {
		t.Fatalf("init %d: %s", rec.Code, rec.Body.String())
	}
	init := decode(t, rec)
	nonce, _ := init["nonce"].(string)
	serverPub, _ := init["serverPub"].(string)
	authSig, _ := init["authSig"].(string)
	if len(nonce) != 32 || serverPub == "" || authSig == "" {
		t.Fatalf("init shape %v", init)
	}
	// authSig = server identity over transcript (anti key-substitution)
	transcript := map[string]any{
		"cp": client.PubB64, "sp": serverPub, "nonce": nonce, "v": float64(1), "app": st.slug,
	}
	if !ffecdsa.Verify(s.Cfg.Identity.PublicKeyPem, ffecdsa.PurposeHandshakeAuth, transcript, authSig) {
		t.Fatal("authSig must verify against server identity")
	}

	// derive directional keys + seal request
	kC2S, err := client.Derive(serverPub, nonce, "FF1|dir|c2s|"+st.slug, 32)
	if err != nil {
		t.Fatal(err)
	}
	kS2C, err := client.Derive(serverPub, nonce, "FF1|dir|s2c|"+st.slug, 32)
	if err != nil {
		t.Fatal(err)
	}
	reqJSON, _ := json.Marshal(map[string]string{"key": st.key, "hwid": st.hwid})
	box, err := ffproto.Seal(kC2S, reqJSON, "FF1|"+nonce+"|c2s")
	if err != nil {
		t.Fatal(err)
	}
	verifyBody, _ := json.Marshal(map[string]any{"nonce": nonce, "box": box, "v": 1})
	rec = do(t, s, "POST", "/api/v1/handshake/verify", string(verifyBody), nil)
	if rec.Code != 200 {
		t.Fatalf("verify %d: %s", rec.Code, rec.Body.String())
	}
	out := decode(t, rec)
	kid, _ := out["kid"].(string)
	rawBox, ok := out["box"].(map[string]any)
	if !ok || kid == "" {
		t.Fatalf("verify shape %v", out)
	}
	// open response envelope with kS2C
	var respBox ffproto.Box
	respJSON, _ := json.Marshal(rawBox)
	if err := json.Unmarshal(respJSON, &respBox); err != nil {
		t.Fatal(err)
	}
	envJSON, err := ffproto.Open(kS2C, &respBox, "FF1|"+nonce+"|s2c")
	if err != nil {
		t.Fatalf("open response: %v", err)
	}
	var env ffproto.Envelope
	if err := json.Unmarshal(envJSON, &env); err != nil {
		t.Fatal(err)
	}
	app, err := s.Lic.GetAppBySlug(st.slug)
	if err != nil {
		t.Fatal(err)
	}
	payload, err := ffproto.Unpack(app.SignPub, &env, ffecdsa.PurposeLicenseRes, kid)
	if err != nil {
		t.Fatalf("unpack: %v", err)
	}
	if payload["key"] != st.key || payload["hwid"] != st.hwid || payload["app"] != st.slug {
		t.Fatalf("payload %v", payload)
	}

	// single-use: replay → NONCE_REUSED
	rec = do(t, s, "POST", "/api/v1/handshake/verify", string(verifyBody), nil)
	if rec.Code != 400 || !strings.Contains(rec.Body.String(), "NONCE_REUSED") {
		t.Fatalf("replay %d: %s", rec.Code, rec.Body.String())
	}
	// unknown nonce → NONCE_REUSED
	other, _ := json.Marshal(map[string]any{
		"nonce": strings.Repeat("0", 32), "box": box, "v": 1,
	})
	if rec := do(t, s, "POST", "/api/v1/handshake/verify", string(other), nil); rec.Code != 400 ||
		!strings.Contains(rec.Body.String(), "NONCE_REUSED") {
		t.Fatalf("unknown nonce %d: %s", rec.Code, rec.Body.String())
	}
	// bad nonce format → INVALID_FORMAT
	badN, _ := json.Marshal(map[string]any{"nonce": "XYZ", "box": box, "v": 1})
	if rec := do(t, s, "POST", "/api/v1/handshake/verify", string(badN), nil); rec.Code != 400 ||
		!strings.Contains(rec.Body.String(), "INVALID_FORMAT") {
		t.Fatalf("bad nonce %d: %s", rec.Code, rec.Body.String())
	}
	// version pin → ENVELOPE_VERSION (init, no kf cost)
	badV, _ := json.Marshal(map[string]any{"slug": st.slug, "clientPub": client.PubB64, "v": 2})
	if rec := do(t, s, "POST", "/api/v1/handshake/init", string(badV), nil); rec.Code != 400 ||
		!strings.Contains(rec.Body.String(), "ENVELOPE_VERSION") {
		t.Fatalf("bad v %d: %s", rec.Code, rec.Body.String())
	}
	// unknown app → INVALID_FORMAT
	badApp, _ := json.Marshal(map[string]any{"slug": "nope", "clientPub": client.PubB64, "v": 1})
	if rec := do(t, s, "POST", "/api/v1/handshake/init", string(badApp), nil); rec.Code != 400 {
		t.Fatalf("unknown app init %d", rec.Code)
	}
	// hwid is now bound — simple validate sees the device slot consumed
	vbody, _ := json.Marshal(map[string]string{"slug": st.slug, "key": st.key, "hwid": st.hwid})
	if rec := do(t, s, "POST", "/api/v1/validate", string(vbody), nil); rec.Code != 200 {
		t.Fatalf("simple after handshake %d: %s", rec.Code, rec.Body.String())
	}
}

// TestFederationFlow — node admin (JWT,201 secret-once) + HMAC pull +
// revoke + fed rate budget.
func TestFederationFlow(t *testing.T) {
	s := newAuthServer(t)
	st := handshakeSetup(t, s)

	// JWT guard on admin routes
	if rec := do(t, s, "GET", "/api/federation/nodes", "", nil); rec.Code != 401 {
		t.Fatalf("no-token nodes %d", rec.Code)
	}

	// create node →201, secret once
	rec := do(t, s, "POST", "/api/federation/nodes",
		`{"slug":"hs-app","name":"node-1"}`, st.auth)
	if rec.Code != 201 {
		t.Fatalf("create node %d: %s", rec.Code, rec.Body.String())
	}
	node := decode(t, rec)
	nodeID, _ := node["id"].(string)
	secret, _ := node["secret"].(string)
	if !strings.HasPrefix(nodeID, "fed_") || len(secret) != 64 {
		t.Fatalf("node shape %v", node)
	}
	// unknown app →404
	if rec := do(t, s, "POST", "/api/federation/nodes", `{"slug":"nope"}`, st.auth); rec.Code != 404 {
		t.Fatalf("unknown app node %d", rec.Code)
	}

	// list
	rec = do(t, s, "GET", "/api/federation/nodes", "", st.auth)
	nodes := decode(t, rec)["nodes"].([]any)
	if len(nodes) != 1 || nodes[0].(map[string]any)["slug"] != "hs-app" {
		t.Fatalf("nodes list %v", nodes)
	}

	// ── HMAC pull ──
	body := `{"slug":"hs-app","cursor":0,"limit":100}`
	ts := itoa64(time.Now().UnixMilli())
	sig := fedSign(secret, "/api/federation/pull", ts, body)
	hdr := map[string]string{"x-ff-node": nodeID, "x-ff-ts": ts, "x-ff-sig": sig}
	rec = do(t, s, "POST", "/api/federation/pull", body, hdr)
	if rec.Code != 200 {
		t.Fatalf("pull %d: %s", rec.Code, rec.Body.String())
	}
	pull := decode(t, rec)
	items := pull["items"].([]any)
	if len(items) != 1 || items[0].(map[string]any)["key"] != st.key {
		t.Fatalf("pull items %v", items)
	}
	if pull["has_more"] != false || pull["next_cursor"] == nil {
		t.Fatalf("pull cursor %v", pull)
	}
	appInfo := pull["app"].(map[string]any)
	if appInfo["sign_priv"] == nil || len(appInfo["key_check_salt"].(string)) != 64 {
		t.Fatalf("app info %v", appInfo)
	}
	if pull["batch_limit"] != float64(100) {
		t.Fatalf("batch_limit %v", pull["batch_limit"])
	}

	// wrong signature → FED_AUTH
	badHdr := map[string]string{"x-ff-node": nodeID, "x-ff-ts": ts, "x-ff-sig": strings.Repeat("00", 32)}
	if rec := do(t, s, "POST", "/api/federation/pull", body, badHdr); rec.Code != 401 ||
		!strings.Contains(rec.Body.String(), "FED_AUTH") {
		t.Fatalf("bad sig %d: %s", rec.Code, rec.Body.String())
	}
	// stale timestamp → FED_AUTH (replay window)
	oldTs := itoa64(time.Now().UnixMilli() - 400_000)
	staleHdr := map[string]string{
		"x-ff-node": nodeID, "x-ff-ts": oldTs,
		"x-ff-sig": fedSign(secret, "/api/federation/pull", oldTs, body),
	}
	if rec := do(t, s, "POST", "/api/federation/pull", body, staleHdr); rec.Code != 401 {
		t.Fatalf("stale ts %d", rec.Code)
	}
	// missing headers → FED_AUTH
	if rec := do(t, s, "POST", "/api/federation/pull", body, nil); rec.Code != 401 {
		t.Fatalf("missing headers %d", rec.Code)
	}
	// unknown node id → FED_AUTH
	unkHdr := map[string]string{"x-ff-node": "fed_deadbeef", "x-ff-ts": ts,
		"x-ff-sig": fedSign(secret, "/api/federation/pull", ts, body)}
	if rec := do(t, s, "POST", "/api/federation/pull", body, unkHdr); rec.Code != 401 {
		t.Fatalf("unknown node %d", rec.Code)
	}
	// slug mismatch →400 SLUG_MISMATCH (no budget consumed)
	mmBody := `{"slug":"other","cursor":0,"limit":100}`
	mmTs := itoa64(time.Now().UnixMilli())
	mmHdr := map[string]string{"x-ff-node": nodeID, "x-ff-ts": mmTs,
		"x-ff-sig": fedSign(secret, "/api/federation/pull", mmTs, mmBody)}
	if rec := do(t, s, "POST", "/api/federation/pull", mmBody, mmHdr); rec.Code != 400 ||
		!strings.Contains(rec.Body.String(), "SLUG_MISMATCH") {
		t.Fatalf("slug mismatch %d: %s", rec.Code, rec.Body.String())
	}

	// ── fed rate budget (only after auth) ──
	s.rateFed = ratelimit.New(1)
	okTs := itoa64(time.Now().UnixMilli())
	okHdr := map[string]string{"x-ff-node": nodeID, "x-ff-ts": okTs,
		"x-ff-sig": fedSign(secret, "/api/federation/pull", okTs, body)}
	if rec := do(t, s, "POST", "/api/federation/pull", body, okHdr); rec.Code != 200 {
		t.Fatalf("budget pull1 %d: %s", rec.Code, rec.Body.String())
	}
	okTs2 := itoa64(time.Now().UnixMilli())
	okHdr2 := map[string]string{"x-ff-node": nodeID, "x-ff-ts": okTs2,
		"x-ff-sig": fedSign(secret, "/api/federation/pull", okTs2, body)}
	if rec := do(t, s, "POST", "/api/federation/pull", body, okHdr2); rec.Code != 429 ||
		rec.Header().Get("Retry-After") == "" {
		t.Fatalf("budget pull2 %d retry=%q", rec.Code, rec.Header().Get("Retry-After"))
	}

	// ── revoke → pull dies immediately ──
	if rec := do(t, s, "DELETE", "/api/federation/nodes/"+nodeID, "", st.auth); rec.Code != 200 {
		t.Fatalf("revoke %d: %s", rec.Code, rec.Body.String())
	}
	revTs := itoa64(time.Now().UnixMilli())
	revHdr := map[string]string{"x-ff-node": nodeID, "x-ff-ts": revTs,
		"x-ff-sig": fedSign(secret, "/api/federation/pull", revTs, body)}
	if rec := do(t, s, "POST", "/api/federation/pull", body, revHdr); rec.Code != 401 {
		t.Fatalf("pull after revoke %d", rec.Code)
	}
	if rec := do(t, s, "DELETE", "/api/federation/nodes/"+nodeID, "", st.auth); rec.Code != 404 {
		t.Fatalf("double revoke %d", rec.Code)
	}
}
