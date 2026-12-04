// Package audit — append-only keyed hash chain.
// hash_n = HMAC-SHA256(auditKey, prevHash|ts|actor|action|subject|detail).
// Keyed MAC: a DB-only attacker without server secrets cannot recompute
// history. Port of server/src/services/audit.js (deferred client
// telemetry ≤2s, admin actions always immediate, FIFO drain).
package audit

import (
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"time"
)

const genesis = "0000000000000000000000000000000000000000000000000000000000000000"

// Entry is one chain row (wire shape matches Node).
type Entry struct {
	ID       int64  `json:"id"`
	TS       int64  `json:"ts"`
	Actor    string `json:"actor"`
	Action   string `json:"action"`
	Subject  string `json:"subject"`
	Detail   string `json:"detail"`
	PrevHash string `json:"prev_hash"`
	Hash     string `json:"hash"`
}

// Service is the audit chain.
type Service struct {
	db       *sql.DB
	key      []byte
	mu       sync.Mutex
	deferred []Entry
	stopCh   chan struct{}
	once     sync.Once
}

// New requires a hex auditKey (fail-closed — keyed chain).
func New(db *sql.DB, auditKeyHex string) (*Service, error) {
	if auditKeyHex == "" {
		return nil, fmt.Errorf("[audit] auditKey required (fail-closed — keyed chain)")
	}
	key, err := hex.DecodeString(auditKeyHex)
	if err != nil || len(key) == 0 {
		return nil, fmt.Errorf("[audit] auditKey must be hex")
	}
	s := &Service{db: db, key: key, stopCh: make(chan struct{})}
	go func() {
		t := time.NewTicker(2 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-s.stopCh:
				return
			case <-t.C:
				s.Drain()
			}
		}
	}()
	return s, nil
}

// Stop releases the flusher.
func (s *Service) Stop() { s.once.Do(func() { close(s.stopCh) }) }

func entryHash(key []byte, prev string, e Entry) string {
	material := fmt.Sprintf("%s|%d|%s|%s|%s|%s", prev, e.TS, e.Actor, e.Action, e.Subject, e.Detail)
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(material))
	return hex.EncodeToString(mac.Sum(nil))
}

func canon(actor, action, subject string, detail map[string]any) Entry {
	d := "{}"
	if detail != nil {
		if b, err := json.Marshal(detail); err == nil {
			d = string(b)
			if len(d) > 2048 {
				b2, _ := json.Marshal(map[string]bool{"truncated": true})
				d = string(b2)
			}
		}
	}
	return Entry{
		TS:      time.Now().UnixMilli(),
		Actor:   clip(actor, 64),
		Action:  clip(action, 64),
		Subject: clip(subject, 128),
		Detail:  d,
	}
}

func clip(s string, n int) string {
	if len(s) > n {
		return s[:n]
	}
	return s
}

// querier is *sql.DB or *sql.Tx — chain reads/writes run on whichever
// the caller holds (atomic pair: mutation + audit share one tx).
type querier interface {
	QueryRow(query string, args ...any) *sql.Row
	Exec(query string, args ...any) (sql.Result, error)
}

func (s *Service) insertOn(q querier, e Entry) (string, error) {
	var prev sql.NullString
	err := q.QueryRow("SELECT hash FROM audit ORDER BY id DESC LIMIT 1").Scan(&prev)
	if err != nil && err != sql.ErrNoRows {
		return "", err
	}
	prevHash := genesis
	if prev.Valid {
		prevHash = prev.String
	}
	e.PrevHash = prevHash
	e.Hash = entryHash(s.key, prevHash, e)
	_, err = q.Exec(
		"INSERT INTO audit (ts, actor, action, subject, detail, prev_hash, hash) VALUES (?,?,?,?,?,?,?)",
		e.TS, e.Actor, e.Action, e.Subject, e.Detail, e.PrevHash, e.Hash,
	)
	if err != nil {
		return "", err
	}
	return e.Hash, nil
}

