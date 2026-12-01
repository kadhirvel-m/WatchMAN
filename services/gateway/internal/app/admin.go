package app

import (
	"context"
	"encoding/json"
	"hash/fnv"
	"sync"
	"time"

	"github.com/watchman/gateway/internal/contracts"
	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
)

// ServiceHealthCache keeps the latest wm.health.service.* report per instance.
type ServiceHealthCache struct {
	mu sync.RWMutex
	m  map[string]map[string]any
}

// NewServiceHealthCache returns an empty cache.
func NewServiceHealthCache() *ServiceHealthCache {
	return &ServiceHealthCache{m: map[string]map[string]any{}}
}

// Handle records one health.service message.
func (c *ServiceHealthCache) Handle(raw []byte) error {
	if err := contracts.Validate("health.service", raw); err != nil {
		return Permanent(err)
	}
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		return Permanent(err)
	}
	key, _ := m["service"].(string)
	if inst, ok := m["instance"].(string); ok {
		key += "/" + inst
	}
	c.mu.Lock()
	c.m[key] = m
	c.mu.Unlock()
	return nil
}

// Snapshot returns all reports, marking stale ones (> 2 min) as down.
func (c *ServiceHealthCache) Snapshot(now time.Time) map[string]map[string]any {
	c.mu.RLock()
	defer c.mu.RUnlock()
	out := make(map[string]map[string]any, len(c.m))
	for k, v := range c.m {
		cp := map[string]any{}
		for kk, vv := range v {
			cp[kk] = vv
		}
		if at, ok := v["at"].(string); ok {
			if t, err := time.Parse(time.RFC3339Nano, at); err == nil && now.Sub(t) > 2*time.Minute {
				cp["stale"] = true
				cp["status"] = "down"
			}
		}
		out[k] = cp
	}
	return out
}

// SystemOverview is the super-admin health dashboard (platform:ops).
func (a *App) SystemOverview(ctx context.Context) (map[string]any, error) {
	if err := a.Require(ctx, domain.PermSystemHealthRead, domain.Global()); err != nil {
		return nil, err
	}
	out := map[string]any{"at": a.Now()}
	start := time.Now()
	if err := a.Store.Ping(ctx); err != nil {
		out["database"] = map[string]any{"status": "down", "error": "unreachable"}
	} else {
		out["database"] = map[string]any{"status": "ok", "latency_ms": time.Since(start).Milliseconds()}
	}
	if a.Bus != nil {
		out["nats"] = a.Bus.BusStatus(ctx)
	}
	all := ports.Query{AllTenants: true}
	count := func(t *ports.Table, f ...ports.Filter) int64 {
		q := all
		q.Filters = f
		n, err := a.Store.Count(ctx, t, q)
		if err != nil {
			return -1
		}
		return n
	}
	tenants := map[string]int64{}
	for _, s := range []string{"onboarding", "shadow", "active", "grace", "read_only", "paused", "cancelled"} {
		tenants[s] = count(tables.Tenants, ports.Filter{Col: "status", Op: ports.OpEq, Val: s})
	}
	cams := map[string]int64{}
	for _, s := range []string{"unknown", "online", "degraded", "offline", "tampered", "auth_failed", "unreachable"} {
		cams[s] = count(tables.Cameras, ports.Filter{Col: "status", Op: ports.OpEq, Val: s})
	}
	alerts := map[string]int64{}
	for _, s := range []string{"info", "low", "medium", "high", "critical"} {
		alerts[s] = count(tables.Alerts, ports.Filter{Col: "severity", Op: ports.OpEq, Val: s}, ports.Filter{Col: "status", Op: ports.OpIn, Val: []string{"open", "escalated"}})
	}
	out["tenants"], out["cameras"], out["open_alerts"] = tenants, cams, alerts
	out["active_emergencies"] = count(tables.EmergencyStates, ports.Filter{Col: "ended_at", Op: ports.OpIsNull}, ports.Filter{Col: "expires_at", Op: ports.OpGt, Val: a.Now()})
	out["failed_deliveries_1h"] = count(tables.AlertDeliveries, ports.Filter{Col: "status", Op: ports.OpEq, Val: "failed"}, ports.Filter{Col: "at", Op: ports.OpGte, Val: a.Now().Add(-time.Hour)})
	out["overdue_data_requests"] = count(tables.DataRequests, ports.Filter{Col: "status", Op: ports.OpIn, Val: []string{"received", "verifying", "in_progress"}}, ports.Filter{Col: "due_at", Op: ports.OpLt, Val: a.Now()})
	out["services"] = a.Health.Snapshot(a.Now())
	return out, nil
}

