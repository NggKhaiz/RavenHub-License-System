// Package config — strict configuration for the FoxForge Go server.
// Mirrors server/src/config.js: fail-closed on any invalid value; secrets
// at rest are AES-256-GCM sealed with the machine key (.ffmaster).
package config

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// ── env helpers (fail-closed) ──────────────────────────────────────────

func envInt(name string, def int, min, max int) (int, error) {
	raw := os.Getenv(name)
	if raw == "" {
		return def, nil
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < min || n > max {
		return 0, fmt.Errorf("[config] %s must be an integer in %d..%d", name, min, max)
	}
	return n, nil
}

func envStr(name, def string, max int) (string, error) {
	raw := os.Getenv(name)
	if raw == "" {
		return def, nil
	}
	if len(raw) > max {
		return "", fmt.Errorf("[config] %s too long", name)
	}
	return raw, nil
}

func envOneOf(name, def string, allowed []string) (string, error) {
	raw := os.Getenv(name)
	if raw == "" {
		raw = def
	}
	for _, a := range allowed {
		if raw == a {
			return raw, nil
		}
	}
	return "", fmt.Errorf("[config] %s must be one of %s", name, strings.Join(allowed, "|"))
}

// ── HKDF-SHA256 (RFC 5869) — stdlib has no hkdf before go1.24 and we
// want zero surprises across toolchains ────────────────────────────────

func hkdfSHA256(secret, salt, info []byte, keyLen int) []byte {
	// Extract
	if len(salt) == 0 {
		salt = make([]byte, sha256.Size)
	}
	ex := hmac.New(sha256.New, salt)
	ex.Write(secret)
	prk := ex.Sum(nil)
	// Expand
	var (
		out  []byte
		t    []byte
		cnt  byte = 1
		infoLen  = len(info)
	)
	for len(out) < keyLen {
		m := hmac.New(sha256.New, prk)
		m.Write(t)
		m.Write(info)
		m.Write([]byte{cnt})
		t = m.Sum(nil)
		out = append(out, t...)
		cnt++
	}
	_ = infoLen
	return out[:keyLen]
}

// ── secrets at rest ────────────────────────────────────────────────────

// Identity is the server signing keypair (ECDSA P-256, PEM).
type Identity struct {
	PrivateKeyPem string `json:"privateKeyPem"`
	PublicKeyPem  string `json:"publicKeyPem"`
	CreatedAt     int64  `json:"createdAt"`
}

func masterPath(dataDir string) string { return filepath.Join(dataDir, ".ffmaster") }

func loadOrCreateMaster(dataDir string) ([]byte, error) {
	p := masterPath(dataDir)
	if raw, err := os.ReadFile(p); err == nil {
		if len(raw) != 32 {
			return nil, errors.New("[config] data/.ffmaster corrupt (need 32 bytes) — refusing to boot")
		}
		return raw, nil
	}
	k := make([]byte, 32)
	if _, err := rand.Read(k); err != nil {
		return nil, err
	}
	if err := writeSecretFile(p, k); err != nil {
		return nil, err
	}
	return k, nil
}

func writeSecretFile(path string, data []byte) error {
	if err := os.WriteFile(path, data, 0o600); err != nil {
		return err
	}
	// best effort (no-op on windows)
	_ = os.Chmod(path, 0o600)
	return nil
}

type sealedBox struct {
	V    int    `json:"v"`
	Salt string `json:"salt"`
	IV   string `json:"iv"`
	Ct   string `json:"ct"`
	Tag  string `json:"tag"`
}

func sealSecrets(obj map[string]any, master []byte) ([]byte, error) {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return nil, err
	}
	key := hkdfSHA256(master, salt, []byte("foxforge-secrets-v2"), 32)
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
	pt, err := json.Marshal(obj)
	if err != nil {
		return nil, err
	}
	ct := gcm.Seal(nil, iv, pt, []byte("FF1|secrets|v2"))
	// last16 bytes = tag (Go's Seal appends tag to ciphertext)
	tag := ct[len(ct)-16:]
	ct = ct[:len(ct)-16]
	box := sealedBox{
		V:    2,
		Salt: base64.StdEncoding.EncodeToString(salt),
		IV:   base64.StdEncoding.EncodeToString(iv),
		Ct:   base64.StdEncoding.EncodeToString(ct),
		Tag:  base64.StdEncoding.EncodeToString(tag),
	}
	return json.MarshalIndent(box, "", "  ")
}

