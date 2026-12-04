package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/watchman/gateway/internal/alerttext"
	"github.com/watchman/gateway/internal/contracts"
	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
)

// ErrPermanent marks messages that can never succeed (malformed, foreign
// tenant); consumers terminate them into the DLQ instead of redelivering.
var ErrPermanent = errors.New("permanent failure")

// Permanent wraps err as permanent.
func Permanent(err error) error { return fmt.Errorf("%w: %v", ErrPermanent, err) }

// IngestOutcome reports what happened to an event (for tests and metrics).
type IngestOutcome struct {
	Duplicate bool
	AlertID   string
	Decision  domain.PolicyDecision
}

// IngestEvent handles wm.event.detected.*: validate, idempotent upsert (A06),
// apply alert policy (severity, cooldown, storm collapse A05, maintenance N06,
// emergency mute/lockdown, subscription P11, shadow mode), resolve recipients
// and publish wm.alert.raise.*.
func (a *App) IngestEvent(ctx context.Context, subjectTenant string, raw []byte) (IngestOutcome, error) {
	var out IngestOutcome
	if err := contracts.Validate("event.detected", raw); err != nil {
		return out, Permanent(err)
	}
	var ev contracts.EventDetected
	if err := json.Unmarshal(raw, &ev); err != nil {
		return out, Permanent(err)
	}
	if subjectTenant != "" && subjectTenant != ev.TenantID {
		return out, Permanent(fmt.Errorf("subject tenant %s does not match payload tenant", subjectTenant))
	}
	ctx = WithPrincipal(ctx, SystemPrincipal())
	tq := ports.Query{TenantIDs: []string{ev.TenantID}}
	cams, err := a.Store.Find(ctx, tables.Cameras, ports.Query{TenantIDs: tq.TenantIDs, IncludeDeleted: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: ev.CameraID}, {Col: "site_id", Op: ports.OpEq, Val: ev.SiteID}}, Limit: 1})
	if err != nil {
		return out, err
	}
	if len(cams) == 0 {
		return out, Permanent(fmt.Errorf("camera %s not found in tenant/site", ev.CameraID))
	}
	// R9: raw gate sightings are persisted under logistics.gate.plate_seen
	// (catalog rule since migration 2026120200xx; the vehicle_movement alias
	// folds into it) and paired into vehicles_seen visits here (the ledger
	// moved from vision-worker). A database whose catalog predates plate_seen
	// still stores them under the legacy ANPR rule.
	if ev.RuleID == RulePlateSeen || ev.RuleID == RuleVehicleMovement {
		if ev.Attributes == nil {
			ev.Attributes = map[string]any{}
		}
		ev.Attributes["source_rule_id"] = ev.RuleID
		ev.RuleID, ev.Pack = RulePlateSeen, "logistics.gate"
	}
	def, err := a.ruleDefinition(ctx, ev.RuleID)
	if err != nil {
		return out, err
	}
	if def == nil && ev.RuleID == RulePlateSeen {
		ev.RuleID = RuleANPR
		if def, err = a.ruleDefinition(ctx, ev.RuleID); err != nil {
			return out, err
		}
	}
	if IsCustomRule(ev.RuleID) {
		// v1.2.1: custom prompt rules are tenant-owned; never DLQ an event of a
		// rule the tenant configured, never accept another tenant's rule.
		if def, err = a.customRuleDefinition(ctx, ev.TenantID, ev.RuleID); err != nil {
			return out, err
		}
	}
	if def == nil {
		return out, Permanent(fmt.Errorf("unknown rule %s", ev.RuleID))
	}
	tenants, err := a.Store.Find(ctx, tables.Tenants, ports.Query{TenantIDs: tq.TenantIDs, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: ev.TenantID}}, Limit: 1})
	if err != nil {
		return out, err
	}
	if len(tenants) == 0 {
		return out, Permanent(fmt.Errorf("tenant %s not found", ev.TenantID))
	}
	tenant := tenants[0]
	now := a.Now()
	vstatus := "skipped"
	verification := map[string]any{}
	if ev.Verification != nil {
		vstatus = ev.Verification.Status
		b, _ := json.Marshal(ev.Verification)
		_ = json.Unmarshal(b, &verification)
	}
	evRow := ports.Row{"id": ev.EventID, "tenant_id": ev.TenantID, "site_id": ev.SiteID, "camera_id": ev.CameraID, "rule_id": ev.RuleID,
		"pack": ev.Pack, "severity": ev.Severity, "started_at": ev.StartedAt.UTC(), "detected_at": ev.DetectedAt.UTC(), "received_at": now,
		"confidence": ev.Confidence, "verification_status": vstatus, "verification": verification, "zone_ids": nonNilStrings(ev.ZoneIDs),
		"objects": anySlice(ev.Objects), "attributes": nonNilMap(ev.Attributes), "trace_id": ev.TraceID, "schema_version": int64(ev.SchemaVersion)}
	if ev.EndedAt != nil {
		evRow["ended_at"] = ev.EndedAt.UTC()
	}
	if ev.SnapshotKey != nil && *ev.SnapshotKey != "" {
		evRow["snapshot_key"] = *ev.SnapshotKey
	}
	if ev.ClipRequestID != nil && *ev.ClipRequestID != "" {
		evRow["clip_request_id"] = *ev.ClipRequestID
	}
	var publish func(context.Context) error
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		if err := a.Store.Lock(ctx, "camera:"+ev.CameraID); err != nil {
			return err
		}
		_, inserted, err := a.Store.Insert(ctx, tables.Events, evRow, ports.InsertOpts{OnConflict: []string{"id", "started_at"}, DoNothing: true})
		if err != nil {
			return err
		}
		if !inserted {
			out.Duplicate = true
			// Redelivery: if the alert was persisted but its publish failed,
			// re-publish (JetStream dedupes on Nats-Msg-Id = alert_id).
			keys := []string{"evt:" + ev.EventID, "storm:evt:" + ev.EventID, "evt:" + ev.EventID + ":unknown_vehicle"}
			existing, err := a.Store.Find(ctx, tables.Alerts, ports.Query{TenantIDs: tq.TenantIDs, Filters: []ports.Filter{{Col: "dedupe_key", Op: ports.OpIn, Val: keys}, {Col: "status", Op: ports.OpNeq, Val: "suppressed"}}, Limit: 3})
			if err != nil {
				return err
			}
			for _, al := range existing {
				al := al
				out.AlertID = al.Str("id")
				prev := publish
				publish = func(ctx context.Context) error {
					if prev != nil {
						if err := prev(ctx); err != nil {
							return err
						}
					}
					return a.republish(ctx, al)
				}
			}
			return nil
		}
		var pubs []func(context.Context) error
		if IsPlateRule(ev.RuleID) {
			visit, err := a.RecordVehicle(ctx, ev)
			if err != nil {
				return err
			}
			if visit.Exited {
				limit, ddef, err := a.DetentionLimit(ctx, ev.TenantID, ev.SiteID, ev.CameraID)
				if err != nil {
					return err
				}
				if ddef != nil && limit > 0 && visit.Dwell > limit {
					pub, err := a.detentionAlert(ctx, visit.Visit, ddef, visit.Dwell, limit, "visit:"+visit.Visit.Str("id")+":detention")
					if err != nil {
						return err
					}
					if pub != nil {
						pubs = append(pubs, pub)
					}
				}
			}
			if expected := visit.Expected; expected != nil && !*expected {
				udef, err := a.ruleDefinition(ctx, RuleUnknownVehicle)
				if err != nil {
					return err
				}
				if udef != nil {
					uev := ev
					uev.RuleID, uev.Severity = RuleUnknownVehicle, udef.Str("default_severity")
					_, pub, err := a.alertForEvent(ctx, uev, tenant, udef, "skipped", "evt:"+ev.EventID+":unknown_vehicle")
					if err != nil {
						return err
					}
					if pub != nil {
						pubs = append(pubs, pub)
					}
				}
			}
		}
		if shadow, _ := ev.Attributes["shadow_mode"].(bool); shadow {
			// custom prompt rule in shadow (vision-worker.md §3.3): persisted, never alerted
			out.Decision = domain.PolicyDecision{Reason: "shadow_mode"}
		} else if def.Bool("emits_alert") {
			o, pub, err := a.alertForEvent(ctx, ev, tenant, def, vstatus, "evt:"+ev.EventID)
			if err != nil {
				return err
			}
			out.Decision, out.AlertID = o.Decision, o.AlertID
			if pub != nil {
				pubs = append(pubs, pub)
			}
		} else {
			out.Decision = domain.PolicyDecision{Reason: "analytics_only"}
		}
		if len(pubs) > 0 {
			publish = func(ctx context.Context) error {
				for _, p := range pubs {
					if err := p(ctx); err != nil {
						return err
					}
				}
				return nil
			}
		}
		return nil
	})
	if err != nil {
		var cerr *ports.ConstraintError
		if errors.As(err, &cerr) && errors.Is(err, ports.ErrConstraint) {
			return out, Permanent(err)
		}
		return out, err
	}
	if publish != nil {
		if err := publish(ctx); err != nil {
			return out, err // redelivery re-publishes (see duplicate branch)
		}
	}
	if ev.RuleID == RuleShutterState && !out.Duplicate {
		a.shutterAutoArm(ctx, ev.TenantID, ev.SiteID, ev.Attributes)
	}
	return out, nil
}

