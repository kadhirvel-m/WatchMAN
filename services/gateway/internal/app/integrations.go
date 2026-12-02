package app

import (
	"bytes"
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
	"net/http"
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
	raw, err := io.ReadAll(r)
	if err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			return ImportResult{}, &problem.Error{Kind: problem.KindTooLarge, Code: "body_too_large", Detail: "CSV upload too large"}
		}
		return ImportResult{}, problem.Validation("import.read", "could not read the CSV upload")
	}
	recs, err := a.parseCSV(raw)
	if err != nil {
		return ImportResult{}, err
	}
	return a.importRecords(ctx, integ, recs, importOpts{trigger: "upload", source: raw, sourceExt: "csv", sourceType: "text/csv"})
}

// parseCSV reads an ERP CSV export (header row + records, bounded rows).
func (a *App) parseCSV(raw []byte) ([]map[string]string, error) {
	cr := csv.NewReader(bytes.NewReader(raw))
	cr.FieldsPerRecord = -1
	cr.ReuseRecord = false
	header, err := cr.Read()
	if err != nil {
		return nil, problem.Validation("import.header", "CSV header row is missing")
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
			return nil, problem.Validation("import.csv", "malformed CSV: "+err.Error())
		}
		if len(recs) >= a.Cfg.MaxCSVRows {
			return nil, problem.Validation("import.too_large", fmt.Sprintf("CSV exceeds %d rows", a.Cfg.MaxCSVRows))
		}
		m := map[string]string{}
		for i, v := range line {
			if i < len(header) {
				m[header[i]] = v
			}
		}
		recs = append(recs, m)
	}
	return recs, nil
}

// importOpts describes where an import came from. The raw source is retained
// in imports/<tenant>/<integration>/runs/<run_id>.<ext> so a failed run can
// be retried (POST /integration-runs/{id}/retry).
type importOpts struct {
	trigger    string
	source     []byte
	sourceExt  string
	sourceType string
	sourceKey  string // reuse an already retained source (retries)
	retryOf    string
}

func (a *App) importRecords(ctx context.Context, integ ports.Row, recs []map[string]string, o importOpts) (ImportResult, error) {
	tenantID := integ.Str("tenant_id")
	mapping := mappingFor(integ)
	res := ImportResult{RunID: ids.NewV4(), Errors: []map[string]any{}}
	started := a.Now()
	trigger := o.trigger
	sourceKey := o.sourceKey
	if sourceKey == "" && len(o.source) > 0 && a.Uploader != nil {
		key := tenantID + "/" + integ.Str("id") + "/runs/" + res.RunID + "." + o.sourceExt
		if err := a.Uploader.Upload(ctx, "imports", key, o.sourceType, o.source); err != nil && !errors.Is(err, ports.ErrObjectExists) {
			// the import itself still runs; only a later retry is impossible
			a.Log.WarnContext(ctx, "import source not retained", "tenant_id", tenantID, "integration_id", integ.Str("id"), "err", err)
		} else {
			sourceKey = key
		}
	}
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
		run := ports.Row{"id": res.RunID, "tenant_id": tenantID, "integration_id": integ.Str("id"), "status": status, "trigger": trigger,
			"rows_read": int64(res.Read), "rows_upserted": int64(res.Upserted), "rows_rejected": int64(res.Rejected), "errors": errs, "started_at": started, "finished_at": a.Now()}
		if sourceKey != "" {
			run["source_file_key"] = sourceKey
		}
		if o.retryOf != "" {
			run["retry_of"] = o.retryOf
		}
		if _, _, err := a.Store.Insert(ctx, tables.IntegrationRuns, run, ports.InsertOpts{}); err != nil {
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
			Details: map[string]any{"trigger": trigger, "read": res.Read, "upserted": res.Upserted, "rejected": res.Rejected, "run_id": res.RunID, "retry_of": o.retryOf}})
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
	return a.importRecords(sys, integ, webhookRecords(payload.Records), importOpts{trigger: "webhook", source: body, sourceExt: "json", sourceType: "application/json"})
}

