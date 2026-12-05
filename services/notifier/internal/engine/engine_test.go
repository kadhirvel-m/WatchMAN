package engine_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"strings"
	"sync"
	"testing"
	"time"

	promtestutil "github.com/prometheus/client_golang/prometheus/testutil"

	"github.com/watchman/notifier/internal/adapters/memory"
	"github.com/watchman/notifier/internal/contracts"
	"github.com/watchman/notifier/internal/engine"
	"github.com/watchman/notifier/internal/platform/clock"
	"github.com/watchman/notifier/internal/platform/telemetry"
	"github.com/watchman/notifier/internal/ports"
)

const (
	tenant = "11111111-1111-4111-8111-111111111111"
	site   = "22222222-2222-4222-8222-222222222222"
	owner  = "33333333-3333-4333-8333-333333333333"
	mgr    = "44444444-4444-4444-8444-444444444444"
	supp   = "55555555-5555-4555-8555-555555555555"
)

// Tuesday 18:30 IST
var t0 = time.Date(2026, 12, 1, 13, 0, 0, 0, time.UTC)

type rig struct {
	e    *engine.Engine
	clk  *clock.Fake
	prov *memory.Providers
	bus  *memory.Bus
	jobs *memory.Jobs
	st   *memory.State
	dir  *memory.Directory
}

func newRig(t *testing.T) *rig {
	clk := clock.NewFake(t0)
	prov := &memory.Providers{}
	r := &rig{clk: clk, prov: prov, bus: &memory.Bus{}, jobs: memory.NewJobs(clk.Now), st: memory.NewState(clk.Now), dir: &memory.Directory{}}
	r.e = engine.New(engine.Engine{Jobs: r.jobs, State: r.st, Dir: r.dir, WA: prov, SMS: memory.SMSPort{P: prov}, Voice: memory.VoicePort{P: prov},
		Push: memory.PushPort{P: prov}, Media: memory.Media{}, Pub: r.bus, Clock: clk, Log: slog.New(slog.NewTextHandler(io.Discard, nil)),
		Metrics: telemetry.NewMetrics("wm_test")})
	t.Cleanup(func() {
		for _, m := range r.bus.Messages {
			schema := ""
			switch {
			case strings.HasPrefix(m.Subject, "wm.alert.delivery."):
				schema = "alert.delivery"
			case strings.HasPrefix(m.Subject, "wm.dlq."):
				schema = "dlq"
			}
			if schema != "" {
				if err := contracts.Validate(schema, m.Raw); err != nil {
					t.Errorf("%s violates contract: %v", m.Subject, err)
				}
			}
		}
	})
	return r
}

func alert(id, sev string, mut ...func(map[string]any)) []byte {
	a := map[string]any{"schema_version": 1, "alert_id": id, "event_id": nil, "tenant_id": tenant, "site_id": site, "camera_id": nil,
		"rule_id": "jewellery.security.after_hours_intrusion", "severity": sev,
		"title":     map[string]any{"en": "After-hours intrusion", "ta": "வேலை நேரத்திற்குப் பின் ஊடுருவல்"},
		"body":      map[string]any{"en": "Person detected at Counter 1, T. Nagar.", "ta": "T. Nagar இல் ஒருவர் கண்டறியப்பட்டார்."},
		"site_name": "T. Nagar", "camera_name": "Counter 1", "snapshot_url": "https://storage.invalid/snap.jpg",
		"recipients": []any{
			map[string]any{"user_id": owner, "phone_e164": "+919800000010", "channel": "whatsapp", "locale": "ta", "escalation_level": 0},
			map[string]any{"user_id": mgr, "phone_e164": "+919800000012", "channel": "whatsapp", "locale": "en", "escalation_level": 1},
			map[string]any{"user_id": supp, "phone_e164": "+919800000002", "channel": "voice", "locale": "en", "escalation_level": 2},
		},
		"escalation_policy": map[string]any{"levels": []any{map[string]any{"level": 0, "after_s": 0}, map[string]any{"level": 1, "after_s": 120}, map[string]any{"level": 2, "after_s": 600}}},
		"flags":             map[string]any{},
		"dedupe_key":        "evt:" + id, "created_at": t0.Format(time.RFC3339Nano)}
	for _, m := range mut {
		m(a)
	}
	b, _ := json.Marshal(a)
	return b
}

