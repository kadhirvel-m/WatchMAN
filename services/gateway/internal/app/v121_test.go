package app_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/watchman/gateway/internal/app"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
	"github.com/watchman/gateway/internal/testkit"
)

func openAlertsOf(w *testkit.World, rule, camera string) []ports.Row {
	var out []ports.Row
	for _, a := range w.Store.Rows("public.alerts") {
		if a.Str("rule_id") != rule || a.Str("camera_id") != camera {
			continue
		}
		switch a.Str("status") {
		case "open", "acknowledged", "escalated", "pending":
			out = append(out, a)
		}
	}
	return out
}

func alertsOf(w *testkit.World, rule string) []ports.Row {
	var out []ports.Row
	for _, a := range w.Store.Rows("public.alerts") {
		if a.Str("rule_id") == rule {
			out = append(out, a)
		}
	}
	return out
}

func recorderReport(w *testkit.World, status string, issues []any, at time.Time) map[string]any {
	return map[string]any{"schema_version": 1, "tenant_id": w.TenantA, "site_id": w.SiteA1, "recorder_id": w.RecorderA1, "vendor": "hikvision", "api": "isapi",
		"status": status, "issues": issues, "at": at.UTC().Format(time.RFC3339Nano),
		"channels": []any{map[string]any{"channel": 1, "camera_id": w.CamA1, "recording": true}, map[string]any{"channel": 2, "camera_id": w.CamA2, "recording": true}}}
}

// Gap 3: recorder HDD failure / recording off raise alerts through the normal
// policy, are deduplicated while open and auto-resolve when healthy again.
func TestV121_RecorderHealthRaisesDedupesAndAutoResolves(t *testing.T) {
	w := testkit.New(t)
	ctx := context.Background()
	issues := []any{
		map[string]any{"code": "hdd_error", "rule_id": "platform.health.hdd_error", "severity": "high", "detail": "HDD 1 error"},
		map[string]any{"code": "recording_stopped", "rule_id": "platform.health.recording_stopped", "severity": "high", "channel": 2, "camera_id": w.CamA2, "detail": "channel 2 not recording"},
	}
	if err := w.App.HandleRecorderHealth(ctx, w.TenantA, mustJSON(t, recorderReport(w, "degraded", issues, w.Clock.Now()))); err != nil {
		t.Fatal(err)
	}
	if n := len(openAlertsOf(w, app.RuleHDDError, "")); n != 1 {
		t.Fatalf("hdd alerts = %d", n)
	}
	if n := len(openAlertsOf(w, app.RuleRecordingStopped, w.CamA2)); n != 1 {
		t.Fatalf("recording_stopped alerts = %d", n)
	}
	raised := len(w.Bus.BySubjectPrefix("wm.alert.raise." + w.TenantA))
	if raised != 2 {
		t.Fatalf("published raises = %d", raised)
	}
	// same report again: deduplicated
	w.Clock.Advance(5 * time.Minute)
	if err := w.App.HandleRecorderHealth(ctx, w.TenantA, mustJSON(t, recorderReport(w, "degraded", issues, w.Clock.Now()))); err != nil {
		t.Fatal(err)
	}
	if n := len(w.Bus.BySubjectPrefix("wm.alert.raise." + w.TenantA)); n != raised {
		t.Fatalf("duplicate raise: %d", n)
	}
	// recorder unreachable: disk / channel state unknown, nothing resolves
	w.Clock.Advance(5 * time.Minute)
	unreach := []any{map[string]any{"code": "unreachable", "rule_id": "platform.health.recorder_unreachable", "severity": "high", "detail": "timeout"}}
	if err := w.App.HandleRecorderHealth(ctx, w.TenantA, mustJSON(t, recorderReport(w, "unreachable", unreach, w.Clock.Now()))); err != nil {
		t.Fatal(err)
	}
	if len(openAlertsOf(w, app.RuleHDDError, "")) != 1 || len(openAlertsOf(w, app.RuleRecorderUnreach, "")) != 1 {
		t.Fatal("unreachable must raise its own alert and keep the disk alert open")
	}
	// healthy again: everything auto-resolves
	w.Clock.Advance(5 * time.Minute)
	if err := w.App.HandleRecorderHealth(ctx, w.TenantA, mustJSON(t, recorderReport(w, "ok", []any{}, w.Clock.Now()))); err != nil {
		t.Fatal(err)
	}
	for _, r := range []struct{ rule, cam string }{{app.RuleHDDError, ""}, {app.RuleRecordingStopped, w.CamA2}, {app.RuleRecorderUnreach, ""}} {
		if n := len(openAlertsOf(w, r.rule, r.cam)); n != 0 {
			t.Fatalf("%s still open (%d)", r.rule, n)
		}
	}
	for _, a := range alertsOf(w, app.RuleHDDError) {
		if !strings.HasPrefix(a.Str("resolution_note"), "auto-resolved") {
			t.Fatalf("resolution note %q", a.Str("resolution_note"))
		}
	}
}