// Rule ids the gateway derives alerts for.
const (
	RuleANPR      = "logistics.gate.anpr_entry_exit"
	RulePlateSeen = "logistics.gate.plate_seen" // raw sighting from vision-worker (R9)
	// RuleVehicleMovement is the alias vision-worker uses for directed gate movements.
	RuleVehicleMovement = "logistics.gate.vehicle_movement"
	RuleUnknownVehicle  = "logistics.gate.unknown_vehicle"
	RuleDetention       = "logistics.gate.detention_exceeded"
)

// IsPlateRule reports whether events of ruleID feed the gate visit ledger.
func IsPlateRule(ruleID string) bool { return ruleID == RulePlateSeen || ruleID == RuleANPR }

// alertForEvent applies the alert policy to one event and raises/suppresses.
func (a *App) alertForEvent(ctx context.Context, ev contracts.EventDetected, tenant, def ports.Row, vstatus, dedupe string) (IngestOutcome, func(context.Context) error, error) {
	var out IngestOutcome
	in, ruleCfg, err := a.policyInput(ctx, ev, tenant, def, vstatus)
	if err != nil {
		return out, nil, err
	}
	dec := domain.EvaluateAlertPolicy(in, a.Cfg.StormThreshold)
	out.Decision = dec
	startedAt := ev.StartedAt.UTC()
	spec := AlertSpec{TenantID: ev.TenantID, SiteID: ev.SiteID, CameraID: ev.CameraID, EventID: ev.EventID, EventStartedAt: &startedAt,
		RuleID: ev.RuleID, Severity: dec.Severity, DedupeKey: dedupe, Unverified: dec.Unverified, ForceEscalate: dec.ForceEscalate,
		Lockdown: dec.Lockdown, Shadow: dec.ShadowMode || (ruleCfg != nil && ruleCfg.Bool("shadow")), Vars: alerttext.VarsFromAttributes(ev.Attributes)}
	spec.Vars["time"] = alerttext.FormatTime(ev.StartedAt)
	if ev.SnapshotKey != nil {
		spec.SnapshotKey = *ev.SnapshotKey
	}
	if ev.ClipRequestID != nil && *ev.ClipRequestID != "" && ids.Valid(*ev.ClipRequestID) {
		spec.ClipID = strings.ToLower(*ev.ClipRequestID)
		if err := a.ensureClipRow(ctx, ev); err != nil {
			return out, nil, err
		}
	}
	if ruleCfg != nil {
		spec.EscalationPolicyID = ruleCfg.Str("escalation_policy_id")
	}
	if !dec.Raise {
		return out, nil, a.recordSuppression(ctx, dec, spec)
	}
	if dec.StormSummary {
		spec.RuleID = domain.RuleAlertStorm
		spec.StormSummary = true
		spec.CollapsedCount = in.RecentCameraAlerts + 1
		spec.EventID, spec.EventStartedAt = "", nil
		spec.DedupeKey = "storm:" + dedupe
	}
	row, pub, err := a.RaiseAlert(ctx, spec)
	if err != nil {
		return out, nil, err
	}
	out.AlertID = row.Str("id")
	return out, pub, nil
}

