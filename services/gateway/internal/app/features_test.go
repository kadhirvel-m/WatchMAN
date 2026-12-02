package app_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/watchman/gateway/internal/adapters/whatsapp"
	"github.com/watchman/gateway/internal/app"
	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
	"github.com/watchman/gateway/internal/testkit"
)

func health(t *testing.T, w *testkit.World, cam, site, status string) []domain.HealthAction {
	t.Helper()
	msg := map[string]any{"schema_version": 1, "tenant_id": w.TenantA, "site_id": site, "camera_id": cam, "status": status, "fps_in": 0, "bitrate_kbps": 0,
		"consecutive_failures": 3, "at": w.Clock.Now().Format(time.RFC3339Nano)}
	acts, err := w.App.HandleCameraHealth(context.Background(), w.TenantA, mustJSON(t, msg))
	if err != nil {
		t.Fatalf("health: %v", err)
	}
	return acts
}

func TestV01_V12_SiteOfflineOnceCooldownAndAutoResolve(t *testing.T) {
	w := testkit.New(t)
	health(t, w, w.CamA1, w.SiteA1, "online")
	health(t, w, w.CamA2, w.SiteA1, "online")
	health(t, w, w.CamA1, w.SiteA1, "unreachable")
	health(t, w, w.CamA2, w.SiteA1, "unreachable")
	if n := len(w.Bus.BySubjectPrefix("wm.alert.raise.")); n != 0 {
		t.Fatal("no alert before 2 minutes")
	}
	w.Clock.Advance(2*time.Minute + time.Second)
	acts := health(t, w, w.CamA1, w.SiteA1, "unreachable")
	if len(acts) != 1 || acts[0].RuleID != domain.RuleSiteOffline {
		t.Fatalf("expected site offline: %+v", acts)
	}
	msgs := w.Bus.BySubjectPrefix("wm.alert.raise.")
	if len(msgs) != 1 {
		t.Fatalf("site_offline raised %d times", len(msgs))
	}
	body := msgs[0].Payload["body"].(map[string]any)
	if !strings.Contains(body["en"].(string), "Power or internet") || !strings.Contains(body["ta"].(string), "மின்சாரம்") {
		t.Fatalf("test_V12 message must explain power/internet: %v", body)
	}
	recips := map[string]bool{}
	for _, r := range msgs[0].Payload["recipients"].([]any) {
		recips[r.(map[string]any)["user_id"].(string)] = true
	}
	if !recips[w.Support] {
		t.Fatal("site offline must reach WatchMAN support")
	}
	for i := 0; i < 5; i++ {
		w.Clock.Advance(time.Minute)
		health(t, w, w.CamA2, w.SiteA1, "unreachable")
	}
	if n := len(w.Bus.BySubjectPrefix("wm.alert.raise.")); n != 1 {
		t.Fatalf("site_offline must be raised once, got %d", n)
	}
	w.Clock.Advance(time.Minute)
	acts = health(t, w, w.CamA1, w.SiteA1, "online")
	if len(acts) != 2 {
		t.Fatalf("expected resolve + back-online: %+v", acts)
	}
	var open int
	for _, a := range w.Store.Rows("public.alerts") {
		if a.Str("rule_id") == domain.RuleSiteOffline && a.Str("status") == "open" {
			open++
		}
	}
	if open != 0 {
		t.Fatal("site_offline must be auto-resolved")
	}
	acks := w.Bus.BySubjectPrefix("wm.alert.ack.")
	if len(acks) != 1 || !strings.Contains(acks[0].Payload["note"].(string), "auto-resolved") {
		t.Fatalf("notifier must be told to stop escalation: %v", acks)
	}
	raise := w.Bus.BySubjectPrefix("wm.alert.raise.")
	back := raise[len(raise)-1].Payload
	if back["flags"].(map[string]any)["resolved"] != true || !strings.Contains(back["body"].(map[string]any)["en"].(string), "back online") {
		t.Fatalf("back online notice: %v", back)
	}
}

func TestV02_AuthFailedAlertsAdminAndSupportOnce(t *testing.T) {
	w := testkit.New(t)
	health(t, w, w.CamA1, w.SiteA1, "online")
	acts := health(t, w, w.CamA1, w.SiteA1, "auth_failed")
	if len(acts) != 1 || acts[0].RuleID != domain.RuleAuthFailed {
		t.Fatalf("%+v", acts)
	}
	health(t, w, w.CamA1, w.SiteA1, "auth_failed")
	msgs := w.Bus.BySubjectPrefix("wm.alert.raise.")
	if len(msgs) != 1 {
		t.Fatalf("auth_failed raised %d times", len(msgs))
	}
	recips := map[string]bool{}
	for _, r := range msgs[0].Payload["recipients"].([]any) {
		recips[r.(map[string]any)["user_id"].(string)] = true
	}
	if !recips[w.AdminA] || !recips[w.Support] {
		t.Fatalf("tenant admin + support required: %v", recips)
	}
	rec := w.Store.Rows("public.recorders")[0]
	if rec.Int("auth_failures") != 1 {
		t.Fatalf("recorder auth_failures %d", rec.Int("auth_failures"))
	}
	// updating credentials resets the counter (resume only on config change)
	ctx := w.Ctx(w.OwnerA)
	if _, err := w.App.Update(ctx, w.Reg.Get("recorders"), w.RecorderA1, []byte(`{"credentials":{"username":"admin","password":"N3w-Pa55!"}}`), ""); err != nil {
		t.Fatal(err)
	}
	rec = w.Store.Rows("public.recorders")[0]
	if rec.Int("auth_failures") != 0 || rec["credential_secret_id"] == nil {
		t.Fatalf("credentials must reset auth_failures: %v", rec)
	}
	cc := w.Bus.BySubjectPrefix("wm.cmd.config.changed.")
	if len(cc) == 0 || cc[len(cc)-1].Payload["kind"] != "camera" {
		t.Fatal("config change must be published for stream-gateway hot reload")
	}
}

func TestOfflineSweeperRaisesWithoutNewReports(t *testing.T) {
	w := testkit.New(t)
	health(t, w, w.CamA3, w.SiteA2, "offline")
	w.Clock.Advance(3 * time.Minute)
	if _, err := w.App.SweepOfflineCameras(context.Background()); err != nil {
		t.Fatal(err)
	}
	if n := len(w.Bus.BySubjectPrefix("wm.alert.raise.")); n != 1 {
		t.Fatalf("sweeper must raise offline alert, got %d", n)
	}
}

