package app_test

import (
	"context"
	"io"
	"strings"
	"testing"
	"time"

	"github.com/watchman/gateway/internal/adapters/whatsapp"
	"github.com/watchman/gateway/internal/app"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
	"github.com/watchman/gateway/internal/testkit"
)

func ingestT(t *testing.T, w *testkit.World, tenant string, ev map[string]any) app.IngestOutcome {
	t.Helper()
	out, err := w.App.IngestEvent(context.Background(), tenant, mustJSON(t, ev))
	if err != nil {
		t.Fatalf("ingest: %v", err)
	}
	return out
}

// R3: events whose verification was rejected are stored but never alert.
func TestR3_RejectedEventsNeverAlert(t *testing.T) {
	w := testkit.New(t)
	ev := w.EventJSON(w.TenantA, w.SiteA1, w.CamA1, testkit.RuleIntrude, "critical", testkit.Now, map[string]any{
		"verification": map[string]any{"status": "rejected", "provider": "vertex-gemini", "reason": "shadow"}})
	out := ingestT(t, w, w.TenantA, ev)
	if out.AlertID != "" || len(w.Bus.BySubjectPrefix("wm.alert.raise.")) != 0 {
		t.Fatal("rejected event must not alert, even when critical")
	}
	if n := len(w.Store.Rows("public.events")); n != 1 {
		t.Fatalf("rejected event must still be stored for training, got %d", n)
	}
}

// R3/A01: unverified (all verifiers failed) alerts only when severity >= high, with the title prefix.
func TestR3_UnverifiedOnlyHighWithPrefix(t *testing.T) {
	w := testkit.New(t)
	low := w.EventJSON(w.TenantA, w.SiteA1, w.CamA1, testkit.RuleTray, "medium", testkit.Now, map[string]any{"verification": map[string]any{"status": "unverified"}})
	if out := ingestT(t, w, w.TenantA, low); out.AlertID != "" {
		t.Fatal("unverified medium must not alert")
	}
	hi := w.EventJSON(w.TenantA, w.SiteA1, w.CamA1, testkit.RuleIntrude, "critical", testkit.Now.Add(time.Second), map[string]any{"verification": map[string]any{"status": "unverified"}})
	if out := ingestT(t, w, w.TenantA, hi); out.AlertID == "" {
		t.Fatal("unverified critical must alert")
	}
	msgs := w.Bus.BySubjectPrefix("wm.alert.raise.")
	title := msgs[0].Payload["title"].(map[string]any)
	if !strings.HasPrefix(title["en"].(string), app.UnverifiedPrefixEn) || !strings.HasPrefix(title["ta"].(string), app.UnverifiedPrefixTa) {
		t.Fatalf("missing Unverified prefix: %v", title)
	}
	if msgs[0].Payload["flags"].(map[string]any)["unverified"] != true {
		t.Fatal("flags.unverified must be set")
	}
	for _, r := range msgs[0].Payload["recipients"].([]any) {
		if _, ok := r.(map[string]any)["push_token"]; ok {
			t.Fatal("R3: push_token must not be carried in alert.raise")
		}
	}
}

// R3: manual resolve and auto-resolve publish alert.ack action=resolve and record an alert_acks row.
func TestR3_ResolveActionPublishedAndRecorded(t *testing.T) {
	w := testkit.New(t)
	ev := w.EventJSON(w.TenantA, w.SiteA1, w.CamA1, testkit.RuleIntrude, "critical", testkit.Now, nil)
	out := ingestT(t, w, w.TenantA, ev)
	if _, err := w.App.ResolveAlert(w.Ctx(w.OwnerA), out.AlertID, "handled"); err != nil {
		t.Fatal(err)
	}
	acks := w.Bus.BySubjectPrefix("wm.alert.ack.")
	if len(acks) != 1 || acks[0].Payload["action"] != "resolve" || acks[0].Payload["via"] != "web" || acks[0].Payload["user_id"] != w.OwnerA {
		t.Fatalf("resolve ack: %+v", acks)
	}
	rows := w.Store.Rows("public.alert_acks")
	if len(rows) != 1 || rows[0].Str("action") != "resolve" {
		t.Fatalf("alert_acks: %+v", rows)
	}
	if v := metricValue(t, w, "wm_alert_feedback_total", map[string]string{"action": "resolve", "via": "web"}); v != 1 {
		t.Fatalf("wm_alert_feedback_total = %v", v)
	}
	// auto-resolve (site back online) uses via=system and the nil user
	health(t, w, w.CamA1, w.SiteA1, "online")
	health(t, w, w.CamA2, w.SiteA1, "online")
	health(t, w, w.CamA1, w.SiteA1, "unreachable")
	health(t, w, w.CamA2, w.SiteA1, "unreachable")
	w.Clock.Advance(2*time.Minute + time.Second)
	health(t, w, w.CamA1, w.SiteA1, "unreachable")
	w.Bus.Reset()
	health(t, w, w.CamA1, w.SiteA1, "online")
	health(t, w, w.CamA2, w.SiteA1, "online")
	var sys []ports.Row
	for _, m := range w.Bus.BySubjectPrefix("wm.alert.ack.") {
		if m.Payload["via"] == "system" && m.Payload["action"] == "resolve" && m.Payload["user_id"] == app.SystemUserID {
			sys = append(sys, m.Payload)
		}
	}
	if len(sys) == 0 {
		t.Fatal("auto-resolve must publish action=resolve via=system")
	}
}

