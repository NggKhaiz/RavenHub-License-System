package httpapi

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/crm"
	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/licsvc"
	"github.com/NggKhaiz/RavenHub-License-System/server-go/internal/ratelimit"
)

// platformMetrics — shared by /api/stats and /api/ceo (Node metrics.js).
func (s *Server) platformMetrics() (crm.Metrics, error) {
	var validations24h int64
	err := s.DB.QueryRow(
		"SELECT COUNT(*) FROM audit WHERE action LIKE 'license.validate%' AND ts > ?",
		time.Now().UnixMilli()-86_400_000,
	).Scan(&validations24h)
	if err != nil {
		return crm.Metrics{}, err
	}
	builds := map[string]any{
		"pending": int64(0), "running": int64(0), "done": int64(0), "failed": int64(0),
		"total": int64(0), "capacity": s.Cfg.Limits.BuildQueueMax,
	}
	bRows, err := s.DB.Query("SELECT status, COUNT(*) FROM builds GROUP BY status")
	if err != nil {
		return crm.Metrics{}, err
	}
	for bRows.Next() {
		var st string
		var n int64
		if err := bRows.Scan(&st, &n); err != nil {
			bRows.Close()
			return crm.Metrics{}, err
		}
		if _, known := builds[st]; known && st != "total" && st != "capacity" {
			builds[st] = n
			builds["total"] = builds["total"].(int64) + n
		}
	}
	bRows.Close()
	if err := bRows.Err(); err != nil {
		return crm.Metrics{}, err
	}
	var (
		nodes    int64
		lastSeen sql.NullInt64
	)
	err = s.DB.QueryRow("SELECT COUNT(*), MAX(last_seen_at) FROM fed_nodes").Scan(&nodes, &lastSeen)
	if err != nil {
		return crm.Metrics{}, err
	}
	var last any
	if lastSeen.Valid {
		last = lastSeen.Int64
	}
	fed := map[string]any{"nodes": nodes, "lastSeen": last}
	return crm.Metrics{
		Validations24h: validations24h,
		Builds:         builds,
		Federation:     fed,
	}, nil
}

// registerCRM mounts /api/customers, /api/deals, /api/keys/:id/customer,
// /api/ceo — rate `crm:` then JWT (Node crmRoutes order).
func (s *Server) registerCRM() {
	crmRate := func(h Handler) Handler {
		return func(w http.ResponseWriter, r *http.Request) error {
			key := "crm:" + ratelimit.IPOf(r)
			if ok, sec, _ := s.rateAdmin.Check(key); !ok {
				w.Header().Set("Retry-After", strconv.Itoa(sec))
				return errf("RATE_LIMITED", http.StatusTooManyRequests, nil)
			}
			return h(w, r)
		}
	}
	guard := func(h Handler) Handler { return crmRate(s.authGuard(h)) }

	s.mux.Handle("/api/customers", wrap(guard(s.handleCustomers)))
	s.mux.Handle("/api/customers/", wrap(guard(s.handleCustomersSubtree)))
	s.mux.Handle("/api/deals/", wrap(guard(s.handleDealsSubtree)))
	s.mux.Handle("/api/ceo", wrap(guard(s.handleCeo)))
}

// handleCustomers — GET list | POST create.
func (s *Server) handleCustomers(w http.ResponseWriter, r *http.Request) error {
	switch r.Method {
	case http.MethodGet:
		q := r.URL.Query()
		limit := 100
		if v := q.Get("limit"); v != "" {
			if n, err := strconv.Atoi(v); err == nil {
				limit = n
			}
		}
		out, err := s.Crm.ListCustomers(q.Get("q"), q.Get("status"), limit)
		if err != nil {
			return crmErr(err)
		}
		writeJSON(w, http.StatusOK, out)
		return nil
	case http.MethodPost:
		var input map[string]any
		if err := json.Unmarshal(Body(r), &input); err != nil {
			return errf("INVALID_FORMAT", http.StatusBadRequest, err)
		}
		cust, err := s.Crm.CreateCustomer(input)
		if err != nil {
			return crmErr(err)
		}
		writeJSON(w, http.StatusOK, cust)
		return nil
	default:
		notFound(w, r)
		return nil
	}
}

