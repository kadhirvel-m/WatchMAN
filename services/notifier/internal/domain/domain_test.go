package domain

import (
	"testing"
	"time"

	"github.com/watchman/notifier/internal/contracts"
	"github.com/watchman/notifier/internal/ports"
)

func TestQuietHours(t *testing.T) {
	p := ports.NotifyPolicy{Timezone: "Asia/Kolkata", QuietHours: []ports.QuietWindow{{Days: []int{1, 2, 3, 4, 5}, Start: "22:00", End: "07:00"}, {Days: []int{7}, Start: "00:00", End: "23:59"}}}
	ist := time.FixedZone("IST", 19800)
	cases := []struct {
		at   time.Time
		want bool
	}{
		{time.Date(2026, 12, 1, 23, 0, 0, 0, ist), true}, // Tue 23:00
		{time.Date(2026, 12, 2, 6, 59, 0, 0, ist), true}, // Wed 06:59 (window from Tue)
		{time.Date(2026, 12, 2, 7, 0, 0, 0, ist), false}, // Wed 07:00
		{time.Date(2026, 12, 1, 21, 59, 0, 0, ist), false},
		{time.Date(2026, 12, 6, 23, 0, 0, 0, ist), true},  // Sunday all day
		{time.Date(2026, 12, 5, 23, 0, 0, 0, ist), false}, // Saturday not listed
		{time.Date(2026, 12, 7, 6, 0, 0, 0, ist), false},  // Mon 06:00: Sunday window does not cross midnight
	}
	for _, c := range cases {
		if q, _ := QuietUntil(p, c.at); q != c.want {
			t.Errorf("%v: got %v", c.at, q)
		}
	}
	_, until := QuietUntil(p, time.Date(2026, 12, 1, 23, 0, 0, 0, ist))
	if !until.Equal(time.Date(2026, 12, 2, 7, 0, 0, 0, ist)) {
		t.Fatalf("quiet end %v", until)
	}
}

func TestSuppressAndFallback(t *testing.T) {
	now := time.Date(2026, 12, 1, 18, 0, 0, 0, time.UTC) // 23:30 IST
	p := ports.NotifyPolicy{QuietHours: []ports.QuietWindow{{Start: "22:00", End: "07:00"}}, PassthroughSev: "high", MaxAlertsPerHour: 3}
	if s, _, _ := Suppress(p, "medium", 0, now); !s {
		t.Fatal("medium held during quiet hours")
	}
	if s, _, _ := Suppress(p, "high", 0, now); s {
		t.Fatal("passthrough=high delivers high")
	}
	if s, _, _ := Suppress(ports.NotifyPolicy{MaxAlertsPerHour: 3}, "high", 3, now); !s {
		t.Fatal("hourly cap")
	}
	if s, _, _ := Suppress(ports.NotifyPolicy{MaxAlertsPerHour: 1}, "critical", 99, now); s {
		t.Fatal("critical always delivered")
	}
	if got := FallbackChain("whatsapp", "critical"); len(got) != 2 || got[1] != "voice" {
		t.Fatal(got)
	}
	if got := FallbackChain("whatsapp", "medium"); got != nil {
		t.Fatal(got)
	}
	if d, ok := NextRetry(1, 0); !ok || d != 5*time.Second {
		t.Fatal(d)
	}
	if d, _ := NextRetry(2, time.Minute); d != time.Minute {
		t.Fatal("Retry-After wins")
	}
	if _, ok := NextRetry(MaxAttempts, 0); ok {
		t.Fatal("attempts exhausted")
	}
	if !InSession(now.Add(-23*time.Hour), true, now) || InSession(now.Add(-24*time.Hour), true, now) || InSession(now, false, now) {
		t.Fatal("session window")
	}
}

func TestPlanAlert(t *testing.T) {
	now := time.Now()
	a := &contracts.AlertRaise{AlertID: "a", Severity: "critical", CreatedAt: now.Add(-30 * time.Second),
		Recipients: []contracts.Recipient{{UserID: "u0", Channel: "whatsapp", EscalationLevel: 0}, {UserID: "u1", Channel: "sms", EscalationLevel: 1}}}
	a.EscalationPolicy.Levels = []contracts.Level{{Level: 0}, {Level: 1, AfterS: 120}}
	jobs := PlanAlert(a, now)
	if len(jobs) != 2 || !jobs[0].DueAt.Equal(now) || !jobs[1].DueAt.Equal(a.CreatedAt.Add(120*time.Second)) || jobs[1].Fallback[0] != "voice" {
		t.Fatalf("%+v", jobs)
	}
	a.Flags.Panic = true
	if jobs := PlanAlert(a, now); !jobs[1].DueAt.Equal(now) {
		t.Fatal("panic escalates immediately")
	}
	a.Flags = contracts.Flags{Resolved: true}
	if jobs := PlanAlert(a, now); len(jobs) != 1 {
		t.Fatal("resolved notices go to level 0 only")
	}
}