func ack(id, action, via string) []byte {
	b, _ := json.Marshal(map[string]any{"schema_version": 1, "tenant_id": tenant, "alert_id": id, "user_id": owner, "action": action, "via": via, "at": t0.Format(time.RFC3339)})
	return b
}

const a1 = "01938c4e-0000-7000-8000-000000000001"

func (r *rig) tick(t *testing.T) {
	t.Helper()
	if _, err := r.e.Tick(context.Background()); err != nil {
		t.Fatal(err)
	}
}

func TestN03_EscalationTimersWithFakeClock(t *testing.T) {
	r := newRig(t)
	ctx := context.Background()
	if err := r.e.HandleRaise(ctx, alert(a1, "critical")); err != nil {
		t.Fatal(err)
	}
	r.tick(t)
	if wa := r.prov.ByChannel("whatsapp"); len(wa) != 1 || wa[0].To != "+919800000010" {
		t.Fatalf("level 0 must go out immediately: %+v", wa)
	}
	tpl := r.prov.ByChannel("whatsapp")[0].Template
	if tpl == nil || tpl.Name != "wm_alert_v1" || tpl.Language != "ta" || tpl.HeaderType != "image" || len(tpl.Buttons) != 3 || tpl.Buttons[0].ID != "ACK:"+a1 {
		t.Fatalf("N02: outside the session window an approved template with media header + buttons is required: %+v", tpl)
	}
	r.clk.Advance(119 * time.Second)
	r.tick(t)
	if n := len(r.prov.ByChannel("whatsapp")); n != 1 {
		t.Fatal("level 1 must wait 120 s")
	}
	r.clk.Advance(2 * time.Second)
	r.tick(t)
	if wa := r.prov.ByChannel("whatsapp"); len(wa) != 2 || wa[1].To != "+919800000012" || !strings.Contains(wa[1].Text, "Escalation L1") {
		t.Fatalf("level 1 escalation: %+v", wa)
	}
	r.clk.Advance(10 * time.Minute)
	r.tick(t)
	if v := r.prov.ByChannel("voice"); len(v) != 1 || v[0].To != "+919800000002" {
		t.Fatalf("level 2 voice call to support desk: %+v", v)
	}
	sent := 0
	for _, d := range r.bus.Prefix("wm.alert.delivery.") {
		if d["status"] == "sent" {
			sent++
		}
	}
	if sent != 3 {
		t.Fatalf("delivery receipts: %d", sent)
	}
}

func TestN03_AckStopsEscalation(t *testing.T) {
	r := newRig(t)
	ctx := context.Background()
	_ = r.e.HandleRaise(ctx, alert(a1, "critical"))
	r.tick(t)
	if err := r.e.HandleAck(ctx, ack(a1, "ack", "whatsapp")); err != nil {
		t.Fatal(err)
	}
	r.clk.Advance(time.Hour)
	r.tick(t)
	if n := r.prov.Count(); n != 1 {
		t.Fatalf("no escalation after ack, got %d sends", n)
	}
	jobs, _ := r.jobs.List(ctx)
	if len(jobs) != 0 {
		t.Fatalf("pending jobs must be cancelled: %d", len(jobs))
	}
	// the WhatsApp button reply opened the 24 h session for the owner
	if _, ok, _ := r.st.LastInbound(ctx, "+919800000010"); !ok {
		t.Fatal("button reply must open the session window")
	}
}

