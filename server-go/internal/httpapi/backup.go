package httpapi

// backup.go — GET /api/backup + POST /api/restore.
// Bundle format = Node routes/backup.js parity: {v:1, app:"foxforge",
// created_at, files{name:{b64(gzip(raw)), sha256, size}}} with core
// components db+secrets+master plus optional builds/<rel>.
//
// Restore is fail-closed: EVERY component is checksum-verified and the
// staged db is migrated + table-checked + AEAD-secrets-paired + audit-chain
// verified BEFORE any live file is touched. Go reopens in-process after the
// atomic swap (Node exits and lets Render restart it — same contract shape
// {ok:true, restarting:true}, different restart mechanism).

import (
	"bytes"
	"compress/gzip"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"database/sql"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/audit"
	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/db"
	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/ratelimit"
)

const (
	maxBundleComponent = 200 * 1024 * 1024 // Node MAX_DB_RAW
	restoreBodyLimit   = 64 << 20          // Node express.json({limit:'64mb'})
)

// SAFE_REL — Node path-safety regex for builds/ entries, PLUS an explicit
// dot-segment rejection: Node's regex allows ".." (BUG-034 traversal) — Go
// is strictly safer here (deviation, security-first).
var safeRelRE = regexp.MustCompile(`^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*$`)

func safeRel(name string) bool {
	if !safeRelRE.MatchString(name) {
		return false
	}
	for _, seg := range strings.Split(name, "/") {
		if seg == "." || seg == ".." || seg == "" {
			return false
		}
	}
	return true
}

type bundleFile struct {
	B64     string `json:"b64"`
	SHA256  string `json:"sha256"`
	Size    int64  `json:"size"`
}

type bundle struct {
	V         int                   `json:"v"`
	App       string                `json:"app"`
	CreatedAt int64                 `json:"created_at"`
	Files     map[string]bundleFile `json:"files"`
}

// hkdfSHA256 — RFC5869 (matches Node crypto.hkdfSync + ffproto).
func hkdfSHA256(ikm, salt []byte, info string, length int) []byte {
	prk := hmac.New(sha256.New, salt)
	prk.Write(ikm)
	salt2 := prk.Sum(nil)
	var out, t []byte
	ctr := byte(1)
	for len(out) < length {
		m := hmac.New(sha256.New, salt2)
		m.Write(t)
		m.Write([]byte(info))
		m.Write([]byte{ctr})
		t = m.Sum(nil)
		out = append(out, t...)
		ctr++
	}
	return out[:length]
}

// sealSecretsV2 — Node sealSecrets: {v:2, salt, iv, ct, tag} b64, AES-256-GCM,
// key = HKDF(master, salt, "foxforge-secrets-v2"), AAD "FF1|secrets|v2".
func sealSecretsV2(master, plaintext []byte) ([]byte, error) {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return nil, err
	}
	key := hkdfSHA256(master, salt, "foxforge-secrets-v2", 32)
	iv := make([]byte, 12)
	if _, err := rand.Read(iv); err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	ct := gcm.Seal(nil, iv, plaintext, []byte("FF1|secrets|v2"))
	tag := ct[len(ct)-16:]
	ct = ct[:len(ct)-16]
	box := map[string]any{
		"v": 2,
		"salt": base64.StdEncoding.EncodeToString(salt),
		"iv":   base64.StdEncoding.EncodeToString(iv),
		"ct":   base64.StdEncoding.EncodeToString(ct),
		"tag":  base64.StdEncoding.EncodeToString(tag),
	}
	return json.MarshalIndent(box, "", "  ")
}

// openSecretsBytes — Node openSecrets: v2 → AEAD open; other v → plaintext
// legacy box (sealed:false). Returns the secrets object.
func openSecretsBytes(raw, master []byte) (map[string]any, error) {
	var box map[string]any
	if err := json.Unmarshal(raw, &box); err != nil {
		return nil, errors.New("secrets.json corrupt")
	}
	if v, _ := box["v"].(float64); v != 2 {
		// legacy plaintext object
		return box, nil
	}
	b64 := func(k string) ([]byte, error) {
		s, _ := box[k].(string)
		b, err := base64.StdEncoding.DecodeString(s)
		if err != nil {
			return nil, fmt.Errorf("secrets %s", k)
		}
		return b, nil
	}
	salt, err := b64("salt")
	if err != nil {
		return nil, err
	}
	iv, err := b64("iv")
	if err != nil {
		return nil, err
	}
	ct, err := b64("ct")
	if err != nil {
		return nil, err
	}
	tag, err := b64("tag")
	if err != nil {
		return nil, err
	}
	key := hkdfSHA256(master, salt, "foxforge-secrets-v2", 32)
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	pt, err := gcm.Open(nil, iv, append(ct, tag...), []byte("FF1|secrets|v2"))
	if err != nil {
		return nil, errors.New("secrets AEAD open failed (tamper/wrong master)")
	}
	var secrets map[string]any
	if err := json.Unmarshal(pt, &secrets); err != nil {
		return nil, errors.New("secrets plaintext corrupt")
	}
	return secrets, nil
}