func TestP05_CrossTenantIsolation(t *testing.T) {
	w := testkit.New(t)
	ctxB := w.Ctx(w.OwnerB)
	for _, res := range []string{"sites", "cameras", "recorders"} {
		page, err := w.App.List(ctxB, w.Reg.Get(res), app.ListParams{})
		if err != nil {
			t.Fatal(err)
		}
		for _, it := range page.Items {
			if it.Str("tenant_id") != w.TenantB {
				t.Fatalf("%s leaked tenant %s", res, it.Str("tenant_id"))
			}
		}
		if _, err := w.App.List(ctxB, w.Reg.Get(res), app.ListParams{TenantID: w.TenantA}); statusOf(err) != 403 {
			t.Fatalf("%s: explicit foreign tenant filter must be 403, got %v", res, err)
		}
	}
	if _, err := w.App.Get(ctxB, w.Reg.Get("cameras"), w.CamA1); statusOf(err) != 404 {
		t.Fatalf("foreign camera must be 404: %v", err)
	}
	if _, err := w.App.Update(ctxB, w.Reg.Get("cameras"), w.CamA1, []byte(`{"name":"pwned"}`), ""); statusOf(err) != 404 {
		t.Fatalf("foreign update must be 404: %v", err)
	}
	if err := w.App.Remove(ctxB, w.Reg.Get("cameras"), w.CamA1); statusOf(err) != 404 {
		t.Fatalf("foreign delete must be 404: %v", err)
	}
	// cross-tenant reference: tenant B creating a zone on tenant A camera
	_, err := w.App.Create(ctxB, w.Reg.Get("zones"), []byte(`{"site_id":"`+w.SiteB1+`","camera_id":"`+w.CamA1+`","name":"x","kind":"custom","polygon":[[0.1,0.1],[0.5,0.1],[0.3,0.5]]}`))
	if statusOf(err) != 422 {
		t.Fatalf("cross-tenant reference must be rejected: %v", err)
	}
	// create with foreign tenant_id in body
	if _, err := w.App.Create(ctxB, w.Reg.Get("sites"), []byte(`{"tenant_id":"`+w.TenantA+`","code":"EVIL","name":"evil"}`)); statusOf(err) != 403 {
		t.Fatalf("create in foreign tenant must be 403: %v", err)
	}
	// alerts of tenant A cannot be acked by tenant B
	out := ingest(t, w, w.EventJSON(w.TenantA, w.SiteA1, w.CamA1, testkit.RuleTray, "medium", testkit.Now, nil))
	if _, err := w.App.AckAlert(ctxB, out.AlertID, "ack", "web", nil); statusOf(err) != 404 {
		t.Fatalf("foreign ack must be 404: %v", err)
	}
	// dealer admin sees linked tenant only
	page, err := w.App.List(w.Ctx(w.DealerAdmin), w.Reg.Get("sites"), app.ListParams{})
	if err != nil {
		t.Fatal(err)
	}
	for _, it := range page.Items {
		if it.Str("tenant_id") != w.TenantA {
			t.Fatal("dealer must only see linked tenants")
		}
	}
	if _, err := w.App.List(w.Ctx(w.DealerAdmin), w.Reg.Get("clips"), app.ListParams{}); statusOf(err) != 403 {
		t.Fatalf("dealer has no video access: %v", err)
	}
}

func TestSiteScopedManager(t *testing.T) {
	w := testkit.New(t)
	ctx := w.Ctx(w.ManagerA1)
	page, err := w.App.List(ctx, w.Reg.Get("cameras"), app.ListParams{})
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Items) != 2 {
		t.Fatalf("site manager must see only site A1 cameras, got %d", len(page.Items))
	}
	if _, err := w.App.Get(ctx, w.Reg.Get("cameras"), w.CamA3); statusOf(err) != 404 {
		t.Fatalf("other site camera must be hidden: %v", err)
	}
	ingest(t, w, w.EventJSON(w.TenantA, w.SiteA2, w.CamA3, testkit.RuleIntrude, "critical", testkit.Now, nil))
	out := ingest(t, w, w.EventJSON(w.TenantA, w.SiteA1, w.CamA1, testkit.RuleTray, "medium", testkit.Now, nil))
	alerts, err := w.App.List(ctx, w.Reg.Get("alerts"), app.ListParams{})
	if err != nil || len(alerts.Items) != 1 || alerts.Items[0].Str("id") != out.AlertID {
		t.Fatalf("site manager alert visibility: %v %v", alerts.Items, err)
	}
	if _, err := w.App.AckAlert(ctx, out.AlertID, "real_incident", "mobile", []byte(`{"note":"police called"}`)); err != nil {
		t.Fatal(err)
	}
}

func TestAlertAckLifecycle(t *testing.T) {
	w := testkit.New(t)
	out := ingest(t, w, w.EventJSON(w.TenantA, w.SiteA1, w.CamA1, testkit.RuleTray, "medium", testkit.Now, nil))
	ctx := w.Ctx(w.ViewerA)
	al, err := w.App.AckAlert(ctx, out.AlertID, "false_alarm", "web", []byte(`{"note":"lighting"}`))
	if err != nil {
		t.Fatal(err)
	}
	if al.Str("status") != "false_alarm" || al["acknowledged_by"] != w.ViewerA {
		t.Fatalf("%v", al)
	}
	ev := w.Store.Rows("public.events")[0]
	if ev.Str("feedback") != "false_alarm" {
		t.Fatal("feedback must flow into training data (events.feedback)")
	}
	acks := w.Bus.BySubjectPrefix("wm.alert.ack." + w.TenantA)
	if len(acks) != 1 || acks[0].Payload["action"] != "false_alarm" || acks[0].Payload["via"] != "web" {
		t.Fatalf("ack not published: %v", acks)
	}
	if _, err := w.App.ResolveAlert(ctx, out.AlertID, "done"); statusOf(err) != 403 {
		t.Fatal("viewer cannot resolve (alert:manage)")
	}
	if _, err := w.App.ResolveAlert(w.Ctx(w.OwnerA), out.AlertID, "done"); err != nil {
		t.Fatal(err)
	}
	// delivery receipts are persisted idempotently
	d := map[string]any{"schema_version": 1, "tenant_id": w.TenantA, "alert_id": out.AlertID, "recipient_user_id": w.OwnerA, "channel": "whatsapp",
		"provider_message_id": "wamid.1", "status": "delivered", "at": testkit.Now.Format(time.RFC3339)}
	for i := 0; i < 2; i++ {
		if err := w.App.HandleDelivery(context.Background(), w.TenantA, mustJSON(t, d)); err != nil {
			t.Fatal(err)
		}
	}
	if n := len(w.Store.Rows("public.alert_deliveries")); n < 1 {
		t.Fatal("delivery not stored")
	}
}

