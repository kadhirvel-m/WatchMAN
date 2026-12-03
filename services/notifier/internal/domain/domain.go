// Package domain holds pure notifier rules: escalation planning (N03), quiet
// hours and digests (N04), the 24 h session window (N02), retry backoff and
// channel fallback (N01).
package domain

import (
	"strconv"
	"strings"
	"time"

	"github.com/watchman/notifier/internal/contracts"
	"github.com/watchman/notifier/internal/ports"
)

var sevRank = map[string]int{"info": 0, "low": 1, "medium": 2, "high": 3, "critical": 4}

// SeverityAtLeast reports s >= min.
func SeverityAtLeast(s, min string) bool { return sevRank[s] >= sevRank[min] }

// SessionWindow is WhatsApp's customer-service window (N02).
const SessionWindow = 24 * time.Hour

// InSession reports whether a free-form message may be sent.
func InSession(lastInbound time.Time, ok bool, now time.Time) bool {
	return ok && now.Sub(lastInbound) < SessionWindow-time.Minute // 1 min safety margin
}

// RetryBackoff is the per-channel retry schedule (attempt is 1-based).
var RetryBackoff = []time.Duration{5 * time.Second, 30 * time.Second, 2 * time.Minute}

// MaxAttempts per channel before falling back.
const MaxAttempts = 3

// NextRetry returns the delay before the next attempt and whether one remains.
func NextRetry(attempt int, retryAfter time.Duration) (time.Duration, bool) {
	if attempt >= MaxAttempts {
		return 0, false
	}
	d := RetryBackoff[min(attempt-1, len(RetryBackoff)-1)]
	if retryAfter > d {
		d = retryAfter
	}
	return d, true
}

// FallbackChain returns the channels to try after primary for a severity:
// WhatsApp → SMS (high+) → voice call (critical) (N01).
func FallbackChain(primary, severity string) []string {
	switch primary {
	case "whatsapp":
		switch {
		case SeverityAtLeast(severity, "critical"):
			return []string{"sms", "voice"}
		case SeverityAtLeast(severity, "high"):
			return []string{"sms"}
		}
	case "sms":
		if SeverityAtLeast(severity, "critical") {
			return []string{"voice"}
		}
	case "push":
		if SeverityAtLeast(severity, "high") {
			return []string{"sms"}
		}
	}
	return nil
}

// PlanAlert expands an alert into delivery jobs: level 0 now, higher levels
// at created_at + after_s (escalation timers, N03). force_escalate, lockdown
// and panic fire every level immediately. Resolved notices go to level 0 only.
func PlanAlert(a *contracts.AlertRaise, now time.Time) []ports.Job {
	after := map[int]int{}
	for _, l := range a.EscalationPolicy.Levels {
		after[l.Level] = l.AfterS
	}
	immediate := a.Flags.ForceEscalate || a.Flags.Lockdown || a.Flags.Panic
	var jobs []ports.Job
	for _, r := range a.Recipients {
		if a.Flags.Resolved && r.EscalationLevel > 0 {
			continue
		}
		due := now
		if !immediate && r.EscalationLevel > 0 {
			due = a.CreatedAt.Add(time.Duration(after[r.EscalationLevel]) * time.Second)
			if due.Before(now) {
				due = now
			}
		}
		locale := r.Locale
		if locale != "ta" {
			locale = "en"
		}
		jobs = append(jobs, ports.Job{
			ID: JobID(a.AlertID, r.UserID, r.Channel, r.EscalationLevel), Kind: ports.KindAlert, TenantID: a.TenantID, AlertID: a.AlertID,
			UserID: r.UserID, Phone: r.PhoneE164, Channel: r.Channel, Locale: locale, Level: r.EscalationLevel,
			Attempt: 1, DueAt: due, Fallback: FallbackChain(r.Channel, a.Severity), Alert: a,
		})
	}
	return jobs
}

// JobID is deterministic so redelivered alert.raise messages do not duplicate work.
func JobID(alertID, userID, channel string, level int) string {
	return "a." + alertID + "." + userID + "." + channel + "." + strconv.Itoa(level)
}

