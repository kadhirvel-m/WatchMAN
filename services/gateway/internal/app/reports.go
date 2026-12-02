package app

import (
	"context"
	"fmt"
	"sort"
	"time"

	"github.com/watchman/gateway/internal/alerttext"
	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
)

// ReportPeriod resolves daily/weekly/monthly periods in IST (P14) to UTC bounds.
func ReportPeriod(kind string, date time.Time) (time.Time, time.Time, error) {
	d := time.Date(date.In(alerttext.IST).Year(), date.In(alerttext.IST).Month(), date.In(alerttext.IST).Day(), 0, 0, 0, 0, alerttext.IST)
	switch kind {
	case "daily", "daily_summary":
		return d.UTC(), d.AddDate(0, 0, 1).UTC(), nil
	case "weekly":
		off := (int(d.Weekday()) + 6) % 7 // Monday start
		s := d.AddDate(0, 0, -off)
		return s.UTC(), s.AddDate(0, 0, 7).UTC(), nil
	case "monthly":
		s := time.Date(d.Year(), d.Month(), 1, 0, 0, 0, 0, alerttext.IST)
		return s.UTC(), s.AddDate(0, 1, 0).UTC(), nil
	}
	return time.Time{}, time.Time{}, problem.Validation("report.period", "period must be daily, weekly or monthly")
}

// Summary computes alert/event/uptime/footfall/vehicle aggregates for a period.
func (a *App) Summary(ctx context.Context, tenantID, siteID, period string, date time.Time) (map[string]any, error) {
	if alias, ok := map[string]string{"day": "daily", "week": "weekly", "month": "monthly"}[period]; ok {
		period = alias
	}
	if tenantID == "" {
		t, err := a.ActiveTenant(ctx, "", domain.PermReportsRead)
		if err != nil {
			return nil, err
		}
		tenantID = t
	}
	if _, err := ids.Normalize(tenantID); err != nil {
		return nil, problem.Validation("report.tenant", "tenant_id is required")
	}
	if err := a.Require(ctx, domain.PermReportsRead, domain.Target{TenantID: tenantID, SiteID: siteID}); err != nil {
		return nil, err
	}
	from, to, err := ReportPeriod(period, date)
	if err != nil {
		return nil, err
	}
	tq := []string{tenantID}
	var sites []string
	if siteID == "" {
		if r := PrincipalFrom(ctx).SiteRestriction(domain.PermReportsRead, tenantID, a.Now()); r != nil {
			sites = r
		}
	} else {
		sites = []string{siteID}
	}
	q := func(timeCol string) ports.Query {
		qq := ports.Query{TenantIDs: tq, SiteIDs: sites, Filters: []ports.Filter{{Col: timeCol, Op: ports.OpGte, Val: from}, {Col: timeCol, Op: ports.OpLt, Val: to}}, Limit: 100000}
		return qq
	}
	alerts, err := a.Store.Find(ctx, tables.Alerts, q("created_at"))
	if err != nil {
		return nil, a.StoreErr(err, "alerts")
	}
	bySev, byStatus, byRule := map[string]int{}, map[string]int{}, map[string]int{}
	var ackLat []float64
	falseAlarms := 0
	for _, al := range alerts {
		if al.Str("status") == "suppressed" {
			byStatus["suppressed"]++
			continue
		}
		bySev[al.Str("severity")]++
		byStatus[al.Str("status")]++
		byRule[al.Str("rule_id")]++
		if al.Str("status") == "false_alarm" {
			falseAlarms++
		}
		if ack := al.Time("acknowledged_at"); ack != nil {
			ackLat = append(ackLat, ack.Sub(*al.Time("created_at")).Seconds())
		}
	}
	sort.Float64s(ackLat)
	median := 0.0
	if len(ackLat) > 0 {
		median = ackLat[len(ackLat)/2]
	}
	events, err := a.Store.Find(ctx, tables.Events, q("started_at"))
	if err != nil {
		return nil, a.StoreErr(err, "events")
	}
	evByRule := map[string]int{}
	footfallIn, footfallOut := 0.0, 0.0
	for _, e := range events {
		evByRule[e.Str("rule_id")]++
		if e.Str("rule_id") == "jewellery.sales.footfall" {
			attrs := e.Map("attributes")
			footfallIn += toF(attrs["in"])
			footfallOut += toF(attrs["out"])
			if attrs["in"] == nil && attrs["count"] != nil {
				footfallIn += toF(attrs["count"])
			}
		}
	}
	vehicles, err := a.Store.Find(ctx, tables.VehiclesSeen, q("created_at"))
	if err != nil {
		return nil, a.StoreErr(err, "vehicles")
	}
	var dwell []float64
	unexpected := 0
	for _, v := range vehicles {
		if d := v.Int("dwell_seconds"); d > 0 {
			dwell = append(dwell, float64(d))
		} else if en, ex := v.Time("entry_at"), v.Time("exit_at"); en != nil && ex != nil {
			dwell = append(dwell, ex.Sub(*en).Seconds())
		}
		if v["expected"] == false {
			unexpected++
		}
	}
	avgDwell := 0.0
	for _, d := range dwell {
		avgDwell += d
	}
	if len(dwell) > 0 {
		avgDwell /= float64(len(dwell))
	}
	uptime, err := a.uptime(ctx, tenantID, sites, from, to)
	if err != nil {
		return nil, err
	}
	total := len(alerts) - byStatus["suppressed"]
	far := 0.0
	if total > 0 {
		far = float64(falseAlarms) / float64(total)
	}
	// Mobile daily-summary view (stats + bilingual text + highlights).
	critical, acked := bySev["critical"], byStatus["acknowledged"]+byStatus["resolved"]
	var uptimePct any
	if v, ok := uptime["average_percent"].(float64); ok {
		uptimePct = v
	}
	sort.SliceStable(alerts, func(i, j int) bool {
		ri, rj := domain.SeverityRank(alerts[i].Str("severity")), domain.SeverityRank(alerts[j].Str("severity"))
		if ri != rj {
			return ri > rj
		}
		return alerts[i].Time("created_at").After(*alerts[j].Time("created_at"))
	})
	highlights := []map[string]any{}
	for _, al := range alerts {
		if len(highlights) == 5 {
			break
		}
		if al.Str("status") == "suppressed" || domain.SeverityRank(al.Str("severity")) < domain.SeverityRank("medium") {
			continue
		}
		highlights = append(highlights, map[string]any{"alert_id": al.Str("id"), "title": al["title"], "severity": al.Str("severity"), "at": al["created_at"]})
	}
	dateStr := from.In(alerttext.IST).Format("2006-01-02")
	text := map[string]any{
		"en": fmt.Sprintf("%d alerts (%d critical), %d acknowledged, %d false alarms.", total, critical, acked, falseAlarms),
		"ta": fmt.Sprintf("%d எச்சரிக்கைகள் (%d மிக முக்கியம்), %d ஒப்புக்கொள்ளப்பட்டன, %d தவறான எச்சரிக்கைகள்.", total, critical, acked, falseAlarms),
	}
	return map[string]any{"tenant_id": tenantID, "site_id": nilIfEmpty(siteID), "period": period, "from": from, "to": to, "timezone": "Asia/Kolkata",
		"date": dateStr, "text": text, "highlights": highlights,
		"stats":    map[string]any{"alerts_total": total, "critical": critical, "acknowledged": acked, "false_alarms": falseAlarms, "camera_uptime_pct": uptimePct},
		"alerts":   map[string]any{"total": total, "by_severity": bySev, "by_status": byStatus, "by_rule": byRule, "false_alarm_rate": far, "median_ack_seconds": median},
		"events":   map[string]any{"total": len(events), "by_rule": evByRule},
		"footfall": map[string]any{"in": footfallIn, "out": footfallOut},
		"vehicles": map[string]any{"total": len(vehicles), "avg_dwell_seconds": avgDwell, "unexpected": unexpected},
		"uptime":   uptime}, nil
}