// handleCustomersSubtree — /{id} GET|PATCH|DELETE, /{id}/deals POST.
func (s *Server) handleCustomersSubtree(w http.ResponseWriter, r *http.Request) error {
	rest := strings.TrimPrefix(r.URL.Path, "/api/customers/")
	parts := strings.Split(rest, "/")
	if parts[0] == "" {
		notFound(w, r)
		return nil
	}
	id, err := parseIDParam(parts[0])
	if err != nil {
		return crmErr(err)
	}
	if len(parts) == 1 {
		switch r.Method {
		case http.MethodGet:
			out, err := s.Crm.GetCustomer(id)
			if err != nil {
				return crmErr(err)
			}
			writeJSON(w, http.StatusOK, out)
			return nil
		case http.MethodPatch:
			var patch map[string]any
			if err := json.Unmarshal(Body(r), &patch); err != nil {
				return errf("INVALID_FORMAT", http.StatusBadRequest, err)
			}
			out, err := s.Crm.UpdateCustomer(id, patch)
			if err != nil {
				return crmErr(err)
			}
			writeJSON(w, http.StatusOK, out)
			return nil
		case http.MethodDelete:
			if err := s.Crm.DeleteCustomer(id); err != nil {
				return crmErr(err)
			}
			writeJSON(w, http.StatusOK, map[string]any{"ok": true})
			return nil
		default:
			notFound(w, r)
			return nil
		}
	}
	if len(parts) == 2 && parts[1] == "deals" && r.Method == http.MethodPost {
		var input map[string]any
		if err := json.Unmarshal(Body(r), &input); err != nil {
			return errf("INVALID_FORMAT", http.StatusBadRequest, err)
		}
		out, err := s.Crm.CreateDeal(id, input)
		if err != nil {
			return crmErr(err)
		}
		writeJSON(w, http.StatusOK, out)
		return nil
	}
	notFound(w, r)
	return nil
}

// handleDealsSubtree — PATCH /{id}.
func (s *Server) handleDealsSubtree(w http.ResponseWriter, r *http.Request) error {
	if r.Method != http.MethodPatch {
		notFound(w, r)
		return nil
	}
	rest := strings.TrimPrefix(r.URL.Path, "/api/deals/")
	if rest == "" || strings.Contains(rest, "/") {
		notFound(w, r)
		return nil
	}
	id, err := parseIDParam(rest)
	if err != nil {
		return crmErr(err)
	}
	var patch map[string]any
	if err := json.Unmarshal(Body(r), &patch); err != nil {
		return errf("INVALID_FORMAT", http.StatusBadRequest, err)
	}
	out, err := s.Crm.UpdateDeal(id, patch)
	if err != nil {
		return crmErr(err)
	}
	writeJSON(w, http.StatusOK, out)
	return nil
}

// handleCeo — GET /api/ceo executive snapshot.
func (s *Server) handleCeo(w http.ResponseWriter, r *http.Request) error {
	if r.Method != http.MethodGet {
		notFound(w, r)
		return nil
	}
	m, err := s.platformMetrics()
	if err != nil {
		return err
	}
	out, err := s.Crm.CeoSnapshot(m, s.Cfg.Mode)
	if err != nil {
		return crmErr(err)
	}
	writeJSON(w, http.StatusOK, out)
	return nil
}

// crmErr — *licsvc.Err → wire error; anything else →500 via wrap.
func crmErr(err error) error {
	if le, ok := err.(*licsvc.Err); ok {
		return rerr(le.Code)
	}
	return err
}

// parseIDParam — route param → int64 (Node Number() for decimal strings).
func parseIDParam(raw string) (int64, error) {
	s := strings.TrimSpace(raw)
	n, err := strconv.ParseInt(s, 10, 64)
	if err != nil || n < 1 {
		return 0, &licsvc.Err{Code: "INVALID_ARGUMENT", Msg: "id invalid"}
	}
	return n, nil
}