func parseHM(s string) (int, bool) {
	h, m, ok := strings.Cut(s, ":")
	if !ok {
		return 0, false
	}
	hh, err1 := strconv.Atoi(h)
	mm, err2 := strconv.Atoi(m)
	if err1 != nil || err2 != nil || hh < 0 || hh > 23 || mm < 0 || mm > 59 {
		return 0, false
	}
	return hh*60 + mm, true
}

func loc(tz string) *time.Location {
	if tz == "" {
		tz = "Asia/Kolkata"
	}
	l, err := time.LoadLocation(tz)
	if err != nil {
		return time.FixedZone("IST", 19800)
	}
	return l
}

func isoWeekday(t time.Time) int {
	wd := int(t.Weekday())
	if wd == 0 {
		return 7
	}
	return wd
}

// QuietUntil returns (true, end) when now falls in a quiet window. Windows
// may cross midnight (e.g. 22:00–07:00 belongs to the start day).
func QuietUntil(p ports.NotifyPolicy, now time.Time) (bool, time.Time) {
	l := loc(p.Timezone)
	local := now.In(l)
	minute := local.Hour()*60 + local.Minute()
	for _, w := range p.QuietHours {
		s, ok1 := parseHM(w.Start)
		e, ok2 := parseHM(w.End)
		if !ok1 || !ok2 || s == e {
			continue
		}
		days := map[int]bool{}
		for _, d := range w.Days {
			days[d] = true
		}
		if len(days) == 0 {
			for d := 1; d <= 7; d++ {
				days[d] = true
			}
		}
		today := isoWeekday(local)
		yesterday := isoWeekday(local.AddDate(0, 0, -1))
		mid := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, l)
		if s < e {
			if days[today] && minute >= s && minute < e {
				return true, mid.Add(time.Duration(e) * time.Minute)
			}
			continue
		}
		// crosses midnight
		if days[today] && minute >= s {
			return true, mid.AddDate(0, 0, 1).Add(time.Duration(e) * time.Minute)
		}
		if days[yesterday] && minute < e {
			return true, mid.Add(time.Duration(e) * time.Minute)
		}
	}
	return false, time.Time{}
}

// Suppress decides whether an alert send is held for the digest (N04):
// below the passthrough severity during quiet hours, or over the
// per-recipient hourly limit. Critical is always delivered.
func Suppress(p ports.NotifyPolicy, severity string, sentLastHour int, now time.Time) (bool, string, time.Time) {
	if SeverityAtLeast(severity, "critical") {
		return false, "", time.Time{}
	}
	pass := p.PassthroughSev
	if pass == "" {
		pass = "critical"
	}
	if q, until := QuietUntil(p, now); q && !SeverityAtLeast(severity, pass) {
		return true, "quiet_hours", until
	}
	if p.MaxAlertsPerHour > 0 && sentLastHour >= p.MaxAlertsPerHour {
		return true, "rate_limited", now.Add(time.Hour)
	}
	return false, "", time.Time{}
}

// NextDigestTime returns when a held digest should be sent: at the quiet
// window end, or (if later) at the daily digest time.
func NextDigestTime(p ports.NotifyPolicy, quietEnd, now time.Time) time.Time {
	if !quietEnd.IsZero() && quietEnd.After(now) {
		return quietEnd
	}
	return now.Add(time.Hour)
}

// lifeSafetyMarkers: rules that are never suppressed by quiet hours, snooze or
// learned suppression (BL-04/BL-05, N04) and never grouped into a different
// incident family.
var lifeSafetyMarkers = []string{"fire", "smoke", "platform.emergency.", "man_down", "fall_detect", "fight"}

// LifeSafety reports whether a rule is a life-safety rule.
func LifeSafety(ruleID string) bool {
	r := strings.ToLower(ruleID)
	for _, m := range lifeSafetyMarkers {
		if strings.Contains(r, m) {
			return true
		}
	}
	return false
}

// RuleFamily is the first two segments of a rule id ("jewellery.security").
func RuleFamily(ruleID string) string {
	parts := strings.SplitN(ruleID, ".", 3)
	if len(parts) < 2 {
		return ruleID
	}
	return parts[0] + "." + parts[1]
}

// SeverityRank exposes the severity order (info=0 .. critical=4).
func SeverityRank(s string) int { return sevRank[s] }
