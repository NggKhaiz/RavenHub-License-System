package httpapi

import (
	"crypto/hmac"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/fedsync"
)

const fedTSSkewMs = 300_000

// fedSign — delegates to fedsync.Sign so central verifier and node client
// share ONE HMAC implementation (wire: FF1|fed|POST|path|ts|sha256hex).
func fedSign(secret, path, ts, bodyStr string) string {
	return fedsync.Sign(secret, path, ts, bodyStr)
}

// timingEqualHex — case-insensitive constant-time hex compare.
func timingEqualHex(a, b string) bool {
	a, b = strings.ToLower(a), strings.ToLower(b)
	if len(a) != len(b) {
		return false
	}
	return hmac.Equal([]byte(a), []byte(b))
}

// registerFed mounts /api/federation/* — admin routes JWT-only (Node has
// no router-level rate), pull authenticated by per-node HMAC.
func (s *Server) registerFed() {
	s.mux.Handle("/api/federation/nodes", wrap(s.authGuard(s.handleFedNodes)))
	s.mux.Handle("/api/federation/nodes/", wrap(s.authGuard(s.handleFedNodeSubtree)))
	s.mux.Handle("/api/federation/pull", wrap(s.handleFedPull))
}

// handleFedNodes — POST create (201, secret once) | GET list.
func (s *Server) handleFedNodes(w http.ResponseWriter, r *http.Request) error {
	switch r.Method {
	case http.MethodPost:
		var req struct {
			Slug string `json:"slug"`
			Name string `json:"name"`
		}
		if err := json.Unmarshal(Body(r), &req); err != nil {
			return errf("INVALID_FORMAT", http.StatusBadRequest, err)
		}
		app, err := s.Lic.GetAppBySlug(req.Slug)
		if err != nil {
			return err
		}
		if app == nil {
			return rerr("NOT_FOUND")
		}
		idRaw := make([]byte, 6)
		secRaw := make([]byte, 32)
		if _, err := rand.Read(idRaw); err != nil {
			return err
		}
		if _, err := rand.Read(secRaw); err != nil {
			return err
		}
		id := "fed_" + hex.EncodeToString(idRaw)
		secret := hex.EncodeToString(secRaw)
		name := req.Name
		if len(name) > 64 {
			name = name[:64]
		}
		now := time.Now().UnixMilli()
		err = txWrap(s.DB, func(tx *sql.Tx) error {
			if _, err := tx.Exec(
				"INSERT INTO fed_nodes (id, app_id, name, secret, created_at) VALUES (?,?,?,?,?)",
				id, app.ID, name, secret, now,
			); err != nil {
				return err
			}
			_, err := s.Audit.RecordInTx(tx, "admin", "fed.create", req.Slug, map[string]any{"id": id})
			return err
		})
		if err != nil {
			return err
		}
		// secret shown ONCE — never again
		writeJSON(w, http.StatusCreated, map[string]any{"id": id, "secret": secret, "slug": req.Slug})
		return nil
	case http.MethodGet:
		rows, err := s.DB.Query(
			`SELECT n.id, n.name, n.created_at, n.last_seen_at, a.slug
			 FROM fed_nodes n JOIN apps a ON a.id = n.app_id`,
		)
		if err != nil {
			return err
		}
		defer rows.Close()
		nodes := []map[string]any{}
		for rows.Next() {
			var (
				id, name, slug    string
				created           int64
				lastSeen          sql.NullInt64
			)
			if err := rows.Scan(&id, &name, &created, &lastSeen, &slug); err != nil {
				return err
			}
			var last any
			if lastSeen.Valid {
				last = lastSeen.Int64
			}
			nodes = append(nodes, map[string]any{
				"id": id, "name": name, "created_at": created,
				"last_seen_at": last, "slug": slug,
			})
		}
		if err := rows.Err(); err != nil {
			return err
		}
		writeJSON(w, http.StatusOK, map[string]any{"nodes": nodes})
		return nil
	default:
		notFound(w, r)
		return nil
	}
}

// handleFedNodeSubtree — DELETE /{id} (revoke immediately).
func (s *Server) handleFedNodeSubtree(w http.ResponseWriter, r *http.Request) error {
	if r.Method != http.MethodDelete {
		notFound(w, r)
		return nil
	}
	id := strings.TrimPrefix(r.URL.Path, "/api/federation/nodes/")
	if id == "" || strings.Contains(id, "/") {
		notFound(w, r)
		return nil
	}
	var (
		nodeID string
		appID  int64
	)
	err := s.DB.QueryRow("SELECT id, app_id FROM fed_nodes WHERE id = ?", id).Scan(&nodeID, &appID)
	if err == sql.ErrNoRows {
		return rerr("NOT_FOUND")
	}
	if err != nil {
		return err
	}
	err = txWrap(s.DB, func(tx *sql.Tx) error {
		if _, err := tx.Exec("DELETE FROM fed_nodes WHERE id = ?", nodeID); err != nil {
			return err
		}
		_, err := s.Audit.RecordInTx(tx, "admin", "fed.revoke", nodeID, map[string]any{"app_id": appID})
		return err
	})
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	return nil
}