func TestEscalateActionPullsNextLevel(t *testing.T) {
	r := newRig(t)
	ctx := context.Background()
	_ = r.e.HandleRaise(ctx, alert(a1, "high"))
	r.tick(t)
	_ = r.e.HandleAck(ctx, ack(a1, "escalate", "web"))
	r.tick(t)
	if wa := r.prov.ByChannel("whatsapp"); len(wa) != 2 {
		t.Fatalf("escalate must fire level 1 now: %d", len(wa))
	}
}

func TestForceEscalateFiresAllLevels(t *testing.T) {
	r := newRig(t)
	_ = r.e.HandleRaise(context.Background(), alert(a1, "critical", func(m map[string]any) { m["flags"] = map[string]any{"force_escalate": true} }))
	r.tick(t)
	if r.prov.Count() != 3 {
		t.Fatalf("all levels immediately: %d", r.prov.Count())
	}
}

func TestDedupeOnRedelivery(t *testing.T) {
	r := newRig(t)
	ctx := context.Background()
	for i := 0; i < 3; i++ {
		if err := r.e.HandleRaise(ctx, alert(a1, "critical")); err != nil {
			t.Fatal(err)
		}
	}
	r.tick(t)
	if n := len(r.prov.ByChannel("whatsapp")); n != 1 {
		t.Fatalf("duplicate alert.raise must not duplicate sends: %d", n)
	}
	if err := r.e.HandleRaise(ctx, []byte(`{"schema_version":1}`)); !errors.Is(err, engine.ErrPermanent) {
		t.Fatal("invalid payload must be permanent")
	}
}

func TestN02_SessionWindowUsesFreeFormButtons(t *testing.T) {
	r := newRig(t)
	ctx := context.Background()
	in, _ := json.Marshal(map[string]any{"tenant_id": tenant, "phone_e164": "+919800000010", "received_at": t0.Add(-time.Hour).Format(time.RFC3339)})
	if err := r.e.HandleChatInbound(ctx, in); err != nil {
		t.Fatal(err)
	}
	_ = r.e.HandleRaise(ctx, alert(a1, "high"))
	r.tick(t)
	wa := r.prov.ByChannel("whatsapp")
	if len(wa) != 1 || wa[0].Kind != "buttons" || len(wa[0].Buttons) != 3 || !strings.Contains(wa[0].Text, "ஊடுருவல்") {
		t.Fatalf("inside the window: interactive message in Tamil: %+v", wa)
	}
	// 25 h later the window is closed → template
	r.clk.Advance(25 * time.Hour)
	_ = r.e.HandleRaise(ctx, alert("01938c4e-0000-7000-8000-000000000002", "high"))
	r.tick(t)
	wa = r.prov.ByChannel("whatsapp")
	if wa[len(wa)-1].Kind != "template" {
		t.Fatalf("outside the window: template, got %s", wa[len(wa)-1].Kind)
	}
}