func openSecrets(raw []byte, master []byte) (map[string]any, bool, error) {
	var box sealedBox
	if err := json.Unmarshal(raw, &box); err != nil {
		return nil, false, errors.New("[config] data/secrets.json corrupt — refusing to boot (fail-closed)")
	}
	if box.V != 2 {
		// legacy plaintext JSON (no version marker) → caller re-seals
		var legacy map[string]any
		if err := json.Unmarshal(raw, &legacy); err != nil {
			return nil, false, errors.New("[config] data/secrets.json corrupt — refusing to boot (fail-closed)")
		}
		return legacy, false, nil
	}
	salt, err := base64.StdEncoding.DecodeString(box.Salt)
	if err != nil {
		return nil, false, errors.New("[config] data/secrets.json corrupt — refusing to boot (fail-closed)")
	}
	iv, err := base64.StdEncoding.DecodeString(box.IV)
	if err != nil {
		return nil, false, errors.New("[config] data/secrets.json corrupt — refusing to boot (fail-closed)")
	}
	ct, err := base64.StdEncoding.DecodeString(box.Ct)
	if err != nil {
		return nil, false, errors.New("[config] data/secrets.json corrupt — refusing to boot (fail-closed)")
	}
	tag, err := base64.StdEncoding.DecodeString(box.Tag)
	if err != nil {
		return nil, false, errors.New("[config] data/secrets.json corrupt — refusing to boot (fail-closed)")
	}
	key := hkdfSHA256(master, salt, []byte("foxforge-secrets-v2"), 32)
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, false, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, false, err
	}
	full := append(append([]byte{}, ct...), tag...)
	pt, err := gcm.Open(nil, iv, full, []byte("FF1|secrets|v2"))
	if err != nil {
		return nil, false, errors.New("[config] data/secrets.json failed AEAD open (tamper/wrong master) — refusing to boot")
	}
	var secrets map[string]any
	if err := json.Unmarshal(pt, &secrets); err != nil {
		return nil, false, errors.New("[config] data/secrets.json corrupt — refusing to boot (fail-closed)")
	}
	return secrets, true, nil
}

func generateIdentity() (*Identity, error) {
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	privDER, err := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil {
		return nil, err
	}
	pubDER, err := x509.MarshalPKIXPublicKey(&priv.PublicKey)
	if err != nil {
		return nil, err
	}
	return &Identity{
		PrivateKeyPem: string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: privDER})),
		PublicKeyPem:  string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: pubDER})),
		CreatedAt:     time.Now().UnixMilli(),
	}, nil
}

// loadSecrets loads data/secrets.json (sealed), filling jwtSecret and
// sessionPepper (and identity when withIdentity) — always persisted
// sealed, mirroring the Node loader.
func loadSecrets(dataDir string, withIdentity bool) (map[string]any, string, error) {
	file := filepath.Join(dataDir, "secrets.json")
	secrets := map[string]any{}
	dirty := false
	if raw, err := os.ReadFile(file); err == nil {
		master, err := loadOrCreateMaster(dataDir)
		if err != nil {
			return nil, "", err
		}
		opened, sealed, err := openSecrets(raw, master)
		if err != nil {
			return nil, "", err
		}
		secrets = opened
		if !sealed {
			dirty = true // legacy plaintext → re-seal now
		}
	}
	need := func(k string, gen func() string) {
		if s, ok := secrets[k].(string); ok && len(s) >= 32 {
			return
		}
		secrets[k] = gen()
		dirty = true
	}
	need("jwtSecret", func() string {
		b := make([]byte, 32)
		_, _ = rand.Read(b)
		return hex.EncodeToString(b)
	})
	need("sessionPepper", func() string {
		b := make([]byte, 32)
		_, _ = rand.Read(b)
		return hex.EncodeToString(b)
	})
	if withIdentity {
		if !hasIdentity(secrets) {
			id, err := generateIdentity()
			if err != nil {
				return nil, "", err
			}
			secrets["identity"] = id
			dirty = true
		}
	}
	_, statErr := os.Stat(file)
	if dirty || statErr == nil {
		master, err := loadOrCreateMaster(dataDir)
		if err != nil {
			return nil, "", err
		}
		sealed, err := sealSecrets(secrets, master)
		if err != nil {
			return nil, "", err
		}
		if err := writeSecretFile(file, sealed); err != nil {
			return nil, "", err
		}
	}
	return secrets, file, nil
}