// R3/R8: delivery receipts store suppressed/opted_out and observe the latency histogram.
func TestR3_R8_DeliveryStatusesAndLatency(t *testing.T) {
	w := testkit.New(t)
	out := ingestT(t, w, w.TenantA, w.EventJSON(w.TenantA, w.SiteA1, w.CamA1, testkit.RuleIntrude, "critical", testkit.Now, nil))
	send := func(status, ch string, at time.Time) {
		t.Helper()
		d := map[string]any{"schema_version": 1, "tenant_id": w.TenantA, "alert_id": out.AlertID, "recipient_user_id": w.OwnerA, "channel": ch,
			"status": status, "at": at.Format(time.RFC3339Nano), "attempt": 1}
		if err := w.App.HandleDelivery(context.Background(), w.TenantA, mustJSON(t, d)); err != nil {
			t.Fatal(err)
		}
	}
	send("suppressed", "sms", testkit.Now.Add(time.Second))
	send("delivered", "whatsapp", testkit.Now.Add(12*time.Second))
	var statuses []string
	for _, r := range w.Store.Rows("public.alert_deliveries") {
		statuses = append(statuses, r.Str("status"))
	}
	if strings.Join(statuses, ",") != "suppressed,delivered" {
		t.Fatalf("statuses %v", statuses)
	}
	if n := metricValue(t, w, "wm_alert_delivery_latency_seconds", map[string]string{"severity": "critical", "channel": "whatsapp"}); n != 1 {
		t.Fatalf("latency observations %v", n)
	}
	// opted_out marks the recipient
	send("opted_out", "whatsapp", testkit.Now.Add(20*time.Second))
	prof := w.Store.Find1(tables.Profiles, w.OwnerA)
	if prof["whatsapp_opted_out_at"] == nil {
		t.Fatal("opted_out receipt must mark the profile")
	}
}

func plate(w *testkit.World, plate, dir string, at time.Time) map[string]any {
	attrs := map[string]any{"plate": plate, "plate_confidence": 0.93}
	if dir != "" {
		attrs["direction"] = dir
	}
	return w.EventJSON(w.TenantB, w.SiteB1, w.CamB1, app.RulePlateSeen, "info", at, map[string]any{"attributes": attrs})
}

// R9: the gateway pairs raw plate sightings into vehicles_seen visits.
func TestR9_PlateSightingsPairedIntoVisits(t *testing.T) {
	w := testkit.New(t)
	ingestT(t, w, w.TenantB, plate(w, "TN01AB1234", "entry", testkit.Now))
	ingestT(t, w, w.TenantB, plate(w, "TN01AB1234", "", testkit.Now.Add(30*time.Second))) // debounce (same pass)
	if n := len(w.Store.Rows("public.vehicles_seen")); n != 1 {
		t.Fatalf("debounced sighting created a visit: %d", n)
	}
	ingestT(t, w, w.TenantB, plate(w, "TN01AB1234", "", testkit.Now.Add(time.Hour))) // undirected: closes the open visit
	v := w.Store.Rows("public.vehicles_seen")
	if len(v) != 1 || v[0].Str("status") != "exited" || v[0].Time("exit_at") == nil {
		t.Fatalf("visit not closed: %+v", v)
	}
	ev := w.Store.Rows("public.events")
	if ev[0].Str("rule_id") != app.RulePlateSeen || ev[0].Map("attributes")["source_rule_id"] != app.RulePlateSeen {
		t.Fatalf("plate_seen must persist under logistics.gate.plate_seen: %+v", ev[0])
	}
	// exit without entry (alias rule id logistics.gate.vehicle_movement)
	mv := plate(w, "KA05XY9999", "exit", testkit.Now.Add(2*time.Hour))
	mv["rule_id"] = app.RuleVehicleMovement
	ingestT(t, w, w.TenantB, mv)
	found := false
	for _, r := range w.Store.Rows("public.vehicles_seen") {
		if r.Str("plate") == "KA05XY9999" && r.Str("status") == "exit_only" {
			found = true
		}
	}
	if !found {
		t.Fatal("exit without entry must be recorded as exit_only")
	}
	// low confidence is ignored
	low := plate(w, "TN09ZZ0001", "entry", testkit.Now.Add(3*time.Hour))
	low["attributes"].(map[string]any)["plate_confidence"] = 0.2
	_, _, _ = w.Store.Insert(context.Background(), tables.RuleConfigs, ports.Row{"tenant_id": w.TenantB, "rule_id": app.RuleANPR, "enabled": true, "thresholds": map[string]any{"min_plate_confidence": 0.7}}, ports.InsertOpts{})
	ingestT(t, w, w.TenantB, low)
	for _, r := range w.Store.Rows("public.vehicles_seen") {
		if r.Str("plate") == "TN09ZZ0001" {
			t.Fatal("low-confidence plate must be ignored")
		}
	}
}

