package httpapi

import (
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"

	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/licsvc"
	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/ratelimit"
)

// rerr maps wire error codes to HTTP exactly like Node's errorHandler:
// known client codes →400/404/401/429, anything else →500 INTERNAL.
func rerr(code string) *SrvError {
	switch code {
	case "NOT_FOUND":
		return errf("NOT_FOUND", http.StatusNotFound, nil)
	case "UNAUTHORIZED":
		return errf("UNAUTHORIZED", http.StatusUnauthorized, nil)
	case "RATE_LIMITED":
		return errf("RATE_LIMITED", http.StatusTooManyRequests, nil)
	case "QUEUE_FULL":
		e := errf("QUEUE_FULL", http.StatusTooManyRequests, nil)
		e.RetryAfter = "5"
		return e
	case "INVALID_FORMAT", "INVALID_ARGUMENT", "WEAK_PASSWORD", "UNSUPPORTED_TYPE",
		"INVALID_KEY", "HMAC_CHECK_FAILED", "EXPIRED", "DEVICE_LIMIT", "NONCE_REUSED",
		"LICENSE_SUSPENDED", "LICENSE_DISABLED", "LICENSE_REVOKED",
		"AEAD_AUTH_FAILED", "ECDH_FAILED", "INVALID_SIGNATURE", "ENVELOPE_VERSION",
		"KID_MISMATCH", "PURPOSE_MISMATCH", "KEY_MISMATCH":
		return errf(code, http.StatusBadRequest, nil)
	default:
		// unknown codes are a bug — Node falls through to500
		return errf("INTERNAL", http.StatusInternalServerError, nil)
	}
}

// licsvcErr converts *licsvc.Err to the wire error; other errors pass
// through to wrap() → generic500 (logged server-side only).
func licsvcErr(err error) error {
	if le, ok := err.(*licsvc.Err); ok {
		return rerr(le.Code)
	}
	return err
}

// registerAdmin mounts /api/apps + /api/keys (rate `adm:` then JWT —
// same middleware order as Node adminRoutes).
func (s *Server) registerAdmin() {
	adminRate := func(h Handler) Handler {
		return func(w http.ResponseWriter, r *http.Request) error {
			key := "adm:" + ratelimit.IPOf(r)
			if ok, sec, _ := s.rateAdmin.Check(key); !ok {
				w.Header().Set("Retry-After", strconv.Itoa(sec))
				return errf("RATE_LIMITED", http.StatusTooManyRequests, nil)
			}
			return h(w, r)
		}
	}
	guard := func(h Handler) Handler { return adminRate(s.authGuard(h)) }

	// ── apps ──
	s.mux.Handle("/api/apps", wrap(guard(s.handleApps)))
	s.mux.Handle("/api/apps/", wrap(guard(s.handleAppsSubtree)))

	// ── stats & audit ──
	s.mux.Handle("/api/stats", wrap(guard(s.handleStats)))
	s.mux.Handle("/api/audit", wrap(guard(s.handleAudit)))
	s.mux.Handle("/api/audit/verify", wrap(guard(s.handleAuditVerify)))

	// ── keys ──
	s.mux.Handle("/api/keys", wrap(guard(s.handleKeys)))
	s.mux.Handle("/api/keys/generate", wrap(guard(s.handleKeysGenerate)))
	s.mux.Handle("/api/keys/", wrap(guard(s.handleKeysSubtree)))
}

// handleApps — GET list | POST create (other methods →404 parity).
func (s *Server) handleApps(w http.ResponseWriter, r *http.Request) error {
	switch r.Method {
	case http.MethodGet:
		apps, err := s.Lic.ListApps()
		if err != nil {
			return err
		}
		writeJSON(w, http.StatusOK, map[string]any{"apps": apps})
		return nil
	case http.MethodPost:
		var req struct {
			Name           string `json:"name"`
			Slug           string `json:"slug"`
			Prefix         string `json:"prefix"`
			DefaultDevices *int   `json:"defaultDevices"`
		}
		if err := json.Unmarshal(Body(r), &req); err != nil {
			return errf("INVALID_FORMAT", http.StatusBadRequest, err)
		}
		dd := 1
		if req.DefaultDevices != nil {
			dd = *req.DefaultDevices
		}
		id, slug, err := s.Lic.CreateApp(req.Name, req.Slug, req.Prefix, dd)
		if err != nil {
			return licsvcErr(err)
		}
		writeJSON(w, http.StatusOK, map[string]any{"id": id, "slug": slug})
		return nil
	default:
		notFound(w, r)
		return nil
	}
}

// handleAppsSubtree — only /{slug}/bundle-config (JWT-protected config
// for protection bundles: salts hex + pubkey).
func (s *Server) handleAppsSubtree(w http.ResponseWriter, r *http.Request) error {
	if r.Method != http.MethodGet {
		notFound(w, r)
		return nil
	}
	rest := strings.TrimPrefix(r.URL.Path, "/api/apps/")
	parts := strings.Split(rest, "/")
	if len(parts) != 2 || parts[1] != "bundle-config" || parts[0] == "" {
		notFound(w, r)
		return nil
	}
	app, err := s.Lic.GetAppBySlug(parts[0])
	if err != nil {
		return err
	}
	if app == nil {
		return rerr("NOT_FOUND")
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"v": 1, "slug": app.Slug, "keyPrefix": app.KeyPrefix,
		"checkSalt": hexOf(app.KeyCheckSalt), "hwidSalt": hexOf(app.HwidSalt),
		"publicKey": app.SignPub,
	})
	return nil
}

