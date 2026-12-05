package engine_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/santhosh-tekuri/jsonschema/v6"

	"github.com/watchman/notifier/internal/adapters/memory"
	"github.com/watchman/notifier/internal/engine"
	"github.com/watchman/notifier/internal/platform/clock"
	"github.com/watchman/notifier/internal/platform/telemetry"
	"github.com/watchman/notifier/internal/ports"
)

const (
	a2     = "01938c4e-0000-7000-8000-000000000002"
	a3     = "01938c4e-0000-7000-8000-000000000003"
	a4     = "01938c4e-0000-7000-8000-000000000004"
	cam1   = "66666666-6666-4666-8666-666666666666"
	evt1   = "77777777-7777-4777-8777-777777777777"
	ownerP = "+919800000010"
)

type backlogOpts struct {
	cfg engine.Config
	cmd *memory.Commands
	tc  *memory.Transcoder
}

func newBacklogRig(t *testing.T, o backlogOpts) *rig {
	t.Helper()
	clk := clock.NewFake(t0)
	prov := &memory.Providers{}
	r := &rig{clk: clk, prov: prov, bus: &memory.Bus{}, jobs: memory.NewJobs(clk.Now), st: memory.NewState(clk.Now), dir: &memory.Directory{}}
	e := engine.Engine{Jobs: r.jobs, State: r.st, Dir: r.dir, WA: prov, SMS: memory.SMSPort{P: prov}, Voice: memory.VoicePort{P: prov},
		Push: memory.PushPort{P: prov}, Media: memory.Media{}, Pub: r.bus, Clock: clk, Log: slog.New(slog.NewTextHandler(io.Discard, nil)),
		Metrics: telemetry.NewMetrics("wm_test"), Cfg: o.cfg}
	if o.cmd != nil {
		e.Cmd = o.cmd
	}
	if o.tc != nil {
		e.Transcoder = o.tc
	}
	r.e = engine.New(e)
	return r
}

func openSession(t *testing.T, r *rig, phone string) {
	t.Helper()
	in, _ := json.Marshal(map[string]any{"tenant_id": tenant, "phone_e164": phone, "received_at": r.clk.Now().Add(-time.Minute).Format(time.RFC3339)})
	if err := r.e.HandleChatInbound(context.Background(), in); err != nil {
		t.Fatal(err)
	}
}

func withRule(rule string) func(map[string]any) {
	return func(m map[string]any) { m["rule_id"] = rule }
}

func withCreated(at time.Time) func(map[string]any) {
	return func(m map[string]any) { m["created_at"] = at.Format(time.RFC3339Nano) }
}

func withEvent(m map[string]any) {
	m["event_id"] = evt1
	m["camera_id"] = cam1
}

func busPayloads(t *testing.T, r *rig, prefix string) []map[string]any {
	t.Helper()
	var out []map[string]any
	for _, m := range r.bus.Messages {
		if strings.HasPrefix(m.Subject, prefix) {
			var v map[string]any
			if err := json.Unmarshal(m.Raw, &v); err != nil {
				t.Fatal(err)
			}
			out = append(out, v)
		}
	}
	return out
}

