package domain

import "time"

// Health thresholds (V01, V02, V12).
const (
	OfflineAlertAfter   = 2 * time.Minute
	HealthAlertCooldown = 30 * time.Minute
)

// CameraHealth is the persisted view of one camera's health.
type CameraHealth struct {
	CameraID    string
	SiteID      string
	Status      string    // online|degraded|offline|tampered|auth_failed|unreachable|unknown
	StatusSince time.Time // when the current status began
}

// IsDown reports statuses meaning "we cannot see the camera".
func IsDown(status string) bool {
	return status == "offline" || status == "unreachable"
}

// HealthAction is what the gateway must do after a health update.
type HealthAction struct {
	Raise    bool // raise alert (false = resolve open alerts of RuleID)
	RuleID   string
	Severity string
	SiteWide bool
	CameraID string
	Reason   string
	Template string // catalog key overriding the rule text (e.g. back-online notice)
}

// HealthInput carries the camera's new status plus the site's camera states.
type HealthInput struct {
	Camera      CameraHealth   // already updated with the new status
	Previous    string         // previous status
	SiteCameras []CameraHealth // all cameras of the site incl. this one (updated)
	// LastRaised returns when RuleID was last raised for the dedupe key (nil = never)
	LastRaised func(ruleID string, siteWide bool) *time.Time
	// OpenAlert reports whether an unresolved alert exists for RuleID.
	OpenAlert func(ruleID string, siteWide bool) bool
	Now       time.Time
}

func cooledDown(last *time.Time, now time.Time) bool {
	return last == nil || now.Sub(*last) >= HealthAlertCooldown
}

// EvaluateHealth decides alerts for a camera health transition.
//
//   - V01/V12: if every camera of the site has been down for >= 2 min raise one
//     site_offline alert (cooldown 30 min); otherwise a single camera down for
//     >= 2 min raises camera_offline. When the site/camera recovers, open
//     offline alerts are auto-resolved and a "back online" notice is raised.
//   - V02: auth_failed raises dvr_auth_failed (tenant admin + support) once per cooldown.
//   - tampered raises camera_tamper (high).
func EvaluateHealth(in HealthInput) []HealthAction {
	var out []HealthAction
	c := in.Camera
	switch c.Status {
	case "auth_failed":
		if !in.OpenAlert(RuleAuthFailed, false) && cooledDown(in.LastRaised(RuleAuthFailed, false), in.Now) {
			out = append(out, HealthAction{Raise: true, RuleID: RuleAuthFailed, Severity: "high", CameraID: c.CameraID, Reason: "dvr_auth_failed"})
		}
	case "tampered":
		if !in.OpenAlert(RuleTamper, false) && cooledDown(in.LastRaised(RuleTamper, false), in.Now) {
			out = append(out, HealthAction{Raise: true, RuleID: RuleTamper, Severity: "high", CameraID: c.CameraID, Reason: "tamper"})
		}
	case "online", "degraded":
		if IsDown(in.Previous) || in.Previous == "auth_failed" || in.Previous == "tampered" {
			if in.OpenAlert(RuleSiteOffline, true) {
				out = append(out, HealthAction{Raise: false, RuleID: RuleSiteOffline, SiteWide: true, Reason: "site_back_online"},
					HealthAction{Raise: true, RuleID: RuleSiteOffline, Template: TemplateBackOnline, Severity: "info", SiteWide: true, Reason: "site_back_online"})
			}
			for _, r := range []string{RuleCameraOffline, RuleAuthFailed, RuleTamper} {
				if in.OpenAlert(r, false) {
					out = append(out, HealthAction{Raise: false, RuleID: r, CameraID: c.CameraID, Reason: "camera_recovered"})
				}
			}
		}
	}
	if IsDown(c.Status) {
		siteDown := len(in.SiteCameras) > 0
		for _, sc := range in.SiteCameras {
			if !IsDown(sc.Status) || in.Now.Sub(sc.StatusSince) < OfflineAlertAfter {
				siteDown = false
				break
			}
		}
		switch {
		case siteDown:
			if !in.OpenAlert(RuleSiteOffline, true) && cooledDown(in.LastRaised(RuleSiteOffline, true), in.Now) {
				out = append(out, HealthAction{Raise: true, RuleID: RuleSiteOffline, Severity: "high", SiteWide: true, Reason: "power_or_internet_down"})
			}
		case in.Now.Sub(c.StatusSince) >= OfflineAlertAfter:
			if !in.OpenAlert(RuleSiteOffline, true) && !in.OpenAlert(RuleCameraOffline, false) && cooledDown(in.LastRaised(RuleCameraOffline, false), in.Now) {
				out = append(out, HealthAction{Raise: true, RuleID: RuleCameraOffline, Severity: "medium", CameraID: c.CameraID, Reason: "camera_offline"})
			}
		}
	}
	return out
}
