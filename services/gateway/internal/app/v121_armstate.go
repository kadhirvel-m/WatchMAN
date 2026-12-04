package app

// Contract v1.2.1: public arm-state API for web/mobile (GET/PUT
// /sites/{id}/arm-state) and the internal stream-state snapshot that
// stream-gateway pulls on start (GET /internal/v1/stream-state), in addition
// to the gateway's 5-minute push.

import (
	"context"
	"strings"
	"time"

	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
)

// armVersion is the ETag of a site's arm state: the arm change time (ms), or
// 1 for a site that was never armed.
func armVersion(site ports.Row) int64 {
	if t := site.Time("armed_at"); t != nil {
		return t.UnixMilli()
	}
	return 1
}

func (a *App) armStateView(site ports.Row) ports.Row {
	var armed any
	if site["armed"] != nil {
		armed = site.Bool("armed")
	}
	state := "schedule"
	switch {
	case site["armed"] == nil:
	case site.Bool("armed"):
		state = "armed"
	default:
		state = "disarmed"
	}
	src := "schedule"
	if site["armed"] != nil {
		src = "manual"
		if s := site.Str("armed_source"); s != "" {
			src = s
		} else if r := site.Str("armed_reason"); strings.Contains(r, "via ") {
			src = strings.TrimSpace(r[strings.LastIndex(r, "via ")+4:])
		} else if site.Str("armed_mode") == "auto" {
			src = "auto"
		}
	}
	return ports.Row{"site_id": site.Str("id"), "tenant_id": site.Str("tenant_id"), "state": state, "armed": armed, "mode": site["armed_mode"],
		"armed_at": site["armed_at"], "armed_by": site["armed_by"], "armed_until": site["armed_until"], "reason": site["armed_reason"], "source": src,
		"version": armVersion(site)}
}

// GetArmState is GET /sites/{id}/arm-state.
func (a *App) GetArmState(ctx context.Context, r Req) (ports.Row, error) {
	site, err := a.siteFor(ctx, r.ID, domain.PermSitesRead)
	if err != nil {
		return nil, err
	}
	return a.armStateView(site), nil
}

// PutArmState is PUT /sites/{id}/arm-state: action arm | disarm | extend |
// schedule (clear the override). If-Match (ETag) is checked; a stale version
// answers 412. Audited, pushed to every stream-gateway shard and published as
// cmd.emergency arm/disarm by SetSiteArm.
func (a *App) PutArmState(ctx context.Context, r Req) (ports.Row, error) {
	site, err := a.siteFor(ctx, r.ID, domain.PermSchedulesWrite)
	if err != nil {
		return nil, err
	}
	if err := a.RequireWritable(ctx, site.Str("tenant_id"), domain.PermSchedulesWrite); err != nil {
		return nil, err
	}
	if want, check, err := ifMatchVersion(r.IfMatch); err != nil {
		return nil, err
	} else if check && want != armVersion(site) {
		return nil, errVersion
	}
	var until *time.Time
	if s := r.Str("until"); s != "" {
		t, err := time.Parse(time.RFC3339, s)
		if err != nil {
			return nil, problem.Validation("until", "until must be RFC 3339")
		}
		if !t.After(a.Now()) {
			return nil, problem.Validation("until", "until must be in the future")
		}
		if t.Sub(a.Now()) > 7*24*time.Hour {
			return nil, problem.Validation("until", "an arm override lasts at most 7 days")
		}
		until = &t
	}
	reason := r.Str("reason")
	via := orDefault(r.Str("source"), "web")
	var out ports.Row
	switch r.Str("action") {
	case "arm", "disarm":
		armed := r.Str("action") == "arm"
		mode := ""
		if armed {
			mode = orDefault(r.Str("mode"), "manual")
		}
		out, _, err = a.SetSiteArm(ctx, site, &armed, mode, until, orDefault(reason, r.Str("action")+" via "+via), via)
	case "extend":
		if site["armed"] == nil {
			return nil, problem.Validation("action", "there is no arm override to extend")
		}
		if until == nil {
			return nil, problem.Validation("until", "extend needs until")
		}
		armed := site.Bool("armed")
		out, _, err = a.SetSiteArm(ctx, site, &armed, site.Str("armed_mode"), until, orDefault(reason, "extended via "+via), via)
	case "schedule":
		out, _, err = a.SetSiteArm(ctx, site, nil, "", nil, orDefault(reason, "back to schedule via "+via), via)
	default:
		return nil, problem.Validation("action", "action must be arm, disarm, extend or schedule")
	}
	if err != nil {
		return nil, err
	}
	return a.armStateView(out), nil
}

// StreamState is GET /internal/v1/stream-state: every site's arm override and
// bandwidth budget, as stream-gateway's PUT bodies, so a starting shard does
// not wait for the next 5-minute resync.
func (a *App) StreamState(ctx context.Context) (map[string]any, error) {
	sys := WithPrincipal(ctx, SystemPrincipal())
	sites, err := a.Store.Find(sys, tables.Sites, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "armed", Op: ports.OpNotNull}}, Limit: 5000})
	if err != nil {
		return nil, a.StoreErr(err, "sites")
	}
	arm := []any{}
	for _, s := range sites {
		if u := s.Time("armed_until"); u != nil && !a.Now().Before(*u) {
			continue // expired override: the resync job clears it
		}
		b := a.armBody(s, "gateway-snapshot")
		b["site_id"] = s.Str("id")
		arm = append(arm, b)
	}
	cfgs, err := a.Store.Find(sys, tables.SiteConfigs, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "kind", Op: ports.OpEq, Val: "bandwidth"}}, Limit: 5000})
	if err != nil {
		return nil, a.StoreErr(err, "site configs")
	}
	bw := []any{}
	for _, c := range cfgs {
		rows, err := a.Store.Find(sys, tables.Sites, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: c.Str("site_id")}}, Limit: 1})
		if err != nil || len(rows) == 0 {
			continue
		}
		if b := a.bandwidthBody(sys, rows[0], c.Map("config")); b != nil {
			b["site_id"] = c.Str("site_id")
			bw = append(bw, b)
		}
	}
	return map[string]any{"arm_states": arm, "bandwidth_budgets": bw, "generated_at": a.Now().UTC()}, nil
}
