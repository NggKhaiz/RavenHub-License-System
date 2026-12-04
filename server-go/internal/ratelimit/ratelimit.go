// Package ratelimit — sliding-window counters + client IP extraction.
// Port of server/src/services/ratelimit.js (including the BUG-022
// right-to-left XFF walk: never trust client-written leftmost hops).
package ratelimit

import (
	"net"
	"net/http"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"
)

// Limiter is a sliding-window per-minute counter (fail-closed: 429 + Retry-After).
type Limiter struct {
	mu        sync.Mutex
	limit     int
	windowMs  int64
	sweepMs   int64
	hits      map[string][]int64
	stopCh    chan struct{}
	once      sync.Once
}

// New creates a limiter: limitPerMin hits per windowMs (default60s),
// sweeping idle keys every sweepMs (default15s) — like Node.
func New(limitPerMin int) *Limiter {
	return NewFull(limitPerMin, 60_000, 15_000)
}

// NewFull lets tests shrink the window.
func NewFull(limitPerMin int, windowMs, sweepMs int64) *Limiter {
	l := &Limiter{
		limit:    limitPerMin,
		windowMs: windowMs,
		sweepMs:  sweepMs,
		hits:     make(map[string][]int64),
		stopCh:   make(chan struct{}),
	}
	go func() {
		t := time.NewTicker(time.Duration(sweepMs) * time.Millisecond)
		defer t.Stop()
		for {
			select {
			case <-l.stopCh:
				return
			case now := <-t.C:
				l.sweep(now.UnixMilli())
			}
		}
	}()
	return l
}

func (l *Limiter) sweep(nowMs int64) {
	cutoff := nowMs - l.windowMs
	l.mu.Lock()
	defer l.mu.Unlock()
	for k, arr := range l.hits {
		i := 0
		for i < len(arr) && arr[i] <= cutoff {
			i++
		}
		if i == len(arr) {
			delete(l.hits, k)
		} else if i > 0 {
			l.hits[k] = append([]int64{}, arr[i:]...)
		}
	}
}

// Check records a hit for key. ok=false → over budget (retryAfterSec ≥1).
func (l *Limiter) Check(key string) (ok bool, retryAfterSec, remaining int) {
	now := time.Now().UnixMilli()
	cutoff := now - l.windowMs
	l.mu.Lock()
	defer l.mu.Unlock()
	arr := l.hits[key]
	i := 0
	for i < len(arr) && arr[i] <= cutoff {
		i++
	}
	if i > 0 {
		arr = append([]int64{}, arr[i:]...)
	}
	if len(arr) >= l.limit {
		l.hits[key] = arr
		var retryMs int64
		if len(arr) > 0 {
			retryMs = arr[0] + l.windowMs - now
		} else {
			// limit <=0: fail-closed full window (never index empty arr)
			retryMs = l.windowMs
		}
		if retryMs < 1000 {
			retryMs = 1000
		}
		sec := int((retryMs + 999) / 1000)
		return false, sec, 0
	}
	arr = append(arr, now)
	l.hits[key] = arr
	return true, 0, l.limit - len(arr)
}

// Stop releases the sweep goroutine.
func (l *Limiter) Stop() {
	l.once.Do(func() { close(l.stopCh) })
}

// ── client IP ──────────────────────────────────────────────────────────

var looksV4 = regexp.MustCompile(`^\d{1,3}(\.\d{1,3}){3}$`)

func looksV4Strict(s string) bool {
	if !looksV4.MatchString(s) {
		return false
	}
	for _, n := range strings.Split(s, ".") {
		var v int
		for _, c := range n {
			v = v*10 + int(c-'0')
		}
		if v > 255 {
			return false
		}
	}
	return true
}

func looksV6(s string) bool {
	if !strings.Contains(s, ":") {
		return false
	}
	for _, c := range s {
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f' || c >= 'A' && c <= 'F' || c == ':') {
			return false
		}
	}
	return true
}

// isPrivateHop — RFC1918/loopback/link-local/ULA: proxy-internal, never a client.
func isPrivateHop(ip string) bool {
	v4 := ip
	if strings.HasPrefix(strings.ToLower(v4), "::ffff:") {
		v4 = v4[7:]
	}
	if looksV4Strict(v4) {
		parts := strings.Split(v4, ".")
		a := atoiOctet(parts[0])
		b := atoiOctet(parts[1])
		if a == 10 || a == 127 || a == 0 {
			return true
		}
		if a == 172 && b >= 16 && b <= 31 {
			return true
		}
		if a == 192 && b == 168 {
			return true
		}
		if a == 169 && b == 254 {
			return true
		}
		return false
	}
	l := strings.ToLower(ip)
	if l == "::1" {
		return true
	}
	if len(l) >= 4 && (strings.HasPrefix(l, "fe8") || strings.HasPrefix(l, "fe9") || strings.HasPrefix(l, "fea") || strings.HasPrefix(l, "feb")) {
		return true
	}
	if len(l) >= 2 && (l[0] == 'f' && (l[1] == 'c' || l[1] == 'd')) {
		return true
	}
	return false
}

func atoiOctet(s string) int {
	v := 0
	for i := 0; i < len(s); i++ {
		v = v*10 + int(s[i]-'0')
	}
	return v
}

// IPOf extracts the client IP for rate limiting.
// TRUST_PROXY=1: walk XFF right→left, rightmost PUBLIC hop wins (BUG-022).
// Otherwise: socket remote address (never spoofable).
func IPOf(r *http.Request) string {
	if os.Getenv("TRUST_PROXY") == "1" {
		xff := r.Header.Get("X-Forwarded-For")
		if len(xff) > 0 && len(xff) < 200 {
			var hops []string
			for _, s := range strings.Split(xff, ",") {
				s = strings.TrimSpace(s)
				if s != "" {
					hops = append(hops, s)
				}
			}
			for i := len(hops) - 1; i >= 0; i-- {
				hop := hops[i]
				if (looksV4Strict(hop) || looksV6(hop)) && !isPrivateHop(hop) {
					return hop
				}
			}
			if len(hops) > 0 {
				last := hops[len(hops)-1]
				if looksV4Strict(last) || looksV6(last) {
					return last
				}
			}
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		if r.RemoteAddr != "" {
			return r.RemoteAddr
		}
		return "unknown"
	}
	return host
}