// RecordInTx appends inside the caller's transaction — admin mutation +
// audit row commit or roll back together (BUG-027).
func (s *Service) RecordInTx(tx *sql.Tx, actor, action, subject string, detail map[string]any) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.insertOn(tx, canon(actor, action, subject, detail))
}

// Record appends an immediate entry (admin/security path): drains
// deferred first so FIFO order holds across both queues.
func (s *Service) Record(actor, action, subject string, detail map[string]any) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.drainLocked(); err != nil {
		return "", err
	}
	return s.insertOn(s.db, canon(actor, action, subject, detail))
}

// RecordDeferred queues client telemetry (≤2s durability, batch of250).
func (s *Service) RecordDeferred(actor, action, subject string, detail map[string]any) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.deferred = append(s.deferred, canon(actor, action, subject, detail))
	if len(s.deferred) >= 250 {
		_ = s.drainLocked()
	}
}

func (s *Service) drainLocked() error {
	if len(s.deferred) == 0 {
		return nil
	}
	batch := s.deferred
	s.deferred = nil
	for _, e := range batch {
		if _, err := s.insertOn(s.db, e); err != nil {
			// DB closed (shutdown/test teardown): drop telemetry only —
			// admin actions never enter this queue.
			if isClosedErr(err) {
				return nil
			}
			return err
		}
	}
	return nil
}

func isClosedErr(err error) bool {
	msg := err.Error()
	return strings.Contains(msg, "not open") || strings.Contains(msg, "closed") || strings.Contains(msg, "database is closed")
}

// Drain flushes the deferred queue now.
func (s *Service) Drain() {
	s.mu.Lock()
	defer s.mu.Unlock()
	_ = s.drainLocked()
}

// Verify walks the WHOLE chain (BUG-020: no silent10k prefix).
// Returns ok, checked rows, brokenAt id (0 when ok).
func (s *Service) Verify() (ok bool, checked int, brokenAt int64) {
	s.mu.Lock()
	s.DrainLockedForVerify()
	s.mu.Unlock()

	rows, err := s.db.Query("SELECT id, ts, actor, action, subject, detail, prev_hash, hash FROM audit ORDER BY id ASC")
	if err != nil {
		return false, 0, 0
	}
	defer rows.Close()
	prev := genesis
	i := 0
	for rows.Next() {
		var e Entry
		if err := rows.Scan(&e.ID, &e.TS, &e.Actor, &e.Action, &e.Subject, &e.Detail, &e.PrevHash, &e.Hash); err != nil {
			return false, i, 0
		}
		expect := entryHash(s.key, prev, e)
		if !hmac.Equal([]byte(e.PrevHash), []byte(prev)) || !hmac.Equal([]byte(e.Hash), []byte(expect)) {
			return false, i, e.ID
		}
		prev = e.Hash
		i++
	}
	return true, i, 0
}

// DrainLockedForVerify is Drain under the caller's lock (Verify holds mu
// around it to avoid racing the deferred queue).
func (s *Service) DrainLockedForVerify() {
	_ = s.drainLocked()
}

// Recent returns up to500 newest entries (clamp1..500, DESC).
func (s *Service) Recent(limit int) ([]Entry, error) {
	s.mu.Lock()
	s.DrainLockedForVerify()
	s.mu.Unlock()

	if limit < 1 {
		limit = 1
	}
	if limit > 500 {
		limit = 500
	}
	rows, err := s.db.Query(
		"SELECT id, ts, actor, action, subject, detail, prev_hash, hash FROM audit ORDER BY id DESC LIMIT ?", limit,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Entry{}
	for rows.Next() {
		var e Entry
		if err := rows.Scan(&e.ID, &e.TS, &e.Actor, &e.Action, &e.Subject, &e.Detail, &e.PrevHash, &e.Hash); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, nil
}