// webhookRecords flattens JSON records to the string maps the importer uses.
func webhookRecords(in []map[string]any) []map[string]string {
	recs := make([]map[string]string, 0, len(in))
	for _, r := range in {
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
	return recs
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

// VisitOutcome is the result of recording one plate sighting.
type VisitOutcome struct {
	Expected *bool     // nil when no ERP / e-way bill feed exists or not an entry
	Visit    ports.Row // the vehicles_seen row created or closed (nil when ignored)
	Exited   bool      // the sighting closed an open visit
	Dwell    time.Duration
	Ignored  string // why the sighting was ignored (duplicate, low_confidence, debounce, invalid_plate)
}

// SightingDebounce collapses repeated reads of the same plate at the gate.
const SightingDebounce = 2 * time.Minute

func thresholdFloat(cfg, def ports.Row, key string, fallback float64) float64 {
	for _, src := range []map[string]any{cfg.Map("thresholds"), def.Map("default_thresholds")} {
		if v, ok := src[key].(float64); ok && v > 0 {
			return v
		}
	}
	return fallback
}

// RecordVehicle is the gate ANPR visit ledger (contract v1.1 R9): it pairs raw
// plate sightings (logistics.gate.plate_seen, or legacy anpr_entry_exit events)
// into vehicles_seen visits. Direction comes from the sighting when known
// (entry|exit); otherwise a sighting of a plate with an open visit inside the
// pairing window closes it, and any other sighting opens a visit. Entries are
// matched against the ERP / e-way bill feed (expected / unknown vehicle).
// The ledger lives in the database, so it survives vision-worker resharding.
func (a *App) RecordVehicle(ctx context.Context, ev contracts.EventDetected) (VisitOutcome, error) {
	var out VisitOutcome
	plate := NormalizePlate(fmt.Sprint(ev.Attributes["plate"]))
	if len(plate) < 4 || len(plate) > 12 {
		out.Ignored = "invalid_plate"
		return out, nil
	}
	tq := []string{ev.TenantID}
	at := ev.StartedAt.UTC()
	// Ledger thresholds (pairing window, min plate confidence) come from the
	// rule the sighting is stored under; tenants' existing ANPR configs still
	// apply when no plate_seen config/definition exists.
	var def, cfg ports.Row
	var err error
	for _, rid := range []string{ev.RuleID, RuleANPR} {
		if !IsPlateRule(rid) {
			continue
		}
		if def == nil {
			if def, err = a.ruleDefinition(ctx, rid); err != nil {
				return out, err
			}
		}
		if cfg == nil {
			if cfg, err = a.effectiveRuleConfig(ctx, ev.TenantID, ev.SiteID, ev.CameraID, rid); err != nil {
				return out, err
			}
		}
	}
	conf, hasConf := ev.Attributes["plate_confidence"].(float64)
	if !hasConf {
		conf = ev.Confidence
	}
	if minConf := thresholdFloat(cfg, def, "min_plate_confidence", 0); minConf > 0 && conf < minConf {
		out.Ignored = "low_confidence"
		return out, nil
	}
	window := time.Duration(thresholdFloat(cfg, def, "pairing_window_h", a.Cfg.VisitPairWindow.Hours()) * float64(time.Hour))
	dup, err := a.Store.Count(ctx, tables.VehiclesSeen, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "entry_event_id", Op: ports.OpEq, Val: ev.EventID}}})
	if err != nil {
		return out, err
	}
	if dup == 0 {
		dup, err = a.Store.Count(ctx, tables.VehiclesSeen, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "exit_event_id", Op: ports.OpEq, Val: ev.EventID}}})
		if err != nil {
			return out, err
		}
	}
	if dup > 0 {
		out.Ignored = "duplicate"
		return out, nil
	}
	dir := strings.ToLower(strings.TrimSpace(fmt.Sprint(ev.Attributes["direction"])))
	switch dir {
	case "in", "entry", "enter":
		dir = "entry"
	case "out", "exit":
		dir = "exit"
	default:
		dir = ""
	}
	open, err := a.Store.Find(ctx, tables.VehiclesSeen, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "site_id", Op: ports.OpEq, Val: ev.SiteID},
		{Col: "plate", Op: ports.OpEq, Val: plate}, {Col: "status", Op: ports.OpEq, Val: "on_site"}, {Col: "entry_at", Op: ports.OpGte, Val: at.Add(-window)},
		{Col: "entry_at", Op: ports.OpLte, Val: at}}, OrderBy: []ports.Order{{Col: "entry_at", Desc: true}}, Limit: 1})
	if err != nil {
		return out, err
	}
	// Debounce: the same plate read again within SightingDebounce of its last
	// sighting is the same pass through the gate.
	last, err := a.Store.Find(ctx, tables.VehiclesSeen, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "site_id", Op: ports.OpEq, Val: ev.SiteID},
		{Col: "plate", Op: ports.OpEq, Val: plate}, {Col: "created_at", Op: ports.OpGte, Val: a.Now().Add(-window)}}, OrderBy: []ports.Order{{Col: "created_at", Desc: true}}, Limit: 1})
	if err != nil {
		return out, err
	}
	if len(last) == 1 {
		lastAt := last[0].Time("exit_at")
		if lastAt == nil {
			lastAt = last[0].Time("entry_at")
		}
		if lastAt != nil && absDuration(at.Sub(*lastAt)) < SightingDebounce && (dir == "" || (dir == "exit") == (last[0]["exit_at"] != nil)) {
			out.Ignored = "debounce"
			return out, nil
		}
	}
	if dir == "exit" || (dir == "" && len(open) == 1) {
		if len(open) == 1 {
			set := ports.Row{"exit_at": at, "exit_camera_id": ev.CameraID, "exit_event_id": ev.EventID, "status": "exited"}
			if ev.SnapshotKey != nil && *ev.SnapshotKey != "" {
				set["exit_snapshot_key"] = *ev.SnapshotKey
			}
			rows, err := a.Store.Update(ctx, tables.VehiclesSeen, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: open[0].Str("id")}}}, set)
			if err != nil {
				return out, err
			}
			if len(rows) == 1 {
				out.Visit, out.Exited = rows[0], true
				out.Dwell = at.Sub(*open[0].Time("entry_at"))
			}
			return out, nil
		}
		row := ports.Row{"tenant_id": ev.TenantID, "site_id": ev.SiteID, "plate": plate, "plate_confidence": conf,
			"exit_camera_id": ev.CameraID, "exit_at": at, "exit_event_id": ev.EventID, "status": "exit_only"}
		if ev.SnapshotKey != nil && *ev.SnapshotKey != "" {
			row["exit_snapshot_key"] = *ev.SnapshotKey
		}
		out.Visit, _, err = a.Store.Insert(ctx, tables.VehiclesSeen, row, ports.InsertOpts{})
		return out, err
	}
	feeds, err := a.Store.Count(ctx, tables.Integrations, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "kind", Op: ports.OpIn, Val: []string{"logistics_erp", "eway_bill"}}, {Col: "status", Op: ports.OpEq, Val: "active"}}})
	if err != nil {
		return out, err
	}
	row := ports.Row{"tenant_id": ev.TenantID, "site_id": ev.SiteID, "plate": plate, "plate_confidence": conf, "entry_camera_id": ev.CameraID, "entry_at": at,
		"entry_event_id": ev.EventID, "status": "on_site"}
	if ev.SnapshotKey != nil && *ev.SnapshotKey != "" {
		row["entry_snapshot_key"] = *ev.SnapshotKey
	}
	for _, k := range []string{"vehicle_color", "vehicle_class"} {
		if s, ok := ev.Attributes[k].(string); ok {
			row[k] = s
		}
	}
	if feeds > 0 {
		m, err := a.matchExpected(ctx, ev.TenantID, plate, at)
		if err != nil {
			return out, err
		}
		e := m != nil
		out.Expected = &e
		row["expected"] = e
		if m != nil {
			row["erp_record_id"] = m.Str("id")
		}
	}
	out.Visit, _, err = a.Store.Insert(ctx, tables.VehiclesSeen, row, ports.InsertOpts{})
	return out, err
}