// R9: detention alert on exit beyond the limit, and from the sweeper for vehicles still on site.
func TestR9_DetentionAlerts(t *testing.T) {
	w := testkit.New(t)
	ingestT(t, w, w.TenantB, plate(w, "TN22CC4444", "entry", testkit.Now))
	w.Clock.Advance(5 * time.Hour)
	ingestT(t, w, w.TenantB, plate(w, "TN22CC4444", "exit", testkit.Now.Add(5*time.Hour)))
	var det []ports.Row
	for _, m := range w.Bus.BySubjectPrefix("wm.alert.raise.") {
		if m.Payload["rule_id"] == app.RuleDetention {
			det = append(det, m.Payload)
		}
	}
	if len(det) != 1 || !strings.Contains(det[0]["body"].(map[string]any)["en"].(string), "TN22CC4444") {
		t.Fatalf("detention on exit: %+v", det)
	}
	// still on site: sweeper alerts once
	ingestT(t, w, w.TenantB, plate(w, "TN33DD5555", "entry", w.Clock.Now()))
	w.Clock.Advance(4*time.Hour + time.Minute)
	if _, err := w.App.SweepVehicleVisits(context.Background()); err != nil {
		t.Fatal(err)
	}
	if _, err := w.App.SweepVehicleVisits(context.Background()); err != nil {
		t.Fatal(err)
	}
	n := 0
	for _, m := range w.Bus.BySubjectPrefix("wm.alert.raise.") {
		if m.Payload["rule_id"] == app.RuleDetention {
			n++
		}
	}
	if n != 2 {
		t.Fatalf("expected one sweeper detention alert (total 2), got %d", n)
	}
	// beyond the pairing window the visit becomes unpaired
	w.Clock.Advance(80 * time.Hour)
	if _, err := w.App.SweepVehicleVisits(context.Background()); err != nil {
		t.Fatal(err)
	}
	for _, r := range w.Store.Rows("public.vehicles_seen") {
		if r.Str("plate") == "TN33DD5555" && r.Str("status") != "unpaired" {
			t.Fatalf("stale visit must be unpaired: %s", r.Str("status"))
		}
	}
}

// R9/V07: stream-gateway pts_drift_ms is persisted into recorders.clock_offset_ms.
func TestV07_PtsDriftPersistedToRecorder(t *testing.T) {
	w := testkit.New(t)
	msg := map[string]any{"schema_version": 1, "tenant_id": w.TenantA, "site_id": w.SiteA1, "camera_id": w.CamA1, "status": "online", "fps_in": 10, "bitrate_kbps": 900,
		"consecutive_failures": 0, "at": w.Clock.Now().Format(time.RFC3339Nano), "pts_drift_ms": -4200, "degrade_level": 0}
	if _, err := w.App.HandleCameraHealth(context.Background(), w.TenantA, mustJSON(t, msg)); err != nil {
		t.Fatal(err)
	}
	if got := w.Store.Find1(tables.Recorders, w.RecorderA1).Int("clock_offset_ms"); got != -4200 {
		t.Fatalf("clock_offset_ms = %d", got)
	}
	// jitter below the threshold does not rewrite the recorder
	msg["pts_drift_ms"], msg["at"] = -4150, w.Clock.Now().Add(time.Second).Format(time.RFC3339Nano)
	if _, err := w.App.HandleCameraHealth(context.Background(), w.TenantA, mustJSON(t, msg)); err != nil {
		t.Fatal(err)
	}
	if got := w.Store.Find1(tables.Recorders, w.RecorderA1).Int("clock_offset_ms"); got != -4200 {
		t.Fatalf("jitter rewrote clock_offset_ms: %d", got)
	}
}