func TestN04_QuietHoursDigestAndCriticalAlwaysDelivered(t *testing.T) {
	r := newRig(t)
	ctx := context.Background()
	// quiet 18:00–08:00 IST every day
	r.dir.Set("", ports.NotifyPolicy{Timezone: "Asia/Kolkata", QuietHours: []ports.QuietWindow{{Start: "18:00", End: "08:00"}}, PassthroughSev: "critical", DigestEnabled: true})
	_ = r.e.HandleRaise(ctx, alert(a1, "medium"))
	_ = r.e.HandleRaise(ctx, alert("01938c4e-0000-7000-8000-000000000003", "high"))
	r.tick(t)
	if r.prov.Count() != 0 {
		t.Fatalf("medium/high must be held during quiet hours: %+v", r.prov.Sent)
	}
	_ = r.e.HandleRaise(ctx, alert("01938c4e-0000-7000-8000-000000000004", "critical"))
	r.tick(t)
	if n := len(r.prov.ByChannel("whatsapp")); n != 1 {
		t.Fatalf("critical is always delivered: %d", n)
	}
	// escalation timers during quiet hours are held too (non-critical)
	r.clk.Advance(3 * time.Minute)
	r.tick(t)
	r.clk.Advance(10 * time.Minute)
	r.tick(t)
	if n := len(r.prov.ByChannel("whatsapp")); n != 2 {
		t.Fatalf("only the critical alert (and its escalation) may go out during quiet hours: %d", n)
	}
	// quiet hours end 08:00 IST next day = 02:30 UTC
	r.clk.Set(time.Date(2026, 12, 2, 2, 31, 0, 0, time.UTC))
	r.tick(t)
	var digest *memory.Sent
	for _, s := range r.prov.ByChannel("whatsapp") {
		s := s
		if s.Template != nil && s.Template.Name == "wm_digest_v1" && s.To == "+919800000010" {
			digest = &s
		}
	}
	if digest == nil || digest.Template.BodyParams[0] != "2" {
		t.Fatalf("owner digest at quiet-hours end: %+v", r.prov.ByChannel("whatsapp"))
	}
	held := 0
	for _, d := range r.bus.Prefix("wm.alert.delivery.") {
		if d["status"] == "suppressed" {
			held++
		}
	}
	if held < 2 {
		t.Fatalf("suppression receipts: %d", held)
	}
}

func TestPerRecipientRateLimit(t *testing.T) {
	r := newRig(t)
	ctx := context.Background()
	r.dir.Set("", ports.NotifyPolicy{MaxAlertsPerHour: 2})
	for i := 0; i < 4; i++ {
		id := "01938c4e-0000-7000-8000-00000000010" + string(rune('0'+i))
		_ = r.e.HandleRaise(ctx, alert(id, "medium"))
		r.tick(t)
	}
	if n := len(r.prov.ByChannel("whatsapp")); n != 2 {
		t.Fatalf("rate limit 2/hour, got %d", n)
	}
}

func TestN01_RetryBackoffThenSMSAndVoiceFallbackThenDLQ(t *testing.T) {
	r := newRig(t)
	ctx := context.Background()
	r.prov.Fail = func(ch, to string) error {
		if ch == "whatsapp" {
			return &ports.ProviderError{Provider: "whatsapp", Code: "131000", Message: "service unavailable"}
		}
		return nil
	}
	_ = r.e.HandleRaise(ctx, alert(a1, "critical", func(m map[string]any) {
		m["recipients"] = []any{map[string]any{"user_id": owner, "phone_e164": "+919800000010", "channel": "whatsapp", "locale": "en", "escalation_level": 0}}
	}))
	r.tick(t) // attempt 1 fails
	r.clk.Advance(5 * time.Second)
	r.tick(t) // attempt 2 fails
	r.clk.Advance(30 * time.Second)
	r.tick(t) // attempt 3 fails → sms queued
	r.tick(t) // sms
	if s := r.prov.ByChannel("sms"); len(s) != 1 || !strings.HasPrefix(s[0].Text, "WatchMAN: ") {
		t.Fatalf("SMS fallback after WhatsApp retries: %+v", s)
	}
	// now everything fails: voice is the last resort, then DLQ
	r.prov.Fail = func(ch, to string) error {
		return &ports.ProviderError{Provider: ch, Code: "x", Message: "down", Permanent: true}
	}
	_ = r.e.HandleRaise(ctx, alert("01938c4e-0000-7000-8000-000000000009", "critical", func(m map[string]any) {
		m["recipients"] = []any{map[string]any{"user_id": owner, "phone_e164": "+919800000010", "channel": "whatsapp", "locale": "en", "escalation_level": 0}}
	}))
	for i := 0; i < 5; i++ {
		r.tick(t)
	}
	if dlq := r.bus.Prefix("wm.dlq.wm.alert.raise."); len(dlq) != 1 {
		t.Fatalf("exhausted channels must be dead-lettered once: %d", len(dlq))
	}
	jobs, _ := r.jobs.List(ctx)
	if len(jobs) != 0 {
		t.Fatalf("no jobs left: %+v", jobs)
	}
}

