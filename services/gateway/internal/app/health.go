package app

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/watchman/gateway/internal/alerttext"
	"github.com/watchman/gateway/internal/contracts"
	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
)

// HandleCameraHealth persists wm.health.camera.* and raises/resolves
// site_offline, camera_offline, dvr_auth_failed and camera_tamper alerts with
// cooldown and auto-resolve (V01, V02, V12).
func (a *App) HandleCameraHealth(ctx context.Context, subjectTenant string, raw []byte) ([]domain.HealthAction, error) {
	if err := contracts.Validate("health.camera", raw); err != nil {
		return nil, Permanent(err)
	}
	var h contracts.HealthCamera
	if err := json.Unmarshal(raw, &h); err != nil {
		return nil, Permanent(err)
	}
	if subjectTenant != "" && subjectTenant != h.TenantID {
		return nil, Permanent(fmt.Errorf("tenant mismatch"))
	}
	ctx = WithPrincipal(ctx, SystemPrincipal())
	tq := []string{h.TenantID}
	cams, err := a.Store.Find(ctx, tables.Cameras, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: h.CameraID}, {Col: "site_id", Op: ports.OpEq, Val: h.SiteID}}, Limit: 1})
	if err != nil {
		return nil, err
	}
	if len(cams) == 0 {
		return nil, Permanent(fmt.Errorf("camera %s not in tenant/site", h.CameraID))
	}
	now := a.Now() // V07: gateway receive time is the truth
	var actions []domain.HealthAction
	var publishes []func(context.Context) error
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		if err := a.Store.Lock(ctx, "site-health:"+h.SiteID); err != nil {
			return err
		}
		prevRows, err := a.Store.Find(ctx, tables.CameraHealth, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "camera_id", Op: ports.OpEq, Val: h.CameraID}}, Limit: 1})
		if err != nil {
			return err
		}
		prev := "unknown"
		if len(prevRows) == 1 {
			prev = prevRows[0].Str("status")
			if r := prevRows[0].Time("reported_at"); r != nil && h.At.Before(*r) {
				return nil // out-of-order message: ignore
			}
		}
		row := ports.Row{"camera_id": h.CameraID, "tenant_id": h.TenantID, "site_id": h.SiteID, "status": h.Status, "fps_in": h.FPSIn,
			"bitrate_kbps": int64(h.BitrateKbps), "consecutive_failures": int64(h.ConsecutiveFailures), "reported_at": h.At.UTC()}
		if h.Reason != nil {
			row["reason"] = *h.Reason
		}
		if h.LastFrameAt != nil {
			row["last_frame_at"] = h.LastFrameAt.UTC()
		}
		if _, _, err := a.Store.Insert(ctx, tables.CameraHealth, row, ports.InsertOpts{OnConflict: []string{"camera_id"},
			Update: []string{"status", "reason", "fps_in", "bitrate_kbps", "last_frame_at", "consecutive_failures", "reported_at"}}); err != nil {
			return err
		}
		if !a.DBTriggers() && prev != h.Status {
			// emulate wm.log_camera_health_change()
			if _, _, err := a.Store.Insert(ctx, tables.CameraStatusChanges, ports.Row{"tenant_id": h.TenantID, "site_id": h.SiteID, "camera_id": h.CameraID,
				"from_status": nullIfUnknown(prev), "to_status": h.Status, "changed_at": now}, ports.InsertOpts{}); err != nil {
				return err
			}
			if _, err := a.Store.Update(ctx, tables.Cameras, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: h.CameraID}}}, ports.Row{"status": h.Status}); err != nil {
				return err
			}
		}
		if h.PtsDriftMs != nil {
			// R6/R9 (V07): persist the recorder clock drift reported by stream-gateway.
			if err := a.persistClockOffset(ctx, h.TenantID, cams[0].Str("recorder_id"), *h.PtsDriftMs); err != nil {
				return err
			}
		}
		if h.Status == "auth_failed" && prev != "auth_failed" {
			// V02: count on the recorder so stream-gateway stops after 3 (it reads auth_failures).
			if rid := cams[0].Str("recorder_id"); rid != "" {
				recs, err := a.Store.Find(ctx, tables.Recorders, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: rid}}, Limit: 1})
				if err == nil && len(recs) == 1 {
					_, _ = a.Store.Update(ctx, tables.Recorders, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: rid}}},
						ports.Row{"auth_failures": recs[0].Int("auth_failures") + 1})
				}
			}
		}
		siteCams, err := a.siteHealth(ctx, h.TenantID, h.SiteID, now)
		if err != nil {
			return err
		}
		var self domain.CameraHealth
		for _, c := range siteCams {
			if c.CameraID == h.CameraID {
				self = c
			}
		}
		if self.CameraID == "" {
			self = domain.CameraHealth{CameraID: h.CameraID, SiteID: h.SiteID, Status: h.Status, StatusSince: now}
			siteCams = append(siteCams, self)
		}
		in := domain.HealthInput{Camera: self, Previous: prev, SiteCameras: siteCams, Now: now,
			LastRaised: func(rule string, siteWide bool) *time.Time {
				cam := h.CameraID
				if siteWide {
					cam = ""
				}
				last, _ := a.lastRaised(ctx, h.TenantID, h.SiteID, cam, rule)
				if last == nil {
					return nil
				}
				return last.Time("created_at")
			},
			OpenAlert: func(rule string, siteWide bool) bool {
				cam := h.CameraID
				if siteWide {
					cam = ""
				}
				rows, _ := a.openAlerts(ctx, h.TenantID, h.SiteID, cam, rule)
				return len(rows) > 0
			}}
		actions = domain.EvaluateHealth(in)
		for _, act := range actions {
			pubs, err := a.applyHealthAction(ctx, h, act, now)
			if err != nil {
				return err
			}
			publishes = append(publishes, pubs...)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	for _, p := range publishes {
		if err := p(ctx); err != nil {
			return actions, err
		}
	}
	return actions, nil
}

