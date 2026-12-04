// Package fedsync — MODE=node sync client: pulls license batches from the
// central server (port of server/src/services/fedsync.js). Batch-first:
// loop while has_more, but on429 STOP immediately with Retry-After.
package fedsync

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/audit"
	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/config"
)

// ── HMAC (shared with the central pull verifier) ────────────────

// Material — "FF1|fed|POST|path|ts|sha256hex(body)".
func Material(path, ts, bodyStr string) string {
	sum := sha256.Sum256([]byte(bodyStr))
	return "FF1|fed|POST|" + path + "|" + ts + "|" + hex.EncodeToString(sum[:])
}

// Sign — HMAC-SHA256hex over the material.
func Sign(secret, path, ts, bodyStr string) string {
	m := hmac.New(sha256.New, []byte(secret))
	m.Write([]byte(Material(path, ts, bodyStr)))
	return hex.EncodeToString(m.Sum(nil))
}

// ── client ──────────────────────────────────────────────────────

// Result mirrors Node's syncOnce() response shapes.
type Result struct {
	OK            bool   `json:"ok"`
	Reason        string `json:"reason,omitempty"`
	Synced        int    `json:"synced"`
	Cursor        int64  `json:"cursor"`
	Batches       int    `json:"batches,omitempty"`
	Throttled     bool   `json:"throttled,omitempty"`
	RetryAfterSec int    `json:"retryAfterSec,omitempty"`
}

// Client pulls batches for one configured slug.
type Client struct {
	fed    config.Fed
	db     *sql.DB
	audit  *audit.Service
	http   *http.Client
	mu     sync.Mutex // serializes syncOnce (interval + manual route)
	stopped bool
}

// New builds the client (http timeout8s like Node's AbortController).
func New(fed config.Fed, db *sql.DB, chain *audit.Service) *Client {
	return &Client{
		fed:   fed,
		db:    db,
		audit: chain,
		http:  &http.Client{Timeout: 8 * time.Second},
	}
}

// Configured — all four fields present (Node configured()).
func (c *Client) Configured() bool {
	return c.fed.CentralURL != "" && c.fed.NodeID != "" && c.fed.Secret != "" && c.fed.Slug != ""
}