func TestTemplateRejectedIsPermanentAndFallsBack(t *testing.T) {
	r := newRig(t)
	r.prov.Fail = func(ch, to string) error {
		if ch == "whatsapp" {
			return &ports.ProviderError{Provider: "whatsapp", Code: "132001", Message: "template does not exist", Permanent: true}
		}
		return nil
	}
	_ = r.e.HandleRaise(context.Background(), alert(a1, "high"))
	r.tick(t)
	r.tick(t)
	if len(r.prov.ByChannel("sms")) != 1 {
		t.Fatal("permanent WhatsApp failure must fall back to SMS without retries")
	}
}

func TestN05_OptedOutRecipientNotMessagedOnWhatsApp(t *testing.T) {
	r := newRig(t)
	r.dir.Set(owner, ports.NotifyPolicy{OptedOut: true})
	_ = r.e.HandleRaise(context.Background(), alert(a1, "medium"))
	r.tick(t)
	r.tick(t)
	if r.prov.Count() != 0 {
		t.Fatalf("opted-out medium alert must not be sent anywhere: %+v", r.prov.Sent)
	}
	found := false
	for _, d := range r.bus.Prefix("wm.alert.delivery.") {
		if d["status"] == "opted_out" {
			found = true
		}
	}
	if !found {
		t.Fatal("opted_out receipt expected")
	}
	if len(r.bus.Prefix("wm.dlq.")) != 0 {
		t.Fatal("opt-out is not an ops failure")
	}
	r2 := newRig(t)
	r2.dir.Set(owner, ports.NotifyPolicy{OptedOut: true})
	_ = r2.e.HandleRaise(context.Background(), alert(a1, "critical"))
	r2.tick(t)
	r2.tick(t)
	if len(r2.prov.ByChannel("sms")) != 1 || len(r2.prov.ByChannel("whatsapp")) != 0 {
		t.Fatalf("critical alert for opted-out user goes by SMS: %+v", r2.prov.Sent)
	}
}

func TestP03_DirectoryDownStillDelivers(t *testing.T) {
	r := newRig(t)
	r.dir.Err = errors.New("db down")
	_ = r.e.HandleRaise(context.Background(), alert(a1, "high"))
	r.tick(t)
	if len(r.prov.ByChannel("whatsapp")) != 1 {
		t.Fatal("alerts must still be sent when the database is down")
	}
}

func TestSnapshotFailureFallsBackToTextTemplate(t *testing.T) {
	r := newRig(t)
	_ = r.e.HandleRaise(context.Background(), alert(a1, "high", func(m map[string]any) { m["snapshot_url"] = "https://storage.invalid/fail.jpg" }))
	r.tick(t)
	tpl := r.prov.ByChannel("whatsapp")[0].Template
	if tpl.Name != "wm_alert_text_v1" || tpl.HeaderType != "" {
		t.Fatalf("%+v", tpl)
	}
}

