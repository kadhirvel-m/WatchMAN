package app_test

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/watchman/gateway/internal/app"
	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
	"github.com/watchman/gateway/internal/testkit"
)

func mustJSON(t testing.TB, v any) []byte {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func ingest(t *testing.T, w *testkit.World, ev map[string]any) app.IngestOutcome {
	t.Helper()
	out, err := w.App.IngestEvent(context.Background(), ev["tenant_id"].(string), mustJSON(t, ev))
	if err != nil {
		t.Fatalf("ingest: %v", err)
	}
	return out
}

func TestIngestRaisesAlertWithRecipients(t *testing.T) {
	w := testkit.New(t)
	out := ingest(t, w, w.EventJSON(w.TenantA, w.SiteA1, w.CamA1, testkit.RuleTray, "medium", testkit.Now, nil))
	if out.AlertID == "" || !out.Decision.Raise {
		t.Fatalf("expected alert, got %+v", out)
	}
	msgs := w.Bus.BySubjectPrefix("wm.alert.raise." + w.TenantA)
	if len(msgs) != 1 {
		t.Fatalf("expected 1 alert.raise, got %d", len(msgs))
	}
	p := msgs[0].Payload
	if msgs[0].MsgID != out.AlertID {
		t.Fatal("Nats-Msg-Id must equal alert_id")
	}
	title := p["title"].(map[string]any)
	if !strings.Contains(title["en"].(string), "Tray") || title["ta"] == "" {
		t.Fatalf("title %v", title)
	}
	body := p["body"].(map[string]any)["en"].(string)
	if !strings.Contains(body, "T. Nagar") || !strings.Contains(body, "Counter 1") || !strings.Contains(body, "5 min") {
		t.Fatalf("body %q", body)
	}
	rec := p["recipients"].([]any)
	users := map[string]bool{}
	for _, r := range rec {
		users[r.(map[string]any)["user_id"].(string)] = true
	}
	if !users[w.OwnerA] || !users[w.AdminA] || !users[w.ManagerA1] || users[w.OwnerB] || users[w.ViewerA] {
		t.Fatalf("recipients wrong: %v", users)
	}
	if p["snapshot_url"] == nil {
		t.Fatal("snapshot url missing")
	}
}

func TestA06_DuplicateEventIsIdempotent(t *testing.T) {
	w := testkit.New(t)
	ev := w.EventJSON(w.TenantA, w.SiteA1, w.CamA1, testkit.RuleTray, "medium", testkit.Now, nil)
	first := ingest(t, w, ev)
	second := ingest(t, w, ev)
	if !second.Duplicate || second.AlertID != first.AlertID {
		t.Fatalf("redelivery must be a duplicate of %s: %+v", first.AlertID, second)
	}
	if n := len(w.Store.Rows("public.events")); n != 1 {
		t.Fatalf("events rows = %d", n)
	}
	if n := len(w.Store.Rows("public.alerts")); n != 1 {
		t.Fatalf("alerts rows = %d", n)
	}
	if n := len(w.Bus.BySubjectPrefix("wm.alert.raise.")); n != 1 {
		t.Fatalf("alert.raise published %d times (JetStream dedupe on alert_id)", n)
	}
}

func TestA06_PublishFailureIsRetriedOnRedelivery(t *testing.T) {
	w := testkit.New(t)
	ev := w.EventJSON(w.TenantA, w.SiteA1, w.CamA1, testkit.RuleTray, "medium", testkit.Now, nil)
	w.Bus.FailNext = errors.New("nats down")
	if _, err := w.App.IngestEvent(context.Background(), w.TenantA, mustJSON(t, ev)); err == nil {
		t.Fatal("publish failure must surface so the message is redelivered")
	}
	out := ingest(t, w, ev)
	if !out.Duplicate || len(w.Bus.BySubjectPrefix("wm.alert.raise.")) != 1 {
		t.Fatalf("redelivery must republish the persisted alert: %+v", out)
	}
}

func TestEventValidationAndTenantSpoofing(t *testing.T) {
	w := testkit.New(t)
	ev := w.EventJSON(w.TenantA, w.SiteA1, w.CamB1, testkit.RuleTray, "medium", testkit.Now, nil) // camera of tenant B
	_, err := w.App.IngestEvent(context.Background(), w.TenantA, mustJSON(t, ev))
	if !errors.Is(err, app.ErrPermanent) {
		t.Fatalf("foreign camera must be a permanent error, got %v", err)
	}
	ev2 := w.EventJSON(w.TenantA, w.SiteA1, w.CamA1, testkit.RuleTray, "medium", testkit.Now, nil)
	if _, err := w.App.IngestEvent(context.Background(), w.TenantB, mustJSON(t, ev2)); !errors.Is(err, app.ErrPermanent) {
		t.Fatalf("subject/payload tenant mismatch must be permanent: %v", err)
	}
	bad := w.EventJSON(w.TenantA, w.SiteA1, w.CamA1, testkit.RuleTray, "catastrophic", testkit.Now, nil)
	if _, err := w.App.IngestEvent(context.Background(), w.TenantA, mustJSON(t, bad)); !errors.Is(err, app.ErrPermanent) {
		t.Fatalf("schema violation must be permanent: %v", err)
	}
}

func TestCooldownCollapsesRepeats(t *testing.T) {
	w := testkit.New(t)
	ingest(t, w, w.EventJSON(w.TenantA, w.SiteA1, w.CamA1, testkit.RuleTray, "medium", testkit.Now, nil))
	w.Clock.Advance(time.Minute)
	out := ingest(t, w, w.EventJSON(w.TenantA, w.SiteA1, w.CamA1, testkit.RuleTray, "medium", w.Clock.Now(), nil))
	if out.Decision.Reason != "cooldown" {
		t.Fatalf("expected cooldown, got %s", out.Decision.Reason)
	}
	alerts := w.Store.Rows("public.alerts")
	if len(alerts) != 1 || alerts[0].Int("collapsed_count") != 1 {
		t.Fatalf("expected collapse into first alert: %v", alerts)
	}
	w.Clock.Advance(6 * time.Minute)
	if out := ingest(t, w, w.EventJSON(w.TenantA, w.SiteA1, w.CamA1, testkit.RuleTray, "medium", w.Clock.Now(), nil)); !out.Decision.Raise {
		t.Fatal("after cooldown a new alert must be raised")
	}
}

func TestA05_AlertStormCollapsesIntoSummary(t *testing.T) {
	rules := []string{testkit.RuleTray, testkit.RuleIntrude}
	var storm, collapsed int
	w2 := testkit.New(t)
	for _, r := range rules {
		w2.Insert(tables.RuleConfigs, ports.Row{"tenant_id": w2.TenantA, "rule_id": r, "enabled": true, "cooldown_s": int64(0)})
	}
	var reasons []string
	for i := 0; i < 10; i++ {
		w2.Clock.Advance(5 * time.Second)
		out := ingest(t, w2, w2.EventJSON(w2.TenantA, w2.SiteA1, w2.CamA1, rules[i%2], "medium", w2.Clock.Now(), nil))
		reasons = append(reasons, out.Decision.Reason)
		if out.Decision.StormSummary {
			storm++
		}
		if out.Decision.Reason == "storm_collapsed" {
			collapsed++
		}
	}
	if storm != 1 || collapsed != 3 {
		t.Fatalf("expected 1 storm summary then collapse; reasons=%v", reasons)
	}
	var summary ports.Row
	for _, a := range w2.Store.Rows("public.alerts") {
		if a.Str("rule_id") == domain.RuleAlertStorm {
			summary = a
		}
	}
	if summary == nil || summary.Int("collapsed_count") < 7 {
		t.Fatalf("storm summary missing or count wrong: %v", summary)
	}
	n := 0
	for _, m := range w2.Bus.BySubjectPrefix("wm.alert.raise.") {
		if m.Payload["rule_id"] == domain.RuleAlertStorm {
			n++
			if m.Payload["flags"].(map[string]any)["storm_summary"] != true {
				t.Fatal("flag storm_summary")
			}
		}
	}
	if n != 1 {
		t.Fatalf("storm summary published %d times", n)
	}
}

func TestN06_MaintenanceSuppressesExceptFire(t *testing.T) {
	w := testkit.New(t)
	w.Insert(tables.MaintenanceWindows, ports.Row{"tenant_id": w.TenantA, "site_id": w.SiteA1, "starts_at": testkit.Now.Add(-time.Hour), "ends_at": testkit.Now.Add(time.Hour), "reason": "DVR swap"})
	out := ingest(t, w, w.EventJSON(w.TenantA, w.SiteA1, w.CamA1, testkit.RuleIntrude, "critical", testkit.Now, nil))
	if out.Decision.Reason != "maintenance_window" {
		t.Fatalf("got %+v", out.Decision)
	}
	al := w.Store.Rows("public.alerts")
	if len(al) != 1 || al[0].Str("status") != "suppressed" || al[0].Str("suppressed_reason") != "maintenance" {
		t.Fatalf("suppressed alert must be recorded: %v", al)
	}
	fire := ingest(t, w, w.EventJSON(w.TenantA, w.SiteA1, w.CamA1, testkit.RuleFire, "critical", testkit.Now, nil))
	if !fire.Decision.Raise {
		t.Fatal("fire must bypass maintenance")
	}
	if n := len(w.Bus.BySubjectPrefix("wm.alert.raise.")); n != 1 {
		t.Fatalf("only the fire alert must be published, got %d", n)
	}
	// other site unaffected
	if out := ingest(t, w, w.EventJSON(w.TenantA, w.SiteA2, w.CamA3, testkit.RuleIntrude, "critical", testkit.Now, nil)); !out.Decision.Raise {
		t.Fatal("maintenance must be site scoped")
	}
}

func TestEmergencyMuteAndForceEscalate(t *testing.T) {
	w := testkit.New(t)
	ctx := w.Ctx(w.OwnerA)
	st, err := w.App.TriggerEmergencyJSON(ctx, []byte(`{"action":"mute","scope":"tenant","tenant_id":"`+w.TenantA+`","reason":"festival crowd","duration_minutes":30}`), "web")
	if err != nil {
		t.Fatal(err)
	}
	if msgs := w.Bus.BySubjectPrefix("wm.cmd.emergency." + w.TenantA); len(msgs) != 1 || msgs[0].Payload["action"] != "mute" || msgs[0].Payload["until"] == nil {
		t.Fatalf("emergency not published: %v", msgs)
	}
	out := ingest(t, w, w.EventJSON(w.TenantA, w.SiteA1, w.CamA1, testkit.RuleIntrude, "critical", testkit.Now, nil))
	if out.Decision.Reason != "emergency_mute" {
		t.Fatalf("muted: %+v", out.Decision)
	}
	if _, err := w.App.EndEmergency(ctx, st.Str("id")); err != nil {
		t.Fatal(err)
	}
	if msgs := w.Bus.BySubjectPrefix("wm.cmd.emergency." + w.TenantA); len(msgs) != 2 || msgs[1].Payload["action"] != "unmute" {
		t.Fatalf("unmute not published: %v", msgs)
	}
	w.Clock.Advance(10 * time.Minute)
	if _, err := w.App.TriggerEmergencyJSON(ctx, []byte(`{"action":"force_escalate","scope":"site","tenant_id":"`+w.TenantA+`","site_id":"`+w.SiteA1+`","reason":"robbery attempt nearby"}`), "web"); err != nil {
		t.Fatal(err)
	}
	ingest(t, w, w.EventJSON(w.TenantA, w.SiteA1, w.CamA2, testkit.RuleIntrude, "critical", w.Clock.Now(), nil))
	raise := w.Bus.BySubjectPrefix("wm.alert.raise.")
	last := raise[len(raise)-1].Payload
	if last["flags"].(map[string]any)["force_escalate"] != true {
		t.Fatal("force_escalate flag missing")
	}
	for _, l := range last["escalation_policy"].(map[string]any)["levels"].([]any) {
		if l.(map[string]any)["after_s"].(float64) != 0 {
			t.Fatal("force escalate must fire every level immediately")
		}
	}
	// admins may not trigger emergencies (role matrix)
	if _, err := w.App.TriggerEmergencyJSON(w.Ctx(w.AdminA), []byte(`{"action":"mute","scope":"tenant","tenant_id":"`+w.TenantA+`","reason":"try it"}`), "web"); err == nil {
		t.Fatal("tenant_admin must not trigger emergency")
	}
	// tenant owner may not mute globally
	if _, err := w.App.TriggerEmergencyJSON(ctx, []byte(`{"action":"mute","scope":"global","reason":"global mute"}`), "web"); err == nil {
		t.Fatal("tenant owner must not mute globally")
	}
}

func TestEmergencyAutoExpiry(t *testing.T) {
	w := testkit.New(t)
	if _, err := w.App.TriggerEmergencyJSON(w.Ctx(w.SuperAdmin), []byte(`{"action":"pause_analysis","scope":"global","reason":"model rollback","duration_minutes":15}`), "web"); err != nil {
		t.Fatal(err)
	}
	if n, _ := w.App.ExpireEmergencies(context.Background()); n != 0 {
		t.Fatal("must not expire early")
	}
	w.Clock.Advance(16 * time.Minute)
	if n, err := w.App.ExpireEmergencies(context.Background()); err != nil || n != 1 {
		t.Fatalf("expire n=%d err=%v", n, err)
	}
	msgs := w.Bus.BySubjectPrefix("wm.cmd.emergency.global")
	if len(msgs) != 2 || msgs[1].Payload["action"] != "resume_analysis" {
		t.Fatalf("resume not published: %v", msgs)
	}
	var audit int
	for _, r := range w.Store.Rows("public.audit_logs") {
		if strings.HasPrefix(r.Str("action"), "emergency.") {
			audit++
		}
	}
	if audit != 2 {
		t.Fatalf("emergency actions must be audited (got %d)", audit)
	}
}

func TestP11_PausedTenantSuppressesAndReadOnlyBlocksWrites(t *testing.T) {
	w := testkit.New(t)
	ctx := w.Sys()
	if _, err := w.Store.Update(ctx, tables.Tenants, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: w.TenantA}}}, ports.Row{"status": "paused"}); err != nil {
		t.Fatal(err)
	}
	out := ingest(t, w, w.EventJSON(w.TenantA, w.SiteA1, w.CamA1, testkit.RuleIntrude, "critical", testkit.Now, nil))
	if out.Decision.Reason != "subscription_paused" {
		t.Fatalf("%+v", out.Decision)
	}
	_, err := w.App.Create(w.Ctx(w.OwnerA), w.Reg.Get("sites"), []byte(`{"code":"NEW","name":"New shop"}`))
	assertKind(t, err, 402)
	// alert ack and billing remain available
	if _, err := w.App.List(w.Ctx(w.OwnerA), w.Reg.Get("invoices"), app.ListParams{}); err != nil {
		t.Fatalf("billing must remain readable: %v", err)
	}
}