// gzipB64 + sha helpers (Node gzipB64/sha256hex parity).
func gzipB64(buf []byte) (string, error) {
	var b bytes.Buffer
	zw := gzip.NewWriter(&b)
	if _, err := zw.Write(buf); err != nil {
		return "", err
	}
	if err := zw.Close(); err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(b.Bytes()), nil
}

func ungzB64(s string) ([]byte, error) {
	raw, err := base64.StdEncoding.DecodeString(s)
	if err != nil {
		return nil, err
	}
	zr, err := gzip.NewReader(bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	defer zr.Close()
	return io.ReadAll(zr)
}

func sha256hex(buf []byte) string {
	sum := sha256.Sum256(buf)
	return hex.EncodeToString(sum[:])
}

// walkFiles — Node walkFiles (rel paths with '/').
func walkFiles(dir, relBase string, out *[]string) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	for _, e := range entries {
		rel := e.Name()
		if relBase != "" {
			rel = relBase + "/" + e.Name()
		}
		full := filepath.Join(dir, e.Name())
		if e.IsDir() {
			if err := walkFiles(full, rel, out); err != nil {
				return err
			}
		} else if e.Type().IsRegular() {
			*out = append(*out, rel)
		}
	}
	return nil
}

// replaceFile — rename with cross-device copy fallback (Node replaceFile).
func replaceFile(src, dest string) error {
	if err := os.Rename(src, dest); err == nil {
		return nil
	}
	in, rerr := os.ReadFile(src)
	if rerr != nil {
		return rerr
	}
	if werr := os.WriteFile(dest, in, 0o600); werr != nil {
		return werr
	}
	return os.Remove(src)
}

// actorOf — JWT subject of the request (default "system").
func actorOf(r *http.Request) string {
	if sub := payloadString(userFrom(r), "sub"); sub != "" {
		return sub
	}
	return "system"
}

// backupMu serializes restore swaps (only one admin op at a time).
var backupMu sync.Mutex

// lastRestoreDebug — breadcrumb of the last restore failure (in-process
// tests surface it; production ignores it).
var lastRestoreDebug atomic.Value

func dbgRestore(f string, a ...any) {
	msg := fmt.Sprintf(f, a...)
	lastRestoreDebug.Store(msg)
	fmt.Fprintln(os.Stderr, "[restore]", msg)
}

// registerBackup — /api/backup + /api/restore (JWT; rate = Node rateAdmin
// bkp:{ip} bucket — rate checked before handler body work).
func (s *Server) registerBackup() {
	s.mux.Handle("/api/backup", wrap(s.authGuard(s.rateAdminGuard("bkp", s.handleBackup))))
	s.mux.Handle("/api/restore", wrap(s.authGuard(s.rateAdminGuard("bkp", s.handleRestore))))
}

// rateAdminGuard — per-IP bucket keyed by prefix (Node r.use(rateAdmin)).
func (s *Server) rateAdminGuard(prefix string, h Handler) Handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		if ok, sec, _ := s.rateAdmin.Check(prefix + ":" + ratelimit.IPOf(r)); !ok {
			w.Header().Set("Retry-After", fmt.Sprint(sec))
			writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "RATE_LIMITED"})
			return nil
		}
		return h(w, r)
	}
}