func TestResolvedNoticeAndChatOutbound(t *testing.T) {
	r := newRig(t)
	ctx := context.Background()
	_ = r.e.HandleRaise(ctx, alert(a1, "info", func(m map[string]any) { m["flags"] = map[string]any{"resolved": true} }))
	r.tick(t)
	wa := r.prov.ByChannel("whatsapp")
	if len(wa) != 1 || wa[0].Template.Name != "wm_notice_v1" {
		t.Fatalf("resolved notice to level 0 only via notice template: %+v", wa)
	}
	out, _ := json.Marshal(map[string]any{"schema_version": 1, "message_id": "01938c4e-0000-7000-8000-0000000000c1", "reply_to": "x", "tenant_id": tenant, "phone_e164": "+919800000010",
		"parts": []any{map[string]any{"type": "text", "text": "நேற்று 2 எச்சரிக்கைகள்"}, map[string]any{"type": "video", "storage_key": tenant + "/c.mp4", "caption": "clip"}}, "locale": "ta"})
	if err := r.e.HandleChatOutbound(ctx, out); err != nil {
		t.Fatal(err)
	}
	r.tick(t)
	if last := r.prov.ByChannel("whatsapp"); last[len(last)-1].Template == nil || last[len(last)-1].Template.Name != "wm_notice_v1" {
		t.Fatal("N02: assistant reply outside the window must use a template")
	}
	in, _ := json.Marshal(map[string]any{"tenant_id": tenant, "phone_e164": "+919800000010", "received_at": t0.Format(time.RFC3339)})
	_ = r.e.HandleChatInbound(ctx, in)
	out2 := strings.Replace(string(out), "0000000000c1", "0000000000c2", 1)
	_ = r.e.HandleChatOutbound(ctx, []byte(out2))
	r.tick(t)
	kinds := []string{}
	for _, s := range r.prov.ByChannel("whatsapp") {
		kinds = append(kinds, s.Kind)
	}
	if len(kinds) < 2 || strings.Join(kinds[len(kinds)-2:], ",") != "text,video" {
		t.Fatalf("in-session reply parts: %v", kinds)
	}
}

func TestJobsSurviveRestart(t *testing.T) {
	r := newRig(t)
	ctx := context.Background()
	_ = r.e.HandleRaise(ctx, alert(a1, "critical"))
	r.tick(t)
	// "restart": a new engine on the same durable stores
	e2 := engine.New(engine.Engine{Jobs: r.jobs, State: r.st, Dir: r.dir, WA: r.prov, SMS: memory.SMSPort{P: r.prov}, Voice: memory.VoicePort{P: r.prov},
		Media: memory.Media{}, Pub: r.bus, Clock: r.clk, Log: slog.New(slog.NewTextHandler(io.Discard, nil)), Metrics: telemetry.NewMetrics("wm_test2")})
	r.clk.Advance(3 * time.Minute)
	if _, err := e2.Tick(ctx); err != nil {
		t.Fatal(err)
	}
	if n := len(r.prov.ByChannel("whatsapp")); n != 2 {
		t.Fatalf("escalation timer must survive restart: %d", n)
	}
}

// R3: push targets come from push_subscriptions (Directory), every device is
// notified, unregistered tokens are revoked; resolve stops escalation.
func TestR3_PushFromSubscriptionsAndResolveStops(t *testing.T) {
	r := newRig(t)
	ctx := context.Background()
	r.dir.Set(owner, ports.NotifyPolicy{PushTargets: []ports.PushTarget{{ID: "s1", Platform: "expo", Token: "ExponentPushToken[good]"},
		{ID: "s2", Platform: "expo", Token: "ExponentPushToken[gone]"}}})
	r.prov.Fail = func(ch, to string) error {
		if ch == "push" && to == "ExponentPushToken[gone]" {
			return &ports.ProviderError{Provider: "expo", Code: "DeviceNotRegistered", Permanent: true, Invalid: true}
		}
		return nil
	}
	raise := alert(a1, "critical", func(m map[string]any) {
		m["recipients"] = []any{map[string]any{"user_id": owner, "channel": "push", "locale": "en", "escalation_level": 0},
			map[string]any{"user_id": mgr, "phone_e164": "+919800000012", "channel": "whatsapp", "locale": "en", "escalation_level": 1}}
	})
	if err := r.e.HandleRaise(ctx, raise); err != nil {
		t.Fatal(err)
	}
	r.tick(t)
	if p := r.prov.ByChannel("push"); len(p) != 1 || p[0].To != "ExponentPushToken[good]" {
		t.Fatalf("push sends: %+v", p)
	}
	if len(r.dir.Revoked) != 1 || r.dir.Revoked[0] != "s2" {
		t.Fatalf("unregistered token must be revoked: %v", r.dir.Revoked)
	}
	if err := r.e.HandleAck(ctx, ack(a1, "resolve", "system")); err != nil {
		t.Fatal(err)
	}
	r.clk.Advance(time.Hour)
	r.tick(t)
	if n := len(r.prov.ByChannel("whatsapp")); n != 0 {
		t.Fatalf("resolve must stop escalation, got %d whatsapp sends", n)
	}
	mfs, _ := r.e.Metrics.Registry.Gather()
	names := map[string]bool{}
	for _, mf := range mfs {
		names[mf.GetName()] = true
	}
	for _, n := range []string{"wm_notify_messages_total"} {
		if !names[n] {
			t.Errorf("R8 metric %s missing", n)
		}
	}
}

