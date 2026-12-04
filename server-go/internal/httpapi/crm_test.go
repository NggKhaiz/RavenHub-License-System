package httpapi

import (
	"strings"
	"testing"
)

// CRM + stats/audit slice4 flow.
func TestCRMStatsAuditFlow(t *testing.T) {
	s := newAuthServer(t)
	token := bootstrapToken(t, s)
	auth := map[string]string{"Authorization": "Bearer " + token}

	// JWT guard
	if rec := do(t, s, "GET", "/api/customers", "", nil); rec.Code != 401 {
		t.Fatalf("no-token customers %d", rec.Code)
	}

	// ── customers ──
	rec := do(t, s, "POST", "/api/customers",
		`{"name":"Alice Nguyen","email":"alice@example.com","company":"Acme"}`, auth)
	if rec.Code != 200 {
		t.Fatalf("create customer %d: %s", rec.Code, rec.Body.String())
	}
	cust := decode(t, rec)["customer"].(map[string]any)
	cid := int64(cust["id"].(float64))
	if cust["status"] != "lead" {
		t.Fatalf("default status %v", cust["status"])
	}

	// validation errors →400 INVALID_ARGUMENT
	for _, bad := range []string{
		`{"name":""}`,
		`{"name":"Bob","email":"not-an-email"}`,
		`{"name":"Bob","status":"zombie"}`,
	} {
		if rec := do(t, s, "POST", "/api/customers", bad, auth); rec.Code != 400 ||
			!strings.Contains(rec.Body.String(), "INVALID_ARGUMENT") {
			t.Fatalf("%s → %d %s", bad, rec.Code, rec.Body.String())
		}
	}

	// list: search + status filter + limit
	rec = do(t, s, "GET", "/api/customers?q=alice", "", auth)
	if rec.Code != 200 || len(decode(t, rec)["customers"].([]any)) != 1 {
		t.Fatalf("search %d %s", rec.Code, rec.Body.String())
	}
	rec = do(t, s, "GET", "/api/customers?status=churned", "", auth)
	if rec.Code != 200 || len(decode(t, rec)["customers"].([]any)) != 0 {
		t.Fatalf("status filter %d", rec.Code)
	}

	// get by id / missing
	rec = do(t, s, "GET", "/api/customers/"+itoa64(cid), "", auth)
	if rec.Code != 200 || decode(t, rec)["deals"] == nil {
		t.Fatalf("get customer %d %s", rec.Code, rec.Body.String())
	}
	if rec := do(t, s, "GET", "/api/customers/999999", "", auth); rec.Code != 404 {
		t.Fatalf("missing customer %d", rec.Code)
	}
	if rec := do(t, s, "GET", "/api/customers/abc", "", auth); rec.Code != 400 {
		t.Fatalf("bad id %d", rec.Code)
	}

	// patch: whitelist, empty status = no-op, unknown dropped
	rec = do(t, s, "PATCH", "/api/customers/"+itoa64(cid),
		`{"status":"active","notes":"vip","unknownField":"x"}`, auth)
	if rec.Code != 200 {
		t.Fatalf("patch %d: %s", rec.Code, rec.Body.String())
	}
	if decode(t, rec)["customer"].(map[string]any)["status"] != "active" {
		t.Fatal("status patch lost")
	}
	rec = do(t, s, "PATCH", "/api/customers/"+itoa64(cid), `{"status":""}`, auth)
	if rec.Code != 200 || decode(t, rec)["customer"].(map[string]any)["status"] != "active" {
		t.Fatalf("empty status must be no-op: %d %s", rec.Code, rec.Body.String())
	}
	if rec := do(t, s, "PATCH", "/api/customers/"+itoa64(cid), `{"status":"zz"}`, auth); rec.Code != 400 {
		t.Fatalf("bad status %d", rec.Code)
	}

	// ── deals ──
	rec = do(t, s, "POST", "/api/customers/"+itoa64(cid)+"/deals",
		`{"title":"Yearly license","amountCents":500000,"currency":"USD"}`, auth)
	if rec.Code != 200 {
		t.Fatalf("create deal %d: %s", rec.Code, rec.Body.String())
	}
	deal := decode(t, rec)["deal"].(map[string]any)
	did := int64(deal["id"].(float64))
	if deal["status"] != "open" || deal["amount_cents"] != float64(500000) {
		t.Fatalf("deal %v", deal)
	}
	// strict money: string amount must NOT coerce
	if rec := do(t, s, "POST", "/api/customers/"+itoa64(cid)+"/deals",
		`{"title":"x","amountCents":"1000"}`, auth); rec.Code != 400 {
		t.Fatalf("string amount %d", rec.Code)
	}
	if rec := do(t, s, "POST", "/api/customers/"+itoa64(cid)+"/deals",
		`{"amountCents":100}`, auth); rec.Code != 400 {
		t.Fatalf("missing title %d", rec.Code)
	}
	if rec := do(t, s, "POST", "/api/customers/999999/deals", `{"title":"x"}`, auth); rec.Code != 404 {
		t.Fatalf("deal for missing customer %d", rec.Code)
	}

	// status won → closed_at set; reopen → cleared
	rec = do(t, s, "PATCH", "/api/deals/"+itoa64(did), `{"status":"won"}`, auth)
	if rec.Code != 200 {
		t.Fatalf("won %d: %s", rec.Code, rec.Body.String())
	}
	if decode(t, rec)["deal"].(map[string]any)["closed_at"] == nil {
		t.Fatal("won deal must have closed_at")
	}
	rec = do(t, s, "PATCH", "/api/deals/"+itoa64(did), `{"status":"open"}`, auth)
	if rec.Code != 200 || decode(t, rec)["deal"].(map[string]any)["closed_at"] != nil {
		t.Fatalf("reopen must clear closed_at: %s", rec.Body.String())
	}
	if rec := do(t, s, "PATCH", "/api/deals/999999", `{"status":"won"}`, auth); rec.Code != 404 {
		t.Fatalf("missing deal %d", rec.Code)
	}

	// ── key ↔ customer ──
	if rec2 := do(t, s, "POST", "/api/apps", `{"name":"CRM App","slug":"crm-app"}`, auth); rec2.Code != 200 {
		t.Fatalf("create app %d: %s", rec2.Code, rec2.Body.String())
	}
	rec = do(t, s, "POST", "/api/keys/generate",
		`{"slug":"crm-app","expiry":"monthly","count":1}`, auth)
	if rec.Code != 200 {
		t.Fatalf("issue %d: %s", rec.Code, rec.Body.String())
	}
	keyID := int64(decode(t, rec)["created"].([]any)[0].(map[string]any)["id"].(float64))

	// absent customerId → INVALID_ARGUMENT (≠ null)
	if rec := do(t, s, "PATCH", "/api/keys/"+itoa64(keyID)+"/customer", `{}`, auth); rec.Code != 400 ||
		!strings.Contains(rec.Body.String(), "INVALID_ARGUMENT") {
		t.Fatalf("absent customerId %d: %s", rec.Code, rec.Body.String())
	}
	// link
	rec = do(t, s, "PATCH", "/api/keys/"+itoa64(keyID)+"/customer",
		`{"customerId":`+itoa64(cid)+`}`, auth)
	if rec.Code != 200 || decode(t, rec)["customerId"] != float64(cid) {
		t.Fatalf("link %d: %s", rec.Code, rec.Body.String())
	}
	// customer shows the license
	rec = do(t, s, "GET", "/api/customers/"+itoa64(cid), "", auth)
	lics := decode(t, rec)["licenses"].([]any)
	if len(lics) != 1 {
		t.Fatalf("customer licenses %d", len(lics))
	}
	// missing key →404
	if rec := do(t, s, "PATCH", "/api/keys/999999/customer", `{"customerId":`+itoa64(cid)+`}`, auth); rec.Code != 404 {
		t.Fatalf("missing key link %d", rec.Code)
	}

	// delete customer → license SURVIVES (unlink first), deal cascades
	if rec := do(t, s, "DELETE", "/api/customers/"+itoa64(cid), "", auth); rec.Code != 200 {
		t.Fatalf("delete %d: %s", rec.Code, rec.Body.String())
	}
	rec = do(t, s, "GET", "/api/keys?app=crm-app", "", auth)
	k0 := decode(t, rec)["keys"].([]any)[0].(map[string]any)
	if k0["customer_id"] != nil {
		t.Fatalf("license must be unlinked, got %v", k0["customer_id"])
	}
	if rec := do(t, s, "DELETE", "/api/customers/"+itoa64(cid), "", auth); rec.Code != 404 {
		t.Fatalf("double delete %d", rec.Code)
	}

	// ── stats / audit / ceo ──
	rec = do(t, s, "GET", "/api/stats", "", auth)
	if rec.Code != 200 {
		t.Fatalf("stats %d", rec.Code)
	}
	st := decode(t, rec)
	for _, k := range []string{"total", "active", "apps", "validations24h", "builds", "federation", "mode"} {
		if _, ok := st[k]; !ok {
			t.Fatalf("stats missing %s: %v", k, st)
		}
	}
	if st["mode"] != "central" {
		t.Fatalf("mode %v", st["mode"])
	}
	if builds := st["builds"].(map[string]any); builds["capacity"] == nil || builds["total"] == nil {
		t.Fatalf("builds %v", builds)
	}

	rec = do(t, s, "GET", "/api/audit?limit=50", "", auth)
	if rec.Code != 200 {
		t.Fatalf("audit %d", rec.Code)
	}
	entries := decode(t, rec)["entries"].([]any)
	if len(entries) == 0 {
		t.Fatal("audit must have entries (app.create etc)")
	}
	if entries[0].(map[string]any)["hash"] == nil {
		t.Fatalf("entry %v", entries[0])
	}
	// chain intact
	rec = do(t, s, "GET", "/api/audit/verify", "", auth)
	if rec.Code != 200 || decode(t, rec)["ok"] != true {
		t.Fatalf("verify %d: %s", rec.Code, rec.Body.String())
	}

	rec = do(t, s, "GET", "/api/ceo", "", auth)
	if rec.Code != 200 {
		t.Fatalf("ceo %d: %s", rec.Code, rec.Body.String())
	}
	ceo := decode(t, rec)
	if ceo["mode"] != "central" || ceo["customers"] == nil || ceo["deals"] == nil ||
		ceo["licenses"] == nil || ceo["health"] == nil {
		t.Fatalf("ceo shape %v", ceo)
	}
	if ceo["health"].(map[string]any)["auditOk"] != true {
		t.Fatal("ceo auditOk must be true")
	}
	health := ceo["health"].(map[string]any)
	if health["builds"].(map[string]any)["capacity"] == nil {
		t.Fatalf("ceo builds %v", health["builds"])
	}
}
