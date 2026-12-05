// Package httpapi — the FoxForge HTTP surface: security headers, rate
// layers, error mapping and the slice-1 routes (health + static + docs
// redirect). Port of server/src/app.js + middleware/index.js.
package httpapi

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"strings"
	"time"

	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/audit"
	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/builds"
	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/config"
	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/crm"
	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/fedsync"
	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/licsvc"
	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/ratelimit"
)

// SrvError is the wire contract for error responses: {error: CODE}.
// Handlers return *SrvError; the chain renders it like Node's errorHandler.
type SrvError struct {
	Code       string
	Status     int
	RetryAfter string // optional header value
	cause      error
}

func (e *SrvError) Error() string {
	if e.cause != nil {
		return fmt.Sprintf("%s: %v", e.Code, e.cause)
	}
	return e.Code
}

func errf(code string, status int, cause error) *SrvError {
	return &SrvError{Code: code, Status: status, cause: cause}
}

// Node error-handler mapping (middleware/index.js errorHandler).
func renderError(w http.ResponseWriter, r *http.Request, e *SrvError) {
	if e.RetryAfter != "" {
		w.Header().Set("Retry-After", e.RetryAfter)
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(e.Status)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": e.Code})
}

// Handler is an HTTP handler that may fail with *SrvError.
type Handler func(w http.ResponseWriter, r *http.Request) error

// wrap adapts Handler into http.Handler with the error contract.
func wrap(h Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := h(w, r); err != nil {
			if se, ok := err.(*SrvError); ok {
				renderError(w, r, se)
				return
			}
			// unexpected → generic500 (log server-side only)
			fmt.Fprintf(os.Stderr, "[foxforge] 500 %s %s: %v\n", r.Method, r.URL.Path, err)
			renderError(w, r, &SrvError{Code: "INTERNAL", Status: 500})
		}
	})
}

// Server wires config + services for the Go port.
type Server struct {
	Cfg          *config.Config
	DB           *sql.DB
	Audit        *audit.Service
	Lic          *licsvc.Service
	Crm          *crm.Service
	Fedsync      *fedsync.Client
	Builds       *builds.Service
	startedAt    time.Time
	rateGlobal   *ratelimit.Limiter
	rateIP       *ratelimit.Limiter
	rateAuth     *ratelimit.Limiter
	rateValidate *ratelimit.Limiter
	rateFed      *ratelimit.Limiter
	rateAdmin    *ratelimit.Limiter
	rateKeyFail  *ratelimit.Limiter
	mux          *http.ServeMux
	stopCh       chan struct{}
	stopOnce     sync.Once
}

// New builds the handler tree in the same order as Node createApp.
func New(cfg *config.Config, sdb *sql.DB) (*Server, error) {
	s := &Server{
		Cfg:          cfg,
		startedAt:    time.Now(),
		rateGlobal:   ratelimit.New(cfg.Limits.RateGlobalPerMin),
		rateIP:       ratelimit.New(cfg.Limits.RateIpPerMin),
		rateAuth:     ratelimit.New(cfg.Limits.RateAuthPerMin),
		rateValidate: ratelimit.New(cfg.Limits.RateValidatePerMin),
		rateFed:      ratelimit.New(cfg.Limits.RateFedPerMin),
		rateAdmin:    ratelimit.New(cfg.Limits.RateIpPerMin),
		rateKeyFail:  ratelimit.New(15), // kf: failed-outcome budget (Node parity)
		mux:          http.NewServeMux(),
		stopCh:       make(chan struct{}),
	}
	if err := s.bindDB(sdb); err != nil {
		return nil, err
	}
	fs := s.Fedsync
	s.routes()
	s.registerBackup()
	s.registerAuth()
	s.registerAdmin()
	s.registerValidate()
	s.registerCRM()
	s.registerFed()
	s.registerBuilds()
	// MODE=node: manual sync route + optional interval (Node app.js parity)
	if cfg.Mode == "node" {
		s.mux.Handle("/api/sync", wrap(s.authGuard(s.handleSync)))
		if cfg.Fed.IntervalMs > 0 && fs.Configured() {
			go func() {
				t := time.NewTicker(time.Duration(cfg.Fed.IntervalMs) * time.Millisecond)
				defer t.Stop()
				for {
					select {
					case <-s.stopCh:
						return
					case <-t.C:
						_, _ = s.Fedsync.SyncOnce()
					}
				}
			}()
		}
	}
	return s, nil
}

