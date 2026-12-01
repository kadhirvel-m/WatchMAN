package app_test

import (
	"context"
	"io"
	"log/slog"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/watchman/gateway/internal/adapters/memory"
	"github.com/watchman/gateway/internal/adapters/postgres"
	"github.com/watchman/gateway/internal/app"
	"github.com/watchman/gateway/internal/platform/clock"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/telemetry"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
)

// TestPostgresEndToEnd runs the alert pipeline, acks, health, credentials and
// evidence against a real database with supabase/migrations applied (DB
// triggers instead of the memory emulation). Skipped without WM_TEST_DATABASE_URL.
func TestPostgresEndToEnd(t *testing.T) {
	dsn := os.Getenv("WM_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("WM_TEST_DATABASE_URL not set")
	}
	ctx := context.Background()
	pg, err := postgres.Open(ctx, dsn, 4, postgres.Options{KEK: "0123456789abcdef0123456789abcdef0123", StatementTimeout: 10 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	defer pg.Close()
	bus := memory.NewBus()
	a := app.New(pg, pg, bus, memory.Signer{}, clock.Real{}, slog.New(slog.NewTextHandler(io.Discard, nil)), telemetry.NewMetrics("wm_it"),
		app.Config{EvidenceKeyID: "it", EvidenceKey: []byte(strings.Repeat("k", 40)), APIKeyPepper: []byte(strings.Repeat("p", 40)), SupplierStateCode: "33"})
	sys := app.WithPrincipal(ctx, app.SystemPrincipal())
	mustInsert := func(t *ports.Table, r ports.Row) ports.Row {
		row, _, err := pg.Insert(sys, t, r, ports.InsertOpts{})
		if err != nil {
			panic(t.Name + ": " + err.Error())
		}
		return row
	}
	tenant := ids.NewV4()
	mustInsert(tables.Tenants, ports.Row{"id": tenant, "slug": "pg-" + tenant[:8], "name": "PG Jewellers", "vertical": "jewellery", "status": "active", "state_code": "33"})
	site := mustInsert(tables.Sites, ports.Row{"tenant_id": tenant, "code": "S1", "name": "Main"}).Str("id")
	cam := mustInsert(tables.Cameras, ports.Row{"tenant_id": tenant, "site_id": site, "name": "Counter", "kind": "counter_overhead", "rtsp_url_sub": "rtsp://10.0.0.2/s"}).Str("id")
	owner := ids.NewV4()
	if _, err := pg.Pool().Exec(ctx, "insert into auth.users (id, email) values ($1, $2)", owner, "owner-"+owner[:8]+"@x.in"); err != nil {
		t.Fatal("auth.users insert:", err)
	}
	var ownerRole string
	if err := pg.Pool().QueryRow(ctx, "select id::text from public.roles where key='tenant_owner' and tenant_id is null").Scan(&ownerRole); err != nil {
		t.Fatal(err)
	}
	if _, err := pg.Pool().Exec(ctx, "insert into public.memberships (user_id, role_id, scope_type, tenant_id) values ($1,$2,'tenant',$3)", owner, ownerRole, tenant); err != nil {
		t.Fatal(err)
	}
	p, err := a.LoadPrincipal(ctx, owner)
	if err != nil || !p.Can("camera:write", domainTarget(tenant), time.Now()) {
		t.Fatalf("principal from real role_permissions: %v", err)
	}
	octx := app.WithPrincipal(ctx, p)
	reg := app.NewRegistry()

	ev := map[string]any{"schema_version": 1, "event_id": ids.NewV7(), "tenant_id": tenant, "site_id": site, "camera_id": cam, "rule_id": "jewellery.counter.tray_out_too_long",
		"pack": "jewellery.counter", "severity": "high", "started_at": time.Now().UTC().Format(time.RFC3339Nano), "detected_at": time.Now().UTC().Format(time.RFC3339Nano),
		"confidence": 0.9, "verification": map[string]any{"status": "verified"}, "attributes": map[string]any{"duration_s": 400}}
	out, err := a.IngestEvent(ctx, tenant, mustJSON(t, ev))
	if err != nil || out.AlertID == "" {
		t.Fatalf("ingest: %+v %v", out, err)
	}
	dup, err := a.IngestEvent(ctx, tenant, mustJSON(t, ev))
	if err != nil || !dup.Duplicate {
		t.Fatalf("A06 on postgres: %+v %v", dup, err)
	}
	al, err := a.AckAlert(octx, out.AlertID, "ack", "web", nil)
	if err != nil || al.Str("status") != "acknowledged" {
		t.Fatalf("ack via DB trigger: %v %v", al, err)
	}
	// camera credentials go to the secret store (pgcrypto/Vault), never to columns
	if _, err := a.Update(octx, reg.Get("cameras"), cam, []byte(`{"credentials":{"username":"admin","password":"Pa55-word"}}`), ""); err != nil {
		t.Fatalf("credentials: %v", err)
	}
	// health → camera status via trigger
	h := map[string]any{"schema_version": 1, "tenant_id": tenant, "site_id": site, "camera_id": cam, "status": "auth_failed", "fps_in": 0, "bitrate_kbps": 0, "consecutive_failures": 3, "at": time.Now().UTC().Format(time.RFC3339Nano)}
	if _, err := a.HandleCameraHealth(ctx, tenant, mustJSON(t, h)); err != nil {
		t.Fatalf("health: %v", err)
	}
	rows, _ := pg.Find(sys, tables.Cameras, ports.Query{TenantIDs: []string{tenant}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: cam}}})
	if rows[0].Str("status") != "auth_failed" {
		t.Fatalf("camera status trigger: %v", rows[0]["status"])
	}
	// rule config validated against the real catalog threshold schema
	if _, err := a.Create(octx, reg.Get("rule-configs"), []byte(`{"site_id":"`+site+`","camera_id":"`+cam+`","rule_id":"jewellery.counter.tray_out_too_long","thresholds":{}}`)); err != nil {
		t.Fatalf("rule config: %v", err)
	}
	page, err := a.List(octx, reg.Get("config-versions"), app.ListParams{TenantID: tenant})
	if err != nil || len(page.Items) == 0 {
		t.Fatalf("P13 versions: %v", err)
	}
	if _, err := a.Rollback(octx, reg, jsonNum(page.Items[len(page.Items)-1]["id"])); err != nil {
		t.Fatalf("rollback: %v", err)
	}
	inv, err := a.CreateInvoice(app.WithPrincipal(ctx, app.SystemPrincipal()), []byte(`{"tenant_id":"`+tenant+`","lines":[{"description":"Plan","quantity":1,"unit_price_paise":349900}]}`))
	if err != nil || inv.Int("cgst_paise") != 31491 {
		t.Fatalf("invoice (DB recompute must agree with app GST): %v %v", inv, err)
	}
	issued, err := a.IssueInvoice(app.WithPrincipal(ctx, app.SystemPrincipal()), inv.Str("id"))
	if err != nil || !strings.HasPrefix(issued.Str("number"), "WM/") {
		t.Fatalf("issue: %v %v", issued, err)
	}
	if _, err := a.TriggerEmergencyJSON(octx, []byte(`{"action":"mute","scope":"tenant","tenant_id":"`+tenant+`","reason":"integration test"}`), "web"); err != nil {
		t.Fatalf("emergency: %v", err)
	}
	logs, err := a.List(octx, reg.Get("audit-logs"), app.ListParams{TenantID: tenant})
	if err != nil || len(logs.Items) == 0 {
		t.Fatalf("audit: %v", err)
	}
}
