package httpapi

import (
	"encoding/json"
	"net/http"
	"strconv"

	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/ffproto"
	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/ratelimit"
)

// registerValidate mounts the public license endpoints with the two-layer
// budget of routes/validate.js: general `v4:` budget per request + strict
// `kf:` failed-outcome budget (brute-force costs attempts even under volume).
func (s *Server) registerValidate() {
	budget := func(h Handler) Handler {
		return func(w http.ResponseWriter, r *http.Request) error {
			key := "v4:" + ratelimit.IPOf(r)
			if ok, sec, _ := s.rateValidate.Check(key); !ok {
				w.Header().Set("Retry-After", strconv.Itoa(sec))
				return errf("RATE_LIMITED", http.StatusTooManyRequests, nil)
			}
			return h(w, r)
		}
	}

	// simple plaintext validate (SDK/legacy) — errors pass the kf budget
	simple := func(w http.ResponseWriter, r *http.Request) error {
		if r.Method != http.MethodPost {
			notFound(w, r)
			return nil
		}
		var req struct {
			Slug string `json:"slug"`
			Key  string `json:"key"`
			Hwid string `json:"hwid"`
		}
		if err := json.Unmarshal(Body(r), &req); err != nil {
			return errf("INVALID_FORMAT", http.StatusBadRequest, err)
		}
		res, err := s.Lic.SimpleValidate(req.Slug, req.Key, req.Hwid)
		if err != nil {
			return s.failBudget(w, r, licsvcErr(err))
		}
		writeJSON(w, http.StatusOK, res)
		return nil
	}

	s.mux.Handle("/api/v1/validate", wrap(budget(simple)))
	s.mux.Handle("/api/validate", wrap(budget(simple))) // legacy exact path

	// FF1 handshake (init errors → straight through; verify → kf budget)
	s.mux.Handle("/api/v1/handshake/init", wrap(budget(s.handleHandshakeInit)))
	s.mux.Handle("/api/v1/handshake/verify", wrap(budget(s.handleHandshakeVerify)))

	// public app key (clients pin this — safe to expose)
	s.mux.Handle("/api/v1/public-key/", wrap(budget(s.handlePublicKey)))
}

// failBudget — failed-outcome limiter (`kf:`,15/min) before rendering the
// original error; blown budget wins with429 (Node onFail parity).
func (s *Server) failBudget(w http.ResponseWriter, r *http.Request, err error) error {
	key := "kf:" + ratelimit.IPOf(r)
	if ok, sec, _ := s.rateKeyFail.Check(key); !ok {
		w.Header().Set("Retry-After", strconv.Itoa(sec))
		return errf("RATE_LIMITED", http.StatusTooManyRequests, nil)
	}
	return err
}

// handlePublicKey — GET /api/v1/public-key/:slug.
func (s *Server) handlePublicKey(w http.ResponseWriter, r *http.Request) error {
	if r.Method != http.MethodGet {
		notFound(w, r)
		return nil
	}
	slug := r.URL.Path[len("/api/v1/public-key/"):]
	if slug == "" || containsSlash(slug) {
		notFound(w, r)
		return nil
	}
	app, err := s.Lic.GetAppBySlug(slug)
	if err != nil {
		return err
	}
	if app == nil {
		return rerr("NOT_FOUND")
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"slug": app.Slug, "publicKey": app.SignPub,
		"algo": "ECDSA prime256v1 SHA256", "v": 1,
	})
	return nil
}

// handleHandshakeInit — POST /api/v1/handshake/init (v pin before crypto).
func (s *Server) handleHandshakeInit(w http.ResponseWriter, r *http.Request) error {
	if r.Method != http.MethodPost {
		notFound(w, r)
		return nil
	}
	var req struct {
		Slug      string `json:"slug"`
		ClientPub string `json:"clientPub"`
		V         int    `json:"v"`
	}
	if err := json.Unmarshal(Body(r), &req); err != nil {
		return errf("INVALID_FORMAT", http.StatusBadRequest, err)
	}
	if req.V != 1 {
		return errf("ENVELOPE_VERSION", http.StatusBadRequest, nil)
	}
	out, err := s.Lic.HandshakeInit(req.Slug, req.ClientPub)
	if err != nil {
		return licsvcErr(err)
	}
	writeJSON(w, http.StatusOK, out)
	return nil
}

// handleHandshakeVerify — POST /api/v1/handshake/verify (kf budget on errors).
func (s *Server) handleHandshakeVerify(w http.ResponseWriter, r *http.Request) error {
	if r.Method != http.MethodPost {
		notFound(w, r)
		return nil
	}
	var req struct {
		Nonce string       `json:"nonce"`
		Box   *ffproto.Box `json:"box"`
		V     int          `json:"v"`
	}
	if err := json.Unmarshal(Body(r), &req); err != nil {
		return s.failBudget(w, r, errf("INVALID_FORMAT", http.StatusBadRequest, err))
	}
	// v-mismatch is a direct400 (Node returns before onFail — no kf cost)
	if req.V != 1 {
		return errf("ENVELOPE_VERSION", http.StatusBadRequest, nil)
	}
	out, err := s.Lic.HandshakeVerify(req.Nonce, req.Box)
	if err != nil {
		return s.failBudget(w, r, licsvcErr(err))
	}
	writeJSON(w, http.StatusOK, out)
	return nil
}