func TestP13_RuleConfigValidationVersioningRollback(t *testing.T) {
	w := testkit.New(t)
	ctx := w.Ctx(w.OwnerA)
	res := w.Reg.Get("rule-configs")
	_, err := w.App.Create(ctx, res, []byte(`{"site_id":"`+w.SiteA1+`","camera_id":"`+w.CamA1+`","rule_id":"`+testkit.RuleTray+`","thresholds":{"max_minutes":500}}`))
	if statusOf(err) != 422 || !strings.Contains(err.Error(), "thresholds") {
		t.Fatalf("out-of-range threshold must be rejected: %v", err)
	}
	if _, err := w.App.Create(ctx, res, []byte(`{"site_id":"`+w.SiteA1+`","camera_id":"`+w.CamA2+`","rule_id":"`+testkit.RuleTray+`","thresholds":{"max_minutes":5}}`)); statusOf(err) != 422 {
		t.Fatalf("incompatible camera kind must be rejected: %v", err)
	}
	if _, err := w.App.Create(ctx, res, []byte(`{"rule_id":"jewellery.counter.does_not_exist"}`)); statusOf(err) != 422 {
		t.Fatalf("unknown rule must be rejected: %v", err)
	}
	row, err := w.App.Create(ctx, res, []byte(`{"site_id":"`+w.SiteA1+`","camera_id":"`+w.CamA1+`","rule_id":"`+testkit.RuleTray+`","thresholds":{"max_minutes":8}}`))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := w.App.Update(ctx, res, row.Str("id"), []byte(`{"thresholds":{"max_minutes":2},"enabled":false}`), `"1"`); err != nil {
		t.Fatal(err)
	}
	if _, err := w.App.Update(ctx, res, row.Str("id"), []byte(`{"thresholds":{"max_minutes":3}}`), `"1"`); statusOf(err) != 412 {
		t.Fatalf("stale If-Match must be 412: %v", err)
	}
	vers := w.Store.Rows("public.config_versions")
	if len(vers) != 2 {
		t.Fatalf("expected 2 config versions, got %d", len(vers))
	}
	first := vers[0]
	got, err := w.App.Rollback(ctx, w.Reg, jsonNum(first["id"]))
	if err != nil {
		t.Fatal(err)
	}
	if got.Bool("enabled") != true || got.Map("thresholds")["max_minutes"].(float64) != 8 {
		t.Fatalf("rollback did not restore: %v", got)
	}
	cc := w.Bus.BySubjectPrefix("wm.cmd.config.changed.")
	if cc[len(cc)-1].Payload["op"] != "rollback" {
		t.Fatal("rollback must publish config.changed op=rollback")
	}
	if _, err := w.App.Rollback(w.Ctx(w.ViewerA), w.Reg, jsonNum(first["id"])); statusOf(err) != 403 {
		t.Fatalf("viewer cannot roll back: %v", err)
	}
	if _, err := w.App.Rollback(w.Ctx(w.OwnerB), w.Reg, jsonNum(first["id"])); statusOf(err) != 404 {
		t.Fatalf("foreign tenant rollback must be 404: %v", err)
	}
}

