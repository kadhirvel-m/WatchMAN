package app

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/csv"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/watchman/gateway/internal/alerttext"
	"github.com/watchman/gateway/internal/contracts"
	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
)

var plateClean = regexp.MustCompile(`[^A-Z0-9]`)

// NormalizePlate upper-cases and strips spaces/dashes (TN 01 AB-1234 → TN01AB1234).
func NormalizePlate(s string) string { return plateClean.ReplaceAllString(strings.ToUpper(s), "") }

// default CSV header → erp_records column per integration kind.
var defaultMappings = map[string]map[string]string{
	"jewellery_erp": {"bill_no": "external_id", "invoice_no": "external_id", "bill_time": "occurred_at", "date_time": "occurred_at", "counter": "counter_ref",
		"salesperson": "salesperson_ref", "amount": "amount_rupees", "amount_paise": "amount_paise"},
	"logistics_erp": {"lr_no": "external_id", "trip_id": "external_id", "waybill": "document_number", "vehicle_no": "vehicle_number", "vehicle_number": "vehicle_number",
		"scheduled_at": "scheduled_at", "event_time": "occurred_at", "dock": "location_ref", "type": "record_type"},
	"eway_bill": {"ewb_no": "external_id", "eway_bill_no": "external_id", "vehicle_no": "vehicle_number", "valid_from": "occurred_at", "doc_no": "document_number", "generated_at": "occurred_at"},
}

var defaultRecordType = map[string]string{"jewellery_erp": "bill", "logistics_erp": "trip", "eway_bill": "eway_bill", "csv_import": "bill", "webhook": "trip", "tally": "bill", "custom_api": "trip"}

// ImportResult summarises an import run.
type ImportResult struct {
	RunID    string           `json:"run_id"`
	Read     int              `json:"rows_read"`
	Upserted int              `json:"rows_upserted"`
	Rejected int              `json:"rows_rejected"`
	Errors   []map[string]any `json:"errors"`
}

func parseTimeLoose(s string) (time.Time, error) {
	s = strings.TrimSpace(s)
	for _, layout := range []string{time.RFC3339Nano, "2006-01-02 15:04:05", "2006-01-02 15:04", "02-01-2006 15:04", "02/01/2006 15:04", "2006-01-02", "02-01-2006", "02/01/2006"} {
		if t, err := time.ParseInLocation(layout, s, alerttext.IST); err == nil {
			return t.UTC(), nil
		}
	}
	return time.Time{}, fmt.Errorf("unparseable time %q", s)
}

// normalizeRecord maps one source record into an erp_records row.
func normalizeRecord(kind string, mapping map[string]string, rec map[string]string, tenantID, siteID, integrationID string) (ports.Row, error) {
	row := ports.Row{"tenant_id": tenantID, "integration_id": integrationID, "record_type": defaultRecordType[kind]}
	if siteID != "" {
		row["site_id"] = siteID
	}
	data := map[string]any{}
	for k, v := range rec {
		key := strings.ToLower(strings.TrimSpace(k))
		v = strings.TrimSpace(v)
		col, ok := mapping[key]
		if !ok {
			data[key] = v
			continue
		}
		if v == "" {
			continue
		}
		switch col {
		case "occurred_at", "scheduled_at":
			t, err := parseTimeLoose(v)
			if err != nil {
				return nil, err
			}
			row[col] = t
		case "amount_rupees":
			f, err := strconv.ParseFloat(strings.ReplaceAll(v, ",", ""), 64)
			if err != nil || f < 0 {
				return nil, fmt.Errorf("invalid amount %q", v)
			}
			row["amount_paise"] = int64(math.Round(f * 100))
		case "amount_paise":
			n, err := strconv.ParseInt(v, 10, 64)
			if err != nil || n < 0 {
				return nil, fmt.Errorf("invalid amount_paise %q", v)
			}
			row["amount_paise"] = n
		case "vehicle_number":
			p := NormalizePlate(v)
			if len(p) < 4 || len(p) > 12 {
				return nil, fmt.Errorf("invalid vehicle number %q", v)
			}
			row[col] = p
		case "record_type":
			switch v {
			case "bill", "trip", "lr", "waybill", "eway_bill", "scan", "dock_schedule":
				row[col] = v
			default:
				return nil, fmt.Errorf("invalid record type %q", v)
			}
		default:
			if len(v) > 500 {
				v = v[:500]
			}
			row[col] = v
		}
	}
	if row["external_id"] == nil {
		return nil, errors.New("missing external id")
	}
	if row["occurred_at"] == nil {
		if row["scheduled_at"] != nil {
			row["occurred_at"] = row["scheduled_at"]
		} else {
			return nil, errors.New("missing occurred_at")
		}
	}
	row["data"] = data
	return row, nil
}