func TestP11_BillingSweepGraceReadOnlyPaused(t *testing.T) {
	w := testkit.New(t)
	sys := w.Sys()
	w.Insert(tables.Invoices, ports.Row{"tenant_id": w.TenantA, "status": "issued", "number": "WM/2026-27/000001", "issue_date": "2026-11-01", "due_date": "2026-11-28",
		"place_of_supply": "33", "subtotal_paise": int64(100000), "taxable_paise": int64(100000), "cgst_paise": int64(9000), "sgst_paise": int64(9000), "total_paise": int64(118000)})
	steps := []struct {
		advance time.Duration
		want    string
	}{{0, "grace"}, {7 * 24 * time.Hour, "read_only"}, {7 * 24 * time.Hour, "paused"}}
	for _, s := range steps {
		w.Clock.Advance(s.advance)
		if _, err := w.App.SweepBilling(sys); err != nil {
			t.Fatal(err)
		}
		tr := w.Store.Rows("public.tenants")
		for _, r := range tr {
			if r.Str("id") == w.TenantA && r.Str("status") != s.want {
				t.Fatalf("after %v: status %s want %s", s.advance, r.Str("status"), s.want)
			}
		}
	}
	if len(w.Store.Rows("public.events")) != 0 {
		t.Fatal("nothing must be deleted")
	}
	// payment brings the tenant back
	body := `{"event":"payment.captured","payload":{"payment":{"entity":{"id":"pay_1","amount":118000,"currency":"INR","status":"captured","method":"upi","notes":{"tenant_id":"` + w.TenantA + `","invoice_id":"` + w.Store.Rows("public.invoices")[0].Str("id") + `"}}}}}`
	if err := w.App.HandleRazorpayWebhook(context.Background(), "evt_1", []byte(body)); err != nil {
		t.Fatal(err)
	}
	if err := w.App.HandleRazorpayWebhook(context.Background(), "evt_1", []byte(body)); err != nil {
		t.Fatal("webhook replay must be idempotent:", err)
	}
	if n := len(w.Store.Rows("public.payments")); n != 1 {
		t.Fatalf("payments %d", n)
	}
	inv := w.Store.Rows("public.invoices")[0]
	if inv.Str("status") != "paid" {
		t.Fatalf("invoice status %s", inv.Str("status"))
	}
	for _, r := range w.Store.Rows("public.tenants") {
		if r.Str("id") == w.TenantA && r.Str("status") != "active" {
			t.Fatalf("tenant must be active after payment, got %s", r.Str("status"))
		}
	}
}

func assertKind(t *testing.T, err error, status int) {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error with status %d", status)
	}
	type statuser interface{ Error() string }
	var pe interface{ Unwrap() error }
	_ = pe
	got := statusOf(err)
	if got != status {
		t.Fatalf("expected %d, got %d (%v)", status, got, err)
	}
}