type targetPushFake struct {
	sent []ports.PushTarget
	gone map[string]bool
}

func (f *targetPushFake) Send(context.Context, string, string, string, map[string]string) (string, error) {
	return "", errors.New("SendTarget must be preferred")
}

func (f *targetPushFake) SendTarget(_ context.Context, t ports.PushTarget, _, _ string, _ map[string]string) (string, error) {
	if f.gone[t.Token] {
		return "", &ports.ProviderError{Provider: "webpush", Code: "410", Permanent: true, Invalid: true}
	}
	f.sent = append(f.sent, t)
	return "loc-" + t.ID, nil
}

// Web Push / APNs targets are routed by platform; providers that need the
// subscription keys get the whole row; 404/410 revokes the subscription.
func TestPushRoutesByPlatformWithKeysAndRevokes(t *testing.T) {
	r := newRig(t)
	ctx := context.Background()
	wp := &targetPushFake{gone: map[string]bool{"https://push.example/gone": true}}
	r.e.Push = nil
	r.e.PushBy = map[string]ports.Push{"webpush": wp, "apns": memory.PushPort{P: r.prov}}
	r.dir.Set(owner, ports.NotifyPolicy{PushTargets: []ports.PushTarget{
		{ID: "w1", Platform: "webpush", Token: "https://push.example/ok", Keys: map[string]string{"p256dh": "k", "auth": "a"}},
		{ID: "w2", Platform: "webpush", Token: "https://push.example/gone", Keys: map[string]string{"p256dh": "k", "auth": "a"}},
		{ID: "i1", Platform: "apns", Token: "abcd"},
		{ID: "x1", Platform: "fcm", Token: "no-provider"},
	}})
	raise := alert(a1, "high", func(m map[string]any) {
		m["recipients"] = []any{map[string]any{"user_id": owner, "channel": "push", "locale": "en", "escalation_level": 0}}
	})
	if err := r.e.HandleRaise(ctx, raise); err != nil {
		t.Fatal(err)
	}
	r.tick(t)
	if len(wp.sent) != 1 || wp.sent[0].Keys["auth"] != "a" {
		t.Fatalf("webpush: %+v", wp.sent)
	}
	if p := r.prov.ByChannel("push"); len(p) != 1 || p[0].To != "abcd" {
		t.Fatalf("apns: %+v", p)
	}
	if len(r.dir.Revoked) != 1 || r.dir.Revoked[0] != "w2" {
		t.Fatalf("revoked %v", r.dir.Revoked)
	}
}

