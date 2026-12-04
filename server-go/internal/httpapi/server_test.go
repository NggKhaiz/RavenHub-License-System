package httpapi

import (
	"encoding/json"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/config"
	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/db"
	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/ratelimit"
)

// newTestServer builds a Server against the repo's real site/panel dirs
// with generous rate limits (Node test parity).
func newTestServer(t *testing.T) (*Server, string) {
	t.Helper()
	root, err := filepath.Abs("../../..")
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("RATE_LIMIT_GLOBAL", "1000000")
	t.Setenv("RATE_LIMIT_IP", "1000000")
	t.Setenv("TRUST_PROXY", "")
	t.Setenv("NODE_ENV", "test")
	cfg := &config.Config{
		Root:      root,
		Mode:      "central",
		Env:       "test",
		AuditKey:  strings.Repeat("11", 32), // placeholder chain key for header tests
		JWTSecret: strings.Repeat("22", 32),
		Limits: config.Limits{
			RateGlobalPerMin: 1_000_000,
			RateIpPerMin:     1_000_000,
			RateAuthPerMin:   1_000_000,
			JSONBodyBytes:    65536,
		},
	}
	sdb, err := db.Open(filepath.Join(t.TempDir(), "x.db"))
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
	return s, root
}

func TestHealthContract(t *testing.T) {
	s, _ := newTestServer(t)
	req := httptest.NewRequest("GET", "/api/health", nil)
	req.RemoteAddr = "1.2.3.4:5"
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, req)
	if rec.Code != 200 {
		t.Fatalf("status %d", rec.Code)
	}
	var body map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body["status"] != "online" || body["v"] != float64(1) || body["mode"] != "central" {
		t.Fatalf("bad body %v", body)
	}
	if _, ok := body["uptime"].(float64); !ok {
		t.Fatalf("uptime missing: %v", body)
	}
	// API responses never cacheable
	if cc := rec.Header().Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("Cache-Control=%q", cc)
	}
	// security headers present
	for k, want := range map[string]string{
		"X-Content-Type-Options": "nosniff",
		"X-Frame-Options":        "DENY",
		"Referrer-Policy":        "no-referrer",
	} {
		if got := rec.Header().Get(k); got != want {
			t.Fatalf("%s=%q want %q", k, got, want)
		}
	}
}

func TestOriginRejected(t *testing.T) {
	s, _ := newTestServer(t)
	req := httptest.NewRequest("POST", "/api/anything", strings.NewReader("{}"))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "https://evil.example")
	req.Host = "good.example"
	req.RemoteAddr = "1.2.3.4:5"
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, req)
	if rec.Code != 403 {
		t.Fatalf("status %d want403", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "ORIGIN_REJECTED") {
		t.Fatalf("body %s", rec.Body.String())
	}
	// matching origin passes through to notFound (no such route)
	req2 := httptest.NewRequest("POST", "/api/anything", strings.NewReader("{}"))
	req2.Header.Set("Content-Type", "application/json")
	req2.Header.Set("Origin", "https://good.example")
	req2.Host = "good.example"
	req2.RemoteAddr = "1.2.3.4:5"
	rec2 := httptest.NewRecorder()
	s.ServeHTTP(rec2, req2)
	if rec2.Code != 404 {
		t.Fatalf("matching origin should reach notFound, got %d", rec2.Code)
	}
}

func TestNotFoundShapes(t *testing.T) {
	s, _ := newTestServer(t)
	// API → JSON
	req := httptest.NewRequest("GET", "/api/nope", nil)
	req.RemoteAddr = "1.2.3.4:5"
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, req)
	if rec.Code != 404 || !strings.Contains(rec.Header().Get("Content-Type"), "application/json") {
		t.Fatalf("api404: code=%d ct=%s", rec.Code, rec.Header().Get("Content-Type"))
	}
	// non-API → plain text
	req2 := httptest.NewRequest("GET", "/nope", nil)
	req2.RemoteAddr = "1.2.3.4:5"
	rec2 := httptest.NewRecorder()
	s.ServeHTTP(rec2, req2)
	if rec2.Code != 404 || rec2.Body.String() != "Not Found" {
		t.Fatalf("web404: code=%d body=%q", rec2.Code, rec2.Body.String())
	}
}

func TestMalformedJSONIs400(t *testing.T) {
	s, _ := newTestServer(t)
	req := httptest.NewRequest("POST", "/api/anything", strings.NewReader("{oops"))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "https://x.test")
	req.Host = "x.test"
	req.RemoteAddr = "1.2.3.4:5"
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, req)
	if rec.Code != 400 || !strings.Contains(rec.Body.String(), "INVALID_FORMAT") {
		t.Fatalf("code=%d body=%s", rec.Code, rec.Body.String())
	}
}

