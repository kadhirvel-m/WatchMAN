package engine_test

import (
	"context"
	"strings"
	"testing"
	"time"
)

const drillAlert = "01938c4e-0000-7000-8000-0000000000d1"

func drillMut(m map[string]any) {
	m["rule_id"] = "platform.emergency.drill"
	m["title"] = map[string]any{"en": "Emergency drill", "ta": "அவசரப் பயிற்சி"}
	m["flags"] = map[string]any{"drill": true}
	m["recipients"] = []any{
		map[string]any{"user_id": owner, "phone_e164": "+919800000010", "channel": "whatsapp", "locale": "ta", "escalation_level": 0},
		map[string]any{"user_id": mgr, "phone_e164": "+919800000012", "channel": "voice", "locale": "en", "escalation_level": 0},
		map[string]any{"user_id": supp, "phone_e164": "+919800000002", "channel": "sms", "locale": "en", "escalation_level": 0, "support": true},
	}
}

// v1.2.1 drills: marked DRILL / பயிற்சி, no voice, support desk not paged.
func TestDrillIsMarkedAndNeverPagesSupportOrVoice(t *testing.T) {
	r := newRig(t)
	ctx := context.Background()
	if err := r.e.HandleRaise(ctx, alert(drillAlert, "critical", drillMut)); err != nil {
		t.Fatal(err)
	}
	r.tick(t)
	r.clk.Advance(time.Hour)
	r.tick(t)
	wa := r.prov.ByChannel("whatsapp")
	if len(wa) != 1 || wa[0].To != "+919800000010" {
		t.Fatalf("owner must get the drill: %+v", wa)
	}
	marked := strings.Contains(wa[0].Text, "பயிற்சி")
	if tpl := wa[0].Template; tpl != nil {
		for _, p := range tpl.BodyParams {
			marked = marked || strings.Contains(p, "பயிற்சி")
		}
	}
	if !marked {
		t.Fatalf("drill message not marked: %+v", wa[0])
	}
	if v := r.prov.ByChannel("voice"); len(v) != 0 {
		t.Fatalf("a drill must never call: %+v", v)
	}
	for _, s := range r.prov.ByChannel("sms") {
		if s.To == "+919800000002" {
			t.Fatal("a drill must not page the support desk")
		}
	}
}

func TestDrillMayPageSupportWhenConfigured(t *testing.T) {
	r := newRig(t)
	r.e.Cfg.DrillPageSupport = true
	ctx := context.Background()
	if err := r.e.HandleRaise(ctx, alert(drillAlert, "critical", drillMut)); err != nil {
		t.Fatal(err)
	}
	r.tick(t)
	got := false
	for _, s := range r.prov.ByChannel("sms") {
		if s.To == "+919800000002" && strings.Contains(s.Text, "DRILL: ") {
			got = true
		}
	}
	if !got {
		t.Fatalf("support desk must get the marked drill when WM_DRILL_PAGE_SUPPORT=true: %+v", r.prov.ByChannel("sms"))
	}
	if v := r.prov.ByChannel("voice"); len(v) != 0 {
		t.Fatal("still no voice")
	}
}