// handleKeys — GET list (?app=&limit=).
func (s *Server) handleKeys(w http.ResponseWriter, r *http.Request) error {
	if r.Method != http.MethodGet {
		notFound(w, r)
		return nil
	}
	q := r.URL.Query()
	limit := 200
	if v := q.Get("limit"); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			limit = n
		}
	}
	keys, err := s.Lic.ListLicenses(q.Get("app"), limit)
	if err != nil {
		return licsvcErr(err)
	}
	writeJSON(w, http.StatusOK, map[string]any{"keys": keys})
	return nil
}

// handleKeysGenerate — POST /api/keys/generate.
func (s *Server) handleKeysGenerate(w http.ResponseWriter, r *http.Request) error {
	if r.Method != http.MethodPost {
		notFound(w, r)
		return nil
	}
	var req struct {
		Slug       string `json:"slug"`
		Expiry     string `json:"expiry"`
		MaxDevices *int   `json:"maxDevices"`
		Count      int    `json:"count"`
		Note       string `json:"note"`
		CustomerID *int64 `json:"customerId"`
	}
	if err := json.Unmarshal(Body(r), &req); err != nil {
		return errf("INVALID_FORMAT", http.StatusBadRequest, err)
	}
	expiry := req.Expiry
	if expiry == "" {
		expiry = "monthly"
	}
	md := 0
	if req.MaxDevices != nil {
		md = *req.MaxDevices
	}
	created, err := s.Lic.IssueKey(req.Slug, expiry, md, req.Count, req.Note, req.CustomerID)
	if err != nil {
		return licsvcErr(err)
	}
	writeJSON(w, http.StatusOK, map[string]any{"created": created})
	return nil
}

// handleKeysSubtree — /{id}/status | /{id}/reset-hwid.
func (s *Server) handleKeysSubtree(w http.ResponseWriter, r *http.Request) error {
	rest := strings.TrimPrefix(r.URL.Path, "/api/keys/")
	parts := strings.Split(rest, "/")
	if len(parts) != 2 || parts[0] == "" {
		notFound(w, r)
		return nil
	}
	id, err := strconv.ParseInt(parts[0], 10, 64)
	if err != nil {
		// Node: Number(req.params.id) NaN → Integer check fails →400
		return errf("INVALID_FORMAT", http.StatusBadRequest, err)
	}
	switch parts[1] {
	case "status":
		if r.Method != http.MethodPost {
			notFound(w, r)
			return nil
		}
		var req struct {
			Status string `json:"status"`
		}
		if err := json.Unmarshal(Body(r), &req); err != nil {
			return errf("INVALID_FORMAT", http.StatusBadRequest, err)
		}
		switch req.Status {
		case "active", "suspended", "revoked":
		default:
			return errf("INVALID_FORMAT", http.StatusBadRequest, nil)
		}
		if err := s.Lic.SetStatus(id, req.Status); err != nil {
			return licsvcErr(err)
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		return nil
	case "reset-hwid":
		if r.Method != http.MethodPost {
			notFound(w, r)
			return nil
		}
		if err := s.Lic.ResetHwid(id); err != nil {
			return licsvcErr(err)
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		return nil
	case "customer":
		if r.Method != http.MethodPatch {
			notFound(w, r)
			return nil
		}
		// PATCH /api/keys/:id/customer — absent ≠ null (unlink requires
		// an explicit null body value)
		var raw map[string]json.RawMessage
		if err := json.Unmarshal(Body(r), &raw); err != nil {
			return crmErr(&licsvc.Err{Code: "INVALID_ARGUMENT", Msg: "customerId required (null to unlink)"})
		}
		out, err := s.Crm.LinkKeyToCustomer(id, raw["customerId"])
		if err != nil {
			return crmErr(err)
		}
		writeJSON(w, http.StatusOK, out)
		return nil
	default:
		notFound(w, r)
		return nil
	}
}

func hexOf(b []byte) string { return hex.EncodeToString(b) }

func containsSlash(s string) bool { return strings.Contains(s, "/") }

// handleStats — GET /api/stats (license aggregates + platform metrics).
func (s *Server) handleStats(w http.ResponseWriter, r *http.Request) error {
	if r.Method != http.MethodGet {
		notFound(w, r)
		return nil
	}
	licStats, err := s.Lic.Stats()
	if err != nil {
		return err
	}
	m, err := s.platformMetrics()
	if err != nil {
		return err
	}
	out := map[string]any{
		"total": licStats["total"], "active": licStats["active"], "apps": licStats["apps"],
		"validations24h": m.Validations24h, "builds": m.Builds, "federation": m.Federation,
		"mode": s.Cfg.Mode,
	}
	writeJSON(w, http.StatusOK, out)
	return nil
}

// handleAudit — GET /api/audit (recent entries, limit default100 clamp1..500).
func (s *Server) handleAudit(w http.ResponseWriter, r *http.Request) error {
	if r.Method != http.MethodGet {
		notFound(w, r)
		return nil
	}
	limit := 100
	if v := r.URL.Query().Get("limit"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n != 0 {
			limit = n
		}
	}
	entries, err := s.Audit.Recent(limit)
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, map[string]any{"entries": entries})
	return nil
}

// handleAuditVerify — GET /api/audit/verify (Node verify() shape).
func (s *Server) handleAuditVerify(w http.ResponseWriter, r *http.Request) error {
	if r.Method != http.MethodGet {
		notFound(w, r)
		return nil
	}
	ok, checked, brokenAt := s.Audit.Verify()
	if ok {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "checked": checked})
		return nil
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": false, "checked": checked, "brokenAt": brokenAt})
	return nil
}
