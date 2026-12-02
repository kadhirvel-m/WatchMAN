package domain

import (
	"strings"
	"time"
)

// Severity levels (ordered).
var severityRank = map[string]int{"info": 0, "low": 1, "medium": 2, "high": 3, "critical": 4}

// SeverityRank returns the numeric rank; unknown = -1.
func SeverityRank(s string) int {
	if r, ok := severityRank[s]; ok {
		return r
	}
	return -1
}

// ValidSeverity reports whether s is a known severity.
func ValidSeverity(s string) bool { _, ok := severityRank[s]; return ok }

// MaxSeverity returns the higher of a and b.
func MaxSeverity(a, b string) string {
	if SeverityRank(b) > SeverityRank(a) {
		return b
	}
	return a
}

// Synthetic rule ids raised by the gateway itself.
const (
	RuleSiteOffline   = "platform.health.site_offline"
	RuleCameraOffline = "platform.health.camera_offline"
	RuleAuthFailed    = "platform.health.dvr_auth_failed"
	RuleTamper        = "platform.health.camera_tamper"
	RuleDegraded      = "platform.health.stream_degraded"
	RuleAlertStorm    = "platform.health.alert_storm_summary"
	RulePanic         = "platform.emergency.panic"
	RuleFrozen        = "platform.health.frozen_stream"
	// Template-only keys (no rule_definitions row): rendered via AlertSpec.TemplateKey.
	TemplateBackOnline = "platform.health.site_back_online"
	TemplateLockdown   = "platform.emergency.lockdown"
	TemplateOptOut     = "platform.notify.recipient_opted_out"
)

// IsSafetyCritical reports alerts that bypass maintenance windows and mute
// (fire/smoke and panic). N06: "Suppress except critical safety (fire)".
func IsSafetyCritical(ruleID, severity string) bool {
	if ruleID == RulePanic {
		return true
	}
	if severity != "critical" {
		return false
	}
	r := strings.ToLower(ruleID)
	return strings.Contains(r, "fire") || strings.Contains(r, "smoke")
}

// SubscriptionState is the tenant commercial state (P11).
type SubscriptionState string

// Subscription states mirrored from public.tenant_status / subscription_status.
const (
	SubActive   SubscriptionState = "active"
	SubTrialing SubscriptionState = "trialing"
	SubShadow   SubscriptionState = "shadow"
	SubGrace    SubscriptionState = "grace"
	SubReadOnly SubscriptionState = "read_only"
	SubPaused   SubscriptionState = "paused"
	SubCanceled SubscriptionState = "cancelled"
)

// Grace period lengths for P11.
const (
	GracePeriod    = 7 * 24 * time.Hour
	ReadOnlyPeriod = 7 * 24 * time.Hour
)

// NextSubscriptionState computes P11 transitions from the oldest unpaid due date:
// due+7d → read_only, due+14d → paused. Data is never deleted here.
func NextSubscriptionState(current SubscriptionState, oldestUnpaidDue *time.Time, now time.Time) SubscriptionState {
	if current == SubCanceled {
		return current
	}
	if oldestUnpaidDue == nil {
		switch current {
		case SubGrace, SubReadOnly, SubPaused:
			return SubActive
		}
		return current
	}
	overdue := now.Sub(*oldestUnpaidDue)
	switch {
	case overdue <= 0:
		return current
	case overdue <= GracePeriod:
		return SubGrace
	case overdue <= GracePeriod+ReadOnlyPeriod:
		return SubReadOnly
	default:
		return SubPaused
	}
}

// AllowsWrites reports whether config mutations are allowed in this state.
func (s SubscriptionState) AllowsWrites() bool {
	return s != SubReadOnly && s != SubPaused && s != SubCanceled
}

// AllowsAlerts reports whether detection alerts are delivered in this state.
func (s SubscriptionState) AllowsAlerts() bool { return s != SubPaused && s != SubCanceled }

// EmergencyState is an active emergency control.
type EmergencyState struct {
	ID       string
	Action   string // mute | pause_analysis | force_escalate | lockdown | panic
	TenantID string // "" = global
	SiteID   string // "" = whole tenant
	CameraID string // "" = whole site/tenant (scope "camera" sets it)
	Until    *time.Time
	Reason   string
}

// Applies reports whether the state is active for tenant/site/camera at now.
func (e EmergencyState) Applies(tenantID, siteID, cameraID string, now time.Time) bool {
	if e.Until != nil && !now.Before(*e.Until) {
		return false
	}
	if e.TenantID != "" && e.TenantID != tenantID {
		return false
	}
	if e.SiteID != "" && e.SiteID != siteID {
		return false
	}
	if e.CameraID != "" && e.CameraID != cameraID {
		return false
	}
	return true
}

// MaintenanceWindow suppresses alerts for a site (or single camera).
type MaintenanceWindow struct {
	ID       string
	TenantID string
	SiteID   string
	CameraID string
	StartsAt time.Time
	EndsAt   time.Time
}