func jsonNum(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

func TestZoneAndCameraValidation(t *testing.T) {
	w := testkit.New(t)
	ctx := w.Ctx(w.ManagerA1)
	zones := w.Reg.Get("zones")
	_, err := w.App.Create(ctx, zones, []byte(`{"site_id":"`+w.SiteA1+`","camera_id":"`+w.CamA1+`","name":"Tray","kind":"counter_surface","polygon":[[0,0],[1,1],[1,0],[0,1]]}`))
	if statusOf(err) != 422 {
		t.Fatalf("self-intersecting polygon must be 422: %v", err)
	}
	if _, err := w.App.Create(ctx, zones, []byte(`{"site_id":"`+w.SiteA1+`","camera_id":"`+w.CamA3+`","name":"x","kind":"custom","polygon":[[0.1,0.1],[0.5,0.1],[0.3,0.5]]}`)); statusOf(err) == 201 || err == nil {
		t.Fatal("camera from another site must be rejected")
	}
	z, err := w.App.Create(ctx, zones, []byte(`{"site_id":"`+w.SiteA1+`","camera_id":"`+w.CamA1+`","name":"Tray","kind":"counter_surface","polygon":[[0.1,0.1],[0.6,0.1],[0.6,0.5],[0.1,0.5]]}`))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := w.App.Update(ctx, zones, z.Str("id"), []byte(`{"polygon":[[0.1,0.1],[0.1,0.1],[0.6,0.5]]}`), ""); statusOf(err) != 422 {
		t.Fatalf("invalid update must be 422: %v", err)
	}
	if _, err := w.App.Create(ctx, zones, []byte(`{"site_id":"`+w.SiteA1+`","camera_id":"`+w.CamA1+`","name":"Door","kind":"door_line","shape_type":"line","polygon":[[0.1,0.5],[0.9,0.5]]}`)); err != nil {
		t.Fatalf("line zone: %v", err)
	}
	cams := w.Reg.Get("cameras")
	owner := w.Ctx(w.OwnerA)
	if _, err := w.App.Create(owner, cams, []byte(`{"site_id":"`+w.SiteA1+`","name":"Leaky","rtsp_url_main":"rtsp://admin:pass@10.0.0.5/main"}`)); statusOf(err) != 422 {
		t.Fatalf("credentials in RTSP url must be rejected: %v", err)
	}
	cam, err := w.App.Create(owner, cams, []byte(`{"site_id":"`+w.SiteA1+`","name":"IP cam","rtsp_url_main":"rtsp://10.0.0.5:554/main","credentials":{"username":"admin","password":"S3cret-DVR"}}`))
	if err != nil {
		t.Fatal(err)
	}
	if _, has := cam["credential_secret_id"]; has || cam["has_credentials"] != true {
		t.Fatalf("credentials must be write-only: %v", cam)
	}
	raw := w.Store.Rows("public.cameras")
	var secretID string
	for _, r := range raw {
		if r.Str("id") == cam.Str("id") {
			secretID = r.Str("credential_secret_id")
		}
	}
	if !strings.Contains(w.Store.Secret(secretID), "S3cret-DVR") {
		t.Fatal("secret must be stored in the secret store")
	}
	for _, r := range w.Store.Rows("public.audit_logs") {
		if strings.Contains(jsonNum(r), "S3cret-DVR") {
			t.Fatal("password leaked into audit log")
		}
	}
	if _, err := w.App.Create(owner, cams, []byte(`{"site_id":"`+w.SiteA1+`","name":"No source"}`)); statusOf(err) != 422 {
		t.Fatalf("camera without source must be 422: %v", err)
	}
	// viewer cannot write
	if _, err := w.App.Create(w.Ctx(w.ViewerA), cams, []byte(`{"site_id":"`+w.SiteA1+`","name":"x","rtsp_url_sub":"rtsp://10.0.0.9/s"}`)); statusOf(err) != 403 {
		t.Fatalf("viewer write must be 403: %v", err)
	}
	// site with port forwarding requires a signed risk acknowledgement
	if _, err := w.App.Create(owner, w.Reg.Get("sites"), []byte(`{"code":"PF","name":"PF shop","connection_mode":"port_forward"}`)); statusOf(err) != 422 {
		t.Fatalf("port_forward without ack: %v", err)
	}
}

func readyClip(t *testing.T, w *testkit.World, cam, site string) string {
	t.Helper()
	ctx := w.Ctx(w.OwnerA)
	from := testkit.Now.Add(-time.Minute)
	clip, err := w.App.RequestClip(ctx, []byte(`{"camera_id":"`+cam+`","from":"`+from.Format(time.RFC3339)+`","to":"`+testkit.Now.Format(time.RFC3339)+`"}`))
	if err != nil {
		t.Fatal(err)
	}
	sha := strings.Repeat("ab", 32)
	ready := map[string]any{"schema_version": 1, "request_id": clip.Str("id"), "tenant_id": w.TenantA, "camera_id": cam, "status": "ok", "storage_bucket": "clips",
		"storage_key": w.TenantA + "/clips/" + clip.Str("id") + ".mp4", "duration_s": 60, "size_bytes": 1234567, "sha256": sha}
	if err := w.App.HandleClipReady(context.Background(), w.TenantA, mustJSON(t, ready)); err != nil {
		t.Fatal(err)
	}
	ready["sha256"] = strings.Repeat("cd", 32)
	if err := w.App.HandleClipReady(context.Background(), w.TenantA, mustJSON(t, ready)); err == nil {
		t.Fatal("test_P08 clip sha256 must be immutable")
	}
	return clip.Str("id")
}

func TestClipsAndP08EvidencePack(t *testing.T) {
	w := testkit.New(t)
	ctx := w.Ctx(w.OwnerA)
	if _, err := w.App.RequestClip(ctx, []byte(`{"camera_id":"`+w.CamA1+`","from":"2026-12-01T12:00:00Z","to":"2026-12-01T12:05:00Z"}`)); statusOf(err) != 422 {
		t.Fatalf("clips over 120s must be rejected: %v", err)
	}
	clipID := readyClip(t, w, w.CamA1, w.SiteA1)
	if req := w.Bus.BySubjectPrefix("wm.cmd.clip.request." + w.TenantA + "." + w.CamA1); len(req) != 1 || req[0].Payload["camera_id"] != w.CamA1 {
		t.Fatalf("clip request not published: %v", req)
	}
	u, err := w.App.ClipURL(ctx, w.Reg, clipID)
	if err != nil || !strings.HasPrefix(u["url"].(string), "https://") {
		t.Fatalf("clip url: %v %v", u, err)
	}
	out := ingest(t, w, w.EventJSON(w.TenantA, w.SiteA1, w.CamA1, testkit.RuleTray, "medium", testkit.Now, nil))
	_ = out
	evID := w.Store.Rows("public.events")[0].Str("id")
	pack, err := w.App.CreateEvidencePack(ctx, []byte(`{"site_id":"`+w.SiteA1+`","title":"Insurance claim 42","reason":"customer dispute","case_ref":"FIR-1","clip_ids":["`+clipID+`"],"event_ids":["`+evID+`"],"legal_hold":true}`))
	if err != nil {
		t.Fatal(err)
	}
	if pack.Str("status") != "sealed" || !strings.HasPrefix(pack.Str("signature"), "hmac-sha256:") || len(pack.Str("manifest_sha256")) != 64 {
		t.Fatalf("pack: %v", pack)
	}
	v, err := w.App.VerifyEvidencePack(ctx, w.Reg, pack.Str("id"))
	if err != nil || v["valid"] != true {
		t.Fatalf("verify: %v %v", v, err)
	}
	// tamper with the stored manifest → verification fails
	m := pack.Map("manifest")
	items := m["items"].([]any)
	items[0].(map[string]any)["sha256"] = strings.Repeat("00", 32)
	if _, err := w.Store.Update(context.Background(), tables.EvidencePacks, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: pack.Str("id")}}}, ports.Row{"manifest": m}); err != nil {
		t.Fatal(err)
	}
	v, _ = w.App.VerifyEvidencePack(ctx, w.Reg, pack.Str("id"))
	if v["valid"] != false {
		t.Fatal("tampered manifest must not verify")
	}
	if _, err := w.App.CreateEvidencePack(w.Ctx(w.OwnerB), []byte(`{"title":"steal","reason":"cross tenant","clip_ids":["`+clipID+`"]}`)); statusOf(err) != 422 {
		t.Fatalf("foreign clip must be rejected: %v", err)
	}
}