func additionSchema(t *testing.T, rel string) *jsonschema.Schema {
	t.Helper()
	b, err := os.ReadFile("../../../../contracts/additions/schemas/" + rel)
	if err != nil {
		t.Fatalf("contract schema missing: %v", err)
	}
	doc, err := jsonschema.UnmarshalJSON(strings.NewReader(string(b)))
	if err != nil {
		t.Fatal(err)
	}
	c := jsonschema.NewCompiler()
	c.AssertFormat()
	if err := c.AddResource("mem://"+rel, doc); err != nil {
		t.Fatal(err)
	}
	s, err := c.Compile("mem://" + rel)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func validateAgainst(t *testing.T, s *jsonschema.Schema, v map[string]any) {
	t.Helper()
	b, _ := json.Marshal(v)
	doc, _ := jsonschema.UnmarshalJSON(strings.NewReader(string(b)))
	if err := s.Validate(doc); err != nil {
		t.Fatalf("payload violates contract: %v\n%s", err, b)
	}
}

func sentTo(r *rig, phone string) []memory.Sent {
	var out []memory.Sent
	for _, s := range r.prov.ByChannel("whatsapp") {
		if s.To == phone {
			out = append(out, s)
		}
	}
	return out
}

// ---------------------------------------------------------------------------
// BL-06

func TestBL06_IncidentGroupsAlertsAndOneAckAcknowledgesAll(t *testing.T) {
	r := newBacklogRig(t, backlogOpts{cfg: engine.Config{IncidentWindow: 3 * time.Minute}})
	ctx := context.Background()
	if err := r.e.HandleRaise(ctx, alert(a1, "high")); err != nil {
		t.Fatal(err)
	}
	r.tick(t)
	first := sentTo(r, ownerP)
	if len(first) != 1 || first[0].Template == nil {
		t.Fatalf("primary alert must go out as a template: %+v", first)
	}
	r.clk.Advance(30 * time.Second)
	if err := r.e.HandleRaise(ctx, alert(a2, "high", withCreated(r.clk.Now()))); err != nil {
		t.Fatal(err)
	}
	if _, ok, _ := r.jobs.Get(ctx, "a2-never"); ok {
		t.Fatal("unexpected")
	}
	r.tick(t)
	got := sentTo(r, ownerP)
	if len(got) != 2 {
		t.Fatalf("grouped alert must produce exactly one threaded update: %+v", got)
	}
	upd := got[1]
	if upd.Template == nil || upd.Template.Name != "wm_incident_update_v1" || upd.ReplyTo != "whatsapp-1" {
		t.Fatalf("update must use wm_incident_update_v1 threaded under the first message: %+v", upd)
	}
	if upd.Template.Buttons[0].ID != "ACK:"+a1 {
		t.Fatalf("update ack must acknowledge the incident's primary alert: %+v", upd.Template.Buttons)
	}
	// a third alert 10 s later is rate-limited (60 s gap)
	r.clk.Advance(10 * time.Second)
	_ = r.e.HandleRaise(ctx, alert(a3, "medium", withCreated(r.clk.Now())))
	r.tick(t)
	if n := len(sentTo(r, ownerP)); n != 2 {
		t.Fatalf("updates are coalesced within the min gap: %d", n)
	}
	r.clk.Advance(51 * time.Second)
	r.tick(t)
	if n := len(sentTo(r, ownerP)); n != 3 {
		t.Fatalf("coalesced update after the gap: %d", n)
	}
	// one ack acknowledges everything and stops all escalation
	if err := r.e.HandleAck(ctx, ack(a1, "ack", "whatsapp")); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{a1, a2, a3} {
		if ok, _ := r.st.Acked(ctx, id); !ok {
			t.Fatalf("%s must be acknowledged through the incident", id)
		}
	}
	r.clk.Advance(20 * time.Minute)
	r.tick(t)
	if n := len(r.prov.ByChannel("whatsapp")); n != 3 {
		t.Fatalf("no escalation after the incident ack: %+v", r.prov.Sent)
	}
	if n := len(r.prov.ByChannel("voice")); n != 0 {
		t.Fatalf("no voice escalation after the incident ack")
	}
	incs := busPayloads(t, r, "wm.alert.incident."+tenant)
	if len(incs) < 3 || incs[0]["status"] != "opened" || incs[len(incs)-1]["status"] != "acknowledged" {
		t.Fatalf("incident lifecycle events: %+v", incs)
	}
	s := additionSchema(t, "notifier/alert.incident.json")
	for _, p := range incs {
		validateAgainst(t, s, p)
	}
	if ids, _ := incs[len(incs)-1]["alert_ids"].([]any); len(ids) != 3 {
		t.Fatalf("acknowledged incident lists all alerts: %+v", incs[len(incs)-1])
	}
}

func TestBL06_SeverityUpgradeIsDeliveredInThread(t *testing.T) {
	r := newBacklogRig(t, backlogOpts{cfg: engine.Config{IncidentWindow: 3 * time.Minute}})
	ctx := context.Background()
	openSession(t, r, ownerP)
	_ = r.e.HandleRaise(ctx, alert(a1, "medium"))
	r.tick(t)
	r.clk.Advance(20 * time.Second)
	_ = r.e.HandleRaise(ctx, alert(a2, "critical", withCreated(r.clk.Now())))
	r.tick(t)
	got := sentTo(r, ownerP)
	if len(got) != 2 || got[1].Kind != "buttons" || got[1].ReplyTo != "whatsapp-1" {
		t.Fatalf("a severity upgrade is a full alert threaded under the incident: %+v", got)
	}
}

func TestBL06_PanicAndOtherFamiliesAreNotGrouped(t *testing.T) {
	r := newBacklogRig(t, backlogOpts{cfg: engine.Config{IncidentWindow: 3 * time.Minute}})
	ctx := context.Background()
	_ = r.e.HandleRaise(ctx, alert(a1, "high"))
	_ = r.e.HandleRaise(ctx, alert(a2, "high", withRule("jewellery.safety.fire_smoke")))
	_ = r.e.HandleRaise(ctx, alert(a3, "high", func(m map[string]any) { m["flags"] = map[string]any{"panic": true} }))
	r.tick(t)
	if n := len(sentTo(r, ownerP)); n != 3 {
		t.Fatalf("fire (other family) and panic alerts are delivered on their own: %+v", r.prov.Sent)
	}
}

// ---------------------------------------------------------------------------
// BL-05

func TestBL05_FalseAlarmAckPublishesFeedback(t *testing.T) {
	r := newBacklogRig(t, backlogOpts{})
	ctx := context.Background()
	_ = r.e.HandleRaise(ctx, alert(a1, "high", withEvent))
	if err := r.e.HandleAck(ctx, ack(a1, "false_alarm", "whatsapp")); err != nil {
		t.Fatal(err)
	}
	_ = r.e.HandleAck(ctx, ack(a1, "false_alarm", "whatsapp")) // redelivery: same feedback_id
	fb := busPayloads(t, r, "wm.event.feedback."+tenant)
	if len(fb) != 2 || fb[0]["feedback_id"] != fb[1]["feedback_id"] {
		t.Fatalf("feedback ids must be deterministic: %+v", fb)
	}
	p := fb[0]
	if p["label"] != "false_alarm" || p["source"] != "alert_ack" || p["camera_id"] != cam1 || p["event_id"] != evt1 || p["rule_id"] != "jewellery.security.after_hours_intrusion" || p["suppressible"] != true {
		t.Fatalf("feedback carries the alert context: %+v", p)
	}
	validateAgainst(t, additionSchema(t, "ai-brain/event.feedback.json"), p)
	// plain acks are not feedback
	_ = r.e.HandleRaise(ctx, alert(a2, "high"))
	_ = r.e.HandleAck(ctx, ack(a2, "ack", "whatsapp"))
	if n := len(busPayloads(t, r, "wm.event.feedback.")); n != 2 {
		t.Fatalf("ack is not labelled feedback: %d", n)
	}
}

func TestBL05_LifeSafetyFeedbackIsNotSuppressible(t *testing.T) {
	r := newBacklogRig(t, backlogOpts{})
	ctx := context.Background()
	_ = r.e.HandleRaise(ctx, alert(a1, "critical", withRule("jewellery.safety.fire_smoke")))
	_ = r.e.HandleAck(ctx, ack(a1, "false_alarm", "whatsapp"))
	fb := busPayloads(t, r, "wm.event.feedback.")
	if len(fb) != 1 || fb[0]["suppressible"] != false {
		t.Fatalf("life-safety feedback must never train a suppression: %+v", fb)
	}
}

// ---------------------------------------------------------------------------
// BL-03

func clipReady(key string, mut ...func(map[string]any)) []byte {
	m := map[string]any{"schema_version": 1, "request_id": "88888888-8888-4888-8888-888888888888", "tenant_id": tenant, "camera_id": cam1,
		"event_id": evt1, "status": "ok", "storage_bucket": "clips", "storage_key": key, "duration_s": 12.5,
		"size_bytes": 2400000, "sha256": strings.Repeat("ab", 32)}
	for _, f := range mut {
		f(m)
	}
	b, _ := json.Marshal(m)
	return b
}

func TestBL03_ClipDeliveredAsVideoInSession(t *testing.T) {
	tc := &memory.Transcoder{Out: []byte("mp4")}
	r := newBacklogRig(t, backlogOpts{tc: tc})
	ctx := context.Background()
	openSession(t, r, ownerP)
	_ = r.e.HandleRaise(ctx, alert(a1, "high", withEvent))
	r.tick(t)
	if err := r.e.HandleClipReady(ctx, clipReady(tenant+"/clips/c1.mp4")); err != nil {
		t.Fatal(err)
	}
	_ = r.e.HandleClipReady(ctx, clipReady(tenant+"/clips/c1.mp4")) // redelivery
	r.tick(t)
	got := sentTo(r, ownerP)
	if len(got) != 2 || got[1].Kind != "video" || tc.Calls != 1 {
		t.Fatalf("clip must be transcoded once and sent as a video: %+v calls=%d", got, tc.Calls)
	}
	if !strings.Contains(got[1].Text, "வீடியோ") || !strings.Contains(got[1].Text, "Clip:") {
		t.Fatalf("caption must be bilingual: %q", got[1].Text)
	}
	if n := len(r.prov.ByChannel("whatsapp")); n != 2 {
		t.Fatalf("only level-0 recipients get the clip: %d", n)
	}
}

func TestBL03_ClipOutsideSessionUsesVideoTemplate(t *testing.T) {
	r := newBacklogRig(t, backlogOpts{tc: &memory.Transcoder{Out: []byte("mp4")}})
	ctx := context.Background()
	_ = r.e.HandleRaise(ctx, alert(a1, "high", withEvent))
	r.tick(t)
	_ = r.e.HandleClipReady(ctx, clipReady(tenant+"/clips/c1.mp4"))
	r.tick(t)
	got := sentTo(r, ownerP)
	last := got[len(got)-1]
	if last.Template == nil || last.Template.Name != "wm_clip_v1" || last.Template.HeaderType != "video" {
		t.Fatalf("outside the window: wm_clip_v1 with a video header: %+v", last)
	}
}

func TestBL03_ClipFallsBackToSnapshotThenLink(t *testing.T) {
	ctx := context.Background()
	// no transcoder and a non-mp4 source → snapshot image
	r := newBacklogRig(t, backlogOpts{})
	openSession(t, r, ownerP)
	_ = r.e.HandleRaise(ctx, alert(a1, "high", withEvent))
	r.tick(t)
	_ = r.e.HandleClipReady(ctx, clipReady(tenant+"/clips/c1.mkv"))
	r.tick(t)
	got := sentTo(r, ownerP)
	if got[len(got)-1].Kind != "image" {
		t.Fatalf("fallback 1 is the snapshot image: %+v", got)
	}
	// clip and snapshot both fail → signed link
	r2 := newBacklogRig(t, backlogOpts{})
	openSession(t, r2, ownerP)
	_ = r2.e.HandleRaise(ctx, alert(a1, "high", withEvent, func(m map[string]any) { m["snapshot_url"] = "https://storage.invalid/fail.jpg" }))
	r2.tick(t)
	_ = r2.e.HandleClipReady(ctx, clipReady(tenant+"/clips/fail.mp4"))
	r2.tick(t)
	got = sentTo(r2, ownerP)
	if l := got[len(got)-1]; l.Kind != "text" || !strings.Contains(l.Text, "https://storage.invalid/clips/"+tenant) {
		t.Fatalf("fallback 2 is a signed link: %+v", got)
	}
	// outside the window the link goes as wm_clip_link_v1
	r3 := newBacklogRig(t, backlogOpts{})
	_ = r3.e.HandleRaise(ctx, alert(a1, "high", withEvent))
	r3.tick(t)
	_ = r3.e.HandleClipReady(ctx, clipReady(tenant+"/clips/fail.mp4"))
	r3.tick(t)
	got = sentTo(r3, ownerP)
	if l := got[len(got)-1]; l.Template == nil || l.Template.Name != "wm_clip_link_v1" {
		t.Fatalf("outside the window the link uses wm_clip_link_v1: %+v", got)
	}
}

func TestBL03_ClipSkippedAfterFalseAlarmAndForeignKeys(t *testing.T) {
	r := newBacklogRig(t, backlogOpts{tc: &memory.Transcoder{Out: []byte("mp4")}})
	ctx := context.Background()
	_ = r.e.HandleRaise(ctx, alert(a1, "high", withEvent))
	r.tick(t)
	_ = r.e.HandleAck(ctx, ack(a1, "false_alarm", "whatsapp"))
	_ = r.e.HandleClipReady(ctx, clipReady(tenant+"/clips/c1.mp4"))
	r.tick(t)
	if n := len(sentTo(r, ownerP)); n != 1 {
		t.Fatalf("no clip for a false alarm: %+v", r.prov.Sent)
	}
	err := r.e.HandleClipReady(ctx, clipReady("99999999-9999-4999-8999-999999999999/clips/x.mp4", func(m map[string]any) { m["request_id"] = "88888888-8888-4888-8888-888888888889" }))
	if !errors.Is(err, engine.ErrPermanent) {
		t.Fatalf("a clip outside the tenant prefix is rejected: %v", err)
	}
	if err := r.e.HandleClipReady(ctx, clipReady(tenant+"/x.mp4", func(m map[string]any) { m["status"] = "failed" })); err != nil {
		t.Fatal(err)
	}
}

// ---------------------------------------------------------------------------
// BL-13

func withDeterrence(auto bool) func(map[string]any) {
	return func(m map[string]any) {
		m["deterrence"] = map[string]any{"auto": auto, "output_ids": []string{"relay-1"}, "message_key": "warning_recorded"}
	}
}

func TestBL13_AutoDeterrenceOnlyWhenVerifiedWithCooldown(t *testing.T) {
	cmd := &memory.Commands{}
	r := newBacklogRig(t, backlogOpts{cmd: cmd})
	ctx := context.Background()
	_ = r.e.HandleRaise(ctx, alert(a1, "high", withEvent, withDeterrence(true)))
	r.tick(t)
	if len(cmd.Requests) != 1 || cmd.Requests[0].Trigger != "auto_verified" || cmd.Requests[0].CameraID != cam1 || cmd.Requests[0].MessageKey != "warning_recorded" {
		t.Fatalf("verified high alert triggers deterrence once: %+v", cmd.Requests)
	}
	_ = r.e.HandleRaise(ctx, alert(a2, "high", withDeterrence(true)))
	r.tick(t)
	if len(cmd.Requests) != 1 {
		t.Fatalf("per-site cooldown: %+v", cmd.Requests)
	}
	r.clk.Advance(3 * time.Minute)
	_ = r.e.HandleRaise(ctx, alert(a3, "high", withDeterrence(true), func(m map[string]any) { m["flags"] = map[string]any{"unverified": true} }))
	_ = r.e.HandleRaise(ctx, alert(a4, "medium", withDeterrence(true)))
	r.tick(t)
	if len(cmd.Requests) != 1 {
		t.Fatalf("never for unverified or below-high alerts: %+v", cmd.Requests)
	}
}

func TestBL13_FalseAlarmCancelsPendingDeterrence(t *testing.T) {
	cmd := &memory.Commands{}
	r := newBacklogRig(t, backlogOpts{cmd: cmd})
	ctx := context.Background()
	_ = r.e.HandleRaise(ctx, alert(a1, "critical", withDeterrence(true)))
	_ = r.e.HandleAck(ctx, ack(a1, "false_alarm", "whatsapp"))
	r.tick(t)
	if len(cmd.Requests) != 0 {
		t.Fatalf("false alarm cancels deterrence: %+v", cmd.Requests)
	}
}

func TestBL13_DeterrenceRetriesTransientErrors(t *testing.T) {
	cmd := &memory.Commands{Err: errors.New("gateway down")}
	r := newBacklogRig(t, backlogOpts{cmd: cmd})
	ctx := context.Background()
	_ = r.e.HandleRaise(ctx, alert(a1, "critical", withDeterrence(true)))
	r.tick(t)
	cmd.Err = nil
	r.clk.Advance(time.Minute)
	r.tick(t)
	if len(cmd.Requests) != 2 {
		t.Fatalf("a failed trigger is retried (and the cooldown claim does not block the retry): %d", len(cmd.Requests))
	}
}

// ---------------------------------------------------------------------------
// BL-04

func TestBL04_MoreActionsListInSession(t *testing.T) {
	r := newBacklogRig(t, backlogOpts{cfg: engine.Config{MoreActions: true}})
	ctx := context.Background()
	openSession(t, r, ownerP)
	_ = r.e.HandleRaise(ctx, alert(a1, "high", withDeterrence(false)))
	r.tick(t)
	got := sentTo(r, ownerP)
	if len(got) != 2 || got[0].Kind != "buttons" || got[1].Kind != "list" || got[1].ReplyTo != "whatsapp-1" {
		t.Fatalf("alert buttons then a threaded list: %+v", got)
	}
	ids := []string{}
	for _, row := range got[1].Rows {
		ids = append(ids, strings.SplitN(row.ID, ":", 2)[0])
		if len([]rune(row.Title)) > 24 || row.Title == "" {
			t.Fatalf("row title must be 1..24 chars: %q", row.Title)
		}
	}
	if strings.Join(ids, ",") != "SNZ30,SNZ2H,SNZDAY,CALL,TALK" {
		t.Fatalf("rows: %v", ids)
	}
	// life-safety: no snooze rows
	_ = r.e.HandleRaise(ctx, alert(a2, "critical", withRule("jewellery.safety.fire_smoke")))
	r.tick(t)
	got = sentTo(r, ownerP)
	for _, row := range got[len(got)-1].Rows {
		if strings.HasPrefix(row.ID, "SNZ") {
			t.Fatalf("life-safety alerts can never be snoozed: %+v", got[len(got)-1].Rows)
		}
	}
}

func TestBL04_V2TemplatesOutsideSession(t *testing.T) {
	r := newBacklogRig(t, backlogOpts{cfg: engine.Config{TemplatesV2: true}})
	ctx := context.Background()
	_ = r.e.HandleRaise(ctx, alert(a1, "high"))
	_ = r.e.HandleRaise(ctx, alert(a2, "critical", withRule("jewellery.safety.fire_smoke")))
	r.tick(t)
	names := map[string]int{}
	for _, s := range sentTo(r, ownerP) {
		names[s.Template.Name] = len(s.Template.Buttons)
	}
	if names["wm_alert_v2"] != 7 || names["wm_alert_v1"] != 3 {
		t.Fatalf("v2 (7 buttons) for normal rules, v1 for life-safety: %v", names)
	}
}

func TestBL04_LifeSafetyPassesQuietHours(t *testing.T) {
	r := newBacklogRig(t, backlogOpts{})
	ctx := context.Background()
	r.dir.Set("", ports.NotifyPolicy{Timezone: "Asia/Kolkata", QuietHours: []ports.QuietWindow{{Start: "18:00", End: "08:00"}}, PassthroughSev: "critical", DigestEnabled: true})
	_ = r.e.HandleRaise(ctx, alert(a1, "medium"))
	_ = r.e.HandleRaise(ctx, alert(a2, "medium", withRule("jewellery.safety.fire_smoke")))
	r.tick(t)
	got := sentTo(r, ownerP)
	if len(got) != 1 || !strings.Contains(got[0].Text, "After-hours") && got[0].Template == nil {
		t.Fatalf("only the life-safety alert passes quiet hours: %+v", got)
	}
}

// ---------------------------------------------------------------------------
// chat.outbound additions

func chatOut(id string, mut func(map[string]any)) []byte {
	m := map[string]any{"schema_version": 1, "message_id": id, "reply_to": nil, "tenant_id": tenant, "phone_e164": ownerP, "locale": "en",
		"parts": []any{map[string]any{"type": "text", "text": "Disarm T. Nagar until 9 pm?"}}}
	mut(m)
	b, _ := json.Marshal(m)
	return b
}

func TestChatOutboundButtonsAndKindTemplates(t *testing.T) {
	r := newBacklogRig(t, backlogOpts{})
	ctx := context.Background()
	buttons := []any{map[string]any{"id": "CONFIRM:tok1", "title": "Yes"}, map[string]any{"id": "CANCEL:tok1", "title": "No"}}
	// outside the window: the confirmation template with payloads
	_ = r.e.HandleChatOutbound(ctx, chatOut("99999999-0000-4000-8000-000000000001", func(m map[string]any) {
		m["kind"], m["buttons"], m["template_params"] = "confirmation", buttons, []string{"Disarm T. Nagar until 9 pm"}
	}))
	// params that do not fit the template → generic notice
	_ = r.e.HandleChatOutbound(ctx, chatOut("99999999-0000-4000-8000-000000000002", func(m map[string]any) {
		m["kind"], m["template_params"] = "duty_check", []string{"only one"}
	}))
	r.tick(t)
	got := sentTo(r, ownerP)
	byName := map[string]memory.Sent{}
	for _, s := range got {
		byName[s.Template.Name] = s
	}
	c, ok := byName["wm_confirm_v1"]
	if !ok || len(c.Template.Buttons) != 2 || c.Template.Buttons[0].ID != "CONFIRM:tok1" {
		t.Fatalf("confirmation template with button payloads: %+v", got)
	}
	if _, ok := byName["wm_notice_v1"]; !ok {
		t.Fatalf("mismatched params fall back to the notice template: %+v", got)
	}
	// inside the window: interactive buttons threaded under the user's message
	openSession(t, r, ownerP)
	_ = r.e.HandleChatOutbound(ctx, chatOut("99999999-0000-4000-8000-000000000003", func(m map[string]any) {
		m["kind"], m["buttons"], m["context_wa_message_id"] = "confirmation", buttons, "wamid.in1"
	}))
	r.tick(t)
	got = sentTo(r, ownerP)
	l := got[len(got)-1]
	if l.Kind != "buttons" || len(l.Buttons) != 2 || l.ReplyTo != "wamid.in1" {
		t.Fatalf("session reply with buttons and context: %+v", l)
	}
}