func nullIfUnknown(s string) any {
	if s == "unknown" || s == "" {
		return nil
	}
	return s
}

// siteHealth returns every camera of the site with its status and since-time.
func (a *App) siteHealth(ctx context.Context, tenantID, siteID string, now time.Time) ([]domain.CameraHealth, error) {
	tq := []string{tenantID}
	cams, err := a.Store.Find(ctx, tables.Cameras, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "site_id", Op: ports.OpEq, Val: siteID}}, Limit: 512})
	if err != nil {
		return nil, err
	}
	hs, err := a.Store.Find(ctx, tables.CameraHealth, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "site_id", Op: ports.OpEq, Val: siteID}}, Limit: 512})
	if err != nil {
		return nil, err
	}
	status := map[string]string{}
	for _, r := range hs {
		status[r.Str("camera_id")] = r.Str("status")
	}
	var out []domain.CameraHealth
	for _, c := range cams {
		id := c.Str("id")
		st, ok := status[id]
		if !ok {
			continue // never reported: not counted (unknown)
		}
		since := now
		ch, err := a.Store.Find(ctx, tables.CameraStatusChanges, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "camera_id", Op: ports.OpEq, Val: id}},
			OrderBy: []ports.Order{{Col: "changed_at", Desc: true}, {Col: "id", Desc: true}}, Limit: 1})
		if err != nil {
			return nil, err
		}
		if len(ch) == 1 && ch[0].Str("to_status") == st {
			since = *ch[0].Time("changed_at")
		}
		out = append(out, domain.CameraHealth{CameraID: id, SiteID: siteID, Status: st, StatusSince: since})
	}
	return out, nil
}

