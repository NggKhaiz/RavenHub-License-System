// Package crm — customers, deals, key linkage, CEO snapshot.
// Port of server/src/services/crm.js: whitelist validation, integer
// cents, prepared statements, keyed audit on every mutation, and
// customer deletion never touches license rows (unlink first).
package crm

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/audit"
	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/licsvc"
)

const (
	maxMoneyCents = 100_000_000_00 // $100M sanity bound
	dayMs         = 86_400_000
)

var (
	emailRE    = regexp.MustCompile(`^[^\s@]+@[^\s@]+\.[^\s@]{2,}$`)
	currencyRE = regexp.MustCompile(`^[A-Z]{3}$`)
	customerStatuses = map[string]bool{"lead": true, "active": true, "churned": true}
	dealStatuses     = map[string]bool{"open": true, "won": true, "lost": true}
)

func fail(code, msg string) *licsvc.Err { return &licsvc.Err{Code: code, Msg: msg} }

// ── cleaners (Node clean* parity — any → typed value) ───────────

func cleanName(v any) (string, error) {
	s, ok := v.(string)
	if !ok {
		s = ""
	}
	s = strings.TrimSpace(s)
	if len(s) < 1 || len(s) > 120 {
		return "", fail("INVALID_ARGUMENT", "name 1..120")
	}
	return s, nil
}

func cleanEmail(v any) (string, error) {
	if v == nil {
		return "", nil
	}
	s, ok := v.(string)
	if !ok {
		s = fmt.Sprintf("%v", v)
	}
	s = strings.TrimSpace(s)
	if s == "" {
		return "", nil
	}
	if len(s) > 200 || !emailRE.MatchString(s) {
		return "", fail("INVALID_ARGUMENT", "email invalid")
	}
	return s, nil
}

func cleanCompany(v any) (string, error) {
	if v == nil {
		return "", nil
	}
	s, ok := v.(string)
	if !ok {
		s = fmt.Sprintf("%v", v)
	}
	s = strings.TrimSpace(s)
	if len(s) > 200 {
		return "", fail("INVALID_ARGUMENT", "company too long")
	}
	return s, nil
}

func cleanNotes(v any) (string, error) {
	if v == nil {
		return "", nil
	}
	s, ok := v.(string)
	if !ok {
		s = fmt.Sprintf("%v", v)
	}
	if len(s) > 2000 {
		return "", fail("INVALID_ARGUMENT", "notes too long")
	}
	return s, nil
}

// cleanStatus — empty/nil → dflt; non-enum → INVALID_ARGUMENT.
func cleanStatus(v any, allowed map[string]bool, dflt string) (string, error) {
	if v == nil {
		return dflt, nil
	}
	s, ok := v.(string)
	if !ok {
		s = fmt.Sprintf("%v", v)
	}
	if s == "" {
		return dflt, nil
	}
	if !allowed[s] {
		return "", fail("INVALID_ARGUMENT", "status not allowed")
	}
	return s, nil
}

// parseIDNum — integer ≥1 (JSON numbers arrive as float64).
func parseIDNum(v any) (int64, error) {
	switch t := v.(type) {
	case float64:
		if t != float64(int64(t)) || t < 1 {
			return 0, fail("INVALID_ARGUMENT", "id invalid")
		}
		return int64(t), nil
	case int64:
		if t < 1 {
			return 0, fail("INVALID_ARGUMENT", "id invalid")
		}
		return t, nil
	default:
		return 0, fail("INVALID_ARGUMENT", "id invalid")
	}
}

// parseIDParam — route param string → id (Node Number() semantics for
// plain decimal strings).
func parseIDParam(raw string) (int64, error) {
	n, err := parseIDNum(mustJSONNumber(raw))
	if err != nil {
		return 0, fail("INVALID_ARGUMENT", "id invalid")
	}
	return n, nil
}

func mustJSONNumber(raw string) any {
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil
	}
	var f float64
	if err := json.Unmarshal([]byte(s), &f); err != nil {
		return nil
	}
	return f
}

// cleanAmount — strict: JSON integers only, no coercion from strings.
func cleanAmount(v any) (int64, error) {
	f, ok := v.(float64)
	if !ok || f != float64(int64(f)) || f < 0 || f > maxMoneyCents {
		return 0, fail("INVALID_ARGUMENT", "amountCents integer 0..max")
	}
	return int64(f), nil
}

