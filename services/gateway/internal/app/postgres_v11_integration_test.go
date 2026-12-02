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

// TestPostgresV11 exercises the contract v1.1 DB additions (migrations 0016-0018):
// delivery_status suppressed/opted_out, ack action resolve via system,
// push_subscriptions, recorders.clock_offset_ms, plate_seen visit pairing + detention.
func TestPostgresV11(t *testing.T) {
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
	clk := clock.NewFake(time.Now().UTC().Truncate(time.Second))
	a := app.New(pg, pg, bus, memory.Signer{}, clk, slog.New(slog.NewTextHandler(io.Discard, nil)), telemetry.NewMetrics("wm_it11"),
		app.Config{EvidenceKeyID: "it", EvidenceKey: []byte(strings.Repeat("k", 40)), APIKeyPepper: []byte(strings.Repeat("p", 40)), SupplierStateCode: "33"})
	sys := app.WithPrincipal(ctx, app.SystemPrincipal())
	ins := func(tb *ports.Table, r ports.Row) ports.Row {
		t.Helper()
		row, _, err := pg.Insert(sys, tb, r, ports.InsertOpts{})
		if err != nil {
			t.Fatalf("%s: %v", tb.Name, err)
		}
		return row
	}
	tenant := ids.NewV4()
	ins(tables.Tenants, ports.Row{"id": tenant, "slug": "pg11-" + tenant[:8], "name": "PG Logistics", "vertical": "logistics", "status": "active", "state_code": "33"})
	site := ins(tables.Sites, ports.Row{"tenant_id": tenant, "code": "G1", "name": "Gate"}).Str("id")
	rec := ins(tables.Recorders, ports.Row{"tenant_id": tenant, "site_id": site, "name": "NVR", "vendor": "hikvision", "host": "10.1.0.2"})
	cam := ins(tables.Cameras, ports.Row{"tenant_id": tenant, "site_id": site, "recorder_id": rec.Str("id"), "channel": 1, "name": "Gate ANPR", "kind": "anpr"}).Str("id")
	user := ids.NewV4()
	if _, err := pg.Pool().Exec(ctx, "insert into auth.users (id, email) values ($1, $2)", user, "u-"+user[:8]+"@x.in"); err != nil {
		t.Fatal(err)
	}
	var role string
	if err := pg.Pool().QueryRow(ctx, "select id::text from public.roles where key='tenant_owner' and tenant_id is null").Scan(&role); err != nil {
		t.Fatal(err)
	}
	if _, err := pg.Pool().Exec(ctx, "insert into public.memberships (user_id, role_id, scope_type, tenant_id) values ($1,$2,'tenant',$3)", user, role, tenant); err != nil {
		t.Fatal(err)
	}

	// pts drift -> recorders.clock_offset_ms (does not bump config_version)
	h := map[string]any{"schema_version": 1, "tenant_id": tenant, "site_id": site, "camera_id": cam, "status": "online", "fps_in": 10, "bitrate_kbps": 800,
		"consecutive_failures": 0, "at": clk.Now().Format(time.RFC3339Nano), "pts_drift_ms": 1500}
	if _, err := a.HandleCameraHealth(ctx, tenant, mustJSON(t, h)); err != nil {
		t.Fatal(err)
	}
	var off, ver int64
	if err := pg.Pool().QueryRow(ctx, "select clock_offset_ms, config_version from public.recorders where id=$1", rec.Str("id")).Scan(&off, &ver); err != nil || off != 1500 || ver != 1 {
		t.Fatalf("clock offset %d version %d err %v", off, ver, err)
	}

	// plate_seen pairing + detention on exit
	sight := func(dir string, at time.Time) {
		t.Helper()
		ev := map[string]any{"schema_version": 1, "event_id": ids.NewV7At(at), "tenant_id": tenant, "site_id": site, "camera_id": cam, "rule_id": app.RulePlateSeen,
			"pack": "logistics.gate", "severity": "info", "started_at": at.Format(time.RFC3339Nano), "detected_at": at.Format(time.RFC3339Nano), "confidence": 0.95,
			"attributes": map[string]any{"plate": "TN01AB1234", "direction": dir, "plate_confidence": 0.95}}
		if _, err := a.IngestEvent(ctx, tenant, mustJSON(t, ev)); err != nil {
			t.Fatalf("plate %s: %v", dir, err)
		}
	}
	entry := clk.Now().Add(-6 * time.Hour)
	sight("entry", entry)
	sight("exit", clk.Now())
	var status string
	var dwell int64
	if err := pg.Pool().QueryRow(ctx, "select status, dwell_seconds from public.vehicles_seen where tenant_id=$1 and plate='TN01AB1234'", tenant).Scan(&status, &dwell); err != nil || status != "exited" || dwell < 6*3600-1 {
		t.Fatalf("visit %s %d %v", status, dwell, err)
	}
	var alertID string
	if err := pg.Pool().QueryRow(ctx, "select id::text from public.alerts where tenant_id=$1 and rule_id=$2", tenant, app.RuleDetention).Scan(&alertID); err != nil {
		t.Fatalf("detention alert: %v", err)
	}

	// delivery statuses suppressed / opted_out (enum extended)
	for _, st := range []string{"suppressed", "opted_out"} {
		d := map[string]any{"schema_version": 1, "tenant_id": tenant, "alert_id": alertID, "recipient_user_id": user, "channel": "whatsapp", "status": st,
			"at": clk.Now().Format(time.RFC3339Nano), "attempt": 1}
		if err := a.HandleDelivery(ctx, tenant, mustJSON(t, d)); err != nil {
			t.Fatalf("delivery %s: %v", st, err)
		}
	}
	var n int
	_ = pg.Pool().QueryRow(ctx, "select count(*) from public.alert_deliveries where alert_id=$1 and status in ('suppressed','opted_out')", alertID).Scan(&n)
	if n != 2 {
		t.Fatalf("deliveries stored: %d", n)
	}

	// resolve via system (DB trigger applies resolve)
	p, err := a.LoadPrincipal(ctx, user)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.ResolveAlert(app.WithPrincipal(ctx, p), alertID, "left the yard"); err != nil {
		t.Fatal(err)
	}
	var action, alertStatus string
	if err := pg.Pool().QueryRow(ctx, "select k.action::text, a.status::text from public.alert_acks k join public.alerts a on a.id=k.alert_id where k.alert_id=$1", alertID).Scan(&action, &alertStatus); err != nil ||
		action != "resolve" || alertStatus != "resolved" {
		t.Fatalf("resolve: %s %s %v", action, alertStatus, err)
	}

	// push subscriptions upsert + re-point + revoke
	octx := app.WithPrincipal(ctx, p)
	if _, err := a.SubscribePush(octx, tenant, []byte(`{"platform":"fcm","token":"fcm-token-abcdefgh","locale":"ta","os":"android","device_id":"d1"}`)); err != nil {
		t.Fatal(err)
	}
	if _, err := a.SubscribePush(octx, tenant, []byte(`{"platform":"fcm","token":"fcm-token-abcdefgh","locale":"en"}`)); err != nil {
		t.Fatal(err)
	}
	_ = pg.Pool().QueryRow(ctx, "select count(*) from public.push_subscriptions where token='fcm-token-abcdefgh' and revoked_at is null").Scan(&n)
	if n != 1 {
		t.Fatalf("active push rows %d", n)
	}
	if r, err := a.UnsubscribePush(octx, nil, "fcm-token-abcdefgh"); err != nil || r["revoked"] != 1 {
		t.Fatalf("revoke: %v %v", r, err)
	}
	// notification settings round trip on the real schema
	if _, err := a.UpdateNotificationSettings(octx, tenant, []byte(`{"push_enabled":true,"quiet_hours":{"enabled":true,"start":"23:00","end":"06:00","timezone":"Asia/Kolkata"}}`)); err != nil {
		t.Fatal(err)
	}
	if _, err := pg.Pool().Exec(ctx, "delete from public.tenants where id=$1", tenant); err != nil {
		t.Logf("cleanup (tenant hard delete): %v", err)
	}
}