func (a *App) applyHealthAction(ctx context.Context, h contracts.HealthCamera, act domain.HealthAction, now time.Time) ([]func(context.Context) error, error) {
	cam := act.CameraID
	if act.SiteWide {
		cam = ""
	}
	if !act.Raise {
		open, err := a.openAlerts(ctx, h.TenantID, h.SiteID, cam, act.RuleID)
		if err != nil {
			return nil, err
		}
		var pubs []func(context.Context) error
		for _, al := range open {
			set := ports.Row{"status": "resolved", "resolved_at": now, "resolution_note": "auto-resolved: " + act.Reason, "next_escalation_at": nil}
			if _, err := a.Store.Update(ctx, tables.Alerts, ports.Query{TenantIDs: []string{h.TenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: al.Str("id")}}}, set); err != nil {
				return nil, err
			}
			pub, err := a.recordResolve(ctx, h.TenantID, al.Str("id"), SystemUserID, "system", "auto-resolved: "+act.Reason)
			if err != nil {
				return nil, err
			}
			pubs = append(pubs, pub)
		}
		return pubs, nil
	}
	// Health alerts respect pause (P11), mute and maintenance like detections.
	tenant, err := a.Store.Find(ctx, tables.Tenants, ports.Query{TenantIDs: []string{h.TenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: h.TenantID}}, Limit: 1})
	if err != nil || len(tenant) == 0 {
		return nil, err
	}
	in := domain.PolicyInput{TenantID: h.TenantID, SiteID: h.SiteID, CameraID: cam, RuleID: act.RuleID, Severity: act.Severity, RuleEnabled: true,
		Subscription: domain.SubscriptionState(tenant[0].Str("status")), Now: now, Cooldown: time.Second, VerificationStatus: "skipped"}
	if tenant[0].Str("status") == "onboarding" {
		in.Subscription = domain.SubActive
	}
	if in.Emergencies, err = a.activeEmergencies(ctx, h.TenantID); err != nil {
		return nil, err
	}
	if in.Maintenance, err = a.activeMaintenance(ctx, h.TenantID); err != nil {
		return nil, err
	}
	in.ShadowUntil = tenant[0].Time("shadow_mode_until")
	dec := domain.EvaluateAlertPolicy(in, 1<<30)
	spec := AlertSpec{TenantID: h.TenantID, SiteID: h.SiteID, CameraID: cam, RuleID: act.RuleID, Severity: dec.Severity,
		DedupeKey: fmt.Sprintf("health:%s:%d", domain.DedupeKey(h.TenantID, h.SiteID, cam, act.RuleID), now.UnixNano()), IncludeSupport: act.RuleID == domain.RuleAuthFailed || act.RuleID == domain.RuleSiteOffline,
		Shadow: dec.ShadowMode, Resolved: act.Template == domain.TemplateBackOnline, TemplateKey: act.Template, Vars: map[string]string{"time": alerttext.FormatTime(now)}}
	if act.Template != "" {
		spec.DedupeKey += ":" + act.Template
	}
	if !dec.Raise {
		return nil, a.recordSuppression(ctx, dec, spec)
	}
	_, pub, err := a.RaiseAlert(ctx, spec)
	if err != nil {
		return nil, err
	}
	return []func(context.Context) error{pub}, nil
}

// SweepOfflineCameras re-evaluates cameras that are down so the 2-minute
// offline rule fires even if the stream-gateway stops publishing (V01/V12).
func (a *App) SweepOfflineCameras(ctx context.Context) (int, error) {
	ctx = WithPrincipal(ctx, SystemPrincipal())
	rows, err := a.Store.Find(ctx, tables.CameraHealth, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "status", Op: ports.OpIn, Val: []string{"offline", "unreachable"}},
		{Col: "reported_at", Op: ports.OpLte, Val: a.Now().Add(-domain.OfflineAlertAfter)}}, Limit: 1000})
	if err != nil {
		return 0, err
	}
	n := 0
	for _, r := range rows {
		msg := map[string]any{"schema_version": 1, "tenant_id": r.Str("tenant_id"), "site_id": r.Str("site_id"), "camera_id": r.Str("camera_id"),
			"status": r.Str("status"), "fps_in": 0, "bitrate_kbps": 0, "consecutive_failures": r.Int("consecutive_failures"), "at": a.Now().Format(time.RFC3339Nano),
			"reason": "sweeper: no recent health report"}
		b, _ := json.Marshal(msg)
		acts, err := a.HandleCameraHealth(ctx, r.Str("tenant_id"), b)
		if err != nil {
			a.Log.WarnContext(ctx, "offline sweep failed", "camera_id", r.Str("camera_id"), "err", err)
			continue
		}
		n += len(acts)
	}
	return n, nil
}

// ClockOffsetMinDelta avoids rewriting recorders for jitter-level drift changes.
const ClockOffsetMinDelta = 100 // ms

// persistClockOffset stores pts_drift_ms into recorders.clock_offset_ms (an
// operational column: no config_version bump / audit, migration 0017).
func (a *App) persistClockOffset(ctx context.Context, tenantID, recorderID string, drift int64) error {
	if recorderID == "" {
		return nil
	}
	q := ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: recorderID}}, Limit: 1}
	recs, err := a.Store.Find(ctx, tables.Recorders, q)
	if err != nil || len(recs) == 0 {
		return err
	}
	if d := recs[0].Int("clock_offset_ms") - drift; d < ClockOffsetMinDelta && d > -ClockOffsetMinDelta {
		return nil
	}
	_, err = a.Store.Update(ctx, tables.Recorders, ports.Query{TenantIDs: []string{tenantID}, Filters: q.Filters}, ports.Row{"clock_offset_ms": drift})
	return err
}