// handleFedPull — POST /api/federation/pull (HMAC auth, then budget).
func (s *Server) handleFedPull(w http.ResponseWriter, r *http.Request) error {
	if r.Method != http.MethodPost {
		notFound(w, r)
		return nil
	}
	fedFail := func() error {
		return errf("FED_AUTH", http.StatusUnauthorized, nil)
	}
	nodeID := r.Header.Get("x-ff-node")
	ts := r.Header.Get("x-ff-ts")
	sig := r.Header.Get("x-ff-sig")
	if nodeID == "" || ts == "" || sig == "" {
		return fedFail()
	}
	tsN, err := strconv.ParseFloat(ts, 64)
	if err != nil || tsN != tsN || tsN > 1e15 { // NaN/absurd → reject
		return fedFail()
	}
	nowMs := float64(time.Now().UnixMilli())
	if absF(nowMs-tsN) > fedTSSkewMs {
		return fedFail()
	}
	// body string for the HMAC = RAW compact body (byte-identical to
	// Node JSON.stringify(req.body) for our clients — compact, key order
	// preserved from the wire)
	bodyStr := string(Body(r))
	var (
		secret  string
		nodeApp int64
	)
	err = s.DB.QueryRow("SELECT secret, app_id FROM fed_nodes WHERE id = ?", nodeID).Scan(&secret, &nodeApp)
	if err == sql.ErrNoRows {
		return fedFail()
	}
	if err != nil {
		return err
	}
	expect := fedSign(secret, "/api/federation/pull", ts, bodyStr)
	if !timingEqualHex(expect, sig) {
		return fedFail()
	}
	// app must still exist
	var (
		slug, name, status, keyPrefix string
		checkSalt, hwidSalt           []byte
		signPriv, signPub             string
		created                       int64
		defaultDev                    int
	)
	err = s.DB.QueryRow(
		`SELECT slug, name, status, key_prefix, key_check_salt, hwid_salt, sign_priv, sign_pub, created_at, default_devices
		 FROM apps WHERE id = ?`, nodeApp,
	).Scan(&slug, &name, &status, &keyPrefix, &checkSalt, &hwidSalt, &signPriv, &signPub, &created, &defaultDev)
	if err == sql.ErrNoRows {
		return rerr("NOT_FOUND")
	}
	if err != nil {
		return err
	}
	var req struct {
		Slug   string `json:"slug"`
		Cursor int64  `json:"cursor"`
		Limit  int    `json:"limit"`
	}
	if err := json.Unmarshal(Body(r), &req); err != nil {
		return errf("INVALID_FORMAT", http.StatusBadRequest, err)
	}
	if req.Slug != "" && req.Slug != slug {
		// invalid → no budget consumed (Node parity)
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "SLUG_MISMATCH"})
		return nil
	}
	// rate budget AFTER auth+validation — only well-formed pulls consume it
	key := "fed:" + nodeID
	if ok, sec, _ := s.rateFed.Check(key); !ok {
		w.Header().Set("Retry-After", strconv.Itoa(sec))
		return errf("RATE_LIMITED", http.StatusTooManyRequests, nil)
	}
	n := req.Limit
	if n < 1 {
		n = 1
	}
	if n > 100 {
		n = 100
	}
	cursor := req.Cursor
	if cursor < 0 {
		cursor = 0
	}
	rows, err := s.DB.Query(
		`SELECT id, key, expiry_type, expires_at, max_devices, hwids, status, note, created_at
		 FROM licenses WHERE app_id = ? AND id > ? ORDER BY id ASC LIMIT ?`, nodeApp, cursor, n,
	)
	if err != nil {
		return err
	}
	items := []map[string]any{}
	var lastID int64 = cursor
	for rows.Next() {
		var (
			id, expires, created2 int64
			keyStr, expiry, st, note string
			maxDev                  int
			hwids                   string
		)
		if err := rows.Scan(&id, &keyStr, &expiry, &expires, &maxDev, &hwids, &st, &note, &created2); err != nil {
			rows.Close()
			return err
		}
		items = append(items, map[string]any{
			"id": id, "key": keyStr, "expiry_type": expiry, "expires_at": expires,
			"max_devices": maxDev, "hwids": hwids, "status": st, "note": note,
			"created_at": created2,
		})
		lastID = id
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	if _, err := s.DB.Exec("UPDATE fed_nodes SET last_seen_at = ? WHERE id = ?", time.Now().UnixMilli(), nodeID); err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"items":        items,
		"next_cursor":  lastID,
		"has_more":     len(items) == n,
		"batch_limit":  n,
		"app": map[string]any{
			"slug": slug, "name": name, "status": status, "key_prefix": keyPrefix,
			"key_check_salt": hex.EncodeToString(checkSalt),
			"hwid_salt":      hex.EncodeToString(hwidSalt),
			"sign_priv":      signPriv, "sign_pub": signPub,
			"default_devices": defaultDev,
		},
	})
	return nil
}

func absF(v float64) float64 {
	if v < 0 {
		return -v
	}
	return v
}

// handleSync — POST /api/sync (MODE=node): run one pull cycle (JWT).
func (s *Server) handleSync(w http.ResponseWriter, r *http.Request) error {
	if r.Method != http.MethodPost {
		notFound(w, r)
		return nil
	}
	res, err := s.Fedsync.SyncOnce()
	if err != nil {
		return err // →500 INTERNAL (Node next(e) parity)
	}
	writeJSON(w, http.StatusOK, res)
	return nil
}
