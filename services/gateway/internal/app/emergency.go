package app

import (
	"context"
	"strings"
	"time"

	"github.com/watchman/gateway/internal/alerttext"
	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/platform/telemetry"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/schema"
	"github.com/watchman/gateway/internal/tables"
)

// EmergencySchema validates POST /emergency.
var EmergencySchema = schema.Obj(schema.S{
	"action": schema.Enum("mute", "pause_analysis", "force_escalate", "lockdown", "panic"),
	"scope":  schema.Enum("global", "tenant", "site", "camera"), "tenant_id": schema.UUID(), "site_id": schema.UUID(), "camera_id": schema.UUID(),
	"reason": schema.StrMin(3, 1000), "duration_minutes": schema.Int(1, 72*60),
}, "action", "scope", "reason")

var emergencyV = schema.MustCompile(EmergencySchema)

var endAction = map[string]string{"mute": "unmute", "pause_analysis": "resume_analysis", "force_escalate": "end_force_escalate", "lockdown": "lift_lockdown", "panic": "end_panic"}

var defaultDuration = map[string]time.Duration{"mute": 2 * time.Hour, "pause_analysis": 4 * time.Hour, "force_escalate": time.Hour, "lockdown": 12 * time.Hour, "panic": time.Hour}

// EmergencyRequest is the parsed trigger.
type EmergencyRequest struct {
	Action, Scope, TenantID, SiteID, CameraID, Reason, Source string
	Duration                                                  time.Duration
}

// TriggerEmergencyJSON handles POST /emergency.
func (a *App) TriggerEmergencyJSON(ctx context.Context, raw []byte, source string) (ports.Row, error) {
	body, err := emergencyV.ValidateJSON(raw)
	if err != nil {
		return nil, err
	}
	r := EmergencyRequest{Action: body["action"].(string), Scope: body["scope"].(string), Reason: body["reason"].(string), Source: source}
	if s, ok := body["tenant_id"].(string); ok {
		r.TenantID = strings.ToLower(s)
	}
	if s, ok := body["site_id"].(string); ok {
		r.SiteID = strings.ToLower(s)
	}
	if s, ok := body["camera_id"].(string); ok {
		r.CameraID = strings.ToLower(s)
	}
	if d, ok := body["duration_minutes"].(float64); ok {
		r.Duration = time.Duration(d) * time.Minute
	}
	return a.TriggerEmergency(ctx, r)
}