// notification_policies.min_push_severity: push below the threshold is
// suppressed (receipt status suppressed), other channels still deliver.
func TestMinPushSeverity(t *testing.T) {
	r := newRig(t)
	ctx := context.Background()
	r.dir.Set(owner, ports.NotifyPolicy{MinPushSeverity: "high", PushTargets: []ports.PushTarget{{ID: "s1", Platform: "expo", Token: "ExponentPushToken[good]"}}})
	recips := func(m map[string]any) {
		m["recipients"] = []any{map[string]any{"user_id": owner, "channel": "push", "locale": "en", "escalation_level": 0},
			map[string]any{"user_id": owner, "phone_e164": "+919800000010", "channel": "whatsapp", "locale": "en", "escalation_level": 0}}
	}
	if err := r.e.HandleRaise(ctx, alert(a1, "medium", recips)); err != nil {
		t.Fatal(err)
	}
	r.tick(t)
	if n := len(r.prov.ByChannel("push")); n != 0 {
		t.Fatalf("medium alert must not be pushed with min_push_severity=high (%d)", n)
	}
	if n := len(r.prov.ByChannel("whatsapp")); n != 1 {
		t.Fatalf("whatsapp must be unaffected (%d)", n)
	}
	suppressed := false
	for _, m := range r.bus.Prefix("wm.alert.delivery.") {
		if m["channel"] == "push" && m["status"] == "suppressed" && m["error"] == "below_min_push_severity" {
			suppressed = true
		}
	}
	if !suppressed {
		t.Fatal("suppressed receipt expected for push")
	}
	if err := r.e.HandleRaise(ctx, alert("01938c4e-0000-7000-8000-000000000002", "high", recips)); err != nil {
		t.Fatal(err)
	}
	r.tick(t)
	if n := len(r.prov.ByChannel("push")); n != 1 {
		t.Fatalf("high alert must be pushed (%d)", n)
	}
}

// failingState fails AddDigest after the first n calls (KV outage mid-run).
type failingState struct {
	*memory.State
	mu    sync.Mutex // Tick runs jobs concurrently
	allow int
}

func (f *failingState) AddDigest(ctx context.Context, userID string, it ports.DigestItem) (int, error) {
	f.mu.Lock()
	if f.allow <= 0 {
		f.mu.Unlock()
		return 0, errors.New("kv unavailable")
	}
	f.allow--
	f.mu.Unlock()
	return f.State.AddDigest(ctx, userID, it)
}

// TestSF01_DigestRequeueFailureIsSurfaced: when a digest send fails and the
// held items cannot be re-queued, the loss is counted and logged (not silent).
func TestSF01_DigestRequeueFailureIsSurfaced(t *testing.T) {
	clk := clock.NewFake(t0)
	prov := &memory.Providers{}
	st := &failingState{State: memory.NewState(clk.Now), allow: 2}
	dir := &memory.Directory{}
	m := telemetry.NewMetrics("wm_sf01")
	var logs strings.Builder
	e := engine.New(engine.Engine{Jobs: memory.NewJobs(clk.Now), State: st, Dir: dir, WA: prov, SMS: memory.SMSPort{P: prov}, Voice: memory.VoicePort{P: prov},
		Push: memory.PushPort{P: prov}, Media: memory.Media{}, Pub: &memory.Bus{}, Clock: clk, Log: slog.New(slog.NewJSONHandler(&logs, nil)), Metrics: m})
	ctx := context.Background()
	dir.Set("", ports.NotifyPolicy{Timezone: "Asia/Kolkata", QuietHours: []ports.QuietWindow{{Start: "18:00", End: "08:00"}}, PassthroughSev: "critical", DigestEnabled: true})
	_ = e.HandleRaise(ctx, alert(a1, "medium"))
	_ = e.HandleRaise(ctx, alert("01938c4e-0000-7000-8000-000000000003", "high"))
	if _, err := e.Tick(ctx); err != nil {
		t.Fatal(err)
	}
	prov.Fail = func(ch, _ string) error { return errors.New("meta 500") }
	clk.Set(time.Date(2026, 12, 2, 2, 31, 0, 0, time.UTC))
	if _, err := e.Tick(ctx); err != nil {
		t.Fatal(err)
	}
	if got := testutilCount(t, m, "digest_requeue_failed"); got == 0 {
		t.Fatalf("lost digest items must be counted; logs: %s", logs.String())
	}
	if !strings.Contains(logs.String(), "could not be re-queued") {
		t.Fatalf("lost digest items must be logged: %s", logs.String())
	}
}

func testutilCount(t *testing.T, m *telemetry.Metrics, reason string) float64 {
	t.Helper()
	return promtestutil.ToFloat64(m.DLQ.WithLabelValues(reason))
}