func (a *App) republish(ctx context.Context, alert ports.Row) error {
	if alert.Str("status") == "resolved" && alert["resolved_at"] != nil && !strings.HasSuffix(alert.Str("dedupe_key"), domain.TemplateBackOnline) {
		return nil
	}
	rec, err := a.Store.Find(ctx, tables.AlertRecipients, ports.Query{TenantIDs: []string{alert.Str("tenant_id")}, Filters: []ports.Filter{{Col: "alert_id", Op: ports.OpEq, Val: alert.Str("id")}}})
	if err != nil {
		return err
	}
	var rs []Recipient
	for _, r := range rec {
		rs = append(rs, Recipient{UserID: r.Str("user_id"), PhoneE164: r.Str("phone_e164"), Channel: r.Str("channel"), Locale: r.Str("locale"), EscalationLevel: int(r.Int("escalation_level"))})
	}
	spec := AlertSpec{TenantID: alert.Str("tenant_id"), SiteID: alert.Str("site_id"), CameraID: alert.Str("camera_id"), EventID: alert.Str("event_id"),
		RuleID: alert.Str("rule_id"), Severity: alert.Str("severity"), DedupeKey: alert.Str("dedupe_key"), Unverified: alert.Bool("unverified"),
		Shadow: alert.Bool("is_shadow"), SnapshotKey: alert.Str("snapshot_key"), ClipID: alert.Str("clip_id")}
	var levels []EscalationLevel
	if pol, err := a.escalationPolicy(ctx, spec.TenantID, spec.SiteID, alert.Str("escalation_policy_id")); err == nil && pol != nil {
		lv, _ := pol["levels"].([]any)
		for _, l := range lv {
			m, _ := l.(map[string]any)
			levels = append(levels, EscalationLevel{Level: int(toF(m["level"])), AfterS: int(toF(m["after_s"])), Channels: toStrings(m["channels"])})
		}
	}
	site, cam, err := a.siteAndCamera(ctx, spec.TenantID, spec.SiteID, spec.CameraID)
	if err != nil {
		// SF-04: deliver the alert anyway (safety first) but without site/camera names; make it visible.
		a.Log.WarnContext(ctx, "alert raised without site/camera names: lookup failed", "tenant_id", spec.TenantID, "alert_id", alert.Str("id"), "err", err)
	}
	return a.Publish(ctx, "wm.alert.raise."+spec.TenantID, alert.Str("id"), a.alertRaisePayload(ctx, alert, rs, levels, spec, site, cam))
}