// TriggerEmergency activates an emergency control: audited, published on
// wm.cmd.emergency.<tenant|global>, auto-expiring (max 72 h).
func (a *App) TriggerEmergency(ctx context.Context, r EmergencyRequest) (ports.Row, error) {
	if r.Scope != "camera" && r.CameraID != "" {
		return nil, problem.Validation("emergency.scope", "camera_id is only valid with scope camera")
	}
	switch r.Scope {
	case "global":
		if r.TenantID != "" || r.SiteID != "" {
			return nil, problem.Validation("emergency.scope", "global scope takes no tenant/site")
		}
		if r.Action == "panic" {
			return nil, problem.Validation("emergency.scope", "panic needs a tenant or site")
		}
	case "tenant":
		if r.TenantID == "" || r.SiteID != "" {
			return nil, problem.Validation("emergency.scope", "tenant scope needs tenant_id only", problem.FieldError{Field: "tenant_id", Message: "required"})
		}
	case "site":
		if r.TenantID == "" || r.SiteID == "" {
			return nil, problem.Validation("emergency.scope", "site scope needs tenant_id and site_id", problem.FieldError{Field: "site_id", Message: "required"})
		}
	case "camera":
		if r.TenantID == "" || r.CameraID == "" {
			return nil, problem.Validation("emergency.scope", "camera scope needs tenant_id and camera_id", problem.FieldError{Field: "camera_id", Message: "required"})
		}
		if !tables.EmergencyStates.Has("camera_id") {
			return nil, problem.Validation("emergency.scope", "camera scope is not available until the database is migrated")
		}
		cams, err := a.Store.Find(ctx, tables.Cameras, ports.Query{TenantIDs: []string{r.TenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: r.CameraID}}, Limit: 1})
		if err != nil {
			return nil, a.StoreErr(err, "camera")
		}
		if len(cams) == 0 || (r.SiteID != "" && cams[0].Str("site_id") != r.SiteID) {
			return nil, problem.NotFound("camera")
		}
		r.SiteID = cams[0].Str("site_id") // camera scope always records its site (RBAC + display)
	}
	if err := a.Require(ctx, domain.PermEmergencyTrigger, domain.Target{TenantID: r.TenantID, SiteID: r.SiteID}); err != nil {
		return nil, err
	}
	if r.SiteID != "" {
		n, err := a.Store.Count(ctx, tables.Sites, ports.Query{TenantIDs: []string{r.TenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: r.SiteID}}})
		if err != nil {
			return nil, a.StoreErr(err, "site")
		}
		if n == 0 {
			return nil, problem.NotFound("site")
		}
	}
	d := r.Duration
	if d <= 0 {
		d = defaultDuration[r.Action]
	}
	if d > a.Cfg.EmergencyMaxDuration {
		d = a.Cfg.EmergencyMaxDuration
	}
	now := a.Now()
	p := PrincipalFrom(ctx)
	row := ports.Row{"id": ids.NewV4(), "scope": r.Scope, "action": r.Action, "reason": r.Reason, "source": orDefault(r.Source, "web"),
		"started_at": now, "expires_at": now.Add(d)}
	if r.TenantID != "" {
		row["tenant_id"] = r.TenantID
	}
	if r.SiteID != "" {
		row["site_id"] = r.SiteID
	}
	if r.CameraID != "" {
		row["camera_id"] = r.CameraID
	}
	if p != nil && p.UserID != "" {
		row["actor_id"] = p.UserID
	}
	var saved ports.Row
	var publishes []func(context.Context) error
	err := a.Store.Tx(ctx, func(ctx context.Context) error {
		var err error
		if saved, _, err = a.Store.Insert(ctx, tables.EmergencyStates, row, ports.InsertOpts{}); err != nil {
			return a.StoreErr(err, "emergency")
		}
		if err := a.Audit(ctx, AuditEntry{TenantID: r.TenantID, SiteID: r.SiteID, Action: "emergency." + r.Action, ResourceType: "emergency_states",
			ResourceID: row.Str("id"), Details: map[string]any{"scope": r.Scope, "camera_id": nilIfEmpty(r.CameraID), "reason": r.Reason, "expires_at": now.Add(d), "source": r.Source}}); err != nil {
			return err
		}
		if r.Action == "panic" || r.Action == "lockdown" {
			sites := []string{r.SiteID}
			if r.SiteID == "" {
				rows, err := a.Store.Find(ctx, tables.Sites, ports.Query{TenantIDs: []string{r.TenantID}, Limit: 500})
				if err != nil {
					return err
				}
				sites = nil
				for _, s := range rows {
					sites = append(sites, s.Str("id"))
				}
			}
			actor := "WatchMAN"
			if p != nil && p.Email != "" {
				actor = p.Email
			}
			for _, sid := range sites {
				rule, tpl := domain.RulePanic, ""
				if r.Action == "lockdown" {
					tpl = domain.TemplateLockdown
				}
				spec := AlertSpec{TemplateKey: tpl, TenantID: r.TenantID, SiteID: sid, RuleID: rule, Severity: "critical", Panic: r.Action == "panic", Lockdown: r.Action == "lockdown",
					ForceEscalate: true, IncludeSupport: true, DedupeKey: "emergency:" + row.Str("id") + ":" + sid,
					Vars: map[string]string{"actor": actor, "time": alerttext.FormatTime(now), "until": alerttext.FormatTime(now.Add(d))}}
				_, pub, err := a.RaiseAlert(ctx, spec)
				if err != nil {
					return err
				}
				publishes = append(publishes, pub)
				if r.Action == "panic" {
					// 2-minute clips from every camera of the site (contract max 120 s)
					camFilter := []ports.Filter{{Col: "site_id", Op: ports.OpEq, Val: sid}}
					if r.CameraID != "" {
						camFilter = append(camFilter, ports.Filter{Col: "id", Op: ports.OpEq, Val: r.CameraID})
					}
					cams, err := a.Store.Find(ctx, tables.Cameras, ports.Query{TenantIDs: []string{r.TenantID}, Filters: camFilter, Limit: 256})
					if err != nil {
						return err
					}
					for _, c := range cams {
						reqID := ids.NewV4()
						if _, _, err := a.Store.Insert(ctx, tables.Clips, ports.Row{"id": reqID, "tenant_id": r.TenantID, "site_id": sid, "camera_id": c.Str("id"),
							"from_ts": now.Add(-MaxClipSeconds * time.Second), "to_ts": now, "quality": "main", "reason": "evidence", "status": "requested"}, ports.InsertOpts{}); err != nil {
							return err
						}
						cid, site := c.Str("id"), sid
						publishes = append(publishes, func(ctx context.Context) error {
							return a.PublishClipRequest(ctx, reqID, r.TenantID, site, cid, now.Add(-MaxClipSeconds*time.Second), now, "main", "panic", "", "gateway")
						})
					}
				}
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	if err := a.publishEmergency(ctx, saved, r.Action); err != nil {
		return nil, err
	}
	for _, pub := range publishes {
		if err := pub(ctx); err != nil {
			a.Log.ErrorContext(ctx, "emergency follow-up publish failed", "err", err)
		}
	}
	return saved, nil
}

func (a *App) publishEmergency(ctx context.Context, st ports.Row, action string) error {
	tenant := st.Str("tenant_id")
	subj := "wm.cmd.emergency.global"
	if tenant != "" {
		subj = "wm.cmd.emergency." + tenant
	}
	actor := st.Str("actor_id")
	if actor == "" {
		actor = "system"
	}
	scope := map[string]any{"type": st.Str("scope"), "tenant_id": nilIfEmpty(tenant), "site_id": nilIfEmpty(st.Str("site_id"))}
	if c := st.Str("camera_id"); c != "" {
		scope["camera_id"] = c
	}
	payload := map[string]any{"schema_version": 1, "emergency_id": st.Str("id"), "tenant_id": nilIfEmpty(tenant), "action": action, "scope": scope,
		"reason": st.Str("reason"), "actor_id": actor, "source": st.Str("source"), "at": a.Now().Format(time.RFC3339Nano), "trace_id": telemetry.TraceID(ctx)}
	if exp := st.Time("expires_at"); exp != nil && action == st.Str("action") {
		payload["until"] = exp.UTC().Format(time.RFC3339Nano)
	} else {
		payload["until"] = nil
	}
	return a.Publish(ctx, subj, st.Str("id")+":"+action, payload)
}

func nilIfEmpty(s string) any {
	if s == "" {
		return nil
	}
	return s
}

// EndEmergency lifts an active emergency.
func (a *App) EndEmergency(ctx context.Context, id string) (ports.Row, error) {
	n, err := ids.Normalize(id)
	if err != nil {
		return nil, problem.NotFound("emergency")
	}
	rows, err := a.Store.Find(ctx, tables.EmergencyStates, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: n}}, Limit: 1})
	if err != nil {
		return nil, a.StoreErr(err, "emergency")
	}
	if len(rows) == 0 {
		return nil, problem.NotFound("emergency")
	}
	st := rows[0]
	if !PrincipalFrom(ctx).Can(domain.PermEmergencyRead, domain.Target{TenantID: st.Str("tenant_id"), SiteID: st.Str("site_id")}, a.Now()) {
		return nil, problem.NotFound("emergency")
	}
	if err := a.Require(ctx, domain.PermEmergencyTrigger, domain.Target{TenantID: st.Str("tenant_id"), SiteID: st.Str("site_id")}); err != nil {
		return nil, err
	}
	if st["ended_at"] != nil {
		return st, nil
	}
	return a.endEmergency(ctx, st, "manual")
}