// R2: emergency payload carries emergency_id, scope object and source (validated on cleanup).
func TestR2_EmergencyPayloadShape(t *testing.T) {
	w := testkit.New(t)
	if _, err := w.App.TriggerEmergency(w.Ctx(w.OwnerA), app.EmergencyRequest{Action: "mute", Scope: "site", TenantID: w.TenantA, SiteID: w.SiteA1, Reason: "festival", Source: "mobile"}); err != nil {
		t.Fatal(err)
	}
	m := w.Bus.BySubjectPrefix("wm.cmd.emergency." + w.TenantA)
	if len(m) != 1 {
		t.Fatal("no emergency command")
	}
	p := m[0].Payload
	sc := p["scope"].(map[string]any)
	if p["emergency_id"] == "" || sc["type"] != "site" || sc["site_id"] != w.SiteA1 || p["source"] != "mobile" || p["until"] == nil {
		t.Fatalf("payload %+v", p)
	}
}

// metricValue returns a counter value or histogram sample count from the app registry.
func metricValue(t *testing.T, w *testkit.World, name string, labels map[string]string) float64 {
	t.Helper()
	mfs, err := w.App.Metrics.Registry.Gather()
	if err != nil {
		t.Fatal(err)
	}
	for _, mf := range mfs {
		if mf.GetName() != name {
			continue
		}
	next:
		for _, m := range mf.GetMetric() {
			got := map[string]string{}
			for _, lp := range m.GetLabel() {
				got[lp.GetName()] = lp.GetValue()
			}
			for k, v := range labels {
				if got[k] != v {
					continue next
				}
			}
			if m.GetCounter() != nil {
				return m.GetCounter().GetValue()
			}
			if m.GetHistogram() != nil {
				return float64(m.GetHistogram().GetSampleCount())
			}
		}
	}
	return 0
}

// R4: inbound media is bound to its tenant; chat.inbound carries audio_mime / interactive_id.
func TestR4_InboundMediaOwnerAndChatFields(t *testing.T) {
	w := testkit.New(t)
	msgs := []whatsapp.Message{
		{WAMessageID: "wamid.v1", FromE164: "+919800000013", Type: "audio", AudioMediaID: "MEDIA77", AudioMime: "audio/ogg; codecs=opus", Timestamp: testkit.Now},
		{WAMessageID: "wamid.i1", FromE164: "+919800000013", Type: "interactive", InteractiveID: "menu.alerts", Text: "Alerts", Timestamp: testkit.Now},
	}
	res := w.App.HandleWhatsAppInbound(context.Background(), msgs)
	if res[0].Outcome != "chat" || res[1].Outcome != "chat" {
		t.Fatalf("%+v", res)
	}
	in := w.Bus.BySubjectPrefix("wm.chat.inbound." + w.TenantA)
	if len(in) != 2 || in[0].Payload["audio_mime"] != "audio/ogg; codecs=opus" || in[1].Payload["interactive_id"] != "menu.alerts" || in[1].Payload["type"] != "interactive" {
		t.Fatalf("chat.inbound: %+v", in)
	}
	w.App.Media = stubMedia{}
	if _, err := w.App.FetchInboundMedia(context.Background(), w.TenantA, "MEDIA77"); err != nil {
		t.Fatalf("owner tenant fetch: %v", err)
	}
	if _, err := w.App.FetchInboundMedia(context.Background(), w.TenantB, "MEDIA77"); statusOf(err) != 404 {
		t.Fatalf("other tenant must get 404: %v", err)
	}
}

type stubMedia struct{}

func (stubMedia) FetchMedia(context.Context, string) (io.ReadCloser, string, int64, error) {
	return io.NopCloser(strings.NewReader("x")), "audio/ogg", 1, nil
}

// A catalog without logistics.gate.plate_seen (database not yet migrated)
// still stores sightings under the legacy ANPR rule and pairs them.
func TestR9_PlateSeenFallsBackToLegacyANPRRule(t *testing.T) {
	w := testkit.New(t)
	if _, err := w.Store.Delete(context.Background(), tables.RuleDefinitions, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: app.RulePlateSeen}}}, false); err != nil {
		t.Fatal(err)
	}
	mv := plate(w, "TN07AA0007", "entry", testkit.Now)
	mv["rule_id"] = app.RuleVehicleMovement
	ingestT(t, w, w.TenantB, mv)
	ev := w.Store.Rows("public.events")
	if len(ev) != 1 || ev[0].Str("rule_id") != app.RuleANPR || ev[0].Map("attributes")["source_rule_id"] != app.RuleVehicleMovement {
		t.Fatalf("%+v", ev)
	}
	if n := len(w.Store.Rows("public.vehicles_seen")); n != 1 {
		t.Fatalf("visit expected, got %d", n)
	}
}

