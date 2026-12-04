package app

// Contract v1.2.1: emergency drills (BL-10) exercise the notifier end to end.
// A due drill raises platform.emergency.drill with flags.drill through the
// normal recipient resolution (owner / panic chain), the title is prefixed
// "DRILL: " / "பயிற்சி: ", and WatchMAN support recipients are dropped unless
// WM_DRILL_PAGE_SUPPORT=true. The drill passes when someone acknowledges the
// alert within WM_DRILL_ACK_WINDOW, otherwise it fails; steps record the
// deliveries per channel and the acknowledgement latency.

import (
	"context"
	"fmt"
	"time"

	"github.com/watchman/gateway/internal/alerttext"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
)

// drillRecipients drops WatchMAN support recipients (and escalation levels
// only they would receive) unless drills may page support.
func (a *App) drillRecipients(recips []Recipient, levels []EscalationLevel) ([]Recipient, []EscalationLevel) {
	if a.Cfg.DrillPageSupport {
		return recips, levels
	}
	out := recips[:0:0]
	used := map[int]bool{}
	for _, r := range recips {
		if r.Support {
			continue
		}
		out = append(out, r)
		used[r.EscalationLevel] = true
	}
	lv := levels[:0:0]
	for _, l := range levels {
		if used[l.Level] || l.Level == 0 {
			lv = append(lv, l)
		}
	}
	return out, lv
}

// startDrill raises the drill alert and marks the drill running.
func (a *App) startDrill(ctx context.Context, d ports.Row) (ports.Row, error) {
	ctx = WithPrincipal(ctx, SystemPrincipal())
	tenantID, siteID, now := d.Str("tenant_id"), d.Str("site_id"), a.Now()
	var out ports.Row
	var pub func(context.Context) error
	err := a.Store.Tx(ctx, func(ctx context.Context) error {
		cur, err := a.Store.Find(ctx, tables.EmergencyDrills, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: d.Str("id")}}, Limit: 1, ForUpdate: true})
		if err != nil {
			return a.StoreErr(err, "drill")
		}
		if len(cur) == 0 || cur[0].Str("status") != "scheduled" {
			out = d
			return nil
		}
		alert, p, err := a.RaiseAlert(ctx, AlertSpec{TenantID: tenantID, SiteID: siteID, RuleID: RuleDrill, Severity: "high", Drill: true,
			DedupeKey: "drill:" + d.Str("id"), Vars: map[string]string{"time": alerttext.FormatTime(now)}})
		if err != nil {
			return err
		}
		pub = p
		rows, err := a.Store.Update(ctx, tables.EmergencyDrills, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: d.Str("id")}}},
			ports.Row{"status": "running", "started_at": now, "alert_id": alert.Str("id")})
		if err != nil {
			return a.StoreErr(err, "drill")
		}
		out = rows[0]
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: siteID, Action: "emergency.drill_started", ResourceType: "emergency_drills", ResourceID: d.Str("id"),
			Details: map[string]any{"alert_id": alert.Str("id"), "page_support": a.Cfg.DrillPageSupport}})
	})
	if err != nil {
		return nil, err
	}
	if pub != nil {
		if err := pub(ctx); err != nil {
			a.Log.WarnContext(ctx, "drill alert publish failed", "drill_id", d.Str("id"), "err", err)
		}
	}
	return out, nil
}

// SweepDrills starts due drills and completes running ones. Returns the
// number of drills that changed state.
func (a *App) SweepDrills(ctx context.Context) (int, error) {
	sys := WithPrincipal(ctx, SystemPrincipal())
	now := a.Now()
	n := 0
	due, err := a.Store.Find(sys, tables.EmergencyDrills, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "status", Op: ports.OpEq, Val: "scheduled"},
		{Col: "scheduled_at", Op: ports.OpLte, Val: now}}, Limit: 200})
	if err != nil {
		return 0, a.StoreErr(err, "drills")
	}
	for _, d := range due {
		if _, err := a.startDrill(sys, d); err != nil {
			a.Log.WarnContext(ctx, "drill start failed", "drill_id", d.Str("id"), "err", err)
			continue
		}
		n++
	}
	running, err := a.Store.Find(sys, tables.EmergencyDrills, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "status", Op: ports.OpEq, Val: "running"}}, Limit: 500})
	if err != nil {
		return n, a.StoreErr(err, "drills")
	}
	for _, d := range running {
		done, err := a.completeDrill(sys, d, now)
		if err != nil {
			a.Log.WarnContext(ctx, "drill completion failed", "drill_id", d.Str("id"), "err", err)
			continue
		}
		if done {
			n++
		}
	}
	return n, nil
}