func nonNilStrings(s []string) []string {
	if s == nil {
		return []string{}
	}
	return s
}

func anySlice(m []map[string]any) []any {
	out := make([]any, 0, len(m))
	for _, x := range m {
		out = append(out, x)
	}
	return out
}

// effectiveRuleConfig returns the most specific rule config (camera > site > tenant).
func (a *App) effectiveRuleConfig(ctx context.Context, tenantID, siteID, cameraID, ruleID string) (ports.Row, error) {
	rows, err := a.Store.Find(ctx, tables.RuleConfigs, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "rule_id", Op: ports.OpEq, Val: ruleID}}, Limit: 100})
	if err != nil {
		return nil, err
	}
	var best ports.Row
	bestScore := -1
	for _, r := range rows {
		score := -1
		switch {
		case r.Str("camera_id") == cameraID && cameraID != "":
			score = 2
		case r["camera_id"] == nil && r.Str("site_id") == siteID && siteID != "":
			score = 1
		case r["camera_id"] == nil && r["site_id"] == nil:
			score = 0
		}
		if score > bestScore {
			best, bestScore = r, score
		}
	}
	return best, nil
}

func (a *App) activeEmergencies(ctx context.Context, tenantID string) ([]domain.EmergencyState, error) {
	now := a.Now()
	rows, err := a.Store.Find(ctx, tables.EmergencyStates, ports.Query{AllTenants: true, Filters: []ports.Filter{
		{Col: "ended_at", Op: ports.OpIsNull}, {Col: "expires_at", Op: ports.OpGt, Val: now}}, Limit: 500})
	if err != nil {
		return nil, err
	}
	var out []domain.EmergencyState
	for _, r := range rows {
		if r["tenant_id"] != nil && r.Str("tenant_id") != tenantID {
			continue
		}
		if st := r.Time("started_at"); st != nil && st.After(now) {
			continue
		}
		out = append(out, domain.EmergencyState{ID: r.Str("id"), Action: r.Str("action"), TenantID: r.Str("tenant_id"), SiteID: r.Str("site_id"), CameraID: r.Str("camera_id"), Until: r.Time("expires_at"), Reason: r.Str("reason")})
	}
	return out, nil
}

