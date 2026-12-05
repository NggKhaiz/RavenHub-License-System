package httpapi

// Auth routes — bootstrap (first admin, locked after), login (password +
// optional TOTP), rotating refresh, TOTP enrollment, password rotation.
// Port of server/src/routes/auth.js.

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/authn"
	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/ratelimit"
)

const refreshCookie = "ff_rt"

var usernameRe = regexp.MustCompile(`^[a-z0-9_.-]{3,32}$`)

// ── helpers ────────────────────────────────────────────────────────────

// readCookie extracts a cookie value (decodeURIComponent parity).
func readCookie(r *http.Request, name string) string {
	raw := r.Header.Get("Cookie")
	if raw == "" {
		return ""
	}
	for _, part := range strings.Split(raw, ";") {
		part = strings.TrimSpace(part)
		k, v, found := strings.Cut(part, "=")
		if k == name && found {
			dec, err := urlPathUnescape(v)
			if err == nil {
				return dec
			}
			return v
		}
	}
	return ""
}

// urlPathUnescape mirrors decodeURIComponent (percent-decoding, + kept).
func urlPathUnescape(s string) (string, error) {
	// decodeURIComponent does NOT treat '+' as space
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] == '%' && i+2 < len(s) {
			hi, ok1 := unhex(s[i+1])
			lo, ok2 := unhex(s[i+2])
			if ok1 && ok2 {
				b.WriteByte(hi<<4 | lo)
				i += 2
				continue
			}
		}
		b.WriteByte(s[i])
	}
	return b.String(), nil
}

func unhex(c byte) (byte, bool) {
	switch {
	case c >= '0' && c <= '9':
		return c - '0', true
	case c >= 'a' && c <= 'f':
		return c - 'a' + 10, true
	case c >= 'A' && c <= 'F':
		return c - 'A' + 10, true
	}
	return 0, false
}

// makeRefreshCookie — ff_rt=...; Path=/api/auth; HttpOnly; SameSite=Strict; Max-Age.
func makeRefreshCookie(raw string, maxAgeSec int, secure bool) string {
	c := refreshCookie + "=" + uriEscape(raw) +
		"; Path=/api/auth; HttpOnly; SameSite=Strict; Max-Age=" + itoa(maxAgeSec)
	if secure {
		c += "; Secure"
	}
	return c
}

func uriEscape(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' ||
			c == '-' || c == '_' || c == '.' || c == '!' || c == '~' || c == '*' || c == '\'' || c == '(' || c == ')' {
			b.WriteByte(c)
		} else {
			const hex = "0123456789ABCDEF"
			b.WriteByte('%')
			b.WriteByte(hex[c>>4])
			b.WriteByte(hex[c&0xf])
		}
	}
	return b.String()
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	var buf [20]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		buf[i] = '-'
	}
	return string(buf[i:])
}

// requireJWT — Bearer guard, fail-closed401. Returns payload or nil.
func (s *Server) requireJWT(r *http.Request) map[string]any {
	h := r.Header.Get("Authorization")
	token := ""
	if strings.HasPrefix(h, "Bearer ") {
		token = h[len("Bearer "):]
	}
	return authn.VerifyJWT(token, s.Cfg.JWTSecret)
}

// authGuard is a Handler wrapper: no valid JWT →401 UNAUTHORIZED.
func (s *Server) authGuard(h Handler) Handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		payload := s.requireJWT(r)
		if payload == nil {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "UNAUTHORIZED"})
			return nil
		}
		return h(w, r.WithContext(withUser(r.Context(), payload)))
	}
}

type ctxKeyUser struct{}

func withUser(ctx context.Context, payload map[string]any) context.Context {
	return context.WithValue(ctx, ctxKeyUser{}, payload)
}

// userFrom pulls the JWT payload set by authGuard.
func userFrom(r *http.Request) map[string]any {
	v, _ := r.Context().Value(ctxKeyUser{}).(map[string]any)
	return v
}

func payloadString(payload map[string]any, key string) string {
	s, _ := payload[key].(string)
	return s
}