func absDuration(d time.Duration) time.Duration {
	if d < 0 {
		return -d
	}
	return d
}

// DetentionLimit returns the detention threshold for a site (rule config
// thresholds.max_hours > catalog default > WM_DETENTION_LIMIT).
func (a *App) DetentionLimit(ctx context.Context, tenantID, siteID, cameraID string) (time.Duration, ports.Row, error) {
	def, err := a.ruleDefinition(ctx, RuleDetention)
	if err != nil || def == nil {
		return 0, nil, err
	}
	cfg, err := a.effectiveRuleConfig(ctx, tenantID, siteID, cameraID, RuleDetention)
	if err != nil {
		return 0, nil, err
	}
	if cfg != nil && !cfg.Bool("enabled") {
		return 0, nil, nil
	}
	limit := a.Cfg.DetentionLimit
	if limit <= 0 {
		limit = 4 * time.Hour
	}
	h := thresholdFloat(cfg, def, "max_hours", limit.Hours())
	return time.Duration(h * float64(time.Hour)), def, nil
}

// SweepVehicleVisits raises detention alerts for vehicles still on site past
// the limit (once per visit) and closes visits older than the pairing window
// as unpaired (missed exit read). Runs periodically.
func (a *App) SweepVehicleVisits(ctx context.Context) (int, error) {
	ctx = WithPrincipal(ctx, SystemPrincipal())
	now := a.Now()
	rows, err := a.Store.Find(ctx, tables.VehiclesSeen, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "status", Op: ports.OpEq, Val: "on_site"},
		{Col: "entry_at", Op: ports.OpLte, Val: now.Add(-time.Hour)}}, OrderBy: []ports.Order{{Col: "entry_at"}}, Limit: 2000})
	if err != nil {
		return 0, err
	}
	n := 0
	for _, v := range rows {
		entry := v.Time("entry_at")
		if entry == nil {
			continue
		}
		tq := []string{v.Str("tenant_id")}
		if now.Sub(*entry) > a.Cfg.VisitPairWindow {
			if _, err := a.Store.Update(ctx, tables.VehiclesSeen, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: v.Str("id")}}}, ports.Row{"status": "unpaired"}); err != nil {
				return n, err
			}
			n++
			continue
		}
		limit, def, err := a.DetentionLimit(ctx, v.Str("tenant_id"), v.Str("site_id"), v.Str("entry_camera_id"))
		if err != nil {
			return n, err
		}
		if def == nil || limit <= 0 || now.Sub(*entry) <= limit {
			continue
		}
		var pub func(context.Context) error
		err = a.Store.Tx(ctx, func(ctx context.Context) error {
			var err error
			pub, err = a.detentionAlert(ctx, v, def, now.Sub(*entry), limit, "visit:"+v.Str("id")+":detention")
			return err
		})
		if err != nil {
			a.Log.WarnContext(ctx, "detention alert failed", "tenant_id", v.Str("tenant_id"), "visit_id", v.Str("id"), "err", err)
			continue
		}
		if pub != nil {
			if err := pub(ctx); err != nil {
				a.Log.WarnContext(ctx, "detention alert publish failed", "visit_id", v.Str("id"), "err", err)
			}
			n++
		}
	}
	return n, nil
}