// Active reports whether the window covers site/camera at now.
func (m MaintenanceWindow) Active(siteID, cameraID string, now time.Time) bool {
	if now.Before(m.StartsAt) || !now.Before(m.EndsAt) {
		return false
	}
	if m.SiteID != "" && m.SiteID != siteID {
		return false
	}
	if m.CameraID != "" && m.CameraID != cameraID {
		return false
	}
	return true
}

// PolicyInput is everything the alert policy needs; gathered by the use case.
type PolicyInput struct {
	TenantID, SiteID, CameraID, RuleID string
	Severity                           string
	VerificationStatus                 string
	RuleEnabled                        bool
	SeverityOverride                   string
	Cooldown                           time.Duration
	LastRaisedAt                       *time.Time // same dedupe key
	RecentCameraAlerts                 int        // raised for this camera within StormWindow
	StormActive                        bool       // a storm summary already raised in this window
	Subscription                       SubscriptionState
	Emergencies                        []EmergencyState
	Maintenance                        []MaintenanceWindow
	ShadowUntil                        *time.Time
	Now                                time.Time
}

// Storm detector defaults (A05).
const (
	DefaultStormWindow    = 2 * time.Minute
	DefaultStormThreshold = 6
	DefaultCooldown       = 5 * time.Minute
)

// PolicyDecision is the outcome.
type PolicyDecision struct {
	Raise          bool
	Reason         string // suppression reason or "raise"
	Severity       string
	DedupeKey      string
	Unverified     bool
	StormSummary   bool
	ForceEscalate  bool
	Lockdown       bool
	ShadowMode     bool
	StormThreshold int
}

// DedupeKey builds the cooldown key per (tenant, camera|site, rule).
func DedupeKey(tenantID, siteID, cameraID, ruleID string) string {
	loc := cameraID
	if loc == "" {
		loc = "site:" + siteID
	}
	return tenantID + ":" + loc + ":" + ruleID
}

// EvaluateAlertPolicy applies verification, rule enablement, subscription (P11),
// emergency mute/escalate/lockdown, maintenance (N06), cooldown and storm
// collapse (A05). It is pure; callers persist the outcome.
func EvaluateAlertPolicy(in PolicyInput, stormThreshold int) PolicyDecision {
	if stormThreshold <= 0 {
		stormThreshold = DefaultStormThreshold
	}
	sev := in.Severity
	if in.SeverityOverride != "" && ValidSeverity(in.SeverityOverride) {
		sev = in.SeverityOverride
	}
	d := PolicyDecision{Severity: sev, DedupeKey: DedupeKey(in.TenantID, in.SiteID, in.CameraID, in.RuleID), StormThreshold: stormThreshold}
	safety := IsSafetyCritical(in.RuleID, sev)
	suppress := func(r string) PolicyDecision { d.Raise, d.Reason = false, r; return d }

	switch in.VerificationStatus {
	case "rejected":
		return suppress("verification_rejected")
	case "unverified", "pending":
		// A01: never block critical alerts — deliver unverified for severity >= high.
		if SeverityRank(sev) < SeverityRank("high") {
			return suppress("unverified_low_severity")
		}
		d.Unverified = true
	}
	if !in.RuleEnabled && !safety {
		return suppress("rule_disabled")
	}
	if !in.Subscription.AllowsAlerts() && in.RuleID != RulePanic {
		return suppress("subscription_" + string(in.Subscription))
	}
	for _, e := range in.Emergencies {
		if !e.Applies(in.TenantID, in.SiteID, in.CameraID, in.Now) {
			continue
		}
		switch e.Action {
		case "mute":
			if !safety {
				return suppress("emergency_mute")
			}
		case "force_escalate":
			d.ForceEscalate = true
		case "lockdown":
			d.Lockdown, d.ForceEscalate = true, true
			d.Severity = MaxSeverity(d.Severity, "high")
		}
	}
	if !safety {
		for _, m := range in.Maintenance {
			if m.Active(in.SiteID, in.CameraID, in.Now) {
				return suppress("maintenance_window")
			}
		}
	}
	if in.ShadowUntil != nil && in.Now.Before(*in.ShadowUntil) {
		d.ShadowMode = true
	}
	// Cooldown 0 means "no cooldown" (explicitly configured); callers apply defaults.
	if in.Cooldown > 0 && in.LastRaisedAt != nil && in.Now.Sub(*in.LastRaisedAt) < in.Cooldown && !safety {
		return suppress("cooldown")
	}
	if !safety && in.RecentCameraAlerts >= stormThreshold {
		if in.StormActive {
			return suppress("storm_collapsed")
		}
		d.StormSummary = true
		d.Severity = MaxSeverity("medium", d.Severity)
		d.DedupeKey = DedupeKey(in.TenantID, in.SiteID, in.CameraID, RuleAlertStorm)
	}
	d.Raise, d.Reason = true, "raise"
	return d
}