func (a *App) activeMaintenance(ctx context.Context, tenantID string) ([]domain.MaintenanceWindow, error) {
	now := a.Now()
	rows, err := a.Store.Find(ctx, tables.MaintenanceWindows, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{
		{Col: "cancelled_at", Op: ports.OpIsNull}, {Col: "starts_at", Op: ports.OpLte, Val: now}, {Col: "ends_at", Op: ports.OpGt, Val: now}}, Limit: 200})
	if err != nil {
		return nil, err
	}
	out := make([]domain.MaintenanceWindow, 0, len(rows))
	for _, r := range rows {
		mw := domain.MaintenanceWindow{ID: r.Str("id"), TenantID: tenantID, SiteID: r.Str("site_id"), CameraID: r.Str("camera_id"), StartsAt: *r.Time("starts_at"), EndsAt: *r.Time("ends_at")}
		out = append(out, mw)
	}
	return out, nil
}

func (a *App) policyInput(ctx context.Context, ev contracts.EventDetected, tenant, def ports.Row, vstatus string) (domain.PolicyInput, ports.Row, error) {
	now := a.Now()
	in := domain.PolicyInput{TenantID: ev.TenantID, SiteID: ev.SiteID, CameraID: ev.CameraID, RuleID: ev.RuleID, Severity: ev.Severity,
		VerificationStatus: vstatus, RuleEnabled: def.Bool("enabled"), Subscription: domain.SubscriptionState(tenant.Str("status")), Now: now,
		Cooldown: time.Duration(def.Int("default_cooldown_s")) * time.Second}
	if tenant.Str("status") == "onboarding" {
		in.Subscription = domain.SubActive
	}
	cfg, err := a.effectiveRuleConfig(ctx, ev.TenantID, ev.SiteID, ev.CameraID, ev.RuleID)
	if err != nil {
		return in, nil, err
	}
	if def["default_cooldown_s"] == nil {
		in.Cooldown = a.Cfg.DefaultCooldown
	}
	if cfg != nil {
		in.RuleEnabled = in.RuleEnabled && cfg.Bool("enabled")
		in.SeverityOverride = cfg.Str("severity")
		if cfg["cooldown_s"] != nil {
			in.Cooldown = time.Duration(cfg.Int("cooldown_s")) * time.Second
		}
	}
	if in.Emergencies, err = a.activeEmergencies(ctx, ev.TenantID); err != nil {
		return in, nil, err
	}
	if in.Maintenance, err = a.activeMaintenance(ctx, ev.TenantID); err != nil {
		return in, nil, err
	}
	shadow := tenant.Time("shadow_mode_until")
	if site, _, err := a.siteAndCamera(ctx, ev.TenantID, ev.SiteID, ""); err == nil && site != nil {
		if s := site.Time("shadow_mode_until"); s != nil && (shadow == nil || s.After(*shadow)) {
			shadow = s
		}
	}
	in.ShadowUntil = shadow
	sev := in.Severity
	if in.SeverityOverride != "" {
		sev = in.SeverityOverride
	}
	last, err := a.lastRaised(ctx, ev.TenantID, ev.SiteID, ev.CameraID, ev.RuleID)
	if err != nil {
		return in, nil, err
	}
	_ = sev
	if last != nil {
		in.LastRaisedAt = last.Time("created_at")
	}
	since := now.Add(-a.Cfg.StormWindow)
	n, err := a.Store.Count(ctx, tables.Alerts, ports.Query{TenantIDs: []string{ev.TenantID}, Filters: []ports.Filter{
		{Col: "camera_id", Op: ports.OpEq, Val: ev.CameraID}, {Col: "created_at", Op: ports.OpGte, Val: since}, {Col: "status", Op: ports.OpNeq, Val: "suppressed"}}})
	if err != nil {
		return in, nil, err
	}
	in.RecentCameraAlerts = int(n)
	storms, err := a.Store.Count(ctx, tables.Alerts, ports.Query{TenantIDs: []string{ev.TenantID}, Filters: []ports.Filter{
		{Col: "camera_id", Op: ports.OpEq, Val: ev.CameraID}, {Col: "rule_id", Op: ports.OpEq, Val: domain.RuleAlertStorm}, {Col: "created_at", Op: ports.OpGte, Val: since}}})
	if err != nil {
		return in, nil, err
	}
	in.StormActive = storms > 0
	return in, cfg, nil
}