// A flapping recorder condition is held back by the rule's default_cooldown_s.
func TestV121_RecorderConditionCooldown(t *testing.T) {
	w := testkit.New(t)
	ctx := context.Background()
	hdd := []any{map[string]any{"code": "hdd_error", "rule_id": "platform.health.hdd_error", "severity": "high", "detail": "HDD 1 error"}}
	send := func(status string, issues []any) {
		t.Helper()
		if err := w.App.HandleRecorderHealth(ctx, w.TenantA, mustJSON(t, recorderReport(w, status, issues, w.Clock.Now()))); err != nil {
			t.Fatal(err)
		}
	}
	send("degraded", hdd)
	w.Clock.Advance(time.Minute)
	send("ok", []any{})
	w.Clock.Advance(time.Minute)
	send("degraded", hdd)
	if n := len(alertsOf(w, app.RuleHDDError)); n != 1 {
		t.Fatalf("cooldown ignored: %d hdd alerts", n)
	}
	w.Clock.Advance(5 * time.Minute)
	send("degraded", hdd)
	if n := len(alertsOf(w, app.RuleHDDError)); n != 2 {
		t.Fatalf("expected a re-raise after the cooldown: %d", n)
	}
}

func TestV121_RecorderHealthIgnoresForeignCamera(t *testing.T) {
	w := testkit.New(t)
	issues := []any{map[string]any{"code": "recording_gap", "rule_id": "platform.health.recording_stopped", "severity": "medium", "camera_id": w.CamB1, "detail": "gap"}}
	if err := w.App.HandleRecorderHealth(context.Background(), w.TenantA, mustJSON(t, recorderReport(w, "degraded", issues, w.Clock.Now()))); err != nil {
		t.Fatal(err)
	}
	if n := len(alertsOf(w, app.RuleRecordingGap)) + len(alertsOf(w, app.RuleRecordingStopped)); n != 0 {
		t.Fatalf("camera of another tenant raised %d alerts", n)
	}
}

func qualityMsg(w *testkit.World, overall float64, at time.Time) map[string]any {
	st := "ok"
	issues := []any{}
	if overall < 0.4 {
		st, issues = "degraded", []any{"blur", "dirty_lens"}
	}
	return map[string]any{"schema_version": 1, "tenant_id": w.TenantA, "site_id": w.SiteA1, "camera_id": w.CamA1, "status": st, "overall": overall,
		"scores": map[string]any{"sharpness": overall}, "issues": issues, "profile": "day", "at": at.UTC().Format(time.RFC3339)}
}