// bindDB — (re)bind db-backed services; used at boot and after a restore
// swap (the file changed under us, so every handle must be rebuilt).
func (s *Server) bindDB(sdb *sql.DB) error {
	chain, err := audit.New(sdb, s.Cfg.AuditKey)
	if err != nil {
		return err
	}
	s.DB = sdb
	s.Audit = chain
	s.Lic = licsvc.New(sdb, chain, s.Cfg)
	s.Crm = crm.New(sdb, chain)
	s.Fedsync = fedsync.New(s.Cfg.Fed, sdb, chain)
	s.Builds = builds.New(sdb, chain, s.Cfg)
	return nil
}

// Stop releases background resources.
func (s *Server) Stop() {
	s.stopOnce.Do(func() { close(s.stopCh) })
	s.rateGlobal.Stop()
	s.rateIP.Stop()
	s.rateAuth.Stop()
	s.rateValidate.Stop()
	s.rateFed.Stop()
	s.rateAdmin.Stop()
	s.rateKeyFail.Stop()
	s.Audit.Stop()
	s.Lic.Stop()
}

func (s *Server) routes() {
	// health (public, minimal — no internals). Method checked inside:
	// Express app.get() falls through to notFound404 for other methods,
	// while a Go method-pattern would answer405 — parity wins.
	s.mux.Handle("/api/health", wrap(s.handleHealth))

	// static panel (self-hosted, CSP set by securityHeaders)
	s.mux.Handle("/panel/", s.staticDir(filepath.Join(s.Cfg.Root, "panel"), true))
	s.mux.Handle("/panel", s.staticDir(filepath.Join(s.Cfg.Root, "panel"), true))
	// public landing (static, zero JS)
	s.mux.Handle("/site/", s.staticDir(filepath.Join(s.Cfg.Root, "site"), false))
	s.mux.Handle("/site", s.staticDir(filepath.Join(s.Cfg.Root, "site"), false))
	s.mux.Handle("/{$}", wrap(s.handleLanding))
	// public docs live on GitHub Pages —302 preserving the subpath
	s.mux.Handle("/docs", s.handleDocsRedirect())
	s.mux.Handle("/docs/", s.handleDocsRedirect())
	// catch-all → Node notFound (JSON under /api/, plain text elsewhere)
	s.mux.Handle("/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		notFound(w, r)
	}))
}

// ServeHTTP applies the cross-cutting chain (securityHeaders → global
// rate → per-IP rate → body) exactly like the Express app.use order.
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	// layer0: security headers + origin check (securityHeaders)
	rw := &headerWriter{ResponseWriter: w, path: r.URL.Path}
	if !s.securityHeaders(rw, r) {
		return
	}
	// layer1: global budget
	if ok, sec, _ := s.rateGlobal.Check("g:" + ratelimit.IPOf(r)); !ok {
		rw.Header().Set("Retry-After", strconv.Itoa(sec))
		writeJSON(rw, http.StatusTooManyRequests, map[string]string{"error": "RATE_LIMITED"})
		return
	}
	// layer2: per-IP (anti-scan)
	if ok, sec, _ := s.rateIP.Check("ip:" + ratelimit.IPOf(r)); !ok {
		rw.Header().Set("Retry-After", strconv.Itoa(sec))
		writeJSON(rw, http.StatusTooManyRequests, map[string]string{"error": "RATE_LIMITED"})
		return
	}
	// layer3: JSON body parse (express.json parity — runs for every
	// request; malformed →400 INVALID_FORMAT, oversized →413, BEFORE routing)
	r, ok := s.parseJSONBody(rw, r)
	if !ok {
		return
	}
	s.mux.ServeHTTP(rw, r)
}