func TestP09_DPDPErasureAndLegalHold(t *testing.T) {
	w := testkit.New(t)
	ctx := w.Ctx(w.OwnerA)
	staff, err := w.App.Create(ctx, w.Reg.Get("staff"), []byte(`{"full_name":"Lakshmi","phone_e164":"+919811111111","site_id":"`+w.SiteA1+`"}`))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := w.App.Create(ctx, w.Reg.Get("attendance"), []byte(`{"site_id":"`+w.SiteA1+`","staff_id":"`+staff.Str("id")+`","work_date":"2026-12-01","source":"manual"}`)); err != nil {
		t.Fatal(err)
	}
	dr, err := w.App.CreateDataRequest(ctx, []byte(`{"request_type":"erasure","subject_type":"staff","subject_staff_id":"`+staff.Str("id")+`","received_via":"paper"}`))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := w.App.ExecuteDataRequest(ctx, dr.Str("id")); statusOf(err) != 409 {
		t.Fatalf("unverified execution must be 409: %v", err)
	}
	if _, err := w.App.VerifyDataRequest(w.Ctx(w.AdminA), dr.Str("id"), "aadhaar seen"); statusOf(err) != 403 {
		t.Fatalf("tenant_admin cannot process DPDP: %v", err)
	}
	if _, err := w.App.VerifyDataRequest(ctx, dr.Str("id"), "employee id card checked"); err != nil {
		t.Fatal(err)
	}
	// legal hold blocks erasure
	hold, err := w.App.Create(ctx, w.Reg.Get("legal-holds"), []byte(`{"scope":"tenant","reason":"police investigation"}`))
	if err != nil {
		t.Fatal(err)
	}
	res, err := w.App.ExecuteDataRequest(ctx, dr.Str("id"))
	if err != nil || res.Str("status") != "on_hold_legal" {
		t.Fatalf("legal hold: %v %v", res, err)
	}
	if _, err := w.App.Update(ctx, w.Reg.Get("legal-holds"), hold.Str("id"), []byte(`{"released":true}`), ""); err != nil {
		t.Fatal(err)
	}
	res, err = w.App.ExecuteDataRequest(ctx, dr.Str("id"))
	if err != nil || res.Str("status") != "completed" || len(res.Str("certificate_sha256")) != 64 {
		t.Fatalf("erasure: %v %v", res, err)
	}
	for _, s := range w.Store.Rows("public.staff") {
		if s.Str("id") == staff.Str("id") && (s["phone_e164"] != nil || !strings.HasPrefix(s.Str("full_name"), "Erased")) {
			t.Fatalf("staff not anonymised: %v", s)
		}
	}
	if n := len(w.Store.Rows("public.attendance")); n != 0 {
		t.Fatalf("attendance must be deleted, %d left", n)
	}
}

func TestP10_ConsentWithdrawalDeletesFaceTemplates(t *testing.T) {
	w := testkit.New(t)
	ctx := w.Ctx(w.OwnerA)
	staff, _ := w.App.Create(ctx, w.Reg.Get("staff"), []byte(`{"full_name":"Ravi"}`))
	c, err := w.App.Create(ctx, w.Reg.Get("staff-consents"), []byte(`{"staff_id":"`+staff.Str("id")+`","purpose":"face_attendance","notice_version":"2026-1","method":"signed_paper","notice_locale":"ta"}`))
	if err != nil {
		t.Fatal(err)
	}
	w.Insert(tables.StaffFaceTemplates, ports.Row{"tenant_id": w.TenantA, "staff_id": staff.Str("id"), "consent_id": c.Str("id"), "template_ciphertext": make([]byte, 64), "key_id": "k1"})
	if _, err := w.App.WithdrawConsent(w.Ctx(w.ViewerA), c.Str("id"), "left job"); err == nil {
		t.Fatal("viewer cannot withdraw consent")
	}
	got, err := w.App.WithdrawConsent(ctx, c.Str("id"), "staff request")
	if err != nil || got.Str("status") != "withdrawn" {
		t.Fatalf("%v %v", got, err)
	}
	if n := len(w.Store.Rows("public.staff_face_templates")); n != 0 {
		t.Fatalf("face templates must be deleted, %d left", n)
	}
	cc := w.Bus.BySubjectPrefix("wm.cmd.config.changed.")
	if cc[len(cc)-1].Payload["kind"] != "staff" || cc[len(cc)-1].Payload["op"] != "delete" {
		t.Fatal("vision workers must be told to drop the template")
	}
}

func waMsg(id, from, typ, text, payload string) whatsapp.Message {
	return whatsapp.Message{WAMessageID: id, FromE164: from, Type: typ, Text: text, ButtonPayload: payload, Timestamp: testkit.Now}
}

func TestN05_WhatsAppStopOptOutAndChat(t *testing.T) {
	w := testkit.New(t)
	res := w.App.HandleWhatsAppInbound(context.Background(), []whatsapp.Message{waMsg("wamid.1", "+919800000013", "text", " STOP ", "")})
	if res[0].Outcome != "opted_out" {
		t.Fatalf("%+v", res)
	}
	var viewer ports.Row
	for _, p := range w.Store.Rows("public.profiles") {
		if p.Str("id") == w.ViewerA {
			viewer = p
		}
	}
	if viewer["whatsapp_opted_out_at"] == nil {
		t.Fatal("opt-out not recorded")
	}
	inbox := 0
	for _, n := range w.Store.Rows("public.notifications_inbox") {
		if n.Str("user_id") == w.OwnerA || n.Str("user_id") == w.AdminA {
			inbox++
		}
	}
	if inbox != 2 {
		t.Fatalf("tenant admins must be notified, got %d", inbox)
	}
	// duplicate webhook delivery is ignored
	if r := w.App.HandleWhatsAppInbound(context.Background(), []whatsapp.Message{waMsg("wamid.1", "+919800000013", "text", "STOP", "")}); r[0].Outcome != "duplicate" {
		t.Fatalf("%+v", r)
	}
	// opted-out recipients no longer get whatsapp
	w.Grant(w.ViewerA, "tenant_admin", "tenant", w.TenantA, "", "")
	ingest(t, w, w.EventJSON(w.TenantA, w.SiteA1, w.CamA1, testkit.RuleTray, "medium", testkit.Now, nil))
	for _, r := range w.Bus.BySubjectPrefix("wm.alert.raise.")[0].Payload["recipients"].([]any) {
		m := r.(map[string]any)
		if m["user_id"] == w.ViewerA && m["channel"] == "whatsapp" {
			t.Fatal("opted-out user must not receive WhatsApp")
		}
	}
	// questions go to the assistant
	r := w.App.HandleWhatsAppInbound(context.Background(), []whatsapp.Message{waMsg("wamid.2", "+919800000010", "text", "நேற்று இரவு யாராவது வந்தார்களா?", "")})
	if r[0].Outcome != "chat" {
		t.Fatalf("%+v", r)
	}
	ci := w.Bus.BySubjectPrefix("wm.chat.inbound." + w.TenantA)
	if len(ci) != 1 || ci[0].Payload["user_id"] != w.OwnerA {
		t.Fatalf("chat inbound: %v", ci)
	}
	if r := w.App.HandleWhatsAppInbound(context.Background(), []whatsapp.Message{waMsg("wamid.3", "+919999999999", "text", "hi", "")}); r[0].Outcome != "unknown_sender" {
		t.Fatalf("%+v", r)
	}
}

