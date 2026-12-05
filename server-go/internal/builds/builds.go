// Package builds — server-side build queue (Node services/builds.js parity).
//
// Bounded (pending+running >= buildQueueMax → QUEUE_FULL), crash-recoverable
// (running → pending at boot), one worker at a time, source kept on disk
// (not in DB), raw source unlinked after the run (BUG-019 bounded disk).
// Engines run in the engined.mjs subprocess (Node buildworker parity) —
// the Go API process never blocks on a build.
package builds

import (
	"bytes"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"time"

	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/audit"
	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/config"
)

var langs = map[string]bool{"lua": true, "js": true, "go": true, "rust": true}

// Err — service-level failure carrying the HTTP error code (Node RavenError).
type Err struct {
	Code string
	Msg  string
}

func (e *Err) Error() string { return e.Code + ": " + e.Msg }

func errf(code, msg string) *Err { return &Err{Code: code, Msg: msg} }

// Job — one build row (DB columns).
type Job struct {
	ID         string
	Slug       string
	Lang       string
	Status     string
	Error      string
	Artifact   string
	SrcPath    string
	CreatedAt  int64
	StartedAt  sql.NullInt64
	FinishedAt sql.NullInt64
}

// Service — queue + single worker.
type Service struct {
	db      *sql.DB
	audit   *audit.Service
	cfg     *config.Config
	outRoot string
	pumping atomic.Bool
	paused  atomic.Bool
}

// New — mkdir output root, recover interrupted runs, return the service.
func New(db *sql.DB, chain *audit.Service, cfg *config.Config) *Service {
	outRoot := filepath.Join(cfg.DataDir, "builds")
	_ = os.MkdirAll(outRoot, 0o700)
	s := &Service{db: db, audit: chain, cfg: cfg, outRoot: outRoot}
	// crash recovery: jobs interrupted mid-run go back to the queue
	_, _ = db.Exec("UPDATE builds SET status='pending' WHERE status='running'")
	return s
}

// SetPaused — pause/resume the worker (maintenance; enqueue still counts).
func (s *Service) SetPaused(v bool) {
	s.paused.Store(v)
	if !v {
		s.pump()
	}
}

