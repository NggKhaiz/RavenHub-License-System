package httpapi

import (
	"bytes"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
)

func testSigner() *Signer {
	return NewSigner(bytes.Repeat([]byte("s"), 32))
}

func TestSignMessageDeterministic(t *testing.T) {
	sec := bytes.Repeat([]byte("k"), 32)
	a := SignMessage(sec, "POST", "/v1/x", 1700000000, "abcdabcdabcdabcd", []byte(`{"a":1}`))
	b := SignMessage(sec, "POST", "/v1/x", 1700000000, "abcdabcdabcdabcd", []byte(`{"a":1}`))
	if a != b || len(a) != 64 {
		t.Fatalf("deterministic hex-64 required: %q %q", a, b)
	}
	if a == SignMessage(sec, "POST", "/v1/x", 1700000000, "abcdabcdabcdabcd", []byte(`{"a":2}`)) {
		t.Fatal("body must change MAC")
	}
	if a == SignMessage(sec, "GET", "/v1/x", 1700000000, "abcdabcdabcdabcd", []byte(`{"a":1}`)) {
		t.Fatal("method must change MAC")
	}
	if a == SignMessage(sec, "POST", "/v1/y", 1700000000, "abcdabcdabcdabcd", []byte(`{"a":1}`)) {
		t.Fatal("path must change MAC")
	}
	if a == SignMessage(bytes.Repeat([]byte("z"), 32), "POST", "/v1/x", 1700000000, "abcdabcdabcdabcd", []byte(`{"a":1}`)) {
		t.Fatal("secret must change MAC")
	}
}

func TestSignMessageParityVector(t *testing.T) {
	// Shared with test/unit/cli-sign.test.js — both must stay byte-identical.
	secret := "0123456789abcdef0123456789abcdef"
	got := SignMessage([]byte(secret), "POST", "/v1/validate", 1700000000,
		"00112233445566778899aabb", []byte(`{"slug":"demo"}`))
	want := "08aa237a0dab0401da4e292667f5dabd4e25cee3fd39369058982fc1d975969b"
	if got != want {
		t.Fatalf("parity broken:\n got %s\nwant %s", got, want)
	}
}

func TestVerifyHappyPathAndReplay(t *testing.T) {
	s := testSigner()
	ts := s.now()
	nonce := "00112233445566778899aabb"
	body := []byte(`{"slug":"demo"}`)

	req := httptest.NewRequest("POST", "/v1/validate", bytes.NewReader(body))
	req.Header.Set("X-FF-Auth", SignMessage(s.secret, "POST", "/v1/validate", ts, nonce, body))
	req.Header.Set("X-FF-Ts", strconv.FormatInt(ts, 10))
	req.Header.Set("X-FF-Nonce", nonce)
	if err := s.Verify(req, body); err != nil {
		t.Fatalf("first use must pass: %v", err)
	}

	// exact replay → rejected
	req2 := httptest.NewRequest("POST", "/v1/validate", bytes.NewReader(body))
	req2.Header.Set("X-FF-Auth", SignMessage(s.secret, "POST", "/v1/validate", ts, nonce, body))
	req2.Header.Set("X-FF-Ts", strconv.FormatInt(ts, 10))
	req2.Header.Set("X-FF-Nonce", nonce)
	if err := s.Verify(req2, body); err == nil || !strings.Contains(err.Error(), "REPLAY") {
		t.Fatalf("replay must fail with SIGN_REPLAY, got %v", err)
	}
}

func TestVerifyWindowAndFormat(t *testing.T) {
	s := testSigner()
	body := []byte("{}")

	req := httptest.NewRequest("POST", "/x", bytes.NewReader(body))
	req.Header.Set("X-FF-Ts", strconv.FormatInt(s.now()-500, 10))
	req.Header.Set("X-FF-Nonce", "abcdefabcdefabcdef")
	req.Header.Set("X-FF-Auth", "00")
	if err := s.Verify(req, body); err == nil || !strings.Contains(err.Error(), "STALE") {
		t.Fatalf("stale must fail: %v", err)
	}

	req = httptest.NewRequest("POST", "/x", bytes.NewReader(body))
	req.Header.Set("X-FF-Ts", strconv.FormatInt(s.now(), 10))
	req.Header.Set("X-FF-Nonce", "abc")
	req.Header.Set("X-FF-Auth", "00")
	if err := s.Verify(req, body); err == nil || !strings.Contains(err.Error(), "NONCE") {
		t.Fatalf("short nonce must fail: %v", err)
	}

	req = httptest.NewRequest("POST", "/x", bytes.NewReader(body))
	req.Header.Set("X-FF-Ts", strconv.FormatInt(s.now(), 10))
	req.Header.Set("X-FF-Nonce", "zzzzzzzzzzzzzzzz")
	req.Header.Set("X-FF-Auth", "00")
	if err := s.Verify(req, body); err == nil {
		t.Fatal("non-hex nonce must fail")
	}

	req = httptest.NewRequest("POST", "/x", bytes.NewReader(body))
	if err := s.Verify(req, body); err == nil || !strings.Contains(err.Error(), "MISSING") {
		t.Fatalf("missing must fail: %v", err)
	}
}

func TestVerifyBadMac(t *testing.T) {
	s := testSigner()
	ts := s.now()
	nonce := "ffeeddccbbaa998877665544"
	body := []byte(`{"x":1}`)

	req := httptest.NewRequest("POST", "/x", bytes.NewReader(body))
	req.Header.Set("X-FF-Ts", strconv.FormatInt(ts, 10))
	req.Header.Set("X-FF-Nonce", nonce)
	req.Header.Set("X-FF-Auth", strings.Repeat("0", 64))
	if err := s.Verify(req, body); err == nil || !strings.Contains(err.Error(), "SIGN_BAD") {
		t.Fatalf("bad mac must fail: %v", err)
	}

	// MAC over a DIFFERENT body
	req2 := httptest.NewRequest("POST", "/x", bytes.NewReader(body))
	req2.Header.Set("X-FF-Ts", strconv.FormatInt(ts, 10))
	req2.Header.Set("X-FF-Nonce", nonce)
	req2.Header.Set("X-FF-Auth", SignMessage(s.secret, "POST", "/x", ts, nonce, []byte(`{"x":2}`)))
	if err := s.Verify(req2, body); err == nil {
		t.Fatal("body mismatch must fail")
	}
}

func TestNonceCacheBounded(t *testing.T) {
	c := newNonceCache()
	now := int64(1000)
	for i := 0; i < nonceMaxEntries+50; i++ {
		c.seen(strconv.Itoa(i)+strings.Repeat("0", 16), now)
	}
	c.mu.Lock()
	n := len(c.expiry)
	c.mu.Unlock()
	if n > nonceMaxEntries+10 {
		t.Fatalf("cache grew unbounded: %d", n)
	}
}
