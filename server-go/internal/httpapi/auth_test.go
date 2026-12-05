package httpapi

import (
	"encoding/json"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/authn"
	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/ffecdsa"
	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/config"
	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/db"
)

// newAuthServer — temp DB, generous limits, pepper set.
func newAuthServer(t *testing.T) *Server {
	t.Helper()
	t.Setenv("TRUST_PROXY", "")
	t.Setenv("NODE_ENV", "test")
	priv, pub, err := ffecdsa.GenerateSigningKeys()
	if err != nil {
		t.Fatal(err)
	}
	cfg := &config.Config{
		Root:         mustAbs(t, "../../.."),
		Mode:         "central",
		Env:          "test",
		AuditKey:     deriveAuditKeyHex(strings.Repeat("cd", 32)), // production invariant: HKDF(jwtSecret)
		JWTSecret:    strings.Repeat("cd", 32),
		SessionPepper: "pepper-test",
		Identity: &config.Identity{
			PrivateKeyPem: priv,
			PublicKeyPem:  pub,
		},
		Limits: config.Limits{
			RateGlobalPerMin:   1_000_000,
			RateIpPerMin:       1_000_000,
			RateAuthPerMin:     1_000_000,
			RateValidatePerMin: 1_000_000,
			RateFedPerMin:      1_000_000,
			JWTTTLsec:          900,
			RefreshTTLsec:      604800,
			JSONBodyBytes:      65536,
			// build queue defaults (config.LoadEnv parity — the zero value
			// would make every enqueue QUEUE_FULL / INVALID_ARGUMENT)
			BuildQueueMax:     10,
			BuildWorkerIdleMs: 60_000,
			BuildSourceMax:    262_144,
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

func mustAbs(t *testing.T, p string) string {
	t.Helper()
	a, err := filepath.Abs(p)
	if err != nil {
		t.Fatal(err)
	}
	return a
}

// do issues a request and returns the recorder.
func do(t *testing.T, s *Server, method, path, body string, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	var rdr *strings.Reader
	if body == "" {
		rdr = strings.NewReader("")
	} else {
		rdr = strings.NewReader(body)
	}
	req := httptest.NewRequest(method, path, rdr)
	req.RemoteAddr = "7.7.7.7:1000"
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set("Origin", "https://good.test")
	req.Host = "good.test"
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, req)
	return rec
}

func decode(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &m); err != nil {
		t.Fatalf("body %q: %v", rec.Body.String(), err)
	}
	return m
}

// Full happy path: bootstrap → me → login → refresh rotates cookie →
// logout revokes → refresh after logout fails.
func TestAuthHappyPath(t *testing.T) {
	s := newAuthServer(t)

	// bootstrap
	rec := do(t, s, "POST", "/api/auth/bootstrap",
		`{"username":"boss","password":"Super-Secret-77321!"}`, nil)
	if rec.Code != 200 {
		t.Fatalf("bootstrap %d: %s", rec.Code, rec.Body.String())
	}
	body := decode(t, rec)
	token, _ := body["token"].(string)
	if token == "" || body["ok"] != true {
		t.Fatalf("bootstrap body %v", body)
	}
	setCookie := rec.Header().Get("Set-Cookie")
	if !strings.HasPrefix(setCookie, "ff_rt=") || !strings.Contains(setCookie, "Path=/api/auth") ||
		!strings.Contains(setCookie, "HttpOnly") || !strings.Contains(setCookie, "SameSite=Strict") {
		t.Fatalf("refresh cookie: %q", setCookie)
	}
	cookieVal := strings.SplitN(strings.SplitN(setCookie, ";", 2)[0], "=", 2)[1]

	// second bootstrap → SETUP_LOCKED
	rec2 := do(t, s, "POST", "/api/auth/bootstrap",
		`{"username":"ghost","password":"Another-Pass-77321!"}`, nil)
	if rec2.Code != 403 || !strings.Contains(rec2.Body.String(), "SETUP_LOCKED") {
		t.Fatalf("re-bootstrap %d: %s", rec2.Code, rec2.Body.String())
	}

	// me with token
	rec3 := do(t, s, "GET", "/api/auth/me", "", map[string]string{
		"Authorization": "Bearer " + token,
	})
	if rec3.Code != 200 {
		t.Fatalf("me %d: %s", rec3.Code, rec3.Body.String())
	}
	if decode(t, rec3)["username"] != "boss" {
		t.Fatalf("me body %s", rec3.Body.String())
	}

	// me without token →401
	rec4 := do(t, s, "GET", "/api/auth/me", "", nil)
	if rec4.Code != 401 {
		t.Fatalf("me-no-token %d", rec4.Code)
	}

	// login (no totp) → token
	rec5 := do(t, s, "POST", "/api/auth/login",
		`{"username":"boss","password":"Super-Secret-77321!"}`, nil)
	if rec5.Code != 200 {
		t.Fatalf("login %d: %s", rec5.Code, rec5.Body.String())
	}
	loginBody := decode(t, rec5)
	if loginBody["username"] != "boss" || loginBody["totpEnabled"] != false {
		t.Fatalf("login body %v", loginBody)
	}

	// wrong password →401
	rec6 := do(t, s, "POST", "/api/auth/login",
		`{"username":"boss","password":"Wrong-Password-999!"}`, nil)
	if rec6.Code != 401 {
		t.Fatalf("bad login %d", rec6.Code)
	}

	// refresh with cookie → new token + ROTATED cookie (BUG-007)
	rec7 := do(t, s, "POST", "/api/auth/refresh", "", map[string]string{
		"Cookie": "ff_rt=" + cookieVal,
	})
	if rec7.Code != 200 {
		t.Fatalf("refresh %d: %s", rec7.Code, rec7.Body.String())
	}
	newCookieHdr := rec7.Header().Get("Set-Cookie")
	if !strings.HasPrefix(newCookieHdr, "ff_rt=") {
		t.Fatalf("refresh must rotate cookie: %q", newCookieHdr)
	}
	newCookie := strings.SplitN(strings.SplitN(newCookieHdr, ";", 2)[0], "=", 2)[1]
	if newCookie == cookieVal {
		t.Fatal("refresh cookie must rotate to a fresh value")
	}
	if decode(t, rec7)["token"] == "" {
		t.Fatal("refresh must return a token")
	}

	// old cookie after rotation →401 (it was revoked)
	rec8 := do(t, s, "POST", "/api/auth/refresh", "", map[string]string{
		"Cookie": "ff_rt=" + cookieVal,
	})
	if rec8.Code != 401 {
		t.Fatalf("reused old cookie %d", rec8.Code)
	}

	// logout with the fresh cookie → ok + clearing cookie
	rec9 := do(t, s, "POST", "/api/auth/logout", "", map[string]string{
		"Cookie": "ff_rt=" + newCookie,
	})
	if rec9.Code != 200 || decode(t, rec9)["ok"] != true {
		t.Fatalf("logout %d: %s", rec9.Code, rec9.Body.String())
	}
	if c := rec9.Header().Get("Set-Cookie"); !strings.HasPrefix(c, "ff_rt=;") || !strings.Contains(c, "Max-Age=0") {
		t.Fatalf("logout must clear cookie: %q", c)
	}

	// refresh after logout →401
	rec10 := do(t, s, "POST", "/api/auth/refresh", "", map[string]string{
		"Cookie": "ff_rt=" + newCookie,
	})
	if rec10.Code != 401 {
		t.Fatalf("refresh after logout %d", rec10.Code)
	}
}

// Bootstrap validation: bad username →400, weak password →400.
func TestBootstrapValidation(t *testing.T) {
	s := newAuthServer(t)
	for _, tc := range []struct{ body, want string }{
		{`{"username":"BAD USER!","password":"Super-Secret-77321!"}`, "INVALID_FORMAT"},
		{`{"username":"okay","password":"short"}`, "WEAK_PASSWORD"},
		{`{}`, "INVALID_FORMAT"},
	} {
		rec := do(t, s, "POST", "/api/auth/bootstrap", tc.body, nil)
		if rec.Code != 400 || !strings.Contains(rec.Body.String(), tc.want) {
			t.Fatalf("%s → %d %s (want %s)", tc.body, rec.Code, rec.Body.String(), tc.want)
		}
	}
}

// TOTP enrollment: setup → enable with a real code → login requires totp.
func TestTOTPEnrollmentFlow(t *testing.T) {
	s := newAuthServer(t)
	rec := do(t, s, "POST", "/api/auth/bootstrap",
		`{"username":"boss","password":"Super-Secret-77321!"}`, nil)
	token := decode(t, rec)["token"].(string)
	auth := map[string]string{"Authorization": "Bearer " + token}

	// setup
	rec2 := do(t, s, "POST", "/api/auth/totp/setup", `{}`, auth)
	if rec2.Code != 200 {
		t.Fatalf("setup %d: %s", rec2.Code, rec2.Body.String())
	}
	secret := decode(t, rec2)["secret"].(string)
	if len(secret) < 16 {
		t.Fatalf("secret %q", secret)
	}
	// enable with wrong code →401 TOTP_INVALID
	good := currentTOTP(t, secret)
	wrong := "000000"
	if wrong == good {
		wrong = "999999"
	}
	rec3 := do(t, s, "POST", "/api/auth/totp/enable", `{"code":"`+wrong+`"}`, auth)
	if rec3.Code != 401 || !strings.Contains(rec3.Body.String(), "TOTP_INVALID") {
		t.Fatalf("enable wrong %d: %s", rec3.Code, rec3.Body.String())
	}
	// enable with real code → ok
	rec4 := do(t, s, "POST", "/api/auth/totp/enable", `{"code":"`+good+`"}`, auth)
	if rec4.Code != 200 {
		t.Fatalf("enable %d: %s", rec4.Code, rec4.Body.String())
	}
	// login without totp →401 TOTP_REQUIRED
	rec5 := do(t, s, "POST", "/api/auth/login",
		`{"username":"boss","password":"Super-Secret-77321!"}`, nil)
	if rec5.Code != 401 || !strings.Contains(rec5.Body.String(), "TOTP_REQUIRED") {
		t.Fatalf("login no-totp %d: %s", rec5.Code, rec5.Body.String())
	}
	// login with totp →200
	rec6 := do(t, s, "POST", "/api/auth/login",
		`{"username":"boss","password":"Super-Secret-77321!","totp":"`+currentTOTP(t, secret)+`"}`, nil)
	if rec6.Code != 200 {
		t.Fatalf("login totp %d: %s", rec6.Code, rec6.Body.String())
	}
}

// Password rotation: wrong current401, weak next400, success revokes sessions.
func TestPasswordRotation(t *testing.T) {
	s := newAuthServer(t)
	rec := do(t, s, "POST", "/api/auth/bootstrap",
		`{"username":"boss","password":"Super-Secret-77321!"}`, nil)
	token := decode(t, rec)["token"].(string)
	auth := map[string]string{"Authorization": "Bearer " + token}

	// wrong current →401
	rec2 := do(t, s, "POST", "/api/auth/password",
		`{"current":"nope-nope-nope","next":"New-Pass-88421!"}`, auth)
	if rec2.Code != 401 {
		t.Fatalf("wrong current %d", rec2.Code)
	}
	// weak next →400 WEAK_PASSWORD
	rec3 := do(t, s, "POST", "/api/auth/password",
		`{"current":"Super-Secret-77321!","next":"short"}`, auth)
	if rec3.Code != 400 || !strings.Contains(rec3.Body.String(), "WEAK_PASSWORD") {
		t.Fatalf("weak next %d: %s", rec3.Code, rec3.Body.String())
	}
	// success → old password stops working, new works
	rec4 := do(t, s, "POST", "/api/auth/password",
		`{"current":"Super-Secret-77321!","next":"New-Pass-88421!"}`, auth)
	if rec4.Code != 200 {
		t.Fatalf("rotate %d: %s", rec4.Code, rec4.Body.String())
	}
	rec5 := do(t, s, "POST", "/api/auth/login",
		`{"username":"boss","password":"Super-Secret-77321!"}`, nil)
	if rec5.Code != 401 {
		t.Fatalf("old password still works: %d", rec5.Code)
	}
	rec6 := do(t, s, "POST", "/api/auth/login",
		`{"username":"boss","password":"New-Pass-88421!"}`, nil)
	if rec6.Code != 200 {
		t.Fatalf("new password %d: %s", rec6.Code, rec6.Body.String())
	}
}

// Auth rate layer:429 + Retry-After when the strict budget is blown.
func TestAuthRateLimit(t *testing.T) {
	s := newAuthServer(t)
	s.rateAuth = newSmall(3)
	for i := 0; i < 3; i++ {
		rec := do(t, s, "POST", "/api/auth/login", `{"username":"x","password":"y"}`, nil)
		if rec.Code != 401 && rec.Code != 200 {
			t.Fatalf("hit %d → %d", i, rec.Code)
		}
	}
	rec := do(t, s, "POST", "/api/auth/login", `{"username":"x","password":"y"}`, nil)
	if rec.Code != 429 || rec.Header().Get("Retry-After") == "" {
		t.Fatalf("4th → %d retry=%q", rec.Code, rec.Header().Get("Retry-After"))
	}
}

// currentTOTP computes a valid code for the secret (test helper).
func currentTOTP(t *testing.T, secret string) string {
	t.Helper()
	code, err := authn.TOTPCode(secret, time.Now().UnixMilli())
	if err != nil {
		t.Fatal(err)
	}
	return code
}
