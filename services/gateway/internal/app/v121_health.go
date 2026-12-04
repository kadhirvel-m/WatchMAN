package app

// Contract v1.2.1: recorder health issues (BL-02) and persistent poor image
// quality (BL-20) raise alerts through the normal alert policy (pause, mute,
// maintenance, shadow, snooze) with per-rule cooldown, one open alert per
// (site, camera | site-wide, rule) and auto-resolve when the condition clears.

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/watchman/gateway/internal/alerttext"
	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
)

// Recorder health rules managed by the gateway (raise + auto-resolve).
const (
	RuleHDDError          = "platform.health.hdd_error"
	RuleRecordingStopped  = "platform.health.recording_stopped"
	RuleRecordingGap      = "platform.health.recording_gap"
	RuleClockDrift        = "platform.health.clock_drift"
	RuleRecorderUnreach   = "platform.health.recorder_unreachable"
	RuleRecorderAuth      = "platform.health.recorder_auth_failed"
	RuleImageQuality      = "platform.health.image_quality"
	RuleDrill             = "platform.emergency.drill"
	qualityClearAfter     = 30 * time.Minute
	qualityPoorPersistFor = 2 // distinct poor camera-hours in the last 3 h
)

// recorderRuleOf maps a health.recorder issue onto its alert rule. Gaps get
// their own (lower-severity) rule even when an older stream-gateway still
// labels them recording_stopped.
func recorderRuleOf(code, ruleID string) string {
	switch code {
	case "recording_gap":
		return RuleRecordingGap
	case "recording_stopped":
		return RuleRecordingStopped
	case "hdd_missing", "hdd_error", "hdd_unformatted":
		return RuleHDDError
	case "clock_drift":
		return RuleClockDrift
	case "unreachable", "api_error":
		return RuleRecorderUnreach
	case "api_auth_failed", "account_locked":
		return RuleRecorderAuth
	}
	return ruleID
}

// condKey identifies one alertable condition.
type condKey struct{ rule, camera string }

type condition struct {
	severity, detail string
}

// syncConditions raises alerts for active conditions and resolves open alerts
// of managed (rule, camera) pairs that are no longer active. Must run in a Tx;
// returns the publishes to run after commit.
func (a *App) syncConditions(ctx context.Context, tenantID, siteID string, active map[condKey]condition, managed []condKey, reason string) ([]func(context.Context) error, error) {
	var pubs []func(context.Context) error
	now := a.Now()
	for k, c := range active {
		open, err := a.openAlerts(ctx, tenantID, siteID, k.camera, k.rule)
		if err != nil {
			return nil, a.StoreErr(err, "alerts")
		}
		if len(open) > 0 {
			continue // dedupe: one open alert per condition
		}
		def, err := a.ruleDefinition(ctx, k.rule)
		if err != nil {
			return nil, err
		}
		if def == nil || !def.Bool("emits_alert") {
			continue
		}
		cool := time.Duration(def.Int("default_cooldown_s")) * time.Second
		if last, err := a.lastRaised(ctx, tenantID, siteID, k.camera, k.rule); err != nil {
			return nil, a.StoreErr(err, "alerts")
		} else if last != nil && cool > 0 {
			if t := last.Time("created_at"); t != nil && now.Sub(*t) < cool {
				continue // cooldown
			}
		}
		sev := c.severity
		if sev == "" || sev == "info" {
			sev = def.Str("default_severity")
		}
		pub, err := a.raiseCondition(ctx, tenantID, siteID, k.camera, k.rule, sev, c.detail, now)
		if err != nil {
			return nil, err
		}
		if pub != nil {
			pubs = append(pubs, pub)
		}
	}
	for _, k := range managed {
		if _, on := active[k]; on {
			continue
		}
		p, err := a.resolveCondition(ctx, tenantID, siteID, k.camera, k.rule, reason, 0)
		if err != nil {
			return nil, err
		}
		pubs = append(pubs, p...)
	}
	return pubs, nil
}

// raiseCondition runs the alert policy for a health condition and raises it.
func (a *App) raiseCondition(ctx context.Context, tenantID, siteID, cameraID, ruleID, severity, detail string, now time.Time) (func(context.Context) error, error) {
	tenant, err := a.Store.Find(ctx, tables.Tenants, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: tenantID}}, Limit: 1})
	if err != nil || len(tenant) == 0 {
		return nil, err
	}
	in := domain.PolicyInput{TenantID: tenantID, SiteID: siteID, CameraID: cameraID, RuleID: ruleID, Severity: severity, RuleEnabled: true,
		Subscription: domain.SubscriptionState(tenant[0].Str("status")), Now: now, Cooldown: time.Second, VerificationStatus: "skipped"}
	if tenant[0].Str("status") == "onboarding" {
		in.Subscription = domain.SubActive
	}
	if in.Emergencies, err = a.activeEmergencies(ctx, tenantID); err != nil {
		return nil, err
	}
	if in.Maintenance, err = a.activeMaintenance(ctx, tenantID); err != nil {
		return nil, err
	}
	in.ShadowUntil = tenant[0].Time("shadow_mode_until")
	dec := domain.EvaluateAlertPolicy(in, 1<<30)
	spec := AlertSpec{TenantID: tenantID, SiteID: siteID, CameraID: cameraID, RuleID: ruleID, Severity: dec.Severity, Shadow: dec.ShadowMode,
		DedupeKey: fmt.Sprintf("health:%s:%d", domain.DedupeKey(tenantID, siteID, cameraID, ruleID), now.UnixNano()), IncludeSupport: ruleID == RuleHDDError,
		Vars: map[string]string{"time": alerttext.FormatTime(now), "detail": firstN(detail, 200)}}
	if !dec.Raise {
		return nil, a.recordSuppression(ctx, dec, spec)
	}
	_, pub, err := a.RaiseAlert(ctx, spec)
	return pub, err
}

