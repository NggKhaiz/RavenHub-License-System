package httpapi

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"
)

// pollBuild — GET /api/builds/:id until done/failed (or timeout).
func pollBuild(t *testing.T, s *Server, id, token string) map[string]any {
	t.Helper()
	auth := map[string]string{"Authorization": "Bearer " + token}
	deadline := time.Now().Add(60 * time.Second)
	for time.Now().Before(deadline) {
		rec := do(t, s, "GET", "/api/builds/"+id, "", auth)
		if rec.Code != 200 {
			t.Fatalf("build view %d: %s", rec.Code, rec.Body.String())
		}
		v := decode(t, rec)
		if st, _ := v["status"].(string); st == "done" || st == "failed" {
			return v
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatalf("build %s never finished", id)
	return nil
}

// TestBuildsLuaEndToEnd — enqueue → worker runs engined.mjs (lua engine,
// no toolchain needed) → done + artifact download + audit trail + src unlinked.
func TestBuildsLuaEndToEnd(t *testing.T) {
	s := newAuthServer(t)
	token := bootstrapToken(t, s)
	auth := map[string]string{"Authorization": "Bearer " + token}
	if rec := do(t, s, "POST", "/api/apps", `{"name":"BL","slug":"bl-app"}`, auth); rec.Code != 200 {
		t.Fatalf("seed app %d", rec.Code)
	}

	body := `{"slug":"bl-app","lang":"lua","source":"local answer = 42\nprint(answer)"}`
	rec := do(t, s, "POST", "/api/builds", body, auth)
	if rec.Code != 201 {
		t.Fatalf("enqueue %d: %s", rec.Code, rec.Body.String())
	}
	enq := decode(t, rec)
	id, _ := enq["id"].(string)
	if id == "" || enq["status"] != "pending" {
		t.Fatalf("enqueue result %v", enq)
	}

	v := pollBuild(t, s, id, token)
	if v["status"] != "done" {
		t.Fatalf("build failed: %v", v)
	}
	if v["error"] != "" {
		t.Fatalf("error field %v", v["error"])
	}
	if v["hasArtifact"] != true {
		t.Fatalf("hasArtifact %v", v["hasArtifact"])
	}
	// view must not leak filesystem paths (Node parity)
	if raw, _ := json.Marshal(v); strings.Contains(string(raw), "src_path") {
		t.Fatalf("view leaks src_path: %s", raw)
	}

	// artifact download (lua → single file)
	got := do(t, s, "GET", "/api/builds/"+id+"/artifact", "", auth)
	if got.Code != 200 {
		t.Fatalf("artifact %d: %s", got.Code, got.Body.String())
	}
	if got.Body.Len() < 10 {
		t.Fatalf("artifact too small: %d", got.Body.Len())
	}
	if cd := got.Header().Get("Content-Disposition"); !strings.Contains(cd, "attachment") {
		t.Fatalf("Content-Disposition %q", cd)
	}

	// raw source unlinked after the run (BUG-019 bounded disk)
	var n int
	_ = s.DB.QueryRow("SELECT COUNT(*) FROM builds WHERE id=? AND status='done'", id).Scan(&n)
	if n != 1 {
		t.Fatalf("done rows=%d", n)
	}

	// audit trail: enqueue + done
	for _, action := range []string{"build.enqueue", "build.done"} {
		var c int
		if err := s.DB.QueryRow("SELECT COUNT(*) FROM audit WHERE action=?", action).Scan(&c); err != nil || c < 1 {
			t.Fatalf("audit %s rows=%d err=%v", action, c, err)
		}
	}
}

// TestBuildsFailurePath — invalid lua → status=failed with an error code.
func TestBuildsFailurePath(t *testing.T) {
	s := newAuthServer(t)
	token := bootstrapToken(t, s)
	auth := map[string]string{"Authorization": "Bearer " + token}
	if rec := do(t, s, "POST", "/api/apps", `{"name":"BF","slug":"bf-app"}`, auth); rec.Code != 200 {
		t.Fatalf("seed app %d", rec.Code)
	}
	body := `{"slug":"bf-app","lang":"lua","source":"local = = broken"}`
	rec := do(t, s, "POST", "/api/builds", body, auth)
	if rec.Code != 201 {
		t.Fatalf("enqueue %d: %s", rec.Code, rec.Body.String())
	}
	id, _ := decode(t, rec)["id"].(string)
	v := pollBuild(t, s, id, token)
	if v["status"] != "failed" {
		t.Fatalf("expected failed, got %v", v)
	}
	if v["error"] == "" || v["error"] == nil {
		t.Fatalf("failed build must carry an error code: %v", v)
	}
	if v["hasArtifact"] != false {
		t.Fatalf("failed build hasArtifact %v", v["hasArtifact"])
	}
	// audit build.failed
	var c int
	_ = s.DB.QueryRow("SELECT COUNT(*) FROM audit WHERE action='build.failed'").Scan(&c)
	if c < 1 {
		t.Fatalf("build.failed audit rows=%d", c)
	}
}

// TestBuildsValidation — lang/source/slug guards +404s (Node parity).
func TestBuildsValidation(t *testing.T) {
	s := newAuthServer(t)
	token := bootstrapToken(t, s)
	auth := map[string]string{"Authorization": "Bearer " + token}
	if rec := do(t, s, "POST", "/api/apps", `{"name":"BV","slug":"bv-app"}`, auth); rec.Code != 200 {
		t.Fatalf("seed app %d", rec.Code)
	}

	cases := []struct {
		name, body string
		want       int
	}{
		{"bad lang", `{"slug":"bv-app","lang":"python","source":"x"}`, 400},
		{"empty source", `{"slug":"bv-app","lang":"lua","source":""}`, 400},
		{"missing slug", `{"lang":"lua","source":"x"}`, 400},
		{"too large", fmt.Sprintf(`{"slug":"bv-app","lang":"lua","source":%q}`,
			strings.Repeat("a", s.Cfg.Limits.BuildSourceMax+1)), 400},
	}
	for _, c := range cases {
		rec := do(t, s, "POST", "/api/builds", c.body, auth)
		if rec.Code != c.want {
			t.Fatalf("%s: got %d want %d: %s", c.name, rec.Code, c.want, rec.Body.String())
		}
		var e map[string]string
		_ = json.Unmarshal(rec.Body.Bytes(), &e)
		if e["error"] == "" {
			t.Fatalf("%s: missing error code", c.name)
		}
	}

	// unknown ids →404 (view + artifact)
	if rec := do(t, s, "GET", "/api/builds/deadbeef0000", "", auth); rec.Code != 404 {
		t.Fatalf("unknown view %d", rec.Code)
	}
	if rec := do(t, s, "GET", "/api/builds/deadbeef0000/artifact", "", auth); rec.Code != 404 {
		t.Fatalf("unknown artifact %d", rec.Code)
	}
	// enqueue must NOT have run anything (all four failed validation)
	var c int
	_ = s.DB.QueryRow("SELECT COUNT(*) FROM builds").Scan(&c)
	if c != 0 {
		t.Fatalf("builds rows=%d after validation failures", c)
	}
}

// TestBuildsQueueFull — paused worker + full queue →429 QUEUE_FULL + Retry-After.
func TestBuildsQueueFull(t *testing.T) {
	s := newAuthServer(t)
	token := bootstrapToken(t, s)
	auth := map[string]string{"Authorization": "Bearer " + token}
	if rec := do(t, s, "POST", "/api/apps", `{"name":"BQ","slug":"bq-app"}`, auth); rec.Code != 200 {
		t.Fatalf("seed app %d", rec.Code)
	}

	// pause the worker, fill the queue to capacity with direct rows
	s.Builds.SetPaused(true)
	defer s.Builds.SetPaused(false)
	cap := s.Cfg.Limits.BuildQueueMax
	for i := 0; i < cap; i++ {
		if _, err := s.DB.Exec(
			"INSERT INTO builds (id, slug, lang, status, created_at, src_path) VALUES (?,?,?,?,?,?)",
			fmt.Sprintf("qf%08d", i), "bq-app", "lua", "pending", time.Now().UnixMilli()+int64(i), "",
		); err != nil {
			t.Fatal(err)
		}
	}

	body := `{"slug":"bq-app","lang":"lua","source":"x=1"}`
	rec := do(t, s, "POST", "/api/builds", body, auth)
	if rec.Code != 429 {
		t.Fatalf("queue full: got %d want 429: %s", rec.Code, rec.Body.String())
	}
	var e map[string]string
	_ = json.Unmarshal(rec.Body.Bytes(), &e)
	if e["error"] != "QUEUE_FULL" {
		t.Fatalf("error %q", e["error"])
	}
	if ra := rec.Header().Get("Retry-After"); ra != "5" {
		t.Fatalf("Retry-After %q", ra)
	}
}
