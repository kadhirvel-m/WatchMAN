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
	"github.com/watchman/gateway/internal/platform/pdf"
	"github.com/watchman/gateway/internal/platform/telemetry"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
)

// TestPostgresPanelCompletion exercises migration 0021 through the real store:
// invoice PDF bookkeeping (immutable issued invoice still accepts pdf columns),
// manual payments via the wm.on_payment_change trigger, manual tenant status
// vs the P11 sweep, dealer leads, evidence PDF columns on a sealed pack and
// integration_runs.retry_of.
func TestPostgresPanelCompletion(t *testing.T) {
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
	clk := clock.NewFake(time.Now().UTC().Truncate(time.Second))
	a := app.New(pg, pg, memory.NewBus(), memory.Signer{}, clk, slog.New(slog.NewTextHandler(io.Discard, nil)), telemetry.NewMetrics("wm_itpanel"),
		app.Config{EvidenceKeyID: "it", EvidenceKey: []byte(strings.Repeat("k", 40)), APIKeyPepper: []byte(strings.Repeat("p", 40)), SupplierStateCode: "33"})
	store := &memory.Storage{}
	a.Uploader, a.Downloader = store, store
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
	ins(tables.Tenants, ports.Row{"id": tenant, "slug": "pgp-" + tenant[:8], "name": "Panel Jewellers", "vertical": "jewellery", "status": "active", "state_code": "33", "gstin": "33ABCDE1234F1Z5"})
	staff := ids.NewV4()
	if _, err := pg.Pool().Exec(ctx, "insert into auth.users (id, email) values ($1, $2)", staff, "sa-"+staff[:8]+"@watchman.in"); err != nil {
		t.Fatal(err)
	}
	if _, err := pg.Pool().Exec(ctx, "insert into public.memberships (user_id, role_id, scope_type) select $1, id, 'global' from public.roles where key='super_admin' and tenant_id is null", staff); err != nil {
		t.Fatal(err)
	}
	p, err := a.LoadPrincipal(ctx, staff)
	if err != nil {
		t.Fatal(err)
	}
	p.MFAVerified = true
	sa := app.WithPrincipal(ctx, p)

	// invoice → issue → PDF (bookkeeping columns on an issued invoice) → manual payments
	inv, err := a.CreateInvoice(sa, []byte(`{"tenant_id":"`+tenant+`","lines":[{"description":"Jewellery Secure","quantity":1,"unit_price_paise":1000000}]}`))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.IssueInvoice(sa, inv.Str("id")); err != nil {
		t.Fatal(err)
	}
	doc, err := a.InvoicePDF(sa, inv.Str("id"))
	if err != nil {
		t.Fatal(err)
	}
	var key, sha, number string
	if err := pg.Pool().QueryRow(ctx, "select pdf_storage_key, pdf_sha256, number from public.invoices where id=$1", inv.Str("id")).Scan(&key, &sha, &number); err != nil || sha != doc["sha256"] || !strings.HasPrefix(key, tenant+"/invoices/") {
		t.Fatalf("pdf bookkeeping: %q %q %v", key, sha, err)
	}
	data, _ := store.Get("exports", key)
	if in, err := pdf.Inspect(data); err != nil || !strings.Contains(in.Text, number) {
		t.Fatalf("stored PDF: %v", err)
	}
	if _, err := a.RecordInvoicePayment(sa, inv.Str("id"), []byte(`{"method":"upi","reference":"UTR-1","amount_paise":500000,"paid_at":"`+clk.Now().Format(time.RFC3339)+`"}`)); err != nil {
		t.Fatal(err)
	}
	var status string
	_ = pg.Pool().QueryRow(ctx, "select status::text from public.invoices where id=$1", inv.Str("id")).Scan(&status)
	if status != "partially_paid" {
		t.Fatalf("after partial payment: %s", status)
	}
	res, err := a.RecordInvoicePayment(sa, inv.Str("id"), []byte(`{"method":"cheque","reference":"CHQ 000123","amount_paise":680000,"paid_at":"`+clk.Now().Format(time.RFC3339)+`"}`))
	if err != nil || res["invoice"].(ports.Row).Str("status") != "paid" {
		t.Fatalf("full payment: %v %v", res, err)
	}

	// manual status wins over the P11 sweep; active hands back to billing
	if _, err := a.SetTenantStatus(sa, tenant, []byte(`{"status":"suspended","reason":"fraud review"}`)); err != nil {
		t.Fatal(err)
	}
	if _, err := a.SweepBilling(ctx); err != nil {
		t.Fatal(err)
	}
	var override bool
	_ = pg.Pool().QueryRow(ctx, "select status::text, status_override from public.tenants where id=$1", tenant).Scan(&status, &override)
	if status != "paused" || !override {
		t.Fatalf("manual suspension: %s %v", status, override)
	}
	if _, err := a.SetTenantStatus(sa, tenant, []byte(`{"status":"active","reason":"cleared"}`)); err != nil {
		t.Fatal(err)
	}
	_ = pg.Pool().QueryRow(ctx, "select status::text, status_override from public.tenants where id=$1", tenant).Scan(&status, &override)
	if status != "active" || override {
		t.Fatalf("reactivation: %s %v", status, override)
	}

	// dealer leads
	dealer := ins(tables.Dealers, ports.Row{"name": "PG Dealer"}).Str("id")
	lead, err := a.CreateDealerLead(sa, []byte(`{"dealer_id":"`+dealer+`","business_name":"Lead Jewellers","email":"owner@lead.in","vertical":"jewellery"}`))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.UpdateDealerLead(sa, lead.Str("id"), []byte(`{"status":"lost","lost_reason":"chose competitor"}`)); err != nil {
		t.Fatal(err)
	}
	if err := a.DeleteDealerLead(sa, lead.Str("id")); err != nil {
		t.Fatal(err)
	}
	if rows, err := a.ListDealerLeads(sa, dealer, "", 0); err != nil || len(rows) != 0 {
		t.Fatalf("soft-deleted lead listed: %v %v", rows, err)
	}

	// sealed evidence pack accepts PDF bookkeeping
	pack, err := a.CreateEvidencePack(sa, []byte(`{"tenant_id":"`+tenant+`","title":"PG pack","reason":"integration test","event_ids":[]}`))
	if err == nil || !strings.Contains(err.Error(), "select at least one") {
		t.Fatalf("empty pack must be refused: %v %v", pack, err)
	}
	site := ins(tables.Sites, ports.Row{"tenant_id": tenant, "code": "S1", "name": "Store"}).Str("id")
	cam := ins(tables.Cameras, ports.Row{"tenant_id": tenant, "site_id": site, "name": "Cam", "rtsp_url_sub": "rtsp://10.200.1.2/sub"}).Str("id")
	from := clk.Now().Add(-time.Hour)
	clip := ins(tables.Clips, ports.Row{"tenant_id": tenant, "site_id": site, "camera_id": cam, "status": "ok", "sha256": strings.Repeat("e", 64), "size_bytes": int64(10),
		"storage_key": tenant + "/" + site + "/" + cam + "/c.mp4", "from_ts": from, "to_ts": from.Add(10 * time.Second), "reason": "manual"}).Str("id")
	pack, err = a.CreateEvidencePack(sa, []byte(`{"tenant_id":"`+tenant+`","site_id":"`+site+`","title":"PG pack","reason":"integration test","clip_ids":["`+clip+`"]}`))
	if err != nil {
		t.Fatal(err)
	}
	reg := app.NewRegistry()
	if d, err := a.EvidencePackDownload(sa, reg, pack.Str("id")); err != nil || d["cached"] != false {
		t.Fatalf("evidence download: %v %v", d, err)
	}
	if d, err := a.EvidencePackDownload(sa, reg, pack.Str("id")); err != nil || d["cached"] != true {
		t.Fatalf("evidence download cached: %v %v", d, err)
	}

	// integration runs keep retry_of
	integ := ins(tables.Integrations, ports.Row{"tenant_id": tenant, "kind": "csv_import", "name": "csv"}).Str("id")
	first := ins(tables.IntegrationRuns, ports.Row{"tenant_id": tenant, "integration_id": integ, "status": "failed", "trigger": "upload"}).Str("id")
	ins(tables.IntegrationRuns, ports.Row{"tenant_id": tenant, "integration_id": integ, "status": "succeeded", "trigger": "manual", "retry_of": first})
	if _, err := a.RetryIntegrationRun(sa, reg, first); err == nil || !strings.Contains(err.Error(), "not retained") {
		t.Fatalf("retry without retained source: %v", err)
	}
}