func cleanTitle(v any) (string, error) {
	if v == nil {
		return "", fail("INVALID_ARGUMENT", "title 1..160")
	}
	s, ok := v.(string)
	if !ok {
		s = fmt.Sprintf("%v", v)
	}
	s = strings.TrimSpace(s)
	if len(s) < 1 || len(s) > 160 {
		return "", fail("INVALID_ARGUMENT", "title 1..160")
	}
	return s, nil
}

func cleanCurrency(v any) (string, error) {
	if v == nil {
		return "USD", nil
	}
	s, ok := v.(string)
	if !ok {
		s = fmt.Sprintf("%v", v)
	}
	if s == "" {
		return "USD", nil
	}
	s = strings.ToUpper(s)
	if !currencyRE.MatchString(s) {
		return "", fail("INVALID_ARGUMENT", "currency ISO-3")
	}
	return s, nil
}

// ── service ─────────────────────────────────────────────────────

// Service wraps one DB + the keyed audit chain.
type Service struct {
	db    *sql.DB
	audit *audit.Service
}

// New builds the CRM service.
func New(db *sql.DB, chain *audit.Service) *Service {
	return &Service{db: db, audit: chain}
}

// CreateCustomer — insert + audit in one tx; returns getCustomer shape.
func (s *Service) CreateCustomer(input map[string]any) (map[string]any, error) {
	name, err := cleanName(input["name"])
	if err != nil {
		return nil, err
	}
	email, err := cleanEmail(input["email"])
	if err != nil {
		return nil, err
	}
	company, err := cleanCompany(input["company"])
	if err != nil {
		return nil, err
	}
	status, err := cleanStatus(input["status"], customerStatuses, "lead")
	if err != nil {
		return nil, err
	}
	notes, err := cleanNotes(input["notes"])
	if err != nil {
		return nil, err
	}
	now := time.Now().UnixMilli()
	var newID int64
	err = txWrap(s.db, func(tx *sql.Tx) error {
		res, err := tx.Exec(
			"INSERT INTO customers (name, email, company, status, notes, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
			name, email, company, status, notes, now, now,
		)
		if err != nil {
			return err
		}
		newID, err = res.LastInsertId()
		if err != nil {
			return err
		}
		_, err = s.audit.RecordInTx(tx, "admin", "customer.create", fmt.Sprintf("%d", newID),
			map[string]any{"status": status})
		return err
	})
	if err != nil {
		return nil, err
	}
	return s.GetCustomer(newID)
}

// GetCustomer — {customer, deals, licenses}; missing → NOT_FOUND.
func (s *Service) GetCustomer(id int64) (map[string]any, error) {
	cust, err := s.customerByID(id)
	if err != nil {
		return nil, err
	}
	if cust == nil {
		return nil, fail("NOT_FOUND", "customer")
	}
	deals, err := s.dealsOf(id)
	if err != nil {
		return nil, err
	}
	lics, err := s.licensesOf(id)
	if err != nil {
		return nil, err
	}
	return map[string]any{"customer": cust, "deals": deals, "licenses": lics}, nil
}