// Gap 3: persistent poor image quality raises one alert and clears later.
func TestV121_PersistentPoorQualityAlertsAndClears(t *testing.T) {
	w := testkit.New(t)
	ctx := context.Background()
	if err := w.App.HandleQuality(ctx, w.TenantA, mustJSON(t, qualityMsg(w, 0.2, w.Clock.Now()))); err != nil {
		t.Fatal(err)
	}
	if n := len(alertsOf(w, app.RuleImageQuality)); n != 0 {
		t.Fatalf("one poor hour must not alert (%d)", n)
	}
	w.Clock.Advance(time.Hour)
	if err := w.App.HandleQuality(ctx, w.TenantA, mustJSON(t, qualityMsg(w, 0.25, w.Clock.Now()))); err != nil {
		t.Fatal(err)
	}
	if n := len(openAlertsOf(w, app.RuleImageQuality, w.CamA1)); n != 1 {
		t.Fatalf("persistent poor quality alerts = %d", n)
	}
	w.Clock.Advance(10 * time.Minute)
	if err := w.App.HandleQuality(ctx, w.TenantA, mustJSON(t, qualityMsg(w, 0.2, w.Clock.Now()))); err != nil {
		t.Fatal(err)
	}
	if n := len(alertsOf(w, app.RuleImageQuality)); n != 1 {
		t.Fatalf("dedupe failed: %d", n)
	}
	w.Clock.Advance(time.Hour)
	if err := w.App.HandleQuality(ctx, w.TenantA, mustJSON(t, qualityMsg(w, 0.9, w.Clock.Now()))); err != nil {
		t.Fatal(err)
	}
	if n := len(openAlertsOf(w, app.RuleImageQuality, w.CamA1)); n != 0 {
		t.Fatalf("good quality must auto-resolve (%d open)", n)
	}
}

const customRule = "custom.prompt.two_people_at_safe"

func customCfg(w *testkit.World) []byte {
	return []byte(`{"site_id":"` + w.SiteA1 + `","camera_id":"` + w.CamA1 + `","rule_id":"` + customRule + `","severity":"high",` +
		`"thresholds":{"spec":{"classes":["person"],"trigger":{"min_count":2},"prompt":"two people at the safe"}}}`)
}

// Gap 4: enabling a custom.* rule registers its definition; its events alert
// instead of being dead-lettered; other tenants cannot use the id.
func TestV121_CustomRuleEventsAreAccepted(t *testing.T) {
	w := testkit.New(t)
	res := w.Reg.Get("rule-configs")
	if _, err := w.App.Create(w.Ctx(w.OwnerA), res, []byte(`{"rule_id":"`+customRule+`","thresholds":{}}`)); statusOf(err) != 422 {
		t.Fatalf("custom rule without spec must be rejected: %v", err)
	}
	if _, err := w.App.Create(w.Ctx(w.OwnerA), res, []byte(`{"rule_id":"custom.BAD id","thresholds":{"spec":{"classes":["person"]}}}`)); statusOf(err) != 422 {
		t.Fatalf("malformed custom id must be rejected: %v", err)
	}
	if _, err := w.App.Create(w.Ctx(w.OwnerA), res, customCfg(w)); err != nil {
		t.Fatal(err)
	}
	def := w.Store.Find1(tables.RuleDefinitions, customRule)
	if def == nil || !strings.EqualFold(def.Str("custom_tenant_id"), w.TenantA) || def.Str("default_severity") != "high" {
		t.Fatalf("definition %+v", def)
	}
	out := ingestT(t, w, w.TenantA, w.EventJSON(w.TenantA, w.SiteA1, w.CamA1, customRule, "high", w.Clock.Now(), map[string]any{"pack": "custom.prompt"}))
	if out.AlertID == "" {
		t.Fatalf("custom event did not alert: %+v", out)
	}
	if n := len(w.Bus.BySubjectPrefix("wm.dlq.")); n != 0 {
		t.Fatalf("custom event dead-lettered (%d)", n)
	}
	// tenant B may not claim tenant A's id
	cfgB := []byte(`{"site_id":"` + w.SiteB1 + `","rule_id":"` + customRule + `","thresholds":{"spec":{"classes":["person"]}}}`)
	if _, err := w.App.Create(w.Ctx(w.OwnerB), res, cfgB); statusOf(err) != 422 {
		t.Fatalf("cross-tenant custom id must be rejected: %v", err)
	}
	// an event of tenant B for tenant A's rule is permanent (not retried)
	if _, err := w.App.IngestEvent(context.Background(), w.TenantB, mustJSON(t, w.EventJSON(w.TenantB, w.SiteB1, w.CamB1, customRule, "high", w.Clock.Now(), map[string]any{"pack": "custom.prompt"}))); err == nil {
		t.Fatal("tenant B event for tenant A's custom rule must fail")
	}
}