// uptime computes per-camera availability from camera_status_changes.
func (a *App) uptime(ctx context.Context, tenantID string, sites []string, from, to time.Time) (map[string]any, error) {
	tq := []string{tenantID}
	cams, err := a.Store.Find(ctx, tables.Cameras, ports.Query{TenantIDs: tq, SiteIDs: sites, Limit: 2000})
	if err != nil {
		return nil, a.StoreErr(err, "cameras")
	}
	period := to.Sub(from).Seconds()
	if now := a.Now(); now.Before(to) {
		period = now.Sub(from).Seconds()
		to = now
	}
	if period <= 0 {
		return map[string]any{"average_percent": 100.0, "cameras": map[string]float64{}}, nil
	}
	per := map[string]float64{}
	sum := 0.0
	for _, c := range cams {
		ch, err := a.Store.Find(ctx, tables.CameraStatusChanges, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "camera_id", Op: ports.OpEq, Val: c.Str("id")}, {Col: "changed_at", Op: ports.OpLt, Val: to}},
			OrderBy: []ports.Order{{Col: "changed_at"}}, Limit: 10000})
		if err != nil {
			return nil, a.StoreErr(err, "status changes")
		}
		state, cursor, down := "online", from, 0.0
		for _, x := range ch {
			at := *x.Time("changed_at")
			if at.Before(from) {
				state = x.Str("to_status")
				continue
			}
			if domain.IsDown(state) {
				down += at.Sub(cursor).Seconds()
			}
			state, cursor = x.Str("to_status"), at
		}
		if domain.IsDown(state) {
			down += to.Sub(cursor).Seconds()
		}
		pct := 100 * (1 - down/period)
		per[c.Str("id")] = pct
		sum += pct
	}
	avg := 100.0
	if len(cams) > 0 {
		avg = sum / float64(len(cams))
	}
	return map[string]any{"average_percent": avg, "cameras": per}, nil
}

// GenerateReport persists a summary into public.reports.
func (a *App) GenerateReport(ctx context.Context, tenantID, siteID, kind string, date time.Time, locale string) (ports.Row, error) {
	period := kind
	if kind == "daily_summary" {
		period = "daily"
	}
	sum, err := a.Summary(ctx, tenantID, siteID, period, date)
	if err != nil {
		return nil, err
	}
	from, to, _ := ReportPeriod(period, date)
	row := ports.Row{"id": ids.NewV4(), "tenant_id": tenantID, "kind": kind, "period_start": from, "period_end": to, "locale": orDefault(locale, "ta"), "status": "ready", "summary": jsonRoundTrip(sum)}
	if siteID != "" {
		row["site_id"] = siteID
	}
	saved, _, err := a.Store.Insert(ctx, tables.Reports, row, ports.InsertOpts{})
	if err != nil {
		return nil, a.StoreErr(err, "report")
	}
	return saved, nil
}

func jsonRoundTrip(v any) map[string]any {
	b, _ := jsonMarshal(v)
	var out map[string]any
	_ = jsonUnmarshal(b, &out)
	return out
}