func (a *App) loadIntegration(ctx context.Context, id, perm string) (ports.Row, error) {
	n, err := ids.Normalize(id)
	if err != nil {
		return nil, problem.NotFound("integration")
	}
	q, err := a.ScopeQuery(ctx, domain.PermIntegrationsRead, "")
	if err != nil {
		return nil, err
	}
	q.Filters, q.Limit = []ports.Filter{{Col: "id", Op: ports.OpEq, Val: n}}, 1
	rows, err := a.Store.Find(ctx, tables.Integrations, q)
	if err != nil {
		return nil, a.StoreErr(err, "integration")
	}
	if len(rows) == 0 {
		return nil, problem.NotFound("integration")
	}
	if err := a.Require(ctx, perm, domain.Target{TenantID: rows[0].Str("tenant_id"), SiteID: rows[0].Str("site_id")}); err != nil {
		return nil, err
	}
	return rows[0], nil
}

func mappingFor(integ ports.Row) map[string]string {
	m := map[string]string{}
	for k, v := range defaultMappings[integ.Str("kind")] {
		m[k] = v
	}
	for k, v := range integ.Map("field_mapping") {
		if s, ok := v.(string); ok {
			m[strings.ToLower(k)] = s
		}
	}
	return m
}

// ImportCSV imports an ERP CSV export (jewellery billing, logistics trips,
// e-way bills) into erp_records idempotently on (tenant, record_type, external_id).
func (a *App) ImportCSV(ctx context.Context, integrationID string, r io.Reader) (ImportResult, error) {
	integ, err := a.loadIntegration(ctx, integrationID, domain.PermIntegrationsRun)
	if err != nil {
		return ImportResult{}, err
	}
	cr := csv.NewReader(r)
	cr.FieldsPerRecord = -1
	cr.ReuseRecord = false
	header, err := cr.Read()
	if err != nil {
		return ImportResult{}, problem.Validation("import.header", "CSV header row is missing")
	}
	for i := range header {
		header[i] = strings.ToLower(strings.TrimSpace(strings.TrimPrefix(header[i], "\ufeff")))
	}
	var recs []map[string]string
	for {
		line, err := cr.Read()
		if err == io.EOF {
			break
		}
		if err != nil {
			return ImportResult{}, problem.Validation("import.csv", "malformed CSV: "+err.Error())
		}
		if len(recs) >= a.Cfg.MaxCSVRows {
			return ImportResult{}, problem.Validation("import.too_large", fmt.Sprintf("CSV exceeds %d rows", a.Cfg.MaxCSVRows))
		}
		m := map[string]string{}
		for i, v := range line {
			if i < len(header) {
				m[header[i]] = v
			}
		}
		recs = append(recs, m)
	}
	return a.importRecords(ctx, integ, recs, "upload")
}