// Gap 6: a drill exercises the notifier through alert.raise with flags.drill,
// never pages the WatchMAN support desk by default and passes on an ack.
func TestV121_DrillRunsThroughNotifierWithoutPagingSupport(t *testing.T) {
	w := testkit.New(t)
	out, err := w.App.CreateEmergencyDrill(w.Ctx(w.OwnerA), app.Req{Body: map[string]any{"site_id": w.SiteA1}})
	if err != nil {
		t.Fatal(err)
	}
	if out["status"] != "running" || out["alert_id"] == nil {
		t.Fatalf("drill %+v", out)
	}
	msgs := w.Bus.BySubjectPrefix("wm.alert.raise." + w.TenantA)
	if len(msgs) != 1 {
		t.Fatalf("drill raises = %d", len(msgs))
	}
	p := msgs[0].Payload
	if fl, _ := p["flags"].(map[string]any); fl["drill"] != true || p["rule_id"] != app.RuleDrill {
		t.Fatalf("drill payload %+v", p)
	}
	for _, r := range toSlice(p["recipients"]) {
		if m, _ := r.(map[string]any); m["user_id"] == w.Support {
			t.Fatal("drill paged the support desk")
		}
	}
	for _, rr := range w.Store.Rows("public.alert_recipients") {
		if rr.Str("user_id") == w.Support {
			t.Fatal("support recipient stored for a drill")
		}
	}
	if len(w.Bus.BySubjectPrefix("wm.cmd.emergency.")) != 0 {
		t.Fatal("a drill must not publish a real emergency")
	}
	alertID := out["alert_id"].(string)
	w.Clock.Advance(2 * time.Minute)
	if _, err := w.App.AckAlert(w.Ctx(w.OwnerA), alertID, "ack", "web", nil); err != nil {
		t.Fatal(err)
	}
	if _, err := w.App.SweepDrills(context.Background()); err != nil {
		t.Fatal(err)
	}
	d := w.Store.Rows("public.emergency_drills")[0]
	if d.Str("status") != "passed" {
		t.Fatalf("drill status %s", d.Str("status"))
	}
	if w.Store.Find1(tables.Alerts, alertID).Str("status") != "resolved" {
		t.Fatal("drill alert not resolved")
	}
}

func TestV121_UnacknowledgedDrillFailsAfterWindow(t *testing.T) {
	w := testkit.New(t)
	w.App.Cfg.DrillPageSupport = true
	if _, err := w.App.CreateEmergencyDrill(w.Ctx(w.OwnerA), app.Req{Body: map[string]any{"site_id": w.SiteA1}}); err != nil {
		t.Fatal(err)
	}
	if _, err := w.App.SweepDrills(context.Background()); err != nil {
		t.Fatal(err)
	}
	if st := w.Store.Rows("public.emergency_drills")[0].Str("status"); st != "running" {
		t.Fatalf("drill finished early: %s", st)
	}
	w.Clock.Advance(16 * time.Minute)
	if _, err := w.App.SweepDrills(context.Background()); err != nil {
		t.Fatal(err)
	}
	if st := w.Store.Rows("public.emergency_drills")[0].Str("status"); st != "failed" {
		t.Fatalf("drill status %s", st)
	}
}