// txWrap — mutation + audit commit or roll back together (BUG-027).
func txWrap(db *sql.DB, fn func(tx *sql.Tx) error) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	if err := fn(tx); err != nil {
		_ = tx.Rollback()
		return err
	}
	return tx.Commit()
}

// isUniqueViolation — bootstrap race → SETUP_LOCKED (not a500).
func isUniqueViolation(err error) bool {
	return err != nil && strings.Contains(err.Error(), "UNIQUE constraint")
}

// ── issueSession ───────────────────────────────────────────────────────

// issueSession inserts a refresh row and returns the access token plus the
// ready-made Set-Cookie value. The caller must set the header only AFTER a
// successful commit (BUG-031: a failed commit must not ship a cookie whose
// row never landed). Caller wraps in Tx together with the audit row.
func (s *Server) issueSession(tx *sql.Tx, username string) (string, string, error) {
	accessToken := authn.SignJWT(username, "access", s.Cfg.JWTSecret, s.Cfg.Limits.JWTTTLsec)
	raw, hash := authn.NewRefreshToken()
	now := time.Now().UnixMilli()
	expires := now + int64(s.Cfg.Limits.RefreshTTLsec)*1000
	if _, err := tx.Exec(
		"INSERT INTO refresh_tokens (id_hash, username, expires_at, revoked, created_at) VALUES (?,?,?,0,?)",
		hash, username, expires, now,
	); err != nil {
		return "", "", err
	}
	if _, err := tx.Exec("DELETE FROM refresh_tokens WHERE expires_at < ?", now); err != nil {
		return "", "", err
	}
	secure := s.Cfg.Env == "production"
	return accessToken, makeRefreshCookie(raw, s.Cfg.Limits.RefreshTTLsec, secure), nil
}

// ── routes ─────────────────────────────────────────────────────────────

// registerAuth mounts /api/auth/* (strict per-IP auth rate layer first).
func (s *Server) registerAuth() {
	limiter := func(h Handler) Handler {
		return func(w http.ResponseWriter, r *http.Request) error {
			key := "auth:" + ratelimit.IPOf(r)
			rate := s.rateAuth // resolved per request (tests may swap it)
			if ok, sec, _ := rate.Check(key); !ok {
				w.Header().Set("Retry-After", itoa(sec))
				writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "RATE_LIMITED"})
				return nil
			}
			return h(w, r)
		}
	}

	s.mux.Handle("/api/auth/bootstrap", wrap(limiter(s.handleBootstrap)))
	s.mux.Handle("/api/auth/login", wrap(limiter(s.handleLogin)))
	s.mux.Handle("/api/auth/refresh", wrap(limiter(s.handleRefresh)))
	s.mux.Handle("/api/auth/logout", wrap(limiter(s.handleLogout)))
	s.mux.Handle("/api/auth/me", wrap(limiter(s.authGuard(s.handleMe))))
	s.mux.Handle("/api/auth/totp/setup", wrap(limiter(s.authGuard(s.handleTotpSetup))))
	s.mux.Handle("/api/auth/totp/enable", wrap(limiter(s.authGuard(s.handleTotpEnable))))
	s.mux.Handle("/api/auth/password", wrap(limiter(s.authGuard(s.handlePassword))))
}

type adminRow struct {
	Username     string
	PasswordHash string
	TotpSecret   sql.NullString
	TotpEnabled  int
}

func (s *Server) getAdmin(username string) (*adminRow, error) {
	var a adminRow
	err := s.DB.QueryRow(
		"SELECT username, password_hash, totp_secret, totp_enabled FROM admins WHERE username = ?", username,
	).Scan(&a.Username, &a.PasswordHash, &a.TotpSecret, &a.TotpEnabled)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &a, nil
}

func (s *Server) countAdmins() (int, error) {
	var n int
	err := s.DB.QueryRow("SELECT COUNT(*) FROM admins").Scan(&n)
	return n, err
}