// ── Limits / Fed / Config ──────────────────────────────────────────────

// Limits are the load-shedding budgets (defaults safe for Render free 512MB).
type Limits struct {
	RateGlobalPerMin     int
	RateIpPerMin         int
	RateAuthPerMin       int
	RateValidatePerMin   int
	RateFedPerMin        int
	JSONBodyBytes        int64
	HandshakeTTLms       int
	JWTTTLsec            int
	RefreshTTLsec        int
	NonceRetentionMs     int
	MaxPendingHandshakes int
	BuildQueueMax        int
	BuildWorkerIdleMs    int
	BuildSourceMax       int
}

// Fed is the federation (MODE=node) configuration.
type Fed struct {
	CentralURL  string
	NodeID      string
	Secret      string
	Slug        string
	IntervalMs  int
}

// Config mirrors the frozen object returned by Node loadConfig.
type Config struct {
	Root      string
	DataDir   string
	Mode      string
	Env       string
	Host      string
	Port      int
	DBPath    string
	Limits    Limits
	Fed       Fed
	PublicBase string

	SecretsFile  string
	JWTSecret    string
	AuditKey     string // hex — HKDF anchor of the audit hash chain
	SessionPepper string
	Identity     *Identity
}

// hasIdentity reports whether secrets already carries an identity — as a
// freshly-generated *Identity (first load) or as map[string]any (re-load
// from the sealed file).
func hasIdentity(secrets map[string]any) bool {
	switch v := secrets["identity"].(type) {
	case *Identity:
		return v != nil && v.PrivateKeyPem != ""
	case map[string]any:
		s, _ := v["privateKeyPem"].(string)
		return s != ""
	default:
		return false
	}
}