// Enqueue — validate + persist + kick the worker (async).
func (s *Service) Enqueue(slug, lang, source string) (map[string]any, error) {
	if slug == "" {
		return nil, errf("INVALID_FORMAT", "slug required")
	}
	if !langs[lang] {
		return nil, errf("INVALID_FORMAT", "lang must be lua|js|go|rust")
	}
	if source == "" {
		return nil, errf("INVALID_FORMAT", "source required")
	}
	if len(source) > s.cfg.Limits.BuildSourceMax {
		return nil, errf("INVALID_ARGUMENT", "source too large")
	}
	n, err := s.countActive()
	if err != nil {
		return nil, err
	}
	if n >= s.cfg.Limits.BuildQueueMax {
		return nil, errf("QUEUE_FULL", "build queue is full")
	}

	id, err := newID()
	if err != nil {
		return nil, err
	}
	srcPath := filepath.Join(s.outRoot, id+".src")
	if err := os.WriteFile(srcPath, []byte(source), 0o600); err != nil {
		return nil, err
	}
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	if _, err := tx.Exec(
		"INSERT INTO builds (id, slug, lang, status, created_at, src_path) VALUES (?,?,?,?,?,?)",
		id, slug, lang, "pending", time.Now().UnixMilli(), srcPath,
	); err != nil {
		tx.Rollback()
		return nil, err
	}
	if _, err := s.audit.RecordInTx(tx, "admin", "build.enqueue", slug, map[string]any{
		"id": id, "lang": lang, "bytes": len(source),
	}); err != nil {
		tx.Rollback()
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	s.pump() // fire and forget — worker runs async
	return map[string]any{"id": id, "status": "pending"}, nil
}

// Get — API view (never exposes filesystem paths).
func (s *Service) Get(id string) map[string]any {
	var j Job
	err := s.db.QueryRow(
		`SELECT id, slug, lang, status, error, artifact, src_path,
		        created_at, started_at, finished_at
		 FROM builds WHERE id = ?`, id,
	).Scan(&j.ID, &j.Slug, &j.Lang, &j.Status, &j.Error, &j.Artifact,
		&j.SrcPath, &j.CreatedAt, &j.StartedAt, &j.FinishedAt)
	if err != nil || j.ID == "" {
		return nil
	}
	return map[string]any{
		"id": j.ID, "slug": j.Slug, "lang": j.Lang, "status": j.Status,
		"error": j.Error, "created_at": j.CreatedAt,
		"started_at": nullInt(j.StartedAt), "finished_at": nullInt(j.FinishedAt),
		"hasArtifact": j.Status == "done" && j.Artifact != "",
	}
}

// ArtifactPath — absolute path only for finished builds (else "").
func (s *Service) ArtifactPath(id string) string {
	var artifact, status string
	err := s.db.QueryRow("SELECT artifact, status FROM builds WHERE id = ?", id).
		Scan(&artifact, &status)
	if err != nil || status != "done" || artifact == "" {
		return ""
	}
	return artifact
}

func nullInt(v sql.NullInt64) any {
	if v.Valid {
		return v.Int64
	}
	return nil
}

func newID() (string, error) {
	var b [6]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	return fmt.Sprintf("%x", b), nil
}

func (s *Service) countActive() (int, error) {
	rows, err := s.db.Query("SELECT status, COUNT(*) FROM builds GROUP BY status")
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	n := 0
	for rows.Next() {
		var st string
		var c int
		if err := rows.Scan(&st, &c); err != nil {
			return 0, err
		}
		if st == "pending" || st == "running" {
			n += c
		}
	}
	return n, rows.Err()
}

/* ── worker ──────────────────────────────────────────────────────────── */

// pump — single-flight async worker (double-check after exit so a job
// enqueued during teardown is never stranded).
func (s *Service) pump() {
	if s.paused.Load() {
		return
	}
	if !s.pumping.CompareAndSwap(false, true) {
		return
	}
	go func() {
		defer func() {
			s.pumping.Store(false)
			if !s.paused.Load() {
				if n, err := s.countActive(); err == nil && n > 0 {
					s.pump()
				}
			}
		}()
		s.pumpLoop()
	}()
}

func (s *Service) pumpLoop() {
	for {
		if s.paused.Load() {
			return
		}
		job := s.oldestPending()
		if job == nil {
			return
		}
		// claim (raced → re-read)
		res, err := s.db.Exec(
			"UPDATE builds SET status='running', started_at=? WHERE id=? AND status='pending'",
			time.Now().UnixMilli(), job.ID,
		)
		if err != nil {
			return
		}
		if n, _ := res.RowsAffected(); n == 0 {
			continue
		}
		s.runOne(job)
	}
}

func (s *Service) oldestPending() *Job {
	var j Job
	err := s.db.QueryRow(
		`SELECT id, slug, lang, status, error, artifact, src_path,
		        created_at, started_at, finished_at
		 FROM builds WHERE status='pending' ORDER BY created_at ASC, id ASC LIMIT 1`,
	).Scan(&j.ID, &j.Slug, &j.Lang, &j.Status, &j.Error, &j.Artifact,
		&j.SrcPath, &j.CreatedAt, &j.StartedAt, &j.FinishedAt)
	if err != nil {
		return nil
	}
	return &j
}

func (s *Service) runOne(job *Job) {
	artifact, code, err := s.execute(job)

	// finish + audit in one tx (Node db.tx parity)
	tx, txErr := s.db.Begin()
	if txErr != nil {
		return
	}
	if err == nil && code == "" {
		_, _ = tx.Exec(
			"UPDATE builds SET status='done', error='', artifact=?, finished_at=? WHERE id=?",
			artifact, time.Now().UnixMilli(), job.ID,
		)
		_, _ = s.audit.RecordInTx(tx, "admin", "build.done", job.Slug, map[string]any{
			"id": job.ID, "lang": job.Lang,
		})
	} else {
		if code == "" {
			code = "BUILD_FAILED"
		}
		_, _ = tx.Exec(
			"UPDATE builds SET status='failed', error=?, artifact='', finished_at=? WHERE id=?",
			code[:min(len(code), 64)], time.Now().UnixMilli(), job.ID,
		)
		_, _ = s.audit.RecordInTx(tx, "admin", "build.failed", job.Slug, map[string]any{
			"id": job.ID, "lang": job.Lang, "code": code,
		})
	}
	_ = tx.Commit()

	// raw source is transient — the artifact stays for download (BUG-019)
	_ = os.Remove(job.SrcPath)
}

/* ── engine subprocess ───────────────────────────────────────────────── */

const resultMarker = "__FF_RESULT__"

// execute — run the engine via engined.mjs (180s cap, Node parity).
// Returns (artifactPath, code, err): err==nil && code=="" → success.
func (s *Service) execute(job *Job) (string, string, error) {
	src, err := os.ReadFile(job.SrcPath)
	if err != nil {
		if os.IsNotExist(err) {
			return "", "ENOENT", err
		}
		return "", "BUILD_FAILED", err
	}
	if len(src) == 0 {
		return "", "INVALID_FORMAT", errors.New("empty source")
	}

	var licenseConfig any
	if job.Lang != "lua" {
		// licenseConfig built on the main thread (DB access — Node parity);
		// salts are BLOBs → engines expect hex strings
		var slug, signPub string
		var checkSalt, hwidSalt []byte
		err := s.db.QueryRow(
			"SELECT slug, key_check_salt, hwid_salt, sign_pub FROM apps WHERE slug = ?", job.Slug,
		).Scan(&slug, &checkSalt, &hwidSalt, &signPub)
		if err != nil {
			return "", "INVALID_FORMAT", errors.New("unknown app")
		}
		licenseConfig = map[string]any{
			"v": 1, "slug": slug, "apiBase": s.apiBase(),
			"checkSalt": hex.EncodeToString(checkSalt),
			"hwidSalt":  hex.EncodeToString(hwidSalt),
			"publicKey": signPub,
		}
	}

	outDir := filepath.Join(s.outRoot, job.ID)
	payload, err := json.Marshal(map[string]any{
		"lang": job.Lang, "srcPath": job.SrcPath, "outDir": outDir,
		"licenseConfig": licenseConfig, "buildId": job.ID,
	})
	if err != nil {
		return "", "BUILD_FAILED", err
	}

	nodeBin, err := exec.LookPath("node")
	if err != nil {
		return "", "TOOLCHAIN_MISSING", errors.New("node runtime not found")
	}
	driver := s.driverPath()
	if _, err := os.Stat(driver); err != nil {
		return "", "BUILD_FAILED", fmt.Errorf("engined.mjs missing: %w", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, nodeBin, driver)
	cmd.Stdin = bytes.NewReader(payload)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	runErr := cmd.Run()

	if ctx.Err() == context.DeadlineExceeded {
		return "", "BUILD_TIMEOUT", errors.New("build timeout")
	}

	// parse the marked result (immune to engine stdout noise)
	if line, ok := findResult(stdout.String()); ok {
		var r struct {
			OK       bool   `json:"ok"`
			Artifact string `json:"artifact"`
			Code     string `json:"code"`
			Message  string `json:"message"`
		}
		if json.Unmarshal([]byte(line), &r) == nil {
			if r.OK {
				return r.Artifact, "", nil
			}
			code := r.Code
			if code == "" {
				code = "BUILD_FAILED"
			}
			return "", code, errors.New(r.Message)
		}
	}
	if runErr != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = runErr.Error()
		}
		if len(msg) > 200 {
			msg = msg[:200]
		}
		return "", "BUILD_FAILED", errors.New(msg)
	}
	return "", "BUILD_FAILED", errors.New("no engine result")
}

func findResult(out string) (string, bool) {
	idx := strings.LastIndex(out, resultMarker)
	if idx < 0 {
		return "", false
	}
	rest := out[idx+len(resultMarker):]
	if end := strings.IndexByte(rest, '\n'); end >= 0 {
		rest = rest[:end]
	}
	return strings.TrimSpace(rest), true
}

func (s *Service) apiBase() string {
	if s.cfg.PublicBase != "" {
		return s.cfg.PublicBase
	}
	return fmt.Sprintf("http://127.0.0.1:%d", s.cfg.Port)
}

// driverPath — engined.mjs location (ENGINED override for tests/deploy).
func (s *Service) driverPath() string {
	if v := os.Getenv("ENGINED"); v != "" {
		return v
	}
	return filepath.Join(s.cfg.Root, "server-go", "engines", "engined.mjs")
}