// Me returns the caller's profile and effective grants.
func (a *App) Me(ctx context.Context) (map[string]any, error) {
	p := PrincipalFrom(ctx)
	if p == nil {
		return nil, problem.Unauthorized("authentication required")
	}
	out := map[string]any{"user_id": p.UserID, "auth_method": p.Method, "is_platform_staff": p.IsPlatformStaff, "mfa_verified": p.MFAVerified}
	if p.Method == domain.AuthAPIKey {
		out["api_key_id"], out["tenant_id"] = p.APIKeyID, p.APIKeyTenant
	}
	grants := make([]map[string]any, 0, len(p.Grants))
	for _, g := range p.Grants {
		perms := make([]string, 0, len(g.Permissions))
		for k := range g.Permissions {
			perms = append(perms, k)
		}
		grants = append(grants, map[string]any{"role": g.RoleKey, "scope_type": g.Scope, "tenant_id": g.TenantID, "site_id": g.SiteID, "dealer_id": g.DealerID,
			"expires_at": g.ExpiresAt, "permissions": perms})
	}
	out["grants"] = grants
	if p.UserID != "" {
		rows, err := a.Store.Find(ctx, tables.Profiles, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: p.UserID}}, Limit: 1})
		if err == nil && len(rows) == 1 {
			r := rows[0]
			out["profile"] = map[string]any{"full_name": r["full_name"], "email": r["email"], "phone_e164": r["phone_e164"], "locale": r["locale"],
				"timezone": r["timezone"], "mfa_required": r["mfa_required"], "whatsapp_opted_out": r["whatsapp_opted_out_at"] != nil}
		}
	}
	return out, nil
}

// EvaluateFlags returns effective feature flags (site > tenant > global,
// percentage rollout hashed on tenant id).
func (a *App) EvaluateFlags(ctx context.Context, tenantID, siteID string) (map[string]any, error) {
	if tenantID != "" {
		if err := a.Require(ctx, domain.PermTenantsRead, domain.Target{TenantID: tenantID, SiteID: siteID}); err != nil {
			return nil, err
		}
	}
	rows, err := a.Store.Find(ctx, tables.FeatureFlags, ports.Query{AllTenants: true, Limit: 2000})
	if err != nil {
		return nil, a.StoreErr(err, "flags")
	}
	type cand struct {
		row   ports.Row
		score int
	}
	best := map[string]cand{}
	now := a.Now()
	for _, r := range rows {
		if exp := r.Time("expires_at"); exp != nil && !now.Before(*exp) {
			continue
		}
		score := 0
		switch {
		case r["site_id"] != nil:
			if r.Str("site_id") != siteID {
				continue
			}
			score = 2
		case r["tenant_id"] != nil:
			if r.Str("tenant_id") != tenantID {
				continue
			}
			score = 1
		}
		if c, ok := best[r.Str("key")]; !ok || score > c.score {
			best[r.Str("key")] = cand{r, score}
		}
	}
	out := map[string]any{}
	for k, c := range best {
		on := c.row.Bool("enabled")
		if on && c.row.Int("rollout_percent") < 100 {
			h := fnv.New32a()
			_, _ = h.Write([]byte(k + ":" + tenantID))
			on = int64(h.Sum32()%100) < c.row.Int("rollout_percent")
		}
		out[k] = map[string]any{"enabled": on, "value": c.row["value"], "kill_switch": c.row.Bool("is_kill_switch")}
	}
	return out, nil
}

// MyNotifications lists the caller's in-app notifications.
func (a *App) MyNotifications(ctx context.Context, unreadOnly bool) ([]ports.Row, error) {
	p := PrincipalFrom(ctx)
	if p == nil || p.UserID == "" {
		return nil, problem.Unauthorized("user authentication required")
	}
	f := []ports.Filter{{Col: "user_id", Op: ports.OpEq, Val: p.UserID}}
	if unreadOnly {
		f = append(f, ports.Filter{Col: "read_at", Op: ports.OpIsNull})
	}
	rows, err := a.Store.Find(ctx, tables.NotificationsInbox, ports.Query{AllTenants: true, Filters: f, OrderBy: []ports.Order{{Col: "created_at", Desc: true}}, Limit: 200})
	if err != nil {
		return nil, a.StoreErr(err, "notifications")
	}
	if rows == nil {
		rows = []ports.Row{}
	}
	return rows, nil
}

// MarkNotificationRead marks one of the caller's notifications read.
func (a *App) MarkNotificationRead(ctx context.Context, id string) error {
	p := PrincipalFrom(ctx)
	if p == nil || p.UserID == "" {
		return problem.Unauthorized("user authentication required")
	}
	n, err := ids.Normalize(id)
	if err != nil {
		return problem.NotFound("notification")
	}
	rows, err := a.Store.Update(ctx, tables.NotificationsInbox, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: n}, {Col: "user_id", Op: ports.OpEq, Val: p.UserID}}},
		ports.Row{"read_at": a.Now()})
	if err != nil {
		return a.StoreErr(err, "notification")
	}
	if len(rows) == 0 {
		return problem.NotFound("notification")
	}
	return nil
}