// ListCustomers — search/status filters, limit1..500 (default100).
func (s *Service) ListCustomers(search, status string, limit int) (map[string]any, error) {
	q := search
	if len(q) > 120 {
		q = q[:120]
	}
	st := status
	if !customerStatuses[st] {
		st = ""
	}
	if limit < 1 {
		limit = 100
	}
	if limit > 500 {
		limit = 500
	}
	rows, err := s.db.Query(`
		SELECT c.id, c.name, c.email, c.company, c.status, c.notes, c.created_at, c.updated_at,
		  (SELECT COUNT(*) FROM licenses l WHERE l.customer_id = c.id) AS license_count,
		  (SELECT COALESCE(SUM(amount_cents),0) FROM deals d WHERE d.customer_id = c.id AND d.status = 'open') AS open_deal_cents,
		  (SELECT COALESCE(SUM(amount_cents),0) FROM deals d WHERE d.customer_id = c.id AND d.status = 'won') AS won_deal_cents
		FROM customers c
		WHERE (? = '' OR instr(lower(c.name), lower(?)) > 0
		           OR instr(lower(c.email), lower(?)) > 0
		   OR instr(lower(c.company), lower(?)) > 0)
		  AND (? = '' OR c.status = ?)
		ORDER BY c.created_at DESC, c.id DESC
		LIMIT ?`, q, q, q, q, st, st, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var (
			id, created, updated              int64
			name, email, company, status, notes string
			licCount                          int64
			openCents, wonCents               int64
		)
		if err := rows.Scan(&id, &name, &email, &company, &status, &notes,
			&created, &updated, &licCount, &openCents, &wonCents); err != nil {
			return nil, err
		}
		out = append(out, map[string]any{
			"id": id, "name": name, "email": email, "company": company,
			"status": status, "notes": notes, "created_at": created, "updated_at": updated,
			"license_count": licCount, "open_deal_cents": openCents, "won_deal_cents": wonCents,
		})
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return map[string]any{"customers": out}, nil
}

// UpdateCustomer — whitelist patch; unknown fields dropped; empty status
// is a no-op (never a silent reset to 'lead').
func (s *Service) UpdateCustomer(id int64, patch map[string]any) (map[string]any, error) {
	exists, err := s.customerExists(id)
	if err != nil {
		return nil, err
	}
	if !exists {
		return nil, fail("NOT_FOUND", "customer")
	}
	var (
		fields []string
		values []any
	)
	add := func(field string, v any) {
		fields = append(fields, field)
		values = append(values, v)
	}
	if v, ok := patch["name"]; ok {
		c, err := cleanName(v)
		if err != nil {
			return nil, err
		}
		add("name", c)
	}
	if v, ok := patch["email"]; ok {
		c, err := cleanEmail(v)
		if err != nil {
			return nil, err
		}
		add("email", c)
	}
	if v, ok := patch["company"]; ok {
		c, err := cleanCompany(v)
		if err != nil {
			return nil, err
		}
		add("company", c)
	}
	if v, ok := patch["status"]; ok && v != nil && v != "" {
		c, err := cleanStatus(v, customerStatuses, "lead")
		if err != nil {
			return nil, err
		}
		add("status", c)
	}
	if v, ok := patch["notes"]; ok {
		c, err := cleanNotes(v)
		if err != nil {
			return nil, err
		}
		add("notes", c)
	}
	if len(fields) == 0 {
		return s.GetCustomer(id)
	}
	// field names come only from the whitelist above — never user input
	set := make([]string, len(fields))
	for i, f := range fields {
		set[i] = f + " = ?"
	}
	now := time.Now().UnixMilli()
	err = txWrap(s.db, func(tx *sql.Tx) error {
		// updated_at placeholder must be in SET — an extra arg silently
		// binds over WHERE (driver binds first-n) → zero-row no-op
		args := append(append([]any{}, values...), now, id)
		q := "UPDATE customers SET " + strings.Join(set, ", ") + ", updated_at = ? WHERE id = ?"
		if _, err := tx.Exec(q, args...); err != nil {
			return err
		}
		_, err := s.audit.RecordInTx(tx, "admin", "customer.update", fmt.Sprintf("%d", id),
			map[string]any{"fields": fieldsToAny(fields)})
		return err
	})
	if err != nil {
		return nil, err
	}
	return s.GetCustomer(id)
}

func fieldsToAny(fields []string) []any {
	out := make([]any, len(fields))
	for i, f := range fields {
		out[i] = f
	}
	return out
}

// DeleteCustomer — unlink licenses (they survive!), cascade deals via FK,
// audit — never deletes license rows (security rule).
func (s *Service) DeleteCustomer(id int64) error {
	exists, err := s.customerExists(id)
	if err != nil {
		return err
	}
	if !exists {
		return fail("NOT_FOUND", "customer")
	}
	return txWrap(s.db, func(tx *sql.Tx) error {
		if _, err := tx.Exec("UPDATE licenses SET customer_id = NULL WHERE customer_id = ?", id); err != nil {
			return err
		}
		if _, err := tx.Exec("DELETE FROM customers WHERE id = ?", id); err != nil {
			return err
		}
		_, err := s.audit.RecordInTx(tx, "admin", "customer.delete", fmt.Sprintf("%d", id), nil)
		return err
	})
}

// CreateDeal — always starts 'open'.
func (s *Service) CreateDeal(customerID int64, input map[string]any) (map[string]any, error) {
	exists, err := s.customerExists(customerID)
	if err != nil {
		return nil, err
	}
	if !exists {
		return nil, fail("NOT_FOUND", "customer")
	}
	title, err := cleanTitle(input["title"])
	if err != nil {
		return nil, err
	}
	amount := any(float64(0))
	if v, ok := input["amountCents"]; ok && v != nil {
		amount = v
	}
	amountCents, err := cleanAmount(amount)
	if err != nil {
		return nil, err
	}
	currency, err := cleanCurrency(input["currency"])
	if err != nil {
		return nil, err
	}
	now := time.Now().UnixMilli()
	var newID int64
	err = txWrap(s.db, func(tx *sql.Tx) error {
		res, err := tx.Exec(
			"INSERT INTO deals (customer_id, title, amount_cents, currency, status, created_at, closed_at) VALUES (?,?,?,?,'open',?,NULL)",
			customerID, title, amountCents, currency, now,
		)
		if err != nil {
			return err
		}
		newID, err = res.LastInsertId()
		if err != nil {
			return err
		}
		_, err = s.audit.RecordInTx(tx, "admin", "deal.create", fmt.Sprintf("%d", newID),
			map[string]any{"customerId": customerID, "amountCents": amountCents, "currency": currency})
		return err
	})
	if err != nil {
		return nil, err
	}
	deal, err := s.dealByID(newID)
	if err != nil {
		return nil, err
	}
	return map[string]any{"deal": deal}, nil
}

// UpdateDeal — status transitions track closed_at; title/amount patchable.
func (s *Service) UpdateDeal(id int64, patch map[string]any) (map[string]any, error) {
	deal, err := s.dealByID(id)
	if err != nil {
		return nil, err
	}
	if deal == nil {
		return nil, fail("NOT_FOUND", "deal")
	}
	var (
		fields []string
		values []any
	)
	nextStatus, _ := deal["status"].(string)
	if v, ok := patch["status"]; ok {
		ns, err := cleanStatus(v, dealStatuses, nextStatus)
		if err != nil {
			return nil, err
		}
		if ns != nextStatus {
			// close timestamp tracks win/loss; reopening clears it
			if ns != "open" && nextStatus == "open" {
				fields = append(fields, "closed_at")
				values = append(values, time.Now().UnixMilli())
			}
			if ns == "open" && nextStatus != "open" {
				fields = append(fields, "closed_at")
				values = append(values, nil)
			}
		}
		fields = append(fields, "status")
		values = append(values, ns)
		nextStatus = ns
	}
	if v, ok := patch["title"]; ok {
		t, err := cleanTitle(v)
		if err != nil {
			return nil, err
		}
		fields = append(fields, "title")
		values = append(values, t)
	}
	if v, ok := patch["amountCents"]; ok {
		a, err := cleanAmount(v)
		if err != nil {
			return nil, err
		}
		fields = append(fields, "amount_cents")
		values = append(values, a)
	}
	if len(fields) == 0 {
		return map[string]any{"deal": deal}, nil
	}
	set := make([]string, len(fields))
	for i, f := range fields {
		set[i] = f + " = ?"
	}
	err = txWrap(s.db, func(tx *sql.Tx) error {
		args := append(append([]any{}, values...), id)
		if _, err := tx.Exec("UPDATE deals SET "+strings.Join(set, ", ")+" WHERE id = ?", args...); err != nil {
			return err
		}
		_, err := s.audit.RecordInTx(tx, "admin", "deal.update", fmt.Sprintf("%d", id),
			map[string]any{"status": nextStatus})
		return err
	})
	if err != nil {
		return nil, err
	}
	deal, err = s.dealByID(id)
	if err != nil {
		return nil, err
	}
	return map[string]any{"deal": deal}, nil
}

// LinkKeyToCustomer — customerId raw from JSON: absent → INVALID_ARGUMENT,
// null → unlink, number → link (missing field ≠ explicit null).
func (s *Service) LinkKeyToCustomer(keyID int64, raw json.RawMessage) (map[string]any, error) {
	keyExists, err := s.keyExists(keyID)
	if err != nil {
		return nil, err
	}
	if !keyExists {
		return nil, fail("NOT_FOUND", "key")
	}
	if len(raw) == 0 {
		return nil, fail("INVALID_ARGUMENT", "customerId required (null to unlink)")
	}
	if string(raw) == "null" {
		if err := s.link(keyID, nil); err != nil {
			return nil, err
		}
		return map[string]any{"ok": true, "customerId": nil}, nil
	}
	var v any
	if err := json.Unmarshal(raw, &v); err != nil {
		return nil, fail("INVALID_ARGUMENT", "customerId required (null to unlink)")
	}
	customerID, err := parseIDNum(v)
	if err != nil {
		return nil, err
	}
	exists, err := s.customerExists(customerID)
	if err != nil {
		return nil, err
	}
	if !exists {
		return nil, fail("NOT_FOUND", "customer")
	}
	if err := s.link(keyID, &customerID); err != nil {
		return nil, err
	}
	return map[string]any{"ok": true, "customerId": customerID}, nil
}

func (s *Service) link(keyID int64, customerID *int64) error {
	return txWrap(s.db, func(tx *sql.Tx) error {
		if _, err := tx.Exec("UPDATE licenses SET customer_id = ? WHERE id = ?", customerID, keyID); err != nil {
			return err
		}
		var detail map[string]any
		if customerID == nil {
			detail = map[string]any{"customerId": nil}
		} else {
			detail = map[string]any{"customerId": *customerID}
		}
		_, err := s.audit.RecordInTx(tx, "admin", "key.customer", fmt.Sprintf("%d", keyID), detail)
		return err
	})
}

// ── CEO snapshot ────────────────────────────────────────────────

// Metrics are the platform aggregates from httpapi (shared with /api/stats).
type Metrics struct {
	Validations24h int64
	Builds         map[string]any
	Federation     map[string]any
}

// Ceosnapshot — executive dashboard aggregate.
func (s *Service) CeoSnapshot(m Metrics, mode string) (map[string]any, error) {
	now := time.Now().UnixMilli()
	counts := map[string]any{"total": int64(0), "lead": int64(0), "active": int64(0), "churned": int64(0)}
	rows, err := s.db.Query("SELECT status, COUNT(*) FROM customers GROUP BY status")
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var st string
		var n int64
		if err := rows.Scan(&st, &n); err != nil {
			rows.Close()
			return nil, err
		}
		if _, ok := counts[st]; ok {
			counts[st] = n
		}
		counts["total"] = counts["total"].(int64) + n
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	won, err := s.dealAgg("status = 'won'")
	if err != nil {
		return nil, err
	}
	open, err := s.dealAgg("status = 'open'")
	if err != nil {
		return nil, err
	}
	lost, err := s.dealAgg("status = 'lost'")
	if err != nil {
		return nil, err
	}
	won30d, err := s.dealAgg("status = 'won' AND closed_at > ?", now-30*dayMs)
	if err != nil {
		return nil, err
	}
	lic, err := s.licenseTotals(now)
	if err != nil {
		return nil, err
	}
	ok, _, _ := s.audit.Verify()
	return map[string]any{
		"mode":           mode,
		"customers":      counts,
		"deals":          map[string]any{"open": open, "won": won, "lost": lost, "won30d": won30d},
		"licenses":       lic,
		"validations24h": m.Validations24h,
		"revenue":        map[string]any{"wonAllTimeCents": won["amountCents"], "won30dCents": won30d["amountCents"]},
		"health":         map[string]any{"auditOk": ok, "builds": m.Builds, "federation": m.Federation},
		"generatedAt":    now,
	}, nil
}

func (s *Service) dealAgg(where string, args ...any) (map[string]any, error) {
	// where is an internal constant — never user input
	var count, amount int64
	err := s.db.QueryRow("SELECT COUNT(*), COALESCE(SUM(amount_cents),0) FROM deals WHERE "+where, args...).
		Scan(&count, &amount)
	if err != nil {
		return nil, err
	}
	return map[string]any{"count": count, "amountCents": amount}, nil
}

func (s *Service) licenseTotals(now int64) (map[string]any, error) {
	var total, active, issued30d int64
	err := s.db.QueryRow(
		`SELECT COUNT(*),
		        COALESCE(SUM(CASE WHEN status = 'active' AND expires_at > ? THEN 1 ELSE 0 END),0),
		        COALESCE(SUM(CASE WHEN created_at > ? THEN 1 ELSE 0 END),0)
		 FROM licenses`, now, now-30*dayMs,
	).Scan(&total, &active, &issued30d)
	if err != nil {
		return nil, err
	}
	return map[string]any{"total": total, "active": active, "issued30d": issued30d}, nil
}

// ── row helpers ─────────────────────────────────────────────────

func (s *Service) customerByID(id int64) (map[string]any, error) {
	var (
		cid, created, updated int64
		name, email, company, status, notes string
	)
	err := s.db.QueryRow(
		"SELECT id, name, email, company, status, notes, created_at, updated_at FROM customers WHERE id = ?", id,
	).Scan(&cid, &name, &email, &company, &status, &notes, &created, &updated)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"id": cid, "name": name, "email": email, "company": company,
		"status": status, "notes": notes, "created_at": created, "updated_at": updated,
	}, nil
}