// detentionAlert raises logistics.gate.detention_exceeded once per dedupe key.
func (a *App) detentionAlert(ctx context.Context, visit, def ports.Row, dwell, limit time.Duration, dedupe string) (func(context.Context) error, error) {
	tenantID := visit.Str("tenant_id")
	if n, err := a.Store.Count(ctx, tables.Alerts, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "dedupe_key", Op: ports.OpEq, Val: dedupe}}}); err != nil || n > 0 {
		return nil, err
	}
	tenants, err := a.Store.Find(ctx, tables.Tenants, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: tenantID}}, Limit: 1})
	if err != nil || len(tenants) == 0 {
		return nil, err
	}
	cam := visit.Str("entry_camera_id")
	if cam == "" {
		cam = visit.Str("exit_camera_id")
	}
	at := a.Now()
	if e := visit.Time("entry_at"); e != nil {
		at = *e
	}
	ev := contracts.EventDetected{SchemaVersion: 1, TenantID: tenantID, SiteID: visit.Str("site_id"), CameraID: cam, RuleID: RuleDetention,
		Severity: orDefault(def.Str("default_severity"), "medium"), StartedAt: at, DetectedAt: a.Now(),
		Attributes: map[string]any{"plate": visit.Str("plate"), "dwell_s": int64(dwell.Seconds()), "duration_s": int64(dwell.Seconds()),
			"duration_h": fmt.Sprintf("%.1f", dwell.Hours()), "limit_hours": fmt.Sprintf("%.1f", limit.Hours()), "visit_id": visit.Str("id")}}
	if k := visit.Str("entry_snapshot_key"); k != "" {
		ev.SnapshotKey = &k
	}
	o, pub, err := a.alertForEvent(ctx, ev, tenants[0], def, "skipped", dedupe)
	if err != nil {
		return nil, err
	}
	a.Log.InfoContext(ctx, "detention exceeded", "tenant_id", tenantID, "site_id", visit.Str("site_id"), "visit_id", visit.Str("id"),
		"dwell_s", int64(dwell.Seconds()), "decision", o.Decision.Reason)
	return pub, nil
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
