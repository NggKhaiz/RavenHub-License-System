// P8.3 / C1 — request signing: HMAC over method|path|ts|nonce|sha256(body).
//
// Header contract (parity with packages/cli/src/sign.js):
//
//	X-FF-Auth:  hex(hmac-sha256(secret, msg))
//	X-FF-Ts:    unix seconds (±120s window)
//	X-FF-Nonce: 16..64 hex chars (single-use, TTL 5m)
//
// Policy: routes opt in via Middleware (RequireSign). When enforced, a
// MISSING header fails closed. When not enforced, a PRESENT header is
// still fully verified — we never skip a signature that was sent.
package httpapi

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	signSkewSecs    = 120
	nonceTTLSecs    = 300
	nonceMaxEntries = 20000
)

var (
	errSignMissing = errors.New("SIGN_MISSING")
	errSignStale   = errors.New("SIGN_STALE")
	errSignReplay  = errors.New("SIGN_REPLAY")
	errSignBad     = errors.New("SIGN_BAD")
	errSignNonce   = errors.New("SIGN_NONCE_INVALID")
)

// nonceCache — bounded single-use nonce store (replay window).
type nonceCache struct {
	mu     sync.Mutex
	expiry map[string]int64 // nonce → unix expiry
}

func newNonceCache() *nonceCache {
	return &nonceCache{expiry: make(map[string]int64)}
}

// seen — records nonce; returns true when REPLAY (already live).
func (c *nonceCache) seen(nonce string, now int64) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.expiry) > nonceMaxEntries {
		for k, exp := range c.expiry {
			if now >= exp {
				delete(c.expiry, k)
			}
		}
		// still oversized under attack → evict arbitrary (legit clients
		// simply retry with a fresh nonce)
		for k := range c.expiry {
			if len(c.expiry) <= nonceMaxEntries {
				break
			}
			delete(c.expiry, k)
		}
	}
	if exp, ok := c.expiry[nonce]; ok && now < exp {
		return true
	}
	c.expiry[nonce] = now + nonceTTLSecs
	return false
}

// Signer — HMAC request signer/verifier.
type Signer struct {
	secret []byte
	nonces *nonceCache
	now    func() int64 // injectable clock (tests)
}

// NewSigner — secret must be ≥32 bytes (caller derives from master via HKDF).
func NewSigner(secret []byte) *Signer {
	return &Signer{
		secret: secret,
		nonces: newNonceCache(),
		now:    func() int64 { return time.Now().Unix() },
	}
}

// SignMessage — canonical signing string + MAC (hex64). Exported so the
// CLI parity test can assert byte-identical output.
func SignMessage(secret []byte, method, path string, ts int64, nonce string, body []byte) string {
	sum := sha256.Sum256(body)
	msg := fmt.Sprintf("%s|%s|%d|%s|%s", method, path, ts, nonce, hex.EncodeToString(sum[:]))
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte(msg))
	return hex.EncodeToString(mac.Sum(nil))
}

// Verify — window → nonce format → MAC (constant-time) → replay-bind.
// The nonce is recorded ONLY after the MAC passes (attackers cannot
// pre-fill the cache with garbage nonces).
func (s *Signer) Verify(r *http.Request, body []byte) error {
	tsStr := r.Header.Get("X-FF-Ts")
	nonce := r.Header.Get("X-FF-Nonce")
	auth := r.Header.Get("X-FF-Auth")
	if tsStr == "" || nonce == "" || auth == "" {
		return errSignMissing
	}
	ts, err := strconv.ParseInt(tsStr, 10, 64)
	if err != nil {
		return errSignStale
	}
	now := s.now()
	if abs64(now-ts) > signSkewSecs {
		return errSignStale
	}
	if len(nonce) < 16 || len(nonce) > 64 || !isHex(nonce) {
		return errSignNonce
	}
	expect := SignMessage(s.secret, r.Method, r.URL.Path, ts, nonce, body)
	if !hmac.Equal([]byte(strings.ToLower(auth)), []byte(expect)) {
		return errSignBad
	}
	if s.nonces.seen(strings.ToLower(nonce), now) {
		return errSignReplay
	}
	return nil
}

// Middleware — enforce signing for a route group (fail-closed).
// Body already lives in context (parseJSONBody ran upstream).
func (s *Signer) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := s.Verify(r, Body(r)); err != nil {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnauthorized)
			fmt.Fprintf(w, `{"error":%q}`, err.Error())
			return
		}
		next.ServeHTTP(w, r)
	})
}

func abs64(v int64) int64 {
	if v < 0 {
		return -v
	}
	return v
}

func isHex(s string) bool {
	for _, ch := range s {
		if !(ch >= '0' && ch <= '9' || ch >= 'a' && ch <= 'f' || ch >= 'A' && ch <= 'F') {
			return false
		}
	}
	return true
}