func (s *Service) customerExists(id int64) (bool, error) {
	var one int
	err := s.db.QueryRow("SELECT 1 FROM customers WHERE id = ?", id).Scan(&one)
	if err == sql.ErrNoRows {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

func (s *Service) keyExists(id int64) (bool, error) {
	var one int
	err := s.db.QueryRow("SELECT id FROM licenses WHERE id = ?", id).Scan(&one)
	if err == sql.ErrNoRows {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

func (s *Service) dealByID(id int64) (map[string]any, error) {
	var (
		did, customerID, amount, created    int64
		title, currency, status             string
		closedAt                            sql.NullInt64
	)
	err := s.db.QueryRow(
		"SELECT id, customer_id, title, amount_cents, currency, status, created_at, closed_at FROM deals WHERE id = ?", id,
	).Scan(&did, &customerID, &title, &amount, &currency, &status, &created, &closedAt)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var closed any
	if closedAt.Valid {
		closed = closedAt.Int64
	} else {
		closed = nil
	}
	return map[string]any{
		"id": did, "customer_id": customerID, "title": title, "amount_cents": amount,
		"currency": currency, "status": status, "created_at": created, "closed_at": closed,
	}, nil
}

func (s *Service) dealsOf(customerID int64) ([]map[string]any, error) {
	rows, err := s.db.Query(
		"SELECT id, customer_id, title, amount_cents, currency, status, created_at, closed_at FROM deals WHERE customer_id = ? ORDER BY created_at DESC, id DESC LIMIT 100",
		customerID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var (
			did, cid, amount, created int64
			title, currency, status   string
			closedAt                  sql.NullInt64
		)
		if err := rows.Scan(&did, &cid, &title, &amount, &currency, &status, &created, &closedAt); err != nil {
			return nil, err
		}
		var closed any
		if closedAt.Valid {
			closed = closedAt.Int64
		}
		out = append(out, map[string]any{
			"id": did, "customer_id": cid, "title": title, "amount_cents": amount,
			"currency": currency, "status": status, "created_at": created, "closed_at": closed,
		})
	}
	return out, rows.Err()
}

func (s *Service) licensesOf(customerID int64) ([]map[string]any, error) {
	rows, err := s.db.Query(
		`SELECT id, key, expiry_type, expires_at, status, note, created_at, last_validated_at
		 FROM licenses WHERE customer_id = ? ORDER BY id DESC LIMIT 100`, customerID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var (
			id, expires, created         int64
			key, expiry, status, note    string
			lastValidated                sql.NullInt64
		)
		if err := rows.Scan(&id, &key, &expiry, &expires, &status, &note, &created, &lastValidated); err != nil {
			return nil, err
		}
		var last any
		if lastValidated.Valid {
			last = lastValidated.Int64
		}
		out = append(out, map[string]any{
			"id": id, "key": key, "expiry_type": expiry, "expires_at": expires,
			"status": status, "note": note, "created_at": created, "last_validated_at": last,
		})
	}
	return out, rows.Err()
}

func txWrap(db *sql.DB, fn func(tx *sql.Tx) error) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	if err := fn(tx); err != nil {
		_ = tx.Rollback()
		return err
	}
	return tx.Commit()
}
