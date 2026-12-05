package ratelimit

import (
	"net/http/httptest"
	"testing"
	"time"
)

// Sliding window: under limit → ok; over →429 semantics (retry ≥1s).
func TestLimiterWindow(t *testing.T) {
	l := NewFull(3, 60_000, 15_000)
	defer l.Stop()
	for i := 0; i < 3; i++ {
		ok, _, rem := l.Check("k")
		if !ok {
			t.Fatalf("hit %d unexpectedly limited", i+1)
		}
		if rem != 2-i {
			t.Fatalf("remaining=%d want %d", rem, 2-i)
		}
	}
	ok, sec, rem := l.Check("k")
	if ok || rem != 0 || sec < 1 {
		t.Fatalf("4th hit must be limited (ok=%v sec=%d rem=%d)", ok, sec, rem)
	}
	// other key unaffected
	if ok, _, _ := l.Check("other"); !ok {
		t.Fatal("separate key must pass")
	}
}

// XFF walk (BUG-022): rightmost PUBLIC hop wins; forged left values ignored.
func TestIPOfXFFWalk(t *testing.T) {
	t.Setenv("TRUST_PROXY", "1")
	defer t.Setenv("TRUST_PROXY", "")

	// client forged1.2.3.4 on the left, proxy appended the real public client
	r := httptest.NewRequest("GET", "/", nil)
	r.Header.Set("X-Forwarded-For", "1.2.3.4, 9.9.9.9")
	r.RemoteAddr = "10.0.0.1:1234"
	if ip := IPOf(r); ip != "9.9.9.9" {
		t.Fatalf("want rightmost public9.9.9.9, got %s", ip)
	}

	// all hops private → rightmost (proxy-appended)
	r = httptest.NewRequest("GET", "/", nil)
	r.Header.Set("X-Forwarded-For", "10.0.0.5, 192.168.1.2")
	if ip := IPOf(r); ip != "192.168.1.2" {
		t.Fatalf("want rightmost192.168.1.2, got %s", ip)
	}

	// no TRUST_PROXY → socket address only
	t.Setenv("TRUST_PROXY", "")
	r = httptest.NewRequest("GET", "/", nil)
	r.Header.Set("X-Forwarded-For", "7.7.7.7")
	r.RemoteAddr = "127.0.0.1:9999"
	if ip := IPOf(r); ip != "127.0.0.1" {
		t.Fatalf("want socket127.0.0.1, got %s", ip)
	}
}

// Expired hits drop out of the window (sliding behavior).
func TestLimiterSlides(t *testing.T) {
	l := NewFull(2, 50, 10_000) //50ms window
	defer l.Stop()
	if ok, _, _ := l.Check("s"); !ok {
		t.Fatal("first must pass")
	}
	if ok, _, _ := l.Check("s"); !ok {
		t.Fatal("second must pass")
	}
	if ok, _, _ := l.Check("s"); ok {
		t.Fatal("third must be limited")
	}
	time.Sleep(70 * time.Millisecond)
	if ok, _, _ := l.Check("s"); !ok {
		t.Fatal("after window slide the key must pass again")
	}
}