// Extra: GET/PUT /sites/{id}/arm-state with ETag / 412, audit and shard push.
func TestV121_ArmStateGetPut(t *testing.T) {
	w := testkit.New(t)
	ctx := w.Ctx(w.OwnerA)
	cur, err := w.App.GetArmState(ctx, app.Req{ID: w.SiteA1})
	if err != nil {
		t.Fatal(err)
	}
	if cur.Str("state") != "schedule" || cur.Int("version") != 1 {
		t.Fatalf("initial %+v", cur)
	}
	until := w.Clock.Now().Add(2 * time.Hour).UTC().Format(time.RFC3339)
	armed, err := w.App.PutArmState(ctx, app.Req{ID: w.SiteA1, IfMatch: `"1"`, Body: map[string]any{"action": "arm", "until": until, "reason": "festival night", "source": "mobile"}})
	if err != nil {
		t.Fatal(err)
	}
	if armed.Str("state") != "armed" || armed["armed_until"] == nil || armed.Str("reason") != "festival night" {
		t.Fatalf("armed %+v", armed)
	}
	if _, err := w.App.PutArmState(ctx, app.Req{ID: w.SiteA1, IfMatch: `"1"`, Body: map[string]any{"action": "disarm"}}); statusOf(err) != 412 {
		t.Fatalf("stale If-Match must be 412: %v", err)
	}
	if _, err := w.App.PutArmState(ctx, app.Req{ID: w.SiteA1, Body: map[string]any{"action": "explode"}}); statusOf(err) != 422 {
		t.Fatalf("bad action must be 422: %v", err)
	}
	far := w.Clock.Now().Add(8 * 24 * time.Hour).UTC().Format(time.RFC3339)
	if _, err := w.App.PutArmState(ctx, app.Req{ID: w.SiteA1, Body: map[string]any{"action": "extend", "until": far}}); statusOf(err) != 422 {
		t.Fatalf("override > 7 days must be 422: %v", err)
	}
	if _, err := w.App.PutArmState(w.Ctx(w.ViewerA), app.Req{ID: w.SiteA1, Body: map[string]any{"action": "disarm"}}); statusOf(err) != 403 {
		t.Fatalf("viewer must be 403: %v", err)
	}
	if _, err := w.App.GetArmState(w.Ctx(w.OwnerB), app.Req{ID: w.SiteA1}); statusOf(err) != 404 {
		t.Fatalf("other tenant must be 404: %v", err)
	}
	w.Clock.Advance(time.Minute)
	ext, err := w.App.PutArmState(ctx, app.Req{ID: w.SiteA1, Body: map[string]any{"action": "extend", "until": w.Clock.Now().Add(5 * time.Hour).UTC().Format(time.RFC3339)}})
	if err != nil || ext.Str("state") != "armed" {
		t.Fatalf("extend: %v %+v", err, ext)
	}
	audits := 0
	for _, a := range w.Store.Rows("public.audit_logs") {
		if strings.HasPrefix(a.Str("action"), "site.arm") || strings.HasPrefix(a.Str("action"), "site.disarm") {
			audits++
		}
	}
	if audits < 2 {
		t.Fatalf("arm changes not audited (%d)", audits)
	}
	if len(w.Bus.BySubjectPrefix("wm.cmd.emergency."+w.TenantA)) == 0 {
		t.Fatal("arm must publish the emergency arm payload")
	}
	back, err := w.App.PutArmState(ctx, app.Req{ID: w.SiteA1, Body: map[string]any{"action": "schedule"}})
	if err != nil || back.Str("state") != "schedule" {
		t.Fatalf("schedule: %v %+v", err, back)
	}
	st, err := w.App.StreamState(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := st["arm_states"].([]any); !ok {
		t.Fatalf("stream state %+v", st)
	}
}

func TestV121_StreamStateListsArmOverrides(t *testing.T) {
	w := testkit.New(t)
	if _, err := w.App.PutArmState(w.Ctx(w.OwnerA), app.Req{ID: w.SiteA2, Body: map[string]any{"action": "arm"}}); err != nil {
		t.Fatal(err)
	}
	st, err := w.App.StreamState(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	arms := st["arm_states"].([]any)
	if len(arms) != 1 || arms[0].(map[string]any)["site_id"] != w.SiteA2 {
		t.Fatalf("arm states %+v", arms)
	}
}

// Gap 1: stream-gateway's wm.event.deterrence result is recorded once.
func TestV121_DeterrenceResultRecorded(t *testing.T) {
	w := testkit.New(t)
	outID := ids.NewV4()
	w.Insert(tables.DeterrenceOutputs, ports.Row{"id": outID, "tenant_id": w.TenantA, "site_id": w.SiteA1, "recorder_id": w.RecorderA1, "name": "Siren", "kind": "dvr_alarm_out",
		"channel": 1, "status": "unknown"})
	res, err := w.App.TriggerDeterrence(w.Ctx(w.OwnerA), app.Req{ID: outID, Body: map[string]any{"reason": "test", "duration_s": 5}})
	if err != nil {
		t.Fatal(err)
	}
	cmds := w.Bus.BySubjectPrefix("wm.cmd.deterrence." + w.TenantA)
	if len(cmds) != 1 || cmds[0].Payload["trigger_id"] != res["trigger_id"] {
		t.Fatalf("deterrence command %+v", cmds)
	}
	tid := res["trigger_id"].(string)
	if tr := w.Store.Find1(tables.DeterrenceTriggers, tid); tr.Str("exec_status") != "pending" || tr.Str("source") != "manual" {
		t.Fatalf("trigger %+v", tr)
	}
	msg := map[string]any{"schema_version": 1, "trigger_id": tid, "tenant_id": w.TenantA, "site_id": w.SiteA1, "output_id": outID, "status": "ok", "api": "hikvision_isapi",
		"actions":      []any{map[string]any{"action": "alarm_on", "ok": true, "http_status": 200}, map[string]any{"action": "alarm_off", "ok": true, "http_status": 200}},
		"audio_played": false, "duration_ms": 5012, "shard": 0, "at": w.Clock.Now().UTC().Format(time.RFC3339Nano)}
	if err := w.App.HandleDeterrenceResult(context.Background(), w.TenantA, mustJSON(t, msg)); err != nil {
		t.Fatal(err)
	}
	tr := w.Store.Find1(tables.DeterrenceTriggers, tid)
	if tr.Str("exec_status") != "ok" || tr["executed_at"] == nil {
		t.Fatalf("trigger after result %+v", tr)
	}
	if w.Store.Find1(tables.DeterrenceOutputs, outID).Str("status") != "ok" {
		t.Fatal("output status not updated")
	}
	// replay with a different status is ignored (idempotent)
	msg["status"] = "failed"
	if err := w.App.HandleDeterrenceResult(context.Background(), w.TenantA, mustJSON(t, msg)); err != nil {
		t.Fatal(err)
	}
	if w.Store.Find1(tables.DeterrenceTriggers, tid).Str("exec_status") != "ok" {
		t.Fatal("replay overwrote the result")
	}
	// subject / payload tenant mismatch is permanent
	if err := w.App.HandleDeterrenceResult(context.Background(), w.TenantB, mustJSON(t, msg)); err == nil {
		t.Fatal("tenant mismatch must fail")
	}
}

// Gap 5: platform-wide model config is published on .global with the nil
// tenant id and scope platform.
func TestV121_ModelRolloutPublishesPlatformConfig(t *testing.T) {
	w := testkit.New(t)
	id := ids.NewV4()
	w.Insert(tables.ModelVersions, ports.Row{"id": id, "task": "detector", "name": "yolo", "version": "11n-2026.12", "stage": "shadow"})
	if _, err := w.App.RolloutModel(w.Ctx(w.SuperAdmin), app.Req{ID: id, Body: map[string]any{"stage": "ga"}}); err != nil {
		t.Fatal(err)
	}
	m := w.Bus.BySubjectPrefix("wm.cmd.config.changed.global")
	if len(m) != 1 || m[0].Payload["tenant_id"] != app.PlatformTenantID || m[0].Payload["scope"] != "platform" {
		t.Fatalf("platform config %+v", m)
	}
}

func toSlice(v any) []any { s, _ := v.([]any); return s }