func (a *App) endEmergency(ctx context.Context, st ports.Row, why string) (ports.Row, error) {
	var out ports.Row
	err := a.Store.Tx(ctx, func(ctx context.Context) error {
		set := ports.Row{"ended_at": a.Now()}
		if p := PrincipalFrom(ctx); p != nil && p.UserID != "" {
			set["ended_by"] = p.UserID
		}
		rows, err := a.Store.Update(ctx, tables.EmergencyStates, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: st.Str("id")}, {Col: "ended_at", Op: ports.OpIsNull}}}, set)
		if err != nil {
			return a.StoreErr(err, "emergency")
		}
		if len(rows) == 0 {
			out = st
			return nil
		}
		out = rows[0]
		return a.Audit(ctx, AuditEntry{TenantID: st.Str("tenant_id"), SiteID: st.Str("site_id"), Action: "emergency." + endAction[st.Str("action")],
			ResourceType: "emergency_states", ResourceID: st.Str("id"), Details: map[string]any{"why": why}})
	})
	if err != nil {
		return nil, err
	}
	return out, a.publishEmergency(ctx, out, endAction[st.Str("action")])
}

// ExpireEmergencies auto-expires due emergency states (run periodically).
func (a *App) ExpireEmergencies(ctx context.Context) (int, error) {
	ctx = WithPrincipal(ctx, SystemPrincipal())
	rows, err := a.Store.Find(ctx, tables.EmergencyStates, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "ended_at", Op: ports.OpIsNull}, {Col: "expires_at", Op: ports.OpLte, Val: a.Now()}}, Limit: 500})
	if err != nil {
		return 0, err
	}
	n := 0
	for _, st := range rows {
		if _, err := a.endEmergency(ctx, st, "expired"); err != nil {
			a.Log.WarnContext(ctx, "emergency expiry failed", "id", st.Str("id"), "err", err)
			continue
		}
		n++
	}
	return n, nil
}

// ListEmergencies lists active emergency states visible to the caller.
func (a *App) ListEmergencies(ctx context.Context, includeEnded bool) ([]ports.Row, error) {
	p := PrincipalFrom(ctx)
	if p == nil {
		return nil, problem.Unauthorized("authentication required")
	}
	f := []ports.Filter{}
	if !includeEnded {
		f = append(f, ports.Filter{Col: "ended_at", Op: ports.OpIsNull}, ports.Filter{Col: "expires_at", Op: ports.OpGt, Val: a.Now()})
	}
	rows, err := a.Store.Find(ctx, tables.EmergencyStates, ports.Query{AllTenants: true, Filters: f, OrderBy: []ports.Order{{Col: "started_at", Desc: true}}, Limit: 500})
	if err != nil {
		return nil, a.StoreErr(err, "emergency")
	}
	out := []ports.Row{}
	now := a.Now()
	for _, r := range rows {
		t := domain.Target{TenantID: r.Str("tenant_id"), SiteID: r.Str("site_id")}
		if r["tenant_id"] == nil {
			// global states are visible to everyone who can read emergencies anywhere
			if ids, all := p.TenantIDs(domain.PermEmergencyRead, now); all || len(ids) > 0 {
				out = append(out, r)
			}
			continue
		}
		if p.Can(domain.PermEmergencyRead, t, now) {
			out = append(out, r)
		}
	}
	return out, nil
}