func TestOversizedJSONIs413(t *testing.T) {
	s, _ := newTestServer(t)
	s.Cfg.Limits.JSONBodyBytes = 64
	req := httptest.NewRequest("POST", "/api/anything", strings.NewReader(strings.Repeat("a", 128)))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "https://x.test")
	req.Host = "x.test"
	req.RemoteAddr = "1.2.3.4:5"
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, req)
	if rec.Code != 413 || !strings.Contains(rec.Body.String(), "PAYLOAD_TOO_LARGE") {
		t.Fatalf("code=%d body=%s", rec.Code, rec.Body.String())
	}
}

func TestDocsRedirect(t *testing.T) {
	s, _ := newTestServer(t)
	for path, want := range map[string]string{
		"/docs":       "https://nggkhaiz.github.io/RavenHub-License-System/",
		"/docs/api":   "https://nggkhaiz.github.io/RavenHub-License-System/api",
		"/docs/faq/":  "https://nggkhaiz.github.io/RavenHub-License-System/faq/",
	} {
		req := httptest.NewRequest("GET", path, nil)
		req.RemoteAddr = "1.2.3.4:5"
		rec := httptest.NewRecorder()
		s.ServeHTTP(rec, req)
		if rec.Code != 302 {
			t.Fatalf("%s → %d", path, rec.Code)
		}
		if loc := rec.Header().Get("Location"); loc != want {
			t.Fatalf("%s Location=%q want %q", path, loc, want)
		}
	}
}

func TestLandingAndPanel(t *testing.T) {
	s, _ := newTestServer(t)
	// landing
	req := httptest.NewRequest("GET", "/", nil)
	req.RemoteAddr = "1.2.3.4:5"
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, req)
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), "<html") {
		t.Fatalf("landing: code=%d len=%d", rec.Code, rec.Body.Len())
	}
	if csp := rec.Header().Get("Content-Security-Policy"); !strings.Contains(csp, "default-src 'self'") {
		t.Fatalf("landing CSP missing: %q", csp)
	}
	// panel index
	req2 := httptest.NewRequest("GET", "/panel/", nil)
	req2.RemoteAddr = "1.2.3.4:5"
	rec2 := httptest.NewRecorder()
	s.ServeHTTP(rec2, req2)
	if rec2.Code != 200 {
		t.Fatalf("panel: %d", rec2.Code)
	}
	// panel asset with cache headers
	req3 := httptest.NewRequest("GET", "/panel/styles.css", nil)
	req3.RemoteAddr = "1.2.3.4:5"
	rec3 := httptest.NewRecorder()
	s.ServeHTTP(rec3, req3)
	if rec3.Code != 200 {
		t.Fatalf("panel css: %d", rec3.Code)
	}
	if cc := rec3.Header().Get("Cache-Control"); cc != "public, max-age=300" {
		t.Fatalf("static Cache-Control=%q", cc)
	}
}

// Wrong method on registered routes →404 (Express parity), not Go's405.
func TestMethodParity(t *testing.T) {
	s, _ := newTestServer(t)
	req := httptest.NewRequest("POST", "/api/health", nil)
	req.RemoteAddr = "1.2.3.4:5"
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, req)
	if rec.Code != 404 {
		t.Fatalf("POST /api/health → %d want404", rec.Code)
	}
}

// Rate limit layer fires before routing (Retry-After + RATE_LIMITED).
func TestGlobalRateLimit(t *testing.T) {
	s, _ := newTestServer(t)
	s.rateGlobal = newSmall(2)
	req := httptest.NewRequest("GET", "/api/health", nil)
	req.RemoteAddr = "5.5.5.5:1"
	for i := 0; i < 2; i++ {
		rec := httptest.NewRecorder()
		s.ServeHTTP(rec, req)
		if rec.Code != 200 {
			t.Fatalf("hit %d → %d", i, rec.Code)
		}
	}
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, req)
	if rec.Code != 429 || rec.Header().Get("Retry-After") == "" {
		t.Fatalf("3rd → %d retryAfter=%q", rec.Code, rec.Header().Get("Retry-After"))
	}
	if !strings.Contains(rec.Body.String(), "RATE_LIMITED") {
		t.Fatalf("body %s", rec.Body.String())
	}
}

func TestSiteStaticNoIndex(t *testing.T) {
	s, _ := newTestServer(t)
	// /site/ has index:false in Express → directory request is404
	req := httptest.NewRequest("GET", "/site/", nil)
	req.RemoteAddr = "1.2.3.4:5"
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, req)
	if rec.Code != 404 {
		t.Fatalf("/site/ → %d want404", rec.Code)
	}
	// real asset serves
	req2 := httptest.NewRequest("GET", "/site/landing.css", nil)
	req2.RemoteAddr = "1.2.3.4:5"
	rec2 := httptest.NewRecorder()
	s.ServeHTTP(rec2, req2)
	if rec2.Code != 200 {
		t.Fatalf("/site/landing.css → %d", rec2.Code)
	}
}

// newSmall builds a tight limiter for the rate-limit test.
func newSmall(limit int) *ratelimit.Limiter {
	return ratelimit.NewFull(limit, 60_000, 15_000)
}