// handleBackup — GET /api/backup: audit first (inside the snapshot), VACUUM
// INTO, gzip+sha each component, respond {v, app, created_at, files}.
func (s *Server) handleBackup(w http.ResponseWriter, r *http.Request) error {
	if r.Method != http.MethodGet {
		notFound(w, r)
		return nil
	}
	// Node: audit.record('admin', 'backup.create', sub, {}) — recorded BEFORE
	// the snapshot so this backup's trail is inside itself.
	if _, err := s.Audit.Record("admin", "backup.create", actorOf(r), map[string]any{}); err != nil {
		return err
	}

	dataDir := s.Cfg.DataDir
	tmp := filepath.Join(dataDir, ".backup-tmp")
	_ = os.RemoveAll(tmp)
	if err := os.MkdirAll(tmp, 0o700); err != nil {
		return err
	}
	defer os.RemoveAll(tmp)

	snap := filepath.Join(tmp, "snap.db")
	if _, err := s.DB.Exec("VACUUM INTO ?", snap); err != nil {
		return err
	}
	dbRaw, err := os.ReadFile(snap)
	if err != nil {
		return err
	}

	files := map[string]bundleFile{}
	add := func(name string, buf []byte) error {
		if int64(len(buf)) > maxBundleComponent {
			return errf("INVALID_ARGUMENT", http.StatusBadRequest, errors.New("component too large"))
		}
		g, err := gzipB64(buf)
		if err != nil {
			return err
		}
		files[name] = bundleFile{B64: g, SHA256: sha256hex(buf), Size: int64(len(buf))}
		return nil
	}
	if err := add("db", dbRaw); err != nil {
		return err
	}

	// secrets + master: both or neither (Node); Go-only dataDir → synthesize
	// a valid sealed pair from live config so restore's contract holds.
	secPath := filepath.Join(dataDir, "secrets.json")
	masPath := filepath.Join(dataDir, ".ffmaster")
	secRaw, secErr := os.ReadFile(secPath)
	masRaw, masErr := os.ReadFile(masPath)
	switch {
	case secErr == nil && masErr == nil:
		if err := add("secrets", secRaw); err != nil {
			return err
		}
		if err := add("master", masRaw); err != nil {
			return err
		}
	case os.IsNotExist(secErr) && os.IsNotExist(masErr):
		master := make([]byte, 32)
		if _, err := rand.Read(master); err != nil {
			return err
		}
		secrets := map[string]any{"jwtSecret": s.Cfg.JWTSecret}
		if s.Cfg.SessionPepper != "" {
			secrets["sessionPepper"] = s.Cfg.SessionPepper
		}
		if s.Cfg.Identity != nil {
			secrets["identity"] = map[string]any{
				"privateKeyPem": s.Cfg.Identity.PrivateKeyPem,
				"publicKeyPem":  s.Cfg.Identity.PublicKeyPem,
				"createdAt":     time.Now().UnixMilli(),
			}
		}
		plain, err := json.Marshal(secrets)
		if err != nil {
			return err
		}
		sealed, err := sealSecretsV2(master, plain)
		if err != nil {
			return err
		}
		if err := add("secrets", sealed); err != nil {
			return err
		}
		if err := add("master", master); err != nil {
			return err
		}
	default:
		// pair incomplete (Node INVALID_FORMAT)
		return errf("INVALID_FORMAT", http.StatusBadRequest, errors.New("secrets/master pair incomplete"))
	}

	// build artifacts
	var builds []string
	if err := walkFiles(filepath.Join(dataDir, "builds"), "", &builds); err != nil {
		return err
	}
	for _, rel := range builds {
		raw, err := os.ReadFile(filepath.Join(dataDir, "builds", filepath.FromSlash(rel)))
		if err != nil {
			return err
		}
		if err := add("builds/"+rel, raw); err != nil {
			return err
		}
	}

	writeJSON(w, http.StatusOK, bundle{
		V: 1, App: "foxforge", CreatedAt: time.Now().UnixMilli(), Files: files,
	})
	return nil
}