// recordSuppression keeps an auditable trace of suppressed alerts.
func (a *App) recordSuppression(ctx context.Context, dec domain.PolicyDecision, spec AlertSpec) error {
	reason := map[string]string{"maintenance_window": "maintenance", "emergency_mute": "mute", "cooldown": "cooldown", "storm_collapsed": "storm",
		"subscription_paused": "tenant_paused", "subscription_cancelled": "tenant_paused"}[dec.Reason]
	a.Metrics.AlertsSuppressed.WithLabelValues(dec.Reason).Inc()
	switch reason {
	case "":
		return nil // verification rejected / rule disabled: event kept, no alert
	case "cooldown", "storm":
		// collapse into the newest alert for this key/camera instead of a new row
		rule := spec.RuleID
		if reason == "storm" {
			rule = domain.RuleAlertStorm
		}
		last, err := a.lastRaised(ctx, spec.TenantID, spec.SiteID, spec.CameraID, rule)
		if err != nil || last == nil {
			return err
		}
		_, err = a.Store.Update(ctx, tables.Alerts, ports.Query{TenantIDs: []string{spec.TenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: last.Str("id")}}},
			ports.Row{"collapsed_count": last.Int("collapsed_count") + 1})
		return err
	default:
		spec.SuppressedReason = reason
		_, _, err := a.RaiseAlert(ctx, spec)
		return err
	}
}

func (a *App) ensureClipRow(ctx context.Context, ev contracts.EventDetected) error {
	if !ids.Valid(*ev.ClipRequestID) {
		return nil
	}
	from := ev.StartedAt.Add(-5 * time.Second)
	to := from.Add(20 * time.Second)
	_, _, err := a.Store.Insert(ctx, tables.Clips, ports.Row{"id": *ev.ClipRequestID, "tenant_id": ev.TenantID, "site_id": ev.SiteID, "camera_id": ev.CameraID,
		"event_id": ev.EventID, "event_started_at": ev.StartedAt.UTC(), "from_ts": from, "to_ts": to, "quality": "main", "reason": "event", "status": "requested"},
		ports.InsertOpts{OnConflict: []string{"id"}, DoNothing: true})
	return err
}
