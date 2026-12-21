package ffkey

import (
	"testing"
	"time"
)

func TestRotateMintsValidRecord(t *testing.T) {
	now := time.Now().Unix()
	rec, err := Rotate(now, 3600, 2)
	if err != nil {
		t.Fatal(err)
	}
	if rec.Version != 2 || rec.IssuedAt != now || rec.RetireAt != now+3600 {
		t.Fatalf("bad record: %+v", rec)
	}
	salt, err := rec.Salt()
	if err != nil || len(salt) != 32 {
		t.Fatalf("salt decode: %v len=%d", err, len(salt))
	}
	if rec.Expired(now) || rec.Expired(now+3599) {
		t.Fatal("must not be expired inside window")
	}
	if !rec.Expired(now+3600) {
		t.Fatal("must expire at retire")
	}
}

func TestRotateRejectsBadVersion(t *testing.T) {
	if _, err := Rotate(0, 0, 0); err == nil {
		t.Fatal("version 0 must fail")
	}
	if _, err := Rotate(0, 0, 4); err == nil {
		t.Fatal("version 4 must fail")
	}
}

func TestRotateDefaultsWindow(t *testing.T) {
	rec, err := Rotate(1000, 0, 1)
	if err != nil {
		t.Fatal(err)
	}
	if rec.RetireAt-1000 != 30*24*3600 {
		t.Fatalf("default window: got %d", rec.RetireAt-1000)
	}
}

func TestDualWindowAcceptsOldSaltUntilRetire(t *testing.T) {
	old := []byte("old-salt-32-bytes-old-salt-32b!")
	fresh := []byte("new-salt-32-bytes-new-salt-32b!")
	_, body, chk, err := Generate("FF", old)
	if err != nil {
		t.Fatal(err)
	}
	// during window: new salt first, old still accepted
	if !VerifyChecksumDual("FF", body, chk, fresh, old, 1) {
		t.Fatal("old salt must verify during window")
	}
	// after retire: prev cleared → only fresh works → old key fails
	if VerifyChecksumDual("FF", body, chk, fresh, nil, 1) {
		t.Fatal("after retire, old salt must fail")
	}
	// fresh never matches old-key checksum
	if VerifyChecksumDual("FF", body, chk, nil, nil, 1) {
		t.Fatal("empty salts must fail")
	}
}

func TestDualWindowRejectsTamperedChk(t *testing.T) {
	salt := []byte("a-salt-a-salt-a-salt-a-salt-a-sa")
	_, body, chk, err := Generate("FF", salt)
	if err != nil {
		t.Fatal(err)
	}
	// Flip the LAST char to a value guaranteed different. The old
	// `chk[:7] + "0"` produced bad == chk whenever chk already ended in '0'
	// (1/16 for hex) — the "tampered" checksum then verified and the test
	// flaked (observed on PR57 CI; PR56 passed by luck).
	bad := []byte(chk)
	if len(bad) == 0 {
		t.Fatal("empty checksum")
	}
	if bad[len(bad)-1] == '0' {
		bad[len(bad)-1] = '1'
	} else {
		bad[len(bad)-1] = '0'
	}
	if VerifyChecksumDual("FF", body, string(bad), salt, nil, 1) {
		t.Fatal("tampered checksum must fail")
	}
}