// handleRestore — POST /api/restore: verify everything → stage → migrate →
// secrets pair → audit-chain ↔ jwtSecret binding → record restore.apply in
// the STAGED chain → atomic swap → rebind services → {ok, restarting:true}.
func (s *Server) handleRestore(w http.ResponseWriter, r *http.Request) error {
	if r.Method != http.MethodPost {
		notFound(w, r)
		return nil
	}
	backupMu.Lock()
	defer backupMu.Unlock()

	var req struct {
		Bundle *bundle `json:"bundle"`
	}
	if err := json.Unmarshal(Body(r), &req); err != nil {
		return errf("INVALID_FORMAT", http.StatusBadRequest, err)
	}
	b := req.Bundle
	if b == nil || b.V != 1 || b.App != "foxforge" || b.Files == nil {
		if b == nil {
			dbgRestore("bundle shape: nil bundle")
		} else {
			dbgRestore("bundle shape: v=%d app=%q filesNil=%v", b.V, b.App, b.Files == nil)
		}
		return errf("INVALID_FORMAT", http.StatusBadRequest, errors.New("bundle shape"))
	}
	for _, n := range []string{"db", "secrets", "master"} {
		if _, ok := b.Files[n]; !ok {
			dbgRestore("missing %s", n)
			return errf("INVALID_FORMAT", http.StatusBadRequest, fmt.Errorf("missing %s", n))
		}
	}

	// 1) decode + verify EVERY component before touching anything live
	decoded := map[string][]byte{}
	for name, meta := range b.Files {
		isCore := name == "db" || name == "secrets" || name == "master"
		isBuild := strings.HasPrefix(name, "builds/") && safeRel(strings.TrimPrefix(name, "builds/"))
		if !isCore && !isBuild {
			dbgRestore("illegal name %q", name)
			return errf("INVALID_FORMAT", http.StatusBadRequest, fmt.Errorf("illegal file name: %s", name))
		}
		raw, err := ungzB64(meta.B64)
		if err != nil {
			dbgRestore("gzip for %s: %v", name, err)
			return errf("INVALID_FORMAT", http.StatusBadRequest, fmt.Errorf("gzip for %s", name))
		}
		if sha256hex(raw) != meta.SHA256 {
			dbgRestore("checksum for %s", name)
			return errf("INVALID_FORMAT", http.StatusBadRequest, fmt.Errorf("checksum for %s", name))
		}
		if meta.Size != 0 && int64(len(raw)) != meta.Size {
			dbgRestore("size for %s: got %d want %d", name, len(raw), meta.Size)
			return errf("INVALID_FORMAT", http.StatusBadRequest, fmt.Errorf("size for %s", name))
		}
		decoded[name] = raw
	}

	// 2) stage beside live files (live untouched on any failure)
	dataDir := s.Cfg.DataDir
	tmp := filepath.Join(dataDir, ".restore-tmp")
	_ = os.RemoveAll(tmp)
	staged := true
	defer func() {
		if staged {
			_ = os.RemoveAll(tmp)
		}
	}()
	if err := os.MkdirAll(tmp, 0o700); err != nil {
		return err
	}
	stageDb := filepath.Join(tmp, "foxforge.db")
	if err := os.WriteFile(stageDb, decoded["db"], 0o600); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(tmp, "secrets.json"), decoded["secrets"], 0o600); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(tmp, ".ffmaster"), decoded["master"], 0o600); err != nil {
		return err
	}

	// 3) validate staged db (forward migrate + required tables) + secrets pair
	if err := s.validateStaged(stageDb); err != nil {
		dbgRestore("validateStaged: %v", err)
		return err
	}
	secrets, err := openSecretsBytes(decoded["secrets"], decoded["master"])
	if err != nil {
		dbgRestore("secrets: %v", err)
		return errf("INVALID_FORMAT", http.StatusBadRequest, err)
	}
	jwtHex, _ := secrets["jwtSecret"].(string)
	if jwtHex == "" {
		dbgRestore("secrets incomplete (keys=%d)", len(secrets))
		return errf("INVALID_FORMAT", http.StatusBadRequest, errors.New("secrets incomplete"))
	}

	// 4) db must belong to THESE secrets (audit chain ↔ jwtSecret binding)
	auditKey := deriveAuditKeyHex(jwtHex)
	stagedChain, stagedDB, err := openAudit(stageDb, auditKey)
	if err != nil {
		dbgRestore("openAudit: %v", err)
		return errf("INVALID_FORMAT", http.StatusBadRequest, err)
	}
	ok, _, brokenAt := stagedChain.Verify()
	if !ok {
		dbgRestore("chain mismatch brokenAt=%d", brokenAt)
		return errf("INVALID_FORMAT", http.StatusBadRequest,
			fmt.Errorf("audit chain mismatch (brokenAt=%d) — db/secrets from different instances", brokenAt))
	}
	// apply event lands INSIDE the restored chain (survives the swap)
	if _, err := stagedChain.Record("admin", "restore.apply", actorOf(r), map[string]any{
		"from": b.CreatedAt,
	}); err != nil {
		stagedChain.Stop()
		stagedDB.Close()
		return err
	}
	// checkpoint + close BEFORE the swap: an open handle would keep a stale
	// -wal alive after rename (disk I/O error on the reopened pool)
	stagedChain.Stop()
	if err := stagedDB.Close(); err != nil {
		return err
	}

	// stage build artifacts (path-safe names already verified)
	buildNames := []string{}
	for name := range decoded {
		if strings.HasPrefix(name, "builds/") {
			buildNames = append(buildNames, name)
		}
	}
	if len(buildNames) > 0 {
		for _, n := range buildNames {
			dest := filepath.Join(tmp, filepath.FromSlash(n))
			if err := os.MkdirAll(filepath.Dir(dest), 0o700); err != nil {
				return err
			}
			if err := os.WriteFile(dest, decoded[n], 0o600); err != nil {
				return err
			}
		}
	}

	// 5) ATOMIC SWAP — close live handles first (Go reopens in-process)
	s.Audit.Stop()
	s.Lic.Stop()
	if err := s.DB.Close(); err != nil {
		return err
	}
	if err := replaceFile(stageDb, s.Cfg.DBPath); err != nil {
		return err
	}
	for _, stale := range []string{s.Cfg.DBPath + "-wal", s.Cfg.DBPath + "-shm"} {
		_ = os.Remove(stale)
	}
	if err := replaceFile(filepath.Join(tmp, "secrets.json"), filepath.Join(dataDir, "secrets.json")); err != nil {
		return err
	}
	if err := replaceFile(filepath.Join(tmp, ".ffmaster"), filepath.Join(dataDir, ".ffmaster")); err != nil {
		return err
	}
	if len(buildNames) > 0 {
		buildsDir := filepath.Join(dataDir, "builds")
		_ = os.RemoveAll(buildsDir)
		if err := os.Rename(filepath.Join(tmp, "builds"), buildsDir); err != nil {
			return err
		}
	}
	_ = os.RemoveAll(tmp)
	staged = false

	// 6) rebind config secrets (Go = in-process reopen; Node reboots from
	// the restored secrets.json) + rebuild db-backed services
	s.Cfg.JWTSecret = jwtHex
	s.Cfg.AuditKey = auditKey
	if pepper, _ := secrets["sessionPepper"].(string); pepper != "" {
		s.Cfg.SessionPepper = pepper
	}
	newDB, err := openSwappedDB(s.Cfg.DBPath)
	if err != nil {
		return err
	}
	if err := s.bindDB(newDB); err != nil {
		return err
	}

	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "restarting": true})
	return nil
}

