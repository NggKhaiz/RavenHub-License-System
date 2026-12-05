// Package licsvc — license core (apps, key issuance, simple validation).
// Port of server/src/services/license.js slice: createApp, issueKey,
// list/status/reset, simpleValidate. Handshake lands in slice5.
package licsvc

import (
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/audit"
	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/config"
	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/ffecdsa"
	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/ffkey"
	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/ffproto"
)

// Expiry windows — mirrors EXPIRY_MS (ms).
var expiryMS = map[string]int64{
	"hourly":   3_600_000,
	"daily":    86_400_000,
	"weekly":   7 * 86_400_000,
	"monthly":  30 * 86_400_000,
	"lifetime": 10 * 365 * 86_400_000,
}

var (
	slugRE  = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{1,47}$`)
	hwidRE  = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

// Err is the RavenError equivalent: code is the wire contract.
type Err struct {
	Code string
	Msg  string
}

func (e *Err) Error() string { return e.Code + ": " + e.Msg }

func failf(code, msg string) *Err { return &Err{Code: code, Msg: msg} }

// pendingJob — one in-flight handshake (memory-only, TTL + cap).
type pendingJob struct {
	cp        string
	eph       *ffproto.Ephemeral
	appID     int64
	slug      string
	createdAt int64
}

// Service — one per process; owns coalesced validation telemetry and the
// ephemeral handshake pending map.
type Service struct {
	db    *sql.DB
	audit *audit.Service
	cfg   *config.Config

	mu      sync.Mutex
	counts  map[int64]pendingCount
	pendMu  sync.Mutex
	pending map[string]*pendingJob
	stop    chan struct{}
	once    sync.Once
}

type pendingCount struct {
	n  int64
	ts int64
}

// New builds the service and starts the telemetry + handshake sweepers.
func New(db *sql.DB, chain *audit.Service, cfg *config.Config) *Service {
	s := &Service{
		db:      db,
		audit:   chain,
		cfg:     cfg,
		counts:  make(map[int64]pendingCount),
		pending: make(map[string]*pendingJob),
		stop:    make(chan struct{}),
	}
	go func() {
		t := time.NewTicker(2 * time.Second)
		defer t.Stop()
		sweep := time.NewTicker(30 * time.Second)
		defer sweep.Stop()
		for {
			select {
			case <-s.stop:
				s.Flush()
				return
			case <-t.C:
				s.Flush()
			case <-sweep.C:
				s.sweepPending()
			}
		}
	}()
	return s
}

// Stop terminates the flusher (final flush inside the goroutine).
func (s *Service) Stop() {
	s.once.Do(func() { close(s.stop) })
}

// Flush applies coalesced validation_count bumps (idempotent when empty).
func (s *Service) Flush() {
	s.mu.Lock()
	pending := s.counts
	s.counts = make(map[int64]pendingCount)
	s.mu.Unlock()
	for id, p := range pending {
		_, _ = s.db.Exec(
			"UPDATE licenses SET validation_count = validation_count + ?, last_validated_at = ? WHERE id = ?",
			p.n, p.ts, id,
		)
	}
}

func (s *Service) bump(id int64, now int64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p := s.counts[id]
	p.n++
	p.ts = now
	s.counts[id] = p
}

// ── apps ────────────────────────────────────────────────────────

// AppRow mirrors the apps table (salts stay server-side except bundle-config).
type AppRow struct {
	ID             int64
	Slug           string
	Name           string
	Status         string
	KeyPrefix      string
	KeyCheckSalt   []byte
	HwidSalt       []byte
	SignPriv       string
	SignPub        string
	CreatedAt      int64
	DefaultDevices int
}

// CreateApp — validation + keygen + atomic insert+audit (BUG-023 class).
func (s *Service) CreateApp(name, slug, prefix string, defaultDevices int) (int64, string, error) {
	if strings.TrimSpace(name) == "" || len(name) > 64 {
		return 0, "", failf("INVALID_FORMAT", "app name invalid")
	}
	if slug == "" {
		slug = strings.ToLower(name)
		slug = nonAlnum.ReplaceAllString(slug, "-")
		slug = strings.Trim(slug, "-")
		if len(slug) > 48 {
			slug = slug[:48]
		}
	}
	if !slugRE.MatchString(slug) {
		return 0, "", failf("INVALID_FORMAT", "app slug invalid")
	}
	if defaultDevices < 1 || defaultDevices > 64 {
		return 0, "", failf("INVALID_FORMAT", "defaultDevices 1..64")
	}
	if prefix == "" {
		prefix = "FOX"
	}
	keyPrefix := strings.ToUpper(prefix)
	privPEM, pubPEM, err := ffecdsa.GenerateSigningKeys()
	if err != nil {
		return 0, "", err
	}
	saltA := make([]byte, 32)
	saltB := make([]byte, 32)
	if _, err := rand.Read(saltA); err != nil {
		return 0, "", err
	}
	if _, err := rand.Read(saltB); err != nil {
		return 0, "", err
	}
	now := time.Now().UnixMilli()
	var newID int64
	err = txWrap(s.db, func(tx *sql.Tx) error {
		res, err := tx.Exec(
			`INSERT INTO apps (slug, name, key_prefix, key_check_salt, hwid_salt, sign_priv, sign_pub, created_at, default_devices)
			 VALUES (?,?,?,?,?,?,?,?,?)`,
			slug, strings.TrimSpace(name), keyPrefix, saltA, saltB, privPEM, pubPEM, now, defaultDevices,
		)
		if err != nil {
			return err
		}
		newID, err = res.LastInsertId()
		if err != nil {
			return err
		}
		_, err = s.audit.RecordInTx(tx, "system", "app.create", slug,
			map[string]any{"id": newID, "prefix": keyPrefix})
		return err
	})
	if err != nil {
		if isUnique(err) {
			return 0, "", failf("INVALID_FORMAT", "slug already exists")
		}
		return 0, "", err
	}
	return newID, slug, nil
}

var nonAlnum = regexp.MustCompile(`[^a-z0-9]+`)

// ListApps — safe columns only (no salts/keys).
func (s *Service) ListApps() ([]map[string]any, error) {
	rows, err := s.db.Query(
		"SELECT id, slug, name, status, key_prefix, created_at, default_devices FROM apps ORDER BY id",
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var (
			id, created, dd    int64
			slug, name, status, prefix string
		)
		if err := rows.Scan(&id, &slug, &name, &status, &prefix, &created, &dd); err != nil {
			return nil, err
		}
		out = append(out, map[string]any{
			"id": id, "slug": slug, "name": name, "status": status,
			"key_prefix": prefix, "created_at": created, "default_devices": dd,
		})
	}
	return out, rows.Err()
}

// GetAppBySlug — nil when missing.
func (s *Service) GetAppBySlug(slug string) (*AppRow, error) {
	var a AppRow
	err := s.db.QueryRow(
		`SELECT id, slug, name, status, key_prefix, key_check_salt, hwid_salt,
		        sign_priv, sign_pub, created_at, default_devices
		 FROM apps WHERE slug = ?`, slug,
	).Scan(&a.ID, &a.Slug, &a.Name, &a.Status, &a.KeyPrefix, &a.KeyCheckSalt,
		&a.HwidSalt, &a.SignPriv, &a.SignPub, &a.CreatedAt, &a.DefaultDevices)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &a, nil
}

// ── key issuance ────────────────────────────────────────────────

// CreatedKey — issue response element (body/chk included like Node).
type CreatedKey struct {
	ID         int64  `json:"id"`
	Key        string `json:"key"`
	ExpiryType string `json:"expiry_type"`
	ExpiresAt  int64  `json:"expires_at"`
	MaxDevices int    `json:"max_devices"`
	Body       string `json:"body"`
	Chk        string `json:"chk"`
}

// IssueKey — batch issuance in one tx with the audit row.
func (s *Service) IssueKey(slug, expiry string, maxDevices, count int, note string, customerId *int64) ([]CreatedKey, error) {
	app, err := s.GetAppBySlug(slug)
	if err != nil {
		return nil, err
	}
	if app == nil {
		return nil, failf("INVALID_FORMAT", "unknown app")
	}
	window, ok := expiryMS[expiry]
	if !ok {
		return nil, failf("INVALID_FORMAT", "unknown expiry")
	}
	if customerId != nil {
		if *customerId < 1 {
			return nil, failf("INVALID_FORMAT", "unknown customer")
		}
		var one int
		err := s.db.QueryRow("SELECT 1 FROM customers WHERE id = ?", *customerId).Scan(&one)
		if err == sql.ErrNoRows {
			return nil, failf("INVALID_FORMAT", "unknown customer")
		}
		if err != nil {
			return nil, err
		}
	}
	if count < 1 {
		count = 1
	}
	if count > 100 {
		count = 100
	}
	md := maxDevices
	if md == 0 {
		md = app.DefaultDevices
	}
	if md < 1 {
		md = 1
	}
	if md > 64 {
		md = 64
	}
	now := time.Now().UnixMilli()
	var created []CreatedKey
	err = txWrap(s.db, func(tx *sql.Tx) error {
		created = make([]CreatedKey, 0, count)
		for i := 0; i < count; i++ {
			key, body, chk, err := ffkey.Generate(app.KeyPrefix, app.KeyCheckSalt)
			if err != nil {
				return err
			}
			expiresAt := now + window
			res, err := tx.Exec(
				`INSERT INTO licenses (app_id, key, expiry_type, expires_at, max_devices, hwids, status, note, created_at, validation_count, customer_id)
				 VALUES (?,?,?,? ,?,'[]','active',?,?,0,?)`,
				app.ID, key, expiry, expiresAt, md, note, now, customerId,
			)
			if err != nil {
				return err
			}
			id, err := res.LastInsertId()
			if err != nil {
				return err
			}
			created = append(created, CreatedKey{
				ID: id, Key: key, ExpiryType: expiry, ExpiresAt: expiresAt,
				MaxDevices: md, Body: body, Chk: chk,
			})
		}
		detail := map[string]any{"count": count, "expiry": expiry}
		if customerId != nil {
			detail["customerId"] = *customerId
		} else {
			detail["customerId"] = nil
		}
		_, err := s.audit.RecordInTx(tx, "admin", "key.issue", slug, detail)
		return err
	})
	if err != nil {
		return nil, err
	}
	return created, nil
}

// ListLicenses — slug filter mirrors q.licensesByApp / allLicenses.
func (s *Service) ListLicenses(slug string, limit int) ([]map[string]any, error) {
	if limit < 1 {
		limit = 200
	}
	if limit > 500 {
		limit = 500
	}
	s.Flush()
	var (
		rows *sql.Rows
		err  error
	)
	if slug != "" {
		app, aerr := s.GetAppBySlug(slug)
		if aerr != nil {
			return nil, aerr
		}
		if app == nil {
			return nil, failf("INVALID_FORMAT", "unknown app")
		}
		rows, err = s.db.Query("SELECT * FROM licenses WHERE app_id = ? ORDER BY id DESC LIMIT ?", app.ID, limit)
	} else {
		rows, err = s.db.Query(
			`SELECT l.id, l.app_id, l.key, l.expiry_type, l.expires_at, l.max_devices,
			        l.hwids, l.status, l.note, l.created_at, l.last_validated_at,
			        l.validation_count, l.customer_id, a.slug AS app_slug
			 FROM licenses l JOIN apps a ON a.id = l.app_id ORDER BY l.id DESC LIMIT ?`, limit,
		)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanLicenseRows(rows)
}

func scanLicenseRows(rows *sql.Rows) ([]map[string]any, error) {
	cols, err := rows.Columns()
	if err != nil {
		return nil, err
	}
	out := []map[string]any{}
	for rows.Next() {
		vals := make([]any, len(cols))
		ptrs := make([]any, len(cols))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			return nil, err
		}
		m := make(map[string]any, len(cols))
		for i, c := range cols {
			m[c] = normalize(vals[i])
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// normalize — sqlite driver values → JSON-friendly Go values.
func normalize(v any) any {
	switch t := v.(type) {
	case []byte:
		return string(t)
	case int64:
		return t
	default:
		return v
	}
}

// SetStatus — license status change; missing id → NOT_FOUND (BUG-005).
func (s *Service) SetStatus(id int64, status string) error {
	return txWrap(s.db, func(tx *sql.Tx) error {
		res, err := tx.Exec("UPDATE licenses SET status = ? WHERE id = ?", status, id)
		if err != nil {
			return err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if n == 0 {
			return failf("NOT_FOUND", "license not found")
		}
		_, err = s.audit.RecordInTx(tx, "admin", "license.status", fmt.Sprintf("%d", id),
			map[string]any{"status": status})
		return err
	})
}

// ResetHwid — clear device slots; missing id → NOT_FOUND.
func (s *Service) ResetHwid(id int64) error {
	return txWrap(s.db, func(tx *sql.Tx) error {
		res, err := tx.Exec("UPDATE licenses SET hwids = '[]' WHERE id = ?", id)
		if err != nil {
			return err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if n == 0 {
			return failf("NOT_FOUND", "license not found")
		}
		_, err = s.audit.RecordInTx(tx, "admin", "license.reset-hwid", fmt.Sprintf("%d", id), nil)
		return err
	})
}

// ── simple validate ─────────────────────────────────────────────

// SimpleResult — wire shape of license.simpleValidate.
type SimpleResult struct {
	Valid     bool           `json:"valid"`
	Payload   map[string]any `json:"payload"`
	Signature string         `json:"signature"`
	Pub       string         `json:"pub"`
}

// SimpleValidate — plaintext fallback path (full policy parity with
// handshakeVerify: app gate BUG-003, hwids corrupt→[] BUG-004, signed
// payload exactly as documented BUG-006).
func (s *Service) SimpleValidate(slug, key, hwid string) (*SimpleResult, error) {
	app, err := s.GetAppBySlug(slug)
	if err != nil {
		return nil, err
	}
	if app == nil || app.Status != "active" {
		return nil, failf("INVALID_FORMAT", "unknown app")
	}
	if key == "" || hwid == "" || !hwidRE.MatchString(hwid) {
		return nil, failf("INVALID_FORMAT", "fields invalid")
	}
	ok, _, _, _, reason := ffkey.Precheck(key, app.KeyCheckSalt)
	if !ok {
		if reason == "HMAC_CHECK_FAILED" {
			return nil, failf("HMAC_CHECK_FAILED", "key rejected")
		}
		return nil, failf("INVALID_FORMAT", "key rejected")
	}

	lic, err := s.licenseByKey(app.ID, key)
	if err != nil {
		return nil, err
	}
	if lic == nil {
		return nil, failf("INVALID_KEY", "no such license")
	}
	if lic.Status != "active" {
		return nil, failf("LICENSE_"+strings.ToUpper(lic.Status), "not active")
	}
	now := time.Now().UnixMilli()
	if lic.ExpiresAt <= now {
		return nil, failf("EXPIRED", "expired")
	}
	// corrupted/non-array hwids → treat as empty (BUG-004)
	hwids := parseHwids(lic.Hwids)
	idx := -1
	for i, h := range hwids {
		if h == hwid {
			idx = i
			break
		}
	}
	if idx == -1 && len(hwids) >= lic.MaxDevices {
		return nil, failf("DEVICE_LIMIT", "device limit reached")
	}
	if idx == -1 {
		hwids = append(hwids, hwid)
		raw, err := json.Marshal(hwids)
		if err != nil {
			return nil, err
		}
		_, err = s.db.Exec(
			"UPDATE licenses SET status = ?, hwids = ?, last_validated_at = ?, validation_count = validation_count + 1 WHERE id = ?",
			lic.Status, string(raw), now, lic.ID,
		)
		if err != nil {
			return nil, err
		}
	} else {
		s.bump(lic.ID, now)
	}

	// deferred telemetry (FIFO drain before immediate records — audit.Service)
	s.audit.RecordDeferred("client", "license.validate-simple", app.Slug,
		map[string]any{"key": truncateKey(key)})

	ttlH := (lic.ExpiresAt - now) / 3_600_000
	if ttlH < 1 {
		ttlH = 1
	}
	if ttlH > 168 {
		ttlH = 168
	}
	payload := map[string]any{
		"key": key, "hwid": hwid, "app": app.Slug,
		"exp": lic.ExpiresAt, "iat": now, "ttlHours": ttlH, "v": 1,
	}
	sig, err := ffecdsa.Sign(app.SignPriv, ffecdsa.PurposeLicenseRes, payload)
	if err != nil {
		return nil, err
	}
	return &SimpleResult{Valid: true, Payload: payload, Signature: sig, Pub: app.SignPub}, nil
}

type licenseRow struct {
	ID         int64
	AppID      int64
	Key        string
	ExpiryType string
	ExpiresAt  int64
	MaxDevices int
	Hwids      string
	Status     string
	Note       string
	CreatedAt  int64
	CustomerID sql.NullInt64
}

func (s *Service) licenseByKey(appID int64, key string) (*licenseRow, error) {
	var l licenseRow
	err := s.db.QueryRow(
		`SELECT id, app_id, key, expiry_type, expires_at, max_devices, hwids,
		        status, note, created_at, customer_id
		 FROM licenses WHERE app_id = ? AND key = ?`, appID, key,
	).Scan(&l.ID, &l.AppID, &l.Key, &l.ExpiryType, &l.ExpiresAt, &l.MaxDevices,
		&l.Hwids, &l.Status, &l.Note, &l.CreatedAt, &l.CustomerID)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &l, nil
}

func parseHwids(raw string) []string {
	var hwids []string
	if err := json.Unmarshal([]byte(raw), &hwids); err != nil || hwids == nil {
		return []string{}
	}
	return hwids
}

func truncateKey(key string) string {
	if len(key) <= 12 {
		return key + "…"
	}
	return key[:12] + "…"
}

// ── shared helpers ──────────────────────────────────────────────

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

func isUnique(err error) bool {
	return err != nil && strings.Contains(err.Error(), "UNIQUE constraint")
}

// Stats — license aggregates for /api/stats (flushes telemetry first).
func (s *Service) Stats() (map[string]any, error) {
	s.Flush()
	now := time.Now().UnixMilli()
	var total, active, apps int64
	if err := s.db.QueryRow("SELECT COUNT(*) FROM licenses").Scan(&total); err != nil {
		return nil, err
	}
	if err := s.db.QueryRow(
		"SELECT COUNT(*) FROM licenses WHERE status = 'active' AND expires_at > ?", now,
	).Scan(&active); err != nil {
		return nil, err
	}
	if err := s.db.QueryRow("SELECT COUNT(*) FROM apps").Scan(&apps); err != nil {
		return nil, err
	}
	return map[string]any{"total": total, "active": active, "apps": apps}, nil
}

// ── handshake (FF1 ECDH/AEAD) ───────────────────────────────────

var nonceHexRE = regexp.MustCompile(`^[0-9a-f]{32}$`)

// sweepPending — TTL eviction + hard-cap oldest-first (Node sweeper).
func (s *Service) sweepPending() {
	now := time.Now().UnixMilli()
	ttl := int64(s.cfg.Limits.HandshakeTTLms)
	s.pendMu.Lock()
	defer s.pendMu.Unlock()
	for k, v := range s.pending {
		if now-v.createdAt > ttl {
			delete(s.pending, k)
		}
	}
	for len(s.pending) > s.cfg.Limits.MaxPendingHandshakes {
		var oldestKey string
		var oldest int64 = 1<<63 - 1
		for k, v := range s.pending {
			if v.createdAt < oldest {
				oldest = v.createdAt
				oldestKey = k
			}
		}
		delete(s.pending, oldestKey)
	}
}

// HandshakeInit — step1: ephemeral ECDH + identity-signed transcript.
func (s *Service) HandshakeInit(slug, clientPub string) (map[string]any, error) {
	if s.cfg.Identity == nil || s.cfg.Identity.PrivateKeyPem == "" {
		return nil, failf("INVALID_ARGUMENT", "server identity missing")
	}
	app, err := s.GetAppBySlug(slug)
	if err != nil {
		return nil, err
	}
	if app == nil || app.Status != "active" {
		return nil, failf("INVALID_FORMAT", "unknown app")
	}
	if len(clientPub) < 32 || len(clientPub) > 4096 {
		return nil, failf("INVALID_FORMAT", "bad client key")
	}
	eph, err := ffproto.GenerateEphemeral()
	if err != nil {
		return nil, err
	}
	nonceRaw := make([]byte, 16)
	if _, err := rand.Read(nonceRaw); err != nil {
		return nil, err
	}
	nonce := hex.EncodeToString(nonceRaw)
	transcript := map[string]any{
		"cp": clientPub, "sp": eph.PubB64, "nonce": nonce, "v": 1, "app": slug,
	}
	authSig, err := ffecdsa.Sign(s.cfg.Identity.PrivateKeyPem, ffecdsa.PurposeHandshakeAuth, transcript)
	if err != nil {
		return nil, err
	}
	kid, err := ffecdsa.KeyFingerprint(s.cfg.Identity.PublicKeyPem)
	if err != nil {
		return nil, err
	}
	s.pendMu.Lock()
	s.pending[nonce] = &pendingJob{
		cp: clientPub, eph: eph, appID: app.ID, slug: slug,
		createdAt: time.Now().UnixMilli(),
	}
	s.pendMu.Unlock()
	return map[string]any{
		"nonce": nonce, "serverPub": eph.PubB64, "authSig": authSig,
		"kid": kid, "v": 1,
	}, nil
}

// HandshakeVerify — step2: open AEAD request, run policy, sign+seal reply.
func (s *Service) HandshakeVerify(nonce string, box *ffproto.Box) (map[string]any, error) {
	if !nonceHexRE.MatchString(nonce) {
		return nil, failf("INVALID_FORMAT", "bad nonce")
	}
	s.pendMu.Lock()
	job := s.pending[nonce]
	delete(s.pending, nonce) // single-use BEFORE processing (fail-closed on retry)
	s.pendMu.Unlock()
	if job == nil {
		return nil, failf("NONCE_REUSED", "unknown or expired nonce")
	}
	app, err := s.appByID(job.appID)
	if err != nil {
		return nil, err
	}
	if app == nil || app.Status != "active" {
		return nil, failf("INVALID_FORMAT", "app unavailable")
	}
	// directional keys (salt = nonce; context bound to app slug)
	kC2S, err := job.eph.Derive(job.cp, nonce, "FF1|dir|c2s|"+app.Slug, 32)
	if err != nil {
		return nil, codeOf(err, "ECDH_FAILED")
	}
	kS2C, err := job.eph.Derive(job.cp, nonce, "FF1|dir|s2c|"+app.Slug, 32)
	if err != nil {
		return nil, codeOf(err, "ECDH_FAILED")
	}
	// open request
	pt, err := ffproto.Open(kC2S, box, "FF1|"+nonce+"|c2s")
	if err != nil {
		return nil, codeOf(err, "AEAD_AUTH_FAILED")
	}
	var req struct {
		Key  string `json:"key"`
		Hwid string `json:"hwid"`
	}
	if err := json.Unmarshal(pt, &req); err != nil {
		return nil, failf("INVALID_FORMAT", "bad payload")
	}
	if req.Key == "" || req.Hwid == "" {
		return nil, failf("INVALID_FORMAT", "payload fields missing")
	}
	now := time.Now().UnixMilli()

	// policy — verify order: precheck → lookup → status → expiry →
	// hwid format → device slots (hwidCheckFirst=false)
	chk, err := s.applyPolicy(app, req.Key, req.Hwid, now, false)
	if err != nil {
		return nil, err
	}
	// persistent single-use nonce (survives restart → replay cache)
	res, err := s.db.Exec("INSERT OR IGNORE INTO nonces (nonce, created_at) VALUES (?,?)", nonce, now)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, failf("NONCE_REUSED", "nonce already used")
	}
	// bind hwid if new slot (immediate); repeats bump coalesced counter
	if err := s.bindHwid(chk, req.Hwid, now); err != nil {
		return nil, err
	}
	s.audit.RecordDeferred("client", "license.validate", app.Slug,
		map[string]any{"key": truncateKey(req.Key)})

	// signed response envelope (per-app key), sealed to the client
	ttlH := (chk.lic.ExpiresAt - now) / 3_600_000
	if ttlH < 1 {
		ttlH = 1
	}
	if ttlH > 168 {
		ttlH = 168
	}
	payload := map[string]any{
		"nonce": nonce, "key": req.Key, "hwid": req.Hwid, "app": app.Slug,
		"exp": chk.lic.ExpiresAt, "iat": now, "ttlHours": ttlH, "v": 1,
	}
	kid, err := ffecdsa.KeyFingerprint(app.SignPub)
	if err != nil {
		return nil, err
	}
	env, err := ffproto.Pack(app.SignPriv, ffecdsa.PurposeLicenseRes, kid, payload)
	if err != nil {
		return nil, err
	}
	envJSON, err := json.Marshal(env)
	if err != nil {
		return nil, err
	}
	sealed, err := ffproto.Seal(kS2C, envJSON, "FF1|"+nonce+"|s2c")
	if err != nil {
		return nil, err
	}
	return map[string]any{"box": sealed, "kid": kid}, nil
}

func (s *Service) appByID(id int64) (*AppRow, error) {
	var a AppRow
	err := s.db.QueryRow(
		`SELECT id, slug, name, status, key_prefix, key_check_salt, hwid_salt,
		        sign_priv, sign_pub, created_at, default_devices
		 FROM apps WHERE id = ?`, id,
	).Scan(&a.ID, &a.Slug, &a.Name, &a.Status, &a.KeyPrefix, &a.KeyCheckSalt,
		&a.HwidSalt, &a.SignPriv, &a.SignPub, &a.CreatedAt, &a.DefaultDevices)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &a, nil
}

// codeOf — map ffproto error prefixes ("ECDH_FAILED: ...") to wire codes.
func codeOf(err error, fallback string) error {
	msg := err.Error()
	for _, code := range []string{
		"ECDH_FAILED", "AEAD_AUTH_FAILED", "INVALID_FORMAT",
		"INVALID_ARGUMENT", "INVALID_SIGNATURE", "ENVELOPE_VERSION",
		"KID_MISMATCH", "PURPOSE_MISMATCH",
	} {
		if len(msg) > len(code) && msg[:len(code)+2] == code+": " {
			return failf(code, msg[len(code)+2:])
		}
	}
	return failf(fallback, msg)
}

// licenseCheck — result of the shared policy gate.
type licenseCheck struct {
	lic   *licenseRow
	hwids []string
	idx   int
}

// applyPolicy — precheck → lookup → status → expiry → hwid format →
// device-slot accounting. hwidCheckFirst selects simpleValidate's early
// "fields invalid" gate vs handshakeVerify's post-expiry "bad hwid".
func (s *Service) applyPolicy(app *AppRow, key, hwid string, now int64, hwidCheckFirst bool) (*licenseCheck, error) {
	if hwidCheckFirst && (key == "" || hwid == "" || !hwidRE.MatchString(hwid)) {
		return nil, failf("INVALID_FORMAT", "fields invalid")
	}
	ok, _, _, _, reason := ffkey.Precheck(key, app.KeyCheckSalt)
	if !ok {
		if reason == "HMAC_CHECK_FAILED" {
			return nil, failf("HMAC_CHECK_FAILED", "key rejected")
		}
		return nil, failf("INVALID_FORMAT", "key rejected")
	}
	lic, err := s.licenseByKey(app.ID, key)
	if err != nil {
		return nil, err
	}
	if lic == nil {
		return nil, failf("INVALID_KEY", "no such license")
	}
	if lic.Status != "active" {
		return nil, failf("LICENSE_"+strings.ToUpper(lic.Status), "not active")
	}
	if lic.ExpiresAt <= now {
		return nil, failf("EXPIRED", "expired")
	}
	if !hwidCheckFirst && !hwidRE.MatchString(hwid) {
		return nil, failf("INVALID_FORMAT", "bad hwid")
	}
	hwids := parseHwids(lic.Hwids)
	idx := -1
	for i, h := range hwids {
		if h == hwid {
			idx = i
			break
		}
	}
	if idx == -1 && len(hwids) >= lic.MaxDevices {
		return nil, failf("DEVICE_LIMIT", "device limit reached")
	}
	return &licenseCheck{lic: lic, hwids: hwids, idx: idx}, nil
}

// bindHwid — append + immediate write (device-slot binding).
func (s *Service) bindHwid(c *licenseCheck, hwid string, now int64) error {
	if c.idx != -1 {
		s.bump(c.lic.ID, now)
		return nil
	}
	c.hwids = append(c.hwids, hwid)
	raw, err := json.Marshal(c.hwids)
	if err != nil {
		return err
	}
	_, err = s.db.Exec(
		"UPDATE licenses SET status = ?, hwids = ?, last_validated_at = ?, validation_count = validation_count + 1 WHERE id = ?",
		c.lic.Status, string(raw), now, c.lic.ID,
	)
	return err
}