func (a *App) importRecords(ctx context.Context, integ ports.Row, recs []map[string]string, trigger string) (ImportResult, error) {
	tenantID := integ.Str("tenant_id")
	mapping := mappingFor(integ)
	res := ImportResult{RunID: ids.NewV4(), Errors: []map[string]any{}}
	started := a.Now()
	err := a.Store.Tx(ctx, func(ctx context.Context) error {
		for i, rec := range recs {
			res.Read++
			row, err := normalizeRecord(integ.Str("kind"), mapping, rec, tenantID, integ.Str("site_id"), integ.Str("id"))
			if err != nil {
				res.Rejected++
				if len(res.Errors) < 100 {
					res.Errors = append(res.Errors, map[string]any{"row": i + 2, "error": err.Error()})
				}
				continue
			}
			upd := []string{"occurred_at", "data", "updated_at"}
			for _, c := range []string{"counter_ref", "salesperson_ref", "amount_paise", "vehicle_number", "document_number", "scheduled_at", "location_ref", "site_id"} {
				if row[c] != nil {
					upd = append(upd, c)
				}
			}
			row["updated_at"] = a.Now()
			if _, _, err := a.Store.Insert(ctx, tables.ErpRecords, row, ports.InsertOpts{OnConflict: []string{"tenant_id", "record_type", "external_id"}, Update: upd}); err != nil {
				var ce *ports.ConstraintError
				if errors.As(err, &ce) {
					res.Rejected++
					if len(res.Errors) < 100 {
						res.Errors = append(res.Errors, map[string]any{"row": i + 2, "error": "rejected by database constraint " + ce.Constraint})
					}
					continue
				}
				return err
			}
			res.Upserted++
		}
		status := "succeeded"
		if res.Rejected > 0 && res.Upserted > 0 {
			status = "partial"
		} else if res.Rejected > 0 {
			status = "failed"
		}
		errs := make([]any, len(res.Errors))
		for i, e := range res.Errors {
			errs[i] = e
		}
		if _, _, err := a.Store.Insert(ctx, tables.IntegrationRuns, ports.Row{"id": res.RunID, "tenant_id": tenantID, "integration_id": integ.Str("id"), "status": status, "trigger": trigger,
			"rows_read": int64(res.Read), "rows_upserted": int64(res.Upserted), "rows_rejected": int64(res.Rejected), "errors": errs, "started_at": started, "finished_at": a.Now()}, ports.InsertOpts{}); err != nil {
			return err
		}
		set := ports.Row{"last_success_at": a.Now(), "last_error": nil}
		if status == "failed" {
			set = ports.Row{"last_error": fmt.Sprintf("%d rows rejected", res.Rejected)}
		}
		if _, err := a.Store.Update(ctx, tables.Integrations, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: integ.Str("id")}}}, set); err != nil {
			return err
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, Action: "integration.import", ResourceType: "integrations", ResourceID: integ.Str("id"),
			Details: map[string]any{"trigger": trigger, "read": res.Read, "upserted": res.Upserted, "rejected": res.Rejected}})
	})
	if err != nil {
		return res, a.StoreErr(err, "import")
	}
	return res, nil
}

// HandleIntegrationWebhook accepts ERP pushes signed with the integration's
// webhook secret: header X-WM-Signature: sha256=<hex HMAC of body>.
func (a *App) HandleIntegrationWebhook(ctx context.Context, integrationID, signature string, body []byte) (ImportResult, error) {
	n, err := ids.Normalize(integrationID)
	if err != nil {
		return ImportResult{}, problem.NotFound("integration")
	}
	sys := WithPrincipal(ctx, SystemPrincipal())
	rows, err := a.Store.Find(sys, tables.Integrations, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: n}, {Col: "status", Op: ports.OpEq, Val: "active"}}, Limit: 1})
	if err != nil {
		return ImportResult{}, a.StoreErr(err, "integration")
	}
	if len(rows) == 0 || rows[0].Str("credential_secret_id") == "" {
		return ImportResult{}, problem.Unauthorized("invalid signature")
	}
	integ := rows[0]
	sr, ok := a.Secrets.(ports.SecretReader)
	if !ok {
		return ImportResult{}, problem.Unavailable("secret store unavailable", nil)
	}
	sec, err := sr.GetSecret(sys, integ.Str("credential_secret_id"))
	if err != nil {
		return ImportResult{}, problem.Unavailable("secret store unavailable", err)
	}
	var creds map[string]string
	_ = json.Unmarshal([]byte(sec), &creds)
	whs := creds["webhook_secret"]
	m := hmac.New(sha256.New, []byte(whs))
	m.Write(body)
	want := "sha256=" + hex.EncodeToString(m.Sum(nil))
	if whs == "" || !hmac.Equal([]byte(want), []byte(strings.ToLower(signature))) {
		a.Metrics.AuthFailures.WithLabelValues("integration_webhook_signature").Inc()
		return ImportResult{}, problem.Unauthorized("invalid signature")
	}
	var payload struct {
		Records []map[string]any `json:"records"`
	}
	if err := json.Unmarshal(body, &payload); err != nil || len(payload.Records) == 0 {
		return ImportResult{}, problem.Validation("webhook.body", "body must be {\"records\": [...]}")
	}
	if len(payload.Records) > 5000 {
		return ImportResult{}, problem.Validation("webhook.too_large", "max 5000 records per call")
	}
	recs := make([]map[string]string, 0, len(payload.Records))
	for _, r := range payload.Records {
		m := map[string]string{}
		for k, v := range r {
			switch x := v.(type) {
			case string:
				m[k] = x
			case float64:
				m[k] = strconv.FormatFloat(x, 'f', -1, 64)
			case bool:
				m[k] = strconv.FormatBool(x)
			}
		}
		recs = append(recs, m)
	}
	return a.importRecords(sys, integ, recs, "webhook")
}