// validateStaged — open + migrate + required-table check (Node step 2).
func (s *Server) validateStaged(stageDb string) error {
	tdb, err := openSwappedDB(stageDb)
	if err != nil {
		return errf("INVALID_FORMAT", http.StatusBadRequest, errors.New("db open failed"))
	}
	defer tdb.Close()
	if err := migrateStaged(tdb); err != nil {
		return errf("INVALID_FORMAT", http.StatusBadRequest, fmt.Errorf("migrate: %w", err))
	}
	for _, t := range []string{"admins", "apps", "licenses", "audit"} {
		var n int
		if err := tdb.QueryRow(
			"SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?", t,
		).Scan(&n); err != nil || n != 1 {
			return errf("INVALID_FORMAT", http.StatusBadRequest, fmt.Errorf("db missing table %s", t))
		}
	}
	return nil
}

// deriveAuditKeyHex — HKDF audit key from jwtSecret (Node deriveAuditKey).
func deriveAuditKeyHex(jwtSecretHex string) string {
	ikm, err := hex.DecodeString(jwtSecretHex)
	if err != nil {
		// non-hex secrets: Node Buffer.from(hex,'hex') truncates — mirror by
		// hashing the raw string bytes instead of failing closed here
		ikm = []byte(jwtSecretHex)
	}
	return hex.EncodeToString(hkdfSHA256(ikm, nil, "foxforge-audit-v1", 32))
}

// openSwappedDB — open a db file with the SAME pragmas as production.
func openSwappedDB(path string) (*sql.DB, error) {
	return db.Open(path)
}

// migrateStaged — forward-compat schema migrate on a staged db (Node migrate).
func migrateStaged(sdb *sql.DB) error {
	return db.Migrate(sdb)
}

// openAudit — audit chain over an arbitrary db file (staged validation).
// Returns the underlying *sql.DB so the caller can close it (checkpoint)
// before renaming the file.
func openAudit(path, auditKeyHex string) (*audit.Service, *sql.DB, error) {
	sdb, err := db.Open(path)
	if err != nil {
		return nil, nil, err
	}
	chain, err := audit.New(sdb, auditKeyHex)
	if err != nil {
		sdb.Close()
		return nil, nil, err
	}
	return chain, sdb, nil
}