// POST /api/auth/bootstrap
func (s *Server) handleBootstrap(w http.ResponseWriter, r *http.Request) error {
	if r.Method != http.MethodPost {
		notFound(w, r)
		return nil
	}
	n, err := s.countAdmins()
	if err != nil {
		return err
	}
	if n > 0 {
		// no raw IPs in the chain — action name carries context
		_, _ = s.Audit.Record("system", "auth.bootstrap-denied", "", nil)
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "SETUP_LOCKED"})
		return nil
	}
	var body struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := json.Unmarshal(Body(r), &body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "INVALID_FORMAT"})
		return nil
	}
	if !usernameRe.MatchString(body.Username) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "INVALID_FORMAT"})
		return nil
	}
	hash, err := authn.HashPassword(body.Password, s.Cfg.SessionPepper)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "WEAK_PASSWORD"})
		return nil
	}
	var token, setCookie string
	err = txWrap(s.DB, func(tx *sql.Tx) error {
		if _, err := tx.Exec(
			"INSERT INTO admins (username, password_hash, totp_secret, totp_enabled, created_at) VALUES (?,?,?,?,?)",
			body.Username, hash, nil, 0, time.Now().UnixMilli(),
		); err != nil {
			return err
		}
		t, ck, err := s.issueSession(tx, body.Username)
		if err != nil {
			return err
		}
		token, setCookie = t, ck
		_, err = s.Audit.RecordInTx(tx, body.Username, "auth.bootstrap", body.Username, nil)
		return err
	})
	if err != nil {
		if isUniqueViolation(err) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "SETUP_LOCKED"})
			return nil
		}
		return err
	}
	// cookie ships only after the commit landed (BUG-031)
	w.Header().Set("Set-Cookie", setCookie)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "token": token})
	return nil
}

// POST /api/auth/login
func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) error {
	if r.Method != http.MethodPost {
		notFound(w, r)
		return nil
	}
	var body struct {
		Username string `json:"username"`
		Password string `json:"password"`
		Totp     string `json:"totp"`
	}
	if err := json.Unmarshal(Body(r), &body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "INVALID_FORMAT"})
		return nil
	}
	admin, err := s.getAdmin(body.Username)
	if err != nil {
		return err
	}
	okPass := authn.VerifyLogin(body.Password, adminPasswordHash(admin), s.Cfg.SessionPepper, admin != nil)
	if admin == nil || !okPass {
		actor := body.Username
		if actor == "" {
			actor = "unknown"
		}
		_, _ = s.Audit.Record(actor, "auth.login-fail", "", nil)
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "UNAUTHORIZED"})
		return nil
	}
	if admin.TotpEnabled == 1 {
		if !authn.TOTPVerify(admin.TotpSecret.String, body.Totp, 30) {
			_, _ = s.Audit.Record(admin.Username, "auth.login-totp-fail", "", nil)
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "TOTP_REQUIRED"})
			return nil
		}
	}
	var token, setCookie string
	err = txWrap(s.DB, func(tx *sql.Tx) error {
		t, ck, err := s.issueSession(tx, admin.Username)
		if err != nil {
			return err
		}
		token, setCookie = t, ck
		_, err = s.Audit.RecordInTx(tx, admin.Username, "auth.login", admin.Username, nil)
		return err
	})
	if err != nil {
		return err
	}
	// cookie ships only after the commit landed (BUG-031)
	w.Header().Set("Set-Cookie", setCookie)
	writeJSON(w, http.StatusOK, map[string]any{
		"token":       token,
		"username":    admin.Username,
		"totpEnabled": admin.TotpEnabled == 1,
	})
	return nil
}

func adminPasswordHash(a *adminRow) string {
	if a == nil {
		return ""
	}
	return a.PasswordHash
}