// ---------------------------------------------------------------------------
// ANPR gate ledger and e-way bill reconciliation

const reconcileWindow = 12 * time.Hour

// matchExpected finds an ERP trip / e-way bill / dock schedule for the plate near t.
func (a *App) matchExpected(ctx context.Context, tenantID, plate string, t time.Time) (ports.Row, error) {
	rows, err := a.Store.Find(ctx, tables.ErpRecords, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{
		{Col: "vehicle_number", Op: ports.OpEq, Val: plate}, {Col: "record_type", Op: ports.OpIn, Val: []string{"trip", "eway_bill", "dock_schedule", "lr", "waybill"}},
		{Col: "occurred_at", Op: ports.OpGte, Val: t.Add(-reconcileWindow)}, {Col: "occurred_at", Op: ports.OpLte, Val: t.Add(reconcileWindow)}},
		OrderBy: []ports.Order{{Col: "occurred_at", Desc: true}}, Limit: 1})
	if err != nil || len(rows) == 0 {
		return nil, err
	}
	return rows[0], nil
}

// RecordVehicle maintains vehicles_seen from ANPR events (entry/exit pairing)
// and flags unexpected vehicles against the ERP / e-way bill feed. It returns
// whether the vehicle was expected (nil when no ERP feed exists).
func (a *App) RecordVehicle(ctx context.Context, ev contracts.EventDetected) (*bool, error) {
	plate := NormalizePlate(fmt.Sprint(ev.Attributes["plate"]))
	if len(plate) < 4 || len(plate) > 12 {
		return nil, nil
	}
	dir := strings.ToLower(fmt.Sprint(ev.Attributes["direction"]))
	tq := []string{ev.TenantID}
	at := ev.StartedAt.UTC()
	conf, _ := ev.Attributes["plate_confidence"].(float64)
	if dir == "exit" || dir == "out" {
		open, err := a.Store.Find(ctx, tables.VehiclesSeen, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "site_id", Op: ports.OpEq, Val: ev.SiteID},
			{Col: "plate", Op: ports.OpEq, Val: plate}, {Col: "status", Op: ports.OpEq, Val: "on_site"}}, OrderBy: []ports.Order{{Col: "entry_at", Desc: true}}, Limit: 1})
		if err != nil {
			return nil, err
		}
		if len(open) == 1 {
			if open[0].Str("exit_event_id") == ev.EventID {
				return nil, nil
			}
			_, err = a.Store.Update(ctx, tables.VehiclesSeen, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: open[0].Str("id")}}},
				ports.Row{"exit_at": at, "exit_camera_id": ev.CameraID, "exit_event_id": ev.EventID, "status": "exited"})
			return nil, err
		}
		_, _, err = a.Store.Insert(ctx, tables.VehiclesSeen, ports.Row{"tenant_id": ev.TenantID, "site_id": ev.SiteID, "plate": plate, "plate_confidence": conf,
			"exit_camera_id": ev.CameraID, "exit_at": at, "exit_event_id": ev.EventID, "status": "exit_only"}, ports.InsertOpts{})
		return nil, err
	}
	dup, err := a.Store.Count(ctx, tables.VehiclesSeen, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "entry_event_id", Op: ports.OpEq, Val: ev.EventID}}})
	if err != nil || dup > 0 {
		return nil, err
	}
	feeds, err := a.Store.Count(ctx, tables.Integrations, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "kind", Op: ports.OpIn, Val: []string{"logistics_erp", "eway_bill"}}, {Col: "status", Op: ports.OpEq, Val: "active"}}})
	if err != nil {
		return nil, err
	}
	row := ports.Row{"tenant_id": ev.TenantID, "site_id": ev.SiteID, "plate": plate, "plate_confidence": conf, "entry_camera_id": ev.CameraID, "entry_at": at,
		"entry_event_id": ev.EventID, "status": "on_site"}
	if ev.SnapshotKey != nil {
		row["entry_snapshot_key"] = *ev.SnapshotKey
	}
	for _, k := range []string{"vehicle_color", "vehicle_class"} {
		if s, ok := ev.Attributes[k].(string); ok {
			row[k] = s
		}
	}
	var expected *bool
	if feeds > 0 {
		m, err := a.matchExpected(ctx, ev.TenantID, plate, at)
		if err != nil {
			return nil, err
		}
		e := m != nil
		expected = &e
		row["expected"] = e
		if m != nil {
			row["erp_record_id"] = m.Str("id")
		}
	}
	_, _, err = a.Store.Insert(ctx, tables.VehiclesSeen, row, ports.InsertOpts{})
	return expected, err
}