type ctxKeyBody struct{}

// Body returns the parsed JSON body ({} when absent/empty) — set by
// parseJSONBody, mirroring express req.body.
func Body(r *http.Request) []byte {
	b, _ := r.Context().Value(ctxKeyBody{}).([]byte)
	return b
}

// parseJSONBody mirrors express.json({limit}): only content-type
// application/json is parsed; empty body → {} (body-parser parity).
// Returns ok=false when a response was already written.
func (s *Server) parseJSONBody(w *headerWriter, r *http.Request) (*http.Request, bool) {
	ct := r.Header.Get("Content-Type")
	if !strings.HasPrefix(strings.ToLower(ct), "application/json") {
		return r, true
	}
	limit := int64(s.Cfg.Limits.JSONBodyBytes)
	if r.URL.Path == "/api/restore" {
		limit = restoreBodyLimit // Node express.json({limit:'64mb'}) route override
	}
	if r.URL.Path == "/api/builds" {
		// POST /builds: source up to buildSourceMax (JSON-encoded ~3/4 raw)
		kb := (s.Cfg.Limits.BuildSourceMax + 1023) / 1024 + 16
		if kb < 8 {
			kb = 8
		}
		limit = int64(kb) * 1024
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, limit+1))
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "INTERNAL"})
		return r, false
	}
	if int64(len(body)) > limit {
		writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "PAYLOAD_TOO_LARGE"})
		return r, false
	}
	trimmed := bytesTrimSpace(body)
	if len(trimmed) == 0 {
		return r.WithContext(context.WithValue(r.Context(), ctxKeyBody{}, []byte("{}"))), true
	}
	if !json.Valid(trimmed) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "INVALID_FORMAT"})
		return r, false
	}
	return r.WithContext(context.WithValue(r.Context(), ctxKeyBody{}, trimmed)), true
}

func bytesTrimSpace(b []byte) []byte {
	i := 0
	for i < len(b) && (b[i] == ' ' || b[i] == '\t' || b[i] == '\n' || b[i] == '\r') {
		i++
	}
	j := len(b)
	for j > i && (b[j-1] == ' ' || b[j-1] == '\t' || b[j-1] == '\n' || b[j-1] == '\r') {
		j--
	}
	return b[i:j]
}

// securityHeaders mirrors middleware/securityHeaders. Returns false when
// the request was already answered (origin rejection).
func (s *Server) securityHeaders(w *headerWriter, r *http.Request) bool {
	h := w.Header()
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("X-Frame-Options", "DENY")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
	h.Set("Cross-Origin-Opener-Policy", "same-origin")
	h.Set("Cross-Origin-Resource-Policy", "same-origin")
	h.Set("X-Permitted-Cross-Domain-Policies", "none")
	if strings.HasPrefix(r.URL.Path, "/api/") {
		h.Set("Cache-Control", "no-store")
		h.Set("Pragma", "no-cache")
	}
	if strings.HasPrefix(r.URL.Path, "/panel") || r.URL.Path == "/" || r.URL.Path == "/login" {
		h.Set("Content-Security-Policy",
			"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
	}
	// HSTS in production — trust one-hop x-forwarded-proto behind Render/nginx
	isHTTPS := r.TLS != nil ||
		(os.Getenv("TRUST_PROXY") == "1" && r.Header.Get("X-Forwarded-Proto") == "https")
	if os.Getenv("NODE_ENV") == "production" && isHTTPS {
		h.Set("Strict-Transport-Security", "max-age=31536000; includeSubDomains; preload")
	}
	// Strict Origin check on state-changing API calls (CSRF defense-in-depth)
	if r.Method != http.MethodGet && r.Method != http.MethodHead && strings.HasPrefix(r.URL.Path, "/api/") {
		origin := r.Header.Get("Origin")
		if origin != "" && origin != "null" {
			u, err := url.Parse(origin)
			ok := err == nil && u.Host == r.Host
			if !ok {
				writeJSON(w, http.StatusForbidden, map[string]string{"error": "ORIGIN_REJECTED"})
				return false
			}
		}
	}
	return true
}

// ── handlers ───────────────────────────────────────────────────────────

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) error {
	if r.Method != http.MethodGet {
		notFound(w, r)
		return nil
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"status": "online",
		"v":      1,
		"mode":   s.Cfg.Mode,
		"uptime": int(time.Since(s.startedAt).Seconds()),
	})
	return nil
}