func TestWhatsAppButtonsAckAndCrossTenant(t *testing.T) {
	w := testkit.New(t)
	out := ingest(t, w, w.EventJSON(w.TenantA, w.SiteA1, w.CamA1, testkit.RuleIntrude, "critical", testkit.Now, nil))
	r := w.App.HandleWhatsAppInbound(context.Background(), []whatsapp.Message{waMsg("wamid.b1", "+919800000020", "button", "OK", "ACK:"+out.AlertID)})
	if r[0].Outcome != "error" {
		t.Fatalf("tenant B owner must not ack tenant A alert: %+v", r)
	}
	r = w.App.HandleWhatsAppInbound(context.Background(), []whatsapp.Message{waMsg("wamid.b2", "+919800000012", "button", "Real", "REAL:"+out.AlertID)})
	if r[0].Outcome != "ack" {
		t.Fatalf("%+v", r)
	}
	acks := w.Bus.BySubjectPrefix("wm.alert.ack.")
	if len(acks) != 1 || acks[0].Payload["via"] != "whatsapp" || acks[0].Payload["action"] != "real_incident" || acks[0].Payload["user_id"] != w.ManagerA1 {
		t.Fatalf("%v", acks)
	}
}

func TestWhatsAppSOSPanic(t *testing.T) {
	w := testkit.New(t)
	r := w.App.HandleWhatsAppInbound(context.Background(), []whatsapp.Message{waMsg("wamid.sos", "+919800000012", "text", "உதவி", "")})
	if r[0].Outcome != "panic" {
		t.Fatalf("%+v", r)
	}
	em := w.Bus.BySubjectPrefix("wm.cmd.emergency." + w.TenantA)
	if len(em) != 1 || em[0].Payload["action"] != "panic" || em[0].Payload["source"] != "whatsapp" {
		t.Fatalf("panic emergency: %v", em)
	}
	raise := w.Bus.BySubjectPrefix("wm.alert.raise.")
	if len(raise) != 1 || raise[0].Payload["severity"] != "critical" || raise[0].Payload["flags"].(map[string]any)["panic"] != true {
		t.Fatalf("panic alert: %v", raise)
	}
	if clips := w.Bus.BySubjectPrefix("wm.cmd.clip.request"); len(clips) != 2 {
		t.Fatalf("panic must request 2-minute clips from every camera of the site, got %d", len(clips))
	}
}

func TestP06_APIKeysScopedHashedExpiring(t *testing.T) {
	w := testkit.New(t)
	ctx := w.Ctx(w.OwnerA)
	if _, err := w.App.CreateAPIKey(ctx, []byte(`{"name":"erp","scopes":["plan:manage"]}`)); statusOf(err) != 422 {
		t.Fatalf("platform-only scope must be rejected: %v", err)
	}
	if _, err := w.App.CreateAPIKey(w.Ctx(w.ViewerA), []byte(`{"name":"x","scopes":["event:read"]}`)); statusOf(err) != 403 {
		t.Fatalf("viewer cannot create keys: %v", err)
	}
	k, err := w.App.CreateAPIKey(ctx, []byte(`{"name":"erp","scopes":["event:read","alert:read"],"expires_in_days":30}`))
	if err != nil {
		t.Fatal(err)
	}
	secret := k["key"].(string)
	for _, r := range w.Store.Rows("public.api_keys") {
		if strings.Contains(jsonNum(r), secret) {
			t.Fatal("plaintext key stored")
		}
	}
	p, err := w.App.AuthenticateAPIKey(context.Background(), secret, "203.0.113.9")
	if err != nil {
		t.Fatal(err)
	}
	kctx := app.WithPrincipal(context.Background(), p)
	if _, err := w.App.List(kctx, w.Reg.Get("events"), app.ListParams{}); err != nil {
		t.Fatalf("scoped read: %v", err)
	}
	if _, err := w.App.List(kctx, w.Reg.Get("cameras"), app.ListParams{}); statusOf(err) != 403 {
		t.Fatalf("out of scope must be 403: %v", err)
	}
	if _, err := w.App.List(kctx, w.Reg.Get("events"), app.ListParams{TenantID: w.TenantB}); statusOf(err) != 403 {
		t.Fatalf("key confined to tenant: %v", err)
	}
	if _, err := w.App.AuthenticateAPIKey(context.Background(), secret+"x", "1.1.1.1"); statusOf(err) != 401 {
		t.Fatal("wrong key must be 401")
	}
	w.Clock.Advance(31 * 24 * time.Hour)
	if _, err := w.App.AuthenticateAPIKey(context.Background(), secret, "1.1.1.1"); statusOf(err) != 401 {
		t.Fatal("expired key must be 401")
	}
	w.Clock.Set(testkit.Now)
	if err := w.App.RevokeAPIKey(ctx, w.Reg, k["id"].(string)); err != nil {
		t.Fatal(err)
	}
	if _, err := w.App.AuthenticateAPIKey(context.Background(), secret, "1.1.1.1"); statusOf(err) != 401 {
		t.Fatal("revoked key must be 401")
	}
}

func TestPrivilegeEscalationBlocked(t *testing.T) {
	w := testkit.New(t)
	newUser := w.Insert(tables.Profiles, ports.Row{"id": "a0a0a0a0-0000-4000-8000-000000000001", "full_name": "New"}).Str("id")
	// tenant admin cannot grant owner (owner has tenant:write, emergency:trigger which admin lacks)
	_, err := w.App.Grant(w.Ctx(w.AdminA), []byte(`{"user_id":"`+newUser+`","role_key":"tenant_owner","scope_type":"tenant","tenant_id":"`+w.TenantA+`"}`))
	if statusOf(err) != 403 {
		t.Fatalf("escalation must be 403: %v", err)
	}
	if _, err := w.App.Grant(w.Ctx(w.OwnerA), []byte(`{"user_id":"`+newUser+`","role_key":"super_admin","scope_type":"global"}`)); statusOf(err) != 403 {
		t.Fatalf("tenant owner cannot grant global roles: %v", err)
	}
	if _, err := w.App.Grant(w.Ctx(w.OwnerA), []byte(`{"user_id":"`+newUser+`","role_key":"site_manager","scope_type":"site","tenant_id":"`+w.TenantA+`","site_id":"`+w.SiteB1+`"}`)); err == nil {
		t.Fatal("site of another tenant must be rejected")
	}
	m, err := w.App.Grant(w.Ctx(w.OwnerA), []byte(`{"user_id":"`+newUser+`","role_key":"viewer","scope_type":"site","tenant_id":"`+w.TenantA+`","site_id":"`+w.SiteA2+`"}`))
	if err != nil {
		t.Fatal(err)
	}
	// custom role cannot include permissions the creator lacks or platform-only ones
	if _, err := w.App.CreateRole(w.Ctx(w.OwnerA), []byte(`{"key":"night_guard","name":"Night guard","allowed_scopes":["site"],"permissions":["alert:read","plan:manage"]}`)); statusOf(err) != 422 {
		t.Fatalf("platform-only permission in custom role: %v", err)
	}
	role, err := w.App.CreateRole(w.Ctx(w.OwnerA), []byte(`{"key":"night_guard","name":"Night guard","allowed_scopes":["site"],"permissions":["alert:read","alert:ack","event:read"]}`))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := w.App.Grant(w.Ctx(w.OwnerA), []byte(`{"user_id":"`+newUser+`","role_id":"`+role.Str("id")+`","scope_type":"site","tenant_id":"`+w.TenantA+`","site_id":"`+w.SiteA1+`"}`)); err != nil {
		t.Fatal(err)
	}
	p, _ := w.App.LoadPrincipal(context.Background(), newUser)
	if !p.Can("alert:ack", domain.Target{TenantID: w.TenantA, SiteID: w.SiteA1}, testkit.Now) {
		t.Fatal("custom role grant not effective")
	}
	if err := w.App.RevokeMembership(w.Ctx(w.OwnerB), m.Str("id")); statusOf(err) != 404 {
		t.Fatalf("foreign revoke: %v", err)
	}
	if err := w.App.RevokeMembership(w.Ctx(w.OwnerA), m.Str("id")); err != nil {
		t.Fatal(err)
	}
	members, err := w.App.ListMembers(w.Ctx(w.ViewerA), w.TenantA)
	if err == nil {
		for _, mm := range members {
			if ph, _ := mm["phone_e164"].(string); ph != "" && !strings.Contains(ph, "*") {
				t.Fatal("phones must be masked without pii:read")
			}
		}
	}
}