// Reconcile re-matches vehicles seen in a window against the ERP / e-way bill
// feed and lists expected vehicles that never arrived.
func (a *App) Reconcile(ctx context.Context, tenantID, siteID string, from, to time.Time) (map[string]any, error) {
	if err := a.Require(ctx, domain.PermIntegrationsRun, domain.Target{TenantID: tenantID, SiteID: siteID}); err != nil {
		return nil, err
	}
	if !to.After(from) || to.Sub(from) > 31*24*time.Hour {
		return nil, problem.Validation("reconcile.window", "window must be positive and at most 31 days")
	}
	tq := []string{tenantID}
	f := []ports.Filter{{Col: "entry_at", Op: ports.OpGte, Val: from}, {Col: "entry_at", Op: ports.OpLt, Val: to}}
	if siteID != "" {
		f = append(f, ports.Filter{Col: "site_id", Op: ports.OpEq, Val: siteID})
	}
	seen, err := a.Store.Find(ctx, tables.VehiclesSeen, ports.Query{TenantIDs: tq, Filters: f, Limit: 20000})
	if err != nil {
		return nil, a.StoreErr(err, "vehicles")
	}
	matched, unknown := 0, []string{}
	seenPlates := map[string]bool{}
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		for _, v := range seen {
			seenPlates[v.Str("plate")] = true
			m, err := a.matchExpected(ctx, tenantID, v.Str("plate"), *v.Time("entry_at"))
			if err != nil {
				return err
			}
			set := ports.Row{"expected": m != nil}
			if m != nil {
				matched++
				set["erp_record_id"] = m.Str("id")
			} else {
				unknown = append(unknown, v.Str("plate"))
			}
			if _, err := a.Store.Update(ctx, tables.VehiclesSeen, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: v.Str("id")}}}, set); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, a.StoreErr(err, "reconcile")
	}
	exp, err := a.Store.Find(ctx, tables.ErpRecords, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "vehicle_number", Op: ports.OpNotNull},
		{Col: "record_type", Op: ports.OpIn, Val: []string{"trip", "eway_bill", "dock_schedule"}}, {Col: "occurred_at", Op: ports.OpGte, Val: from}, {Col: "occurred_at", Op: ports.OpLt, Val: to}}, Limit: 20000})
	if err != nil {
		return nil, a.StoreErr(err, "erp records")
	}
	missing := []map[string]any{}
	for _, e := range exp {
		if !seenPlates[e.Str("vehicle_number")] {
			missing = append(missing, map[string]any{"vehicle_number": e.Str("vehicle_number"), "document_number": e["document_number"], "external_id": e.Str("external_id"), "occurred_at": e["occurred_at"]})
		}
	}
	return map[string]any{"vehicles_seen": len(seen), "matched": matched, "unknown_vehicles": unknown, "expected_not_seen": missing}, nil
}