// Load mirrors Node loadConfig({withIdentity}).
func Load(withIdentity bool) (*Config, error) {
	root := os.Getenv("RAVEN_ROOT")
	if root == "" {
		wd, err := os.Getwd()
		if err != nil {
			return nil, err
		}
		root = wd
	}
	root, err := filepath.Abs(root)
	if err != nil {
		return nil, err
	}
	dataDirRel, err := envStr("DATA_DIR", "./data", 4096)
	if err != nil {
		return nil, err
	}
	dataDir := dataDirRel
	if !filepath.IsAbs(dataDir) {
		dataDir = filepath.Join(root, dataDirRel)
	}
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return nil, err
	}

	mode, err := envOneOf("MODE", "central", []string{"central", "node"})
	if err != nil {
		return nil, err
	}
	env, err := envOneOf("NODE_ENV", "development", []string{"development", "production", "test"})
	if err != nil {
		return nil, err
	}
	host, err := envStr("HOST", "0.0.0.0", 4096)
	if err != nil {
		return nil, err
	}
	port, err := envInt("PORT", 5000, 1, 65535)
	if err != nil {
		return nil, err
	}
	dbRel, err := envStr("DB_PATH", "./data/foxforge.db", 4096)
	if err != nil {
		return nil, err
	}
	dbPath := dbRel
	if !filepath.IsAbs(dbPath) {
		dbPath = filepath.Join(root, dbRel)
	}

	li := func(name string, def, min, max int) (int, error) { return envInt(name, def, min, max) }
	var lim Limits
	steps := []struct {
		name string
		dst  *int
		def  int
		min  int
		max  int
	}{
		{"RATE_LIMIT_GLOBAL", &lim.RateGlobalPerMin, 300, 10, 1_000_000},
		{"RATE_LIMIT_IP", &lim.RateIpPerMin, 60, 1, 1_000_000},
		{"RATE_LIMIT_AUTH", &lim.RateAuthPerMin, 10, 1, 1000},
		{"RATE_LIMIT_VALIDATE", &lim.RateValidatePerMin, 120, 1, 1_000_000},
		{"RATE_LIMIT_FED", &lim.RateFedPerMin, 60, 1, 1_000_000},
		{"HANDSHAKE_TTL_MS", &lim.HandshakeTTLms, 300_000, 10_000, 900_000},
		{"JWT_TTL_SEC", &lim.JWTTTLsec, 900, 60, 86_400},
		{"REFRESH_TTL_SEC", &lim.RefreshTTLsec, 604_800, 3600, 7_776_000},
		{"NONCE_RETENTION_MS", &lim.NonceRetentionMs, 3_600_000, 60_000, 86_400_000},
		{"MAX_PENDING_HANDSHAKES", &lim.MaxPendingHandshakes, 5000, 100, 100_000},
		{"BUILD_QUEUE_MAX", &lim.BuildQueueMax, 10, 1, 100},
		{"BUILD_WORKER_IDLE_MS", &lim.BuildWorkerIdleMs, 60_000, 1000, 3_600_000},
		{"BUILD_SOURCE_MAX", &lim.BuildSourceMax, 262_144, 1024, 1_048_576},
	}
	for _, s := range steps {
		v, err := li(s.name, s.def, s.min, s.max)
		if err != nil {
			return nil, err
		}
		*s.dst = v
	}
	body, err := envInt("JSON_BODY_LIMIT", 65536, 1024, 1_048_576)
	if err != nil {
		return nil, err
	}
	lim.JSONBodyBytes = int64(body)

	central, err := envStr("FED_CENTRAL_URL", "", 4096)
	if err != nil {
		return nil, err
	}
	nodeID, err := envStr("FED_ID", "", 4096)
	if err != nil {
		return nil, err
	}
	secret, err := envStr("FED_SECRET", "", 4096)
	if err != nil {
		return nil, err
	}
	slug, err := envStr("FED_SLUG", "", 4096)
	if err != nil {
		return nil, err
	}
	interval, err := envInt("SYNC_INTERVAL_MS", 0, 0, 3_600_000)
	if err != nil {
		return nil, err
	}
	publicBase, err := envStr("PUBLIC_BASE", "", 4096)
	if err != nil {
		return nil, err
	}

	secrets, secretsFile, err := loadSecrets(dataDir, withIdentity)
	if err != nil {
		return nil, err
	}

	jwtSecret := os.Getenv("JWT_SECRET")
	if jwtSecret == "" {
		if s, ok := secrets["jwtSecret"].(string); ok {
			jwtSecret = s
		}
	}
	// auditKey = HKDF-SHA256(hex-decoded jwtSecret, salt="", info="foxforge-audit-v1")
	jwtBytes, err := hex.DecodeString(jwtSecret)
	if err != nil || len(jwtBytes) == 0 {
		return nil, errors.New("[config] jwtSecret must be hex")
	}
	auditKey := hex.EncodeToString(hkdfSHA256(jwtBytes, nil, []byte("foxforge-audit-v1"), 32))

	pepper := os.Getenv("SESSION_PEPPER")
	if pepper == "" {
		if s, ok := secrets["sessionPepper"].(string); ok {
			pepper = s
		}
	}

	cfg := &Config{
		Root:        root,
		DataDir:     dataDir,
		Mode:        mode,
		Env:         env,
		Host:        host,
		Port:        port,
		DBPath:      dbPath,
		Limits:      lim,
		Fed:         Fed{CentralURL: trimTrailingSlash(central), NodeID: nodeID, Secret: secret, Slug: slug, IntervalMs: interval},
		PublicBase:  trimTrailingSlash(publicBase),
		SecretsFile: secretsFile,
		JWTSecret:   jwtSecret,
		AuditKey:    auditKey,
		SessionPepper: pepper,
	}
	if withIdentity {
		switch v := secrets["identity"].(type) {
		case *Identity:
			if v == nil || v.PrivateKeyPem == "" {
				return nil, errors.New("[config] server identity missing — refusing to boot (fail-closed)")
			}
			cfg.Identity = v
		case map[string]any:
			priv, _ := v["privateKeyPem"].(string)
			pub, _ := v["publicKeyPem"].(string)
			if priv == "" {
				return nil, errors.New("[config] server identity missing — refusing to boot (fail-closed)")
			}
			created := int64(0)
			switch c := v["createdAt"].(type) {
			case float64:
				created = int64(c)
			case int64:
				created = c
			}
			cfg.Identity = &Identity{PrivateKeyPem: priv, PublicKeyPem: pub, CreatedAt: created}
		default:
			return nil, errors.New("[config] server identity missing — refusing to boot (fail-closed)")
		}
	}
	return cfg, nil
}

func trimTrailingSlash(s string) string { return strings.TrimRight(s, "/") }