// POST /api/auth/refresh — rotating (BUG-007: MUST set the new cookie).
func (s *Server) handleRefresh(w http.ResponseWriter, r *http.Request) error {
	if r.Method != http.MethodPost {
		notFound(w, r)
		return nil
	}
	raw := readCookie(r, refreshCookie)
	if raw == "" {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "UNAUTHORIZED"})
		return nil
	}
	hash := authn.SHA256Hex(raw)
	var (
		username  string
		revoked   int
		expiresAt int64
	)
	err := s.DB.QueryRow(
		"SELECT username, revoked, expires_at FROM refresh_tokens WHERE id_hash = ?", hash,
	).Scan(&username, &revoked, &expiresAt)
	now := time.Now().UnixMilli()
	if err == sql.ErrNoRows || revoked != 0 || expiresAt <= now {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "UNAUTHORIZED"})
		return nil
	}
	if err != nil {
		return err
	}
	// rotate: revoke old first
	if _, err := s.DB.Exec("UPDATE refresh_tokens SET revoked = 1 WHERE id_hash = ?", hash); err != nil {
		return err
	}
	admin, err := s.getAdmin(username)
	if err != nil {
		return err
	}
	if admin == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "UNAUTHORIZED"})
		return nil
	}
	var setCookie string
	err = txWrap(s.DB, func(tx *sql.Tx) error {
		nraw, nhash := authn.NewRefreshToken()
		if _, err := tx.Exec(
			"INSERT INTO refresh_tokens (id_hash, username, expires_at, revoked, created_at) VALUES (?,?,?,0,?)",
			nhash, admin.Username, now+int64(s.Cfg.Limits.RefreshTTLsec)*1000, now,
		); err != nil {
			return err
		}
		if _, err := tx.Exec("DELETE FROM refresh_tokens WHERE expires_at < ?", now); err != nil {
			return err
		}
		secure := s.Cfg.Env == "production"
		setCookie = makeRefreshCookie(nraw, s.Cfg.Limits.RefreshTTLsec, secure)
		_, err := s.Audit.RecordInTx(tx, admin.Username, "auth.refresh", admin.Username, nil)
		return err
	})
	if err != nil {
		return err
	}
	// rotated cookie ships only after the commit landed (BUG-031)
	w.Header().Set("Set-Cookie", setCookie)
	writeJSON(w, http.StatusOK, map[string]string{
		"token": authn.SignJWT(admin.Username, "access", s.Cfg.JWTSecret, s.Cfg.Limits.JWTTTLsec),
	})
	return nil
}

// POST /api/auth/logout — revoke + clear cookie, always ok.
func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) error {
	if r.Method != http.MethodPost {
		notFound(w, r)
		return nil
	}
	raw := readCookie(r, refreshCookie)
	if raw != "" {
		if _, err := s.DB.Exec("UPDATE refresh_tokens SET revoked = 1 WHERE id_hash = ?", authn.SHA256Hex(raw)); err != nil {
			return err
		}
	}
	w.Header().Set("Set-Cookie", makeRefreshCookie("", 0, false))
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	return nil
}

// GET /api/auth/me
func (s *Server) handleMe(w http.ResponseWriter, r *http.Request) error {
	if r.Method != http.MethodGet {
		notFound(w, r)
		return nil
	}
	payload := userFrom(r)
	admin, err := s.getAdmin(payloadString(payload, "sub"))
	if err != nil {
		return err
	}
	if admin == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "UNAUTHORIZED"})
		return nil
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"username":    admin.Username,
		"totpEnabled": admin.TotpEnabled == 1,
	})
	return nil
}