func (a *App) completeDrill(ctx context.Context, d ports.Row, now time.Time) (bool, error) {
	tenantID, alertID := d.Str("tenant_id"), d.Str("alert_id")
	tq := []string{tenantID}
	started := now
	if t := d.Time("started_at"); t != nil {
		started = *t
	}
	var ackAt *time.Time
	if alertID != "" {
		acks, err := a.Store.Find(ctx, tables.AlertAcks, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "alert_id", Op: ports.OpEq, Val: alertID}},
			OrderBy: []ports.Order{{Col: "at"}}, Limit: 20})
		if err != nil {
			return false, a.StoreErr(err, "alert acks")
		}
		for _, k := range acks {
			if k.Str("via") != "system" && k.Str("user_id") != "" {
				ackAt = k.Time("at")
				break
			}
		}
	}
	if ackAt == nil && now.Sub(started) < a.Cfg.DrillAckWindow {
		return false, nil
	}
	steps := []any{}
	if alertID != "" {
		dels, err := a.Store.Find(ctx, tables.AlertDeliveries, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "alert_id", Op: ports.OpEq, Val: alertID}}, Limit: 500})
		if err != nil {
			return false, a.StoreErr(err, "alert deliveries")
		}
		byCh := map[string][2]int{}
		for _, x := range dels {
			c := byCh[x.Str("channel")]
			c[0]++
			if s := x.Str("status"); s == "delivered" || s == "read" || s == "sent" {
				c[1]++
			}
			byCh[x.Str("channel")] = c
		}
		for _, ch := range []string{"whatsapp", "sms", "voice", "push"} {
			if c, ok := byCh[ch]; ok {
				steps = append(steps, map[string]any{"key": "deliver_" + ch, "ok": c[1] > 0, "latency_s": nil, "note": fmt.Sprintf("%d/%d delivered", c[1], c[0])})
			}
		}
	}
	status := "failed"
	ackStep := map[string]any{"key": "acknowledged", "ok": false, "latency_s": nil, "note": "no acknowledgement within the drill window"}
	if ackAt != nil {
		status = "passed"
		ackStep = map[string]any{"key": "acknowledged", "ok": true, "latency_s": int64(ackAt.Sub(started).Seconds()), "note": ""}
	}
	steps = append(steps, ackStep)
	err := a.Store.Tx(ctx, func(ctx context.Context) error {
		if _, err := a.Store.Update(ctx, tables.EmergencyDrills, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: d.Str("id")}, {Col: "status", Op: ports.OpEq, Val: "running"}}},
			ports.Row{"status": status, "completed_at": now, "steps": steps, "result": map[string]any{"acknowledged": ackAt != nil}}); err != nil {
			return a.StoreErr(err, "drill")
		}
		if alertID != "" {
			if _, err := a.Store.Update(ctx, tables.Alerts, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: alertID}, {Col: "status", Op: ports.OpIn, Val: openStatuses}}},
				ports.Row{"status": "resolved", "resolved_at": now, "resolution_note": "drill " + status, "next_escalation_at": nil}); err != nil {
				return a.StoreErr(err, "alert")
			}
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: d.Str("site_id"), Action: "emergency.drill_" + status, ResourceType: "emergency_drills", ResourceID: d.Str("id"),
			Details: map[string]any{"alert_id": alertID}})
	})
	return err == nil, err
}