func TestInviteUser(t *testing.T) {
	w := testkit.New(t)
	m, err := w.App.Invite(w.Ctx(w.OwnerA), []byte(`{"full_name":"Selvi","phone_e164":"+919822222222","role_key":"site_manager","scope_type":"site","site_id":"`+w.SiteA2+`"}`))
	if err != nil {
		t.Fatal(err)
	}
	if m.Str("scope_type") != "site" || m.Str("tenant_id") != w.TenantA {
		t.Fatalf("%v", m)
	}
}

func TestCSVImportANPRAndReconcile(t *testing.T) {
	w := testkit.New(t)
	ctxB := w.Ctx(w.OwnerB)
	integ, err := w.App.Create(ctxB, w.Reg.Get("integrations"), []byte(`{"kind":"eway_bill","name":"GSP feed","credentials":{"webhook_secret":"0123456789abcdef0123"}}`))
	if err != nil {
		t.Fatal(err)
	}
	csv := "ewb_no,vehicle_no,generated_at,doc_no,extra\n" +
		"EWB1,TN 01 AB 1234,2026-12-01 17:00,INV-9,x\n" +
		"EWB2,KA05ZZ9999,01/12/2026 18:00,INV-10,y\n" +
		"EWB3,!!,2026-12-01 18:00,INV-11,z\n"
	res, err := w.App.ImportCSV(ctxB, integ.Str("id"), strings.NewReader(csv))
	if err != nil {
		t.Fatal(err)
	}
	if res.Read != 3 || res.Upserted != 2 || res.Rejected != 1 {
		t.Fatalf("%+v", res)
	}
	// idempotent re-import
	if res, err = w.App.ImportCSV(ctxB, integ.Str("id"), strings.NewReader(csv)); err != nil || len(w.Store.Rows("public.erp_records")) != 2 {
		t.Fatalf("re-import must upsert: %+v %v", res, err)
	}
	if _, err := w.App.ImportCSV(w.Ctx(w.OwnerA), integ.Str("id"), strings.NewReader(csv)); statusOf(err) != 404 {
		t.Fatalf("foreign import: %v", err)
	}
	anpr := func(plate string, at time.Time) app.IngestOutcome {
		ev := w.EventJSON(w.TenantB, w.SiteB1, w.CamB1, "logistics.gate.anpr_entry_exit", "info", at, map[string]any{"attributes": map[string]any{"plate": plate, "direction": "entry", "plate_confidence": 0.97}})
		out, err := w.App.IngestEvent(context.Background(), w.TenantB, mustJSON(t, ev))
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	anpr("TN01AB1234", testkit.Now)
	out := anpr("TN09XY0001", testkit.Now.Add(time.Minute))
	if out.Decision.Reason != "analytics_only" {
		t.Fatalf("%+v", out)
	}
	raise := w.Bus.BySubjectPrefix("wm.alert.raise." + w.TenantB)
	if len(raise) != 1 || raise[0].Payload["rule_id"] != "logistics.gate.unknown_vehicle" {
		t.Fatalf("unknown vehicle alert expected: %v", raise)
	}
	rec, err := w.App.Reconcile(ctxB, w.TenantB, w.SiteB1, testkit.Now.Add(-24*time.Hour), testkit.Now.Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if rec["matched"] != 1 || len(rec["unknown_vehicles"].([]string)) != 1 || len(rec["expected_not_seen"].([]map[string]any)) != 1 {
		t.Fatalf("%v", rec)
	}
	// signed webhook push
	body := []byte(`{"records":[{"ewb_no":"EWB4","vehicle_no":"TN09XY0001","generated_at":"2026-12-01 18:20"}]}`)
	if _, err := w.App.HandleIntegrationWebhook(context.Background(), integ.Str("id"), "sha256=deadbeef", body); statusOf(err) != 401 {
		t.Fatalf("bad signature must be 401: %v", err)
	}
	sig := hmacHex([]byte("0123456789abcdef0123"), body)
	if r, err := w.App.HandleIntegrationWebhook(context.Background(), integ.Str("id"), "sha256="+sig, body); err != nil || r.Upserted != 1 {
		t.Fatalf("webhook import: %+v %v", r, err)
	}
}

func TestInvoiceGSTAndNumbering(t *testing.T) {
	w := testkit.New(t)
	ctx := w.Ctx(w.SuperAdmin)
	inv, err := w.App.CreateInvoice(ctx, []byte(`{"tenant_id":"`+w.TenantB+`","lines":[{"description":"Logistics plan - 4 lanes","quantity":4,"unit_price_paise":250000}]}`))
	if err != nil {
		t.Fatal(err)
	}
	if inv.Int("igst_paise") != 180000 || inv.Int("cgst_paise") != 0 || inv.Int("total_paise") != 1180000 {
		t.Fatalf("inter-state (KA) must be IGST: %v", inv)
	}
	invA, err := w.App.CreateInvoice(ctx, []byte(`{"tenant_id":"`+w.TenantA+`","lines":[{"description":"Jewellery plan","quantity":1,"unit_price_paise":349900}]}`))
	if err != nil {
		t.Fatal(err)
	}
	if invA.Int("cgst_paise") != 31491 || invA.Int("sgst_paise") != 31491 || invA.Int("igst_paise") != 0 {
		t.Fatalf("intra-state (TN) must be CGST+SGST: %v", invA)
	}
	issued, err := w.App.IssueInvoice(ctx, invA.Str("id"))
	if err != nil || !strings.HasPrefix(issued.Str("number"), "WM/2026-27/") {
		t.Fatalf("issue: %v %v", issued, err)
	}
	if _, err := w.App.CreateInvoice(w.Ctx(w.OwnerA), []byte(`{"tenant_id":"`+w.TenantA+`","lines":[{"description":"x","quantity":1,"unit_price_paise":1}]}`)); statusOf(err) != 403 {
		t.Fatalf("tenants cannot invoice themselves: %v", err)
	}
}

func TestReportsSummary(t *testing.T) {
	w := testkit.New(t)
	ingest(t, w, w.EventJSON(w.TenantA, w.SiteA1, w.CamA1, testkit.RuleTray, "medium", testkit.Now, nil))
	ingest(t, w, w.EventJSON(w.TenantA, w.SiteA1, w.CamA2, testkit.RuleFoot, "info", testkit.Now, map[string]any{"attributes": map[string]any{"in": 12, "out": 9}}))
	sum, err := w.App.Summary(w.Ctx(w.OwnerA), w.TenantA, "", "daily", testkit.Now)
	if err != nil {
		t.Fatal(err)
	}
	if sum["alerts"].(map[string]any)["total"] != 1 || sum["footfall"].(map[string]any)["in"].(float64) != 12 {
		t.Fatalf("%v", sum)
	}
	if _, err := w.App.Summary(w.Ctx(w.OwnerB), w.TenantA, "", "daily", testkit.Now); statusOf(err) != 403 {
		t.Fatal("cross tenant report")
	}
	if _, err := w.App.GenerateReport(w.Ctx(w.OwnerA), w.TenantA, w.SiteA1, "weekly", testkit.Now, "ta"); err != nil {
		t.Fatal(err)
	}
}

func TestCreateTenantAndFlags(t *testing.T) {
	w := testkit.New(t)
	if _, err := w.App.CreateTenant(w.Ctx(w.OwnerA), []byte(`{"slug":"x-shop","name":"X shop","vertical":"jewellery"}`)); statusOf(err) != 403 {
		t.Fatalf("tenant owner cannot create tenants: %v", err)
	}
	tn, err := w.App.CreateTenant(w.Ctx(w.SuperAdmin), []byte(`{"slug":"new-shop","name":"New Shop","vertical":"jewellery","gstin":"27AAPFU0939F1ZV","dealer_id":"`+w.DealerID+`","owner":{"full_name":"Muthu","phone_e164":"+919833333333"}}`))
	if err != nil {
		t.Fatal(err)
	}
	if tn.Str("state_code") != "27" || tn["shadow_mode_until"] == nil {
		t.Fatalf("%v", tn)
	}
	if _, err := w.App.CreateTenant(w.Ctx(w.SuperAdmin), []byte(`{"slug":"bad-gst","name":"Bad","vertical":"jewellery","gstin":"27AAPFU0939F1ZX"}`)); statusOf(err) != 422 {
		t.Fatalf("invalid GSTIN: %v", err)
	}
	if _, err := w.App.Create(w.Ctx(w.SuperAdmin), w.Reg.Get("feature-flags"), []byte(`{"key":"assistant.voice","enabled":true,"tenant_id":"`+w.TenantA+`"}`)); err != nil {
		t.Fatal(err)
	}
	f, err := w.App.EvaluateFlags(w.Ctx(w.OwnerA), w.TenantA, "")
	if err != nil || f["assistant.voice"].(map[string]any)["enabled"] != true {
		t.Fatalf("%v %v", f, err)
	}
	if _, err := w.App.Create(w.Ctx(w.OwnerA), w.Reg.Get("feature-flags"), []byte(`{"key":"tenant.hack","enabled":true}`)); statusOf(err) != 403 {
		t.Fatalf("tenants cannot change flags: %v", err)
	}
}

func TestAuditOnMutationAndCursorPagination(t *testing.T) {
	w := testkit.New(t)
	ctx := w.Ctx(w.OwnerA)
	for i := 0; i < 7; i++ {
		w.Clock.Advance(time.Second)
		if _, err := w.App.Create(ctx, w.Reg.Get("schedules"), []byte(`{"name":"S`+string(rune('A'+i))+`","windows":[{"days":[1,2,3],"start":"09:30","end":"21:00"}]}`)); err != nil {
			t.Fatal(err)
		}
	}
	seen := map[string]bool{}
	cursor := ""
	pages := 0
	for {
		p, err := w.App.List(ctx, w.Reg.Get("schedules"), app.ListParams{Cursor: cursor, Limit: 3})
		if err != nil {
			t.Fatal(err)
		}
		pages++
		for _, it := range p.Items {
			if seen[it.Str("id")] {
				t.Fatal("duplicate across pages")
			}
			seen[it.Str("id")] = true
		}
		if p.NextCursor == "" {
			break
		}
		cursor = p.NextCursor
	}
	if len(seen) != 7 || pages != 3 {
		t.Fatalf("seen %d pages %d", len(seen), pages)
	}
	n := 0
	for _, r := range w.Store.Rows("public.audit_logs") {
		if r.Str("action") == "schedules.create" && r.Str("actor_id") == w.OwnerA && r.Str("actor_type") == "user" {
			n++
		}
	}
	if n != 7 {
		t.Fatalf("audit rows %d", n)
	}
	if _, err := w.App.List(ctx, w.Reg.Get("schedules"), app.ListParams{Cursor: "garbage!"}); statusOf(err) != 422 {
		t.Fatal("bad cursor must be 422")
	}
	if _, err := w.App.List(w.Ctx(w.ViewerA), w.Reg.Get("audit-logs"), app.ListParams{}); statusOf(err) != 403 {
		t.Fatal("viewer cannot read audit")
	}
	if p, err := w.App.List(w.Ctx(w.Auditor), w.Reg.Get("audit-logs"), app.ListParams{}); err != nil || len(p.Items) == 0 {
		t.Fatalf("auditor audit read: %v", err)
	}
}