// Emergency scope "camera": persisted with camera_id (+ its site), published
// as scope {type:"camera", camera_id}, and only that camera is muted.
func TestEmergencyCameraScope(t *testing.T) {
	if !tables.EmergencyStates.Has("camera_id") {
		t.Skip("emergency_states.camera_id not in the migrated schema yet (run make gen-tables)")
	}
	w := testkit.New(t)
	ctx := w.Ctx(w.OwnerA)
	st, err := w.App.TriggerEmergencyJSON(ctx, []byte(`{"action":"mute","scope":"camera","tenant_id":"`+w.TenantA+`","camera_id":"`+w.CamA1+`","reason":"lens cleaning"}`), "mobile")
	if err != nil {
		t.Fatal(err)
	}
	if st.Str("camera_id") != w.CamA1 || st.Str("site_id") != w.SiteA1 || st.Str("scope") != "camera" {
		t.Fatalf("row %+v", st)
	}
	m := w.Bus.BySubjectPrefix("wm.cmd.emergency." + w.TenantA)
	sc := m[len(m)-1].Payload["scope"].(map[string]any)
	if sc["type"] != "camera" || sc["camera_id"] != w.CamA1 || sc["site_id"] != w.SiteA1 {
		t.Fatalf("scope %+v", sc)
	}
	if out := ingest(t, w, w.EventJSON(w.TenantA, w.SiteA1, w.CamA1, testkit.RuleTray, "medium", testkit.Now, nil)); out.Decision.Reason != "emergency_mute" {
		t.Fatalf("camera must be muted: %+v", out.Decision)
	}
	if out := ingest(t, w, w.EventJSON(w.TenantA, w.SiteA1, w.CamA2, testkit.RuleTray, "medium", testkit.Now, nil)); out.Decision.Reason == "emergency_mute" {
		t.Fatal("other cameras of the site must not be muted")
	}
	view := w.App.EmergencyView(ctx, st)
	if view["camera_id"] != w.CamA1 || view["scope"].(map[string]any)["camera_id"] != w.CamA1 {
		t.Fatalf("view %+v", view)
	}
	// validation: camera of another tenant, missing camera_id, camera_id on site scope
	for _, body := range []string{
		`{"action":"mute","scope":"camera","tenant_id":"` + w.TenantA + `","camera_id":"` + w.CamB1 + `","reason":"cross tenant"}`,
		`{"action":"mute","scope":"camera","tenant_id":"` + w.TenantA + `","reason":"no camera"}`,
		`{"action":"mute","scope":"site","tenant_id":"` + w.TenantA + `","site_id":"` + w.SiteA1 + `","camera_id":"` + w.CamA1 + `","reason":"mixed"}`,
	} {
		if _, err := w.App.TriggerEmergencyJSON(ctx, []byte(body), "web"); err == nil {
			t.Fatalf("must be rejected: %s", body)
		}
	}
}

// PUT /notification-settings persists notification_policies.min_push_severity.
func TestMinPushSeverityPersisted(t *testing.T) {
	if !tables.NotificationPolicies.Has("min_push_severity") {
		t.Skip("notification_policies.min_push_severity not in the migrated schema yet (run make gen-tables)")
	}
	w := testkit.New(t)
	ctx := w.Ctx(w.ViewerA)
	out, err := w.App.UpdateNotificationSettings(ctx, w.TenantA, []byte(`{"min_push_severity":"high"}`))
	if err != nil {
		t.Fatal(err)
	}
	if out["min_push_severity"] != "high" {
		t.Fatalf("%v", out["min_push_severity"])
	}
	found := false
	for _, r := range w.Store.Rows("public.notification_policies") {
		if r.Str("user_id") == w.ViewerA && r.Str("min_push_severity") == "high" {
			found = true
		}
	}
	if !found {
		t.Fatal("min_push_severity not stored on the user's policy")
	}
	if _, err := w.App.UpdateNotificationSettings(ctx, w.TenantA, []byte(`{"min_push_severity":"urgent"}`)); err == nil {
		t.Fatal("unknown severity must be rejected")
	}
}