// POST /api/auth/totp/setup — re-enroll while ON must prove the current
// code (BUG-008: stolen token must not silently downgrade2FA).
func (s *Server) handleTotpSetup(w http.ResponseWriter, r *http.Request) error {
	if r.Method != http.MethodPost {
		notFound(w, r)
		return nil
	}
	payload := userFrom(r)
	admin, err := s.getAdmin(payloadString(payload, "sub"))
	if err != nil {
		return err
	}
	if admin == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "UNAUTHORIZED"})
		return nil
	}
	if admin.TotpEnabled == 1 {
		var body struct {
			Code string `json:"code"`
		}
		_ = json.Unmarshal(Body(r), &body)
		if !authn.TOTPVerify(admin.TotpSecret.String, body.Code, 30) {
			_, _ = s.Audit.Record(admin.Username, "totp.setup-denied", admin.Username, nil)
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "TOTP_INVALID"})
			return nil
		}
	}
	secret := authn.TOTPSecret()
	err = txWrap(s.DB, func(tx *sql.Tx) error {
		if _, err := tx.Exec("UPDATE admins SET totp_secret = ?, totp_enabled = 0 WHERE username = ?", secret, admin.Username); err != nil {
			return err
		}
		_, err := s.Audit.RecordInTx(tx, admin.Username, "totp.setup", admin.Username, nil)
		return err
	})
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, map[string]string{
		"secret":  secret,
		"otpauth": authn.TOTPOtpauth(admin.Username, secret, "FoxForge"),
	})
	return nil
}

// POST /api/auth/totp/enable
func (s *Server) handleTotpEnable(w http.ResponseWriter, r *http.Request) error {
	if r.Method != http.MethodPost {
		notFound(w, r)
		return nil
	}
	payload := userFrom(r)
	admin, err := s.getAdmin(payloadString(payload, "sub"))
	if err != nil {
		return err
	}
	if admin == nil || admin.TotpSecret.String == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "INVALID_FORMAT"})
		return nil
	}
	var body struct {
		Code string `json:"code"`
	}
	_ = json.Unmarshal(Body(r), &body)
	if !authn.TOTPVerify(admin.TotpSecret.String, body.Code, 30) {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "TOTP_INVALID"})
		return nil
	}
	err = txWrap(s.DB, func(tx *sql.Tx) error {
		if _, err := tx.Exec("UPDATE admins SET totp_enabled = 1 WHERE username = ?", admin.Username); err != nil {
			return err
		}
		_, err := s.Audit.RecordInTx(tx, admin.Username, "totp.enable", admin.Username, nil)
		return err
	})
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	return nil
}

// POST /api/auth/password — wrong current401, weak next400, success
// revokes EVERY refresh session (BUG-012: totp gate when enabled).
func (s *Server) handlePassword(w http.ResponseWriter, r *http.Request) error {
	if r.Method != http.MethodPost {
		notFound(w, r)
		return nil
	}
	payload := userFrom(r)
	admin, err := s.getAdmin(payloadString(payload, "sub"))
	if err != nil {
		return err
	}
	if admin == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "UNAUTHORIZED"})
		return nil
	}
	var body struct {
		Current string `json:"current"`
		Next    string `json:"next"`
		Totp    string `json:"totp"`
	}
	if err := json.Unmarshal(Body(r), &body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "INVALID_FORMAT"})
		return nil
	}
	if admin.PasswordHash == "" || !authn.VerifyPassword(body.Current, admin.PasswordHash, s.Cfg.SessionPepper) {
		_, _ = s.Audit.Record(admin.Username, "auth.password-denied", admin.Username, nil)
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "UNAUTHORIZED"})
		return nil
	}
	if admin.TotpEnabled == 1 && !authn.TOTPVerify(admin.TotpSecret.String, body.Totp, 30) {
		_, _ = s.Audit.Record(admin.Username, "auth.password-totp-fail", admin.Username, nil)
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "TOTP_INVALID"})
		return nil
	}
	hash, err := authn.HashPassword(body.Next, s.Cfg.SessionPepper)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "WEAK_PASSWORD"})
		return nil
	}
	err = txWrap(s.DB, func(tx *sql.Tx) error {
		if _, err := tx.Exec("UPDATE admins SET password_hash = ? WHERE username = ?", hash, admin.Username); err != nil {
			return err
		}
		if _, err := tx.Exec("UPDATE refresh_tokens SET revoked = 1 WHERE username = ?", admin.Username); err != nil {
			return err
		}
		_, err := s.Audit.RecordInTx(tx, admin.Username, "auth.password-change", admin.Username, nil)
		return err
	})
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	return nil
}