const docsBase = "https://nggkhaiz.github.io/RavenHub-License-System"

func (s *Server) handleDocsRedirect() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rest := strings.TrimPrefix(r.URL.RequestURI(), "/docs")
		if rest == "" {
			rest = "/"
		}
		if !strings.HasPrefix(rest, "/") {
			rest = "/" + rest
		}
		http.Redirect(w, r, docsBase+rest, http.StatusFound)
	})
}

func (s *Server) handleLanding(w http.ResponseWriter, r *http.Request) error {
	if r.Method != http.MethodGet {
		notFound(w, r)
		return nil
	}
	p := filepath.Join(s.Cfg.Root, "site", "index.html")
	http.ServeFile(w, r, p)
	return nil
}

// staticDir serves files from dir. withIndex=true also serves index.html
// for the bare directory (Express static index behavior for /panel);
// withIndex=false (site/) never serves a directory index.
func (s *Server) staticDir(dir string, withIndex bool) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			// fall through to notFound like Express (static only handles GET)
			notFound(w, r)
			return
		}
		rel := strings.TrimPrefix(r.URL.Path, "/panel")
		rel = strings.TrimPrefix(rel, "/site")
		rel = strings.TrimPrefix(rel, "/")
		clean := filepath.Clean("/" + rel) // prevents traversal
		full := filepath.Join(dir, clean)
		if !strings.HasPrefix(full, filepath.Clean(dir)+string(filepath.Separator)) && full != filepath.Clean(dir) {
			notFound(w, r)
			return
		}
		if clean == "." || clean == "/" {
			if withIndex {
				serveStaticFile(w, r, filepath.Join(dir, "index.html"))
				return
			}
			notFound(w, r)
			return
		}
		serveStaticFile(w, r, full)
	})
}

func serveStaticFile(w http.ResponseWriter, r *http.Request, path string) {
	fi, err := os.Stat(path)
	if err != nil || fi.IsDir() {
		notFound(w, r)
		return
	}
	// Express static: Cache-Control public, max-age=300 (5m) + weak ETag
	w.Header().Set("Cache-Control", "public, max-age=300")
	w.Header().Set("ETag", fmt.Sprintf(`W/"%x-%x"`, fi.Size(), fi.ModTime().UnixNano()))
	http.ServeFile(w, r, path)
}

func notFound(w http.ResponseWriter, r *http.Request) {
	if strings.HasPrefix(r.URL.Path, "/api/") {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "NOT_FOUND"})
		return
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.WriteHeader(http.StatusNotFound)
	_, _ = w.Write([]byte("Not Found"))
}

// writeJSON renders a JSON body with the status code.
func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

// headerWriter defers WriteHeader so headers (CSP etc.) stay settable,
// and records whether a status was written.
type headerWriter struct {
	http.ResponseWriter
	path    string
	written bool
}

func (h *headerWriter) WriteHeader(code int) {
	if h.written {
		return
	}
	h.written = true
	h.ResponseWriter.WriteHeader(code)
}

func (h *headerWriter) Write(b []byte) (int, error) {
	if !h.written {
		h.written = true
	}
	return h.ResponseWriter.Write(b)
}