// SyncOnce — pull all pending batches.
func (c *Client) SyncOnce() (Result, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.Configured() {
		return Result{OK: false, Reason: "NOT_CONFIGURED"}, nil
	}
	cursor, err := c.getState()
	if err != nil {
		return Result{OK: false, Reason: "STATE", Synced: 0, Cursor: 0}, err
	}
	start := cursor
	synced := 0
	batches := 0
	for {
		body := fmt.Sprintf(`{"slug":%q,"cursor":%d,"limit":100}`, c.fed.Slug, cursor)
		ts := fmt.Sprintf("%d", time.Now().UnixMilli())
		sig := Sign(c.fed.Secret, "/api/federation/pull", ts, body)
		req, err := http.NewRequest(http.MethodPost,
			strings.TrimRight(c.fed.CentralURL, "/")+"/api/federation/pull",
			bytes.NewBufferString(body))
		if err != nil {
			return Result{OK: false, Reason: "NETWORK", Synced: synced, Cursor: cursor}, nil
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("x-ff-node", c.fed.NodeID)
		req.Header.Set("x-ff-ts", ts)
		req.Header.Set("x-ff-sig", sig)
		resp, err := c.http.Do(req)
		if err != nil {
			return Result{OK: false, Reason: "NETWORK", Synced: synced, Cursor: cursor}, nil
		}
		if resp.StatusCode == http.StatusTooManyRequests {
			ra := 5
			if v := resp.Header.Get("Retry-After"); v != "" {
				if n, err := strconvAtoi(v); err == nil && n > 0 {
					ra = n
				}
			}
			resp.Body.Close()
			return Result{OK: true, Synced: synced, Cursor: cursor, Throttled: true, RetryAfterSec: ra}, nil
		}
		if resp.StatusCode < 200 || resp.StatusCode > 299 {
			resp.Body.Close()
			return Result{OK: false, Reason: fmt.Sprintf("HTTP_%d", resp.StatusCode),
				Synced: synced, Cursor: cursor}, nil
		}
		raw, err := io.ReadAll(io.LimitReader(resp.Body, 32<<20))
		resp.Body.Close()
		if err != nil {
			return Result{OK: false, Reason: "NETWORK", Synced: synced, Cursor: cursor}, nil
		}
		var batch struct {
			Items []map[string]any `json:"items"`
			NextCursor *int64      `json:"next_cursor"`
			HasMore    bool        `json:"has_more"`
			App        *appPayload `json:"app"`
		}
		if err := json.Unmarshal(raw, &batch); err != nil {
			return Result{OK: false, Reason: "MALFORMED", Synced: synced, Cursor: cursor}, nil
		}
		n, err := c.upsertFromBatch(batch.App, batch.Items)
		if err != nil {
			return Result{OK: false, Reason: "UPSERT", Synced: synced, Cursor: cursor}, err
		}
		synced += n
		// malformed central (missing next_cursor) must not poison state (BUG-017)
		if batch.NextCursor != nil {
			cursor = *batch.NextCursor
		}
		if err := c.setState(cursor); err != nil {
			return Result{OK: false, Reason: "STATE", Synced: synced, Cursor: cursor}, err
		}
		batches++
		if !batch.HasMore || batches >= 1000 {
			break
		}
	}
	if synced > 0 && c.audit != nil {
		_, _ = c.audit.Record("node", "fed.sync", c.fed.Slug,
			map[string]any{"synced": synced, "from": start, "to": cursor})
	}
	return Result{OK: true, Synced: synced, Cursor: cursor, Batches: batches}, nil
}

type appPayload struct {
	Slug           string `json:"slug"`
	Name           string `json:"name"`
	Status         string `json:"status"`
	KeyPrefix      string `json:"key_prefix"`
	KeyCheckSalt   string `json:"key_check_salt"`
	HwidSalt       string `json:"hwid_salt"`
	SignPriv       string `json:"sign_priv"`
	SignPub        string `json:"sign_pub"`
	CreatedAt      int64  `json:"created_at"`
	DefaultDevices int    `json:"default_devices"`
}

// upsertFromBatch — app upsert + license upsert with hwids union (BUG-016:
// device bindings accumulate WHERE validations happen — never overwrite).
func (c *Client) upsertFromBatch(a *appPayload, items []map[string]any) (int, error) {
	if a == nil {
		return 0, nil
	}
	checkSalt, err := hex.DecodeString(a.KeyCheckSalt)
	if err != nil {
		return 0, fmt.Errorf("bad check salt: %w", err)
	}
	hwidSalt, err := hex.DecodeString(a.HwidSalt)
	if err != nil {
		return 0, fmt.Errorf("bad hwid salt: %w", err)
	}
	var appID int64
	err = c.db.QueryRow("SELECT id FROM apps WHERE slug = ?", a.Slug).Scan(&appID)
	if err == sql.ErrNoRows {
		name := a.Name
		if name == "" {
			name = a.Slug
		}
		status := a.Status
		if status == "" {
			status = "active"
		}
		prefix := a.KeyPrefix
		if prefix == "" {
			prefix = "APP"
		}
		created := a.CreatedAt
		if created == 0 {
			created = time.Now().UnixMilli()
		}
		defDev := a.DefaultDevices
		if defDev == 0 {
			defDev = 1
		}
		res, err := c.db.Exec(
			`INSERT INTO apps (slug, name, status, key_prefix, key_check_salt, hwid_salt, sign_priv, sign_pub, created_at, default_devices)
			 VALUES (?,?,?,?,?,?,?,?,?,?)`,
			a.Slug, name, status, prefix, checkSalt, hwidSalt, a.SignPriv, a.SignPub, created, defDev,
		)
		if err != nil {
			return 0, err
		}
		appID, err = res.LastInsertId()
		if err != nil {
			return 0, err
		}
	} else if err != nil {
		return 0, err
	} else {
		status := a.Status
		if status == "" {
			status = "active"
		}
		if _, err := c.db.Exec(
			"UPDATE apps SET key_check_salt=?, hwid_salt=?, sign_priv=?, sign_pub=?, status=? WHERE id=?",
			checkSalt, hwidSalt, a.SignPriv, a.SignPub, status, appID,
		); err != nil {
			return 0, err
		}
	}
	synced := 0
	for _, lic := range items {
		key, _ := lic["key"].(string)
		if key == "" {
			continue
		}
		centralHwids, _ := lic["hwids"].(string)
		if centralHwids == "" {
			centralHwids = "[]"
		}
		var localHwids string
		err := c.db.QueryRow(
			"SELECT hwids FROM licenses WHERE app_id = ? AND key = ?", appID, key,
		).Scan(&localHwids)
		hwids := centralHwids
		if err == nil {
			hwids = MergeHwids(localHwids, centralHwids)
		} else if err != sql.ErrNoRows {
			return synced, err
		}
		expiry, _ := lic["expiry_type"].(string)
		status, _ := lic["status"].(string)
		if status == "" {
			status = "active"
		}
		note, _ := lic["note"].(string)
		expiresAt := anyToInt64(lic["expires_at"])
		maxDev := int(anyToInt64(lic["max_devices"]))
		createdAt := anyToInt64(lic["created_at"])
		if createdAt == 0 {
			createdAt = time.Now().UnixMilli()
		}
		if _, err := c.db.Exec(
			`INSERT INTO licenses (app_id, key, expiry_type, expires_at, max_devices, hwids, status, note, created_at)
			 VALUES (?,?,?,?,?,?,?,?,?)
			 ON CONFLICT(app_id, key) DO UPDATE SET expiry_type=excluded.expiry_type,
			   expires_at=excluded.expires_at, max_devices=excluded.max_devices,
			   hwids=excluded.hwids, status=excluded.status, note=excluded.note`,
			appID, key, expiry, expiresAt, maxDev, hwids, status, note, createdAt,
		); err != nil {
			return synced, err
		}
		synced++
	}
	return synced, nil
}

// MergeHwids — union both sides; a corrupt side must not destroy the
// other (BUG-016).
func MergeHwids(localStr, centralStr string) string {
	parse := func(s string) ([]string, bool) {
		var v []string
		if err := json.Unmarshal([]byte(s), &v); err != nil || v == nil {
			return nil, false
		}
		return v, true
	}
	local, lok := parse(localStr)
	central, cok := parse(centralStr)
	if !lok {
		if cok {
			b, _ := json.Marshal(central)
			return string(b)
		}
		return "[]"
	}
	if !cok {
		b, _ := json.Marshal(local)
		return string(b)
	}
	seen := map[string]bool{}
	out := make([]string, 0, len(local)+len(central))
	for _, h := range append(append([]string{}, local...), central...) {
		if !seen[h] {
			seen[h] = true
			out = append(out, h)
		}
	}
	b, _ := json.Marshal(out)
	return string(b)
}

func (c *Client) getState() (int64, error) {
	var cursor int64
	err := c.db.QueryRow("SELECT cursor FROM fed_state WHERE slug = ?", c.fed.Slug).Scan(&cursor)
	if err == sql.ErrNoRows {
		return 0, nil
	}
	return cursor, err
}

func (c *Client) setState(cursor int64) error {
	_, err := c.db.Exec(
		"INSERT INTO fed_state (slug, cursor, updated_at) VALUES (?,?,?) "+
			"ON CONFLICT(slug) DO UPDATE SET cursor=excluded.cursor, updated_at=excluded.updated_at",
		c.fed.Slug, cursor, time.Now().UnixMilli(),
	)
	return err
}

func strconvAtoi(v string) (int, error) {
	n := 0
	if v == "" {
		return 0, fmt.Errorf("empty")
	}
	for _, ch := range v {
		if ch < '0' || ch > '9' {
			return 0, fmt.Errorf("bad int")
		}
		n = n*10 + int(ch-'0')
	}
	return n, nil
}

func anyToInt64(v any) int64 {
	switch t := v.(type) {
	case float64:
		return int64(t)
	case int64:
		return t
	case json.Number:
		n, _ := t.Int64()
		return n
	default:
		return 0
	}
}