// resolveCondition auto-resolves open alerts of a condition (older than
// minAge, for hysteresis).
func (a *App) resolveCondition(ctx context.Context, tenantID, siteID, cameraID, ruleID, reason string, minAge time.Duration) ([]func(context.Context) error, error) {
	open, err := a.openAlerts(ctx, tenantID, siteID, cameraID, ruleID)
	if err != nil {
		return nil, a.StoreErr(err, "alerts")
	}
	now := a.Now()
	var pubs []func(context.Context) error
	for _, al := range open {
		if t := al.Time("created_at"); minAge > 0 && t != nil && now.Sub(*t) < minAge {
			continue
		}
		set := ports.Row{"status": "resolved", "resolved_at": now, "resolution_note": "auto-resolved: " + reason, "next_escalation_at": nil}
		if _, err := a.Store.Update(ctx, tables.Alerts, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: al.Str("id")}}}, set); err != nil {
			return nil, a.StoreErr(err, "alert")
		}
		pub, err := a.recordResolve(ctx, tenantID, al.Str("id"), SystemUserID, "system", "auto-resolved: "+reason)
		if err != nil {
			return nil, err
		}
		pubs = append(pubs, pub)
	}
	return pubs, nil
}

// recorderConditions turns a health.recorder report into active and managed
// conditions. Channel conditions are keyed by camera; recorder-level ones are
// site-wide. When the recorder could not be read (unreachable, auth stopped,
// locked, error) the disk / channel / clock state is unknown, so those are
// neither raised nor resolved.
func recorderConditions(m map[string]any) (map[condKey]condition, []condKey) {
	active := map[condKey]condition{}
	status := strOf(m["status"])
	readable := status == "ok" || status == "degraded"
	var managed []condKey
	managed = append(managed, condKey{RuleRecorderUnreach, ""}, condKey{RuleRecorderAuth, ""})
	if readable {
		managed = append(managed, condKey{RuleHDDError, ""}, condKey{RuleClockDrift, ""})
		for _, ch := range toAnySlice(m["channels"]) {
			if c, ok := ch.(map[string]any); ok && strOf(c["camera_id"]) != "" {
				cam := strings.ToLower(strOf(c["camera_id"]))
				managed = append(managed, condKey{RuleRecordingStopped, cam}, condKey{RuleRecordingGap, cam})
			}
		}
	}
	for _, it := range toAnySlice(m["issues"]) {
		is, ok := it.(map[string]any)
		if !ok {
			continue
		}
		rule := recorderRuleOf(strOf(is["code"]), strOf(is["rule_id"]))
		cam := ""
		if rule == RuleRecordingStopped || rule == RuleRecordingGap {
			cam = strings.ToLower(strOf(is["camera_id"]))
			if cam == "" {
				continue
			}
		}
		k := condKey{rule, cam}
		prev, seen := active[k]
		c := condition{severity: strOf(is["severity"]), detail: strOf(is["detail"])}
		if seen && sevRank[prev.severity] >= sevRank[c.severity] {
			continue
		}
		active[k] = c
	}
	return active, managed
}


// recorderHealthAlerts applies recorderConditions for one recorder report.
func (a *App) recorderHealthAlerts(ctx context.Context, tenantID, siteID string, m map[string]any) ([]func(context.Context) error, error) {
	active, managed := recorderConditions(m)
	// drop camera conditions for cameras outside this tenant/site
	for k := range active {
		if k.camera == "" {
			continue
		}
		if cam, err := a.cameraOf(ctx, tenantID, siteID, k.camera); err != nil {
			return nil, err
		} else if cam == nil {
			delete(active, k)
		}
	}
	return a.syncConditions(ctx, tenantID, siteID, active, managed, "recorder healthy again")
}

// qualityAlerts raises platform.health.image_quality when a camera stayed poor
// for qualityPoorPersistFor distinct hours of the last 3 h (backstop for the
// vision-worker event of the same rule) and resolves it once reports have been
// clean for qualityClearAfter.
func (a *App) qualityAlerts(ctx context.Context, tenantID, siteID, cameraID, status string, issues []string, at time.Time) ([]func(context.Context) error, error) {
	switch status {
	case "good":
		return a.resolveCondition(ctx, tenantID, siteID, cameraID, RuleImageQuality, "image quality back to normal", qualityClearAfter)
	case "poor":
		rows, err := a.Store.Find(ctx, tables.CameraQuality, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "camera_id", Op: ports.OpEq, Val: cameraID},
			{Col: "checked_at", Op: ports.OpGte, Val: at.Add(-3 * time.Hour)}}, OrderBy: []ports.Order{{Col: "checked_at", Desc: true}}, Limit: 4})
		if err != nil {
			return nil, a.StoreErr(err, "camera quality")
		}
		poor := 0
		for _, r := range rows {
			if r.Str("status") != "poor" {
				return nil, nil // not persistent
			}
			poor++
		}
		if poor < qualityPoorPersistFor {
			return nil, nil
		}
		return a.syncConditions(ctx, tenantID, siteID, map[condKey]condition{{RuleImageQuality, cameraID}: {detail: strings.Join(issues, ", ")}}, nil, "")
	}
	return nil, nil
}
