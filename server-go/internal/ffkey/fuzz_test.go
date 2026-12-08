package ffkey

import (
	"strings"
	"testing"
)

// FuzzKeyFormat — plan B (line 268) / test plan: fuzz prefix/body.
// Precheck must never panic on ANY input: junk, truncated keys, unicode,
// huge strings, embedded NULs, wrong-version shapes. Fail-closed bool only.
func FuzzKeyFormat(f *testing.F) {
	salt := []byte("fuzz-salt-32-bytes-long........")

	// valid seeds (both key versions) + edge corpus
	if k, _, _, err := Generate("FOX", salt); err == nil {
		f.Add(k)
		f.Add("FOX-" + strings.Repeat("A", 16) + "-" + strings.Repeat("B", 8))
	}
	if k, _, _, err := Generate("RAVEN", salt); err == nil {
		f.Add(k)
	}
	f.Add("")
	f.Add(" ")
	f.Add("FOX")
	f.Add("FOX-")
	f.Add("FOX--")
	f.Add("fox-0123456789abcdef-01234567") // lowercase input
	f.Add(strings.Repeat("G", 1<<16))       // huge single token
	f.Add("\x00\x01FOX-AAAA\x00-CCCC")
	f.Add("FOX-😀-😀")                     // unicode inside ASCII class
	f.Add(strings.Repeat("FOX-0123456789ABCDEF-", 4096)) // many separators
	f.Add("RAVEN-0123456789ABCDEF-0123456789ABCDEF")     // v2 shape

	f.Fuzz(func(t *testing.T, key string) {
		ok, _, _, _, _ := Precheck(key, salt)
		_ = ok // never panics; wrong results are fine, crashes are not
	})
}

// FuzzChecksum — the HMAC core over arbitrary (prefix, body, version).
// Must return an error or a digest, never panic or loop forever.
func FuzzChecksum(f *testing.F) {
	salt := []byte("fuzz-salt-32-bytes-long........")
	f.Add("FOX", "0123456789ABCDEF", 1)
	f.Add("", "", 1)
	f.Add("FOX", "AAAA", 2)
	f.Add(strings.Repeat("P", 1<<14), strings.Repeat("B", 1<<14), 1)
	f.Add("FOX", "AAAA", 0)
	f.Add("FOX", "AAAA", -1)
	f.Add("FOX", "AAAA", 999999)

	f.Fuzz(func(t *testing.T, prefix, body string, version int) {
		_, _ = Checksum(prefix, body, salt, version)
	})
}
