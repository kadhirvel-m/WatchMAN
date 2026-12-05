package app

// POST /internal/v1/actions (contracts/schemas/gateway.action.request.json):
// the control endpoint ai-brain (WhatsApp buttons / chat commands, duty
// scheduler) and the notifier (BL-13 auto deterrence) call with the internal
// bearer token. The gateway never trusts the caller's authority: it checks
// X-WM-Tenant-Id == tenant_id, re-loads actor_user_id's grants and checks the
// kind's permission at the site, audits, persists and publishes. Exactly-once
// per action_id through idempotency_keys (method ACTION).

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"sort"
	"strings"
	"time"

	"github.com/watchman/gateway/internal/contracts"
	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/logx"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
)

// actionPerm is the permission each kind needs (snooze.create escalates to
// alert:manage for site-wide snoozes; alert.raise_platform is system only).
var actionPerm = map[string]string{
	"site.arm": domain.PermSchedulesWrite, "site.disarm": domain.PermSchedulesWrite, "site.status": domain.PermSitesRead,
	"schedule.extend_hours": domain.PermSchedulesWrite, "schedule.holiday": domain.PermSchedulesWrite,
	"snooze.create": domain.PermAlertsAck, "emergency": domain.PermEmergencyTrigger, "deterrence.trigger": domain.PermEmergencyTrigger,
	"contacts.list": domain.PermAlertsRead, "alert.raise_platform": "",
}

// systemKinds may run with source=system and actor_user_id=null.
var systemKinds = map[string]bool{"deterrence.trigger": true, "alert.raise_platform": true, "site.status": true, "contacts.list": true}

var platformDutyRules = map[string]bool{"platform.duty.watchman_missed": true, "platform.duty.closing_missed": true}

type actionReq struct {
	ActionID       string         `json:"action_id"`
	TenantID       string         `json:"tenant_id"`
	ActorUserID    *string        `json:"actor_user_id"`
	Source         string         `json:"source"`
	Kind           string         `json:"kind"`
	SiteID         string         `json:"site_id"`
	CameraID       string         `json:"camera_id"`
	AlertID        string         `json:"alert_id"`
	RuleID         string         `json:"rule_id"`
	ConversationID string         `json:"conversation_id"`
	Params         map[string]any `json:"params"`
	Emergency      map[string]any `json:"emergency"`
	Confirmed      bool           `json:"confirmed"`
	Reason         string         `json:"reason"`
}

type actionOutcome struct {
	status  string
	result  map[string]any
	errCode string
	errMsg  string
}

func rejected(code, msg string) *actionOutcome {
	return &actionOutcome{status: "rejected", errCode: code, errMsg: msg}
}

// ExecuteAction runs one control action. headerTenant is X-WM-Tenant-Id and
// idemKey the Idempotency-Key header (must equal action_id when present).
func (a *App) ExecuteAction(ctx context.Context, headerTenant, idemKey string, raw []byte) (map[string]any, error) {
	if err := contracts.Validate("gateway.action.request", raw); err != nil {
		return nil, problem.Validation("invalid_action", err.Error())
	}
	var req actionReq
	if err := json.Unmarshal(raw, &req); err != nil {
		return nil, problem.Validation("invalid_action", "malformed body")
	}
	req.ActionID, req.TenantID = strings.ToLower(req.ActionID), strings.ToLower(req.TenantID)
	req.SiteID, req.CameraID, req.AlertID = strings.ToLower(req.SiteID), strings.ToLower(req.CameraID), strings.ToLower(req.AlertID)
	if !strings.EqualFold(strings.TrimSpace(headerTenant), req.TenantID) {
		return nil, problem.Forbidden("X-WM-Tenant-Id must equal tenant_id")
	}
	if idemKey != "" && !strings.EqualFold(idemKey, req.ActionID) {
		return nil, problem.Validation("idempotency_key", "Idempotency-Key must equal action_id")
	}
	sum := sha256.Sum256(raw)
	reqHash := hex.EncodeToString(sum[:])
	sys := WithPrincipal(ctx, SystemPrincipal())

	// exactly-once claim
	key := "action:" + req.TenantID + ":" + req.ActionID
	claim := ports.Row{"tenant_id": req.TenantID, "key": key, "method": "ACTION", "path": "/internal/v1/actions", "request_hash": reqHash,
		"locked_until": a.Now().Add(2 * time.Minute), "expires_at": a.Now().Add(7 * 24 * time.Hour)}
	existing, err := a.Store.Count(sys, tables.IdempotencyKeys, ports.Query{TenantIDs: []string{req.TenantID}, Filters: []ports.Filter{
		{Col: "key", Op: ports.OpEq, Val: key}, {Col: "method", Op: ports.OpEq, Val: "ACTION"}}})
	if err != nil {
		return nil, a.StoreErr(err, "action")
	}
	inserted := false
	if existing == 0 {
		_, inserted, err = a.Store.Insert(sys, tables.IdempotencyKeys, claim, ports.InsertOpts{DoNothing: true})
	}
	if err != nil {
		if errors.Is(err, ports.ErrConstraint) {
			return nil, problem.NotFound("tenant")
		}
		return nil, a.StoreErr(err, "action")
	} else if !inserted {
		rows, err := a.Store.Find(sys, tables.IdempotencyKeys, ports.Query{TenantIDs: []string{req.TenantID}, Filters: []ports.Filter{
			{Col: "key", Op: ports.OpEq, Val: key}, {Col: "method", Op: ports.OpEq, Val: "ACTION"}}, Limit: 1})
		if err != nil {
			return nil, a.StoreErr(err, "action")
		}
		if len(rows) == 0 {
			return nil, problem.Conflict("action_in_progress", "retry shortly")
		}
		if rows[0].Str("request_hash") != reqHash {
			return nil, problem.Conflict("idempotency_mismatch", "action_id was already used with a different body")
		}
		if body, ok := rows[0]["response_body"].(map[string]any); ok && body != nil {
			return body, nil
		}
		return nil, problem.Conflict("action_in_progress", "this action is still running; retry shortly")
	}
	release := func() { // failed before an outcome: let the caller retry
		_, _ = a.Store.Delete(sys, tables.IdempotencyKeys, ports.Query{TenantIDs: []string{req.TenantID}, Filters: []ports.Filter{{Col: "key", Op: ports.OpEq, Val: key},
			{Col: "method", Op: ports.OpEq, Val: "ACTION"}, {Col: "response_body", Op: ports.OpIsNull}}}, false)
	}

	actx, err := a.actionPrincipal(ctx, &req)
	if err != nil {
		release()
		return nil, err
	}
	out, err := a.runAction(actx, &req)
	if err != nil {
		release()
		return nil, err
	}
	resp := map[string]any{"action_id": req.ActionID, "status": out.status, "audit_id": req.ActionID}
	if out.result != nil {
		resp["result"] = out.result
	}
	if out.errCode != "" {
		resp["error"] = map[string]any{"code": out.errCode, "message": out.errMsg}
	}
	details := map[string]any{"kind": req.Kind, "source": req.Source, "params": redactParams(req.Params), "reason": firstN(req.Reason, 500),
		"conversation_id": nilIfEmpty(req.ConversationID), "status": out.status, "error": nilIfEmpty(out.errCode), "confirmed": req.Confirmed}
	if err := a.Audit(actx, AuditEntry{TenantID: req.TenantID, SiteID: req.SiteID, Action: "action." + req.Kind, ResourceType: "actions", ResourceID: req.ActionID, Details: details}); err != nil {
		a.Log.Warn("action audit failed", "action_id", logx.Safe(req.ActionID), "err", logx.SafeErr(err))
	}
	if _, err := a.Store.Update(sys, tables.IdempotencyKeys, ports.Query{TenantIDs: []string{req.TenantID}, Filters: []ports.Filter{{Col: "key", Op: ports.OpEq, Val: key},
		{Col: "method", Op: ports.OpEq, Val: "ACTION"}}}, ports.Row{"response_status": int64(200), "response_body": resp, "locked_until": nil}); err != nil {
		a.Log.Warn("action idempotency record failed", "action_id", logx.Safe(req.ActionID), "err", logx.SafeErr(err))
	}
	return resp, nil
}

// redactParams drops phone numbers from audited params.
func redactParams(p map[string]any) map[string]any {
	out := map[string]any{}
	for k, v := range p {
		if strings.Contains(k, "phone") {
			if s, ok := v.(string); ok {
				v = maskPhone(s)
			}
		}
		out[k] = v
	}
	return out
}

// actionPrincipal re-authorises the actor for the kind at the site and returns a context acting as them.
func (a *App) actionPrincipal(ctx context.Context, req *actionReq) (context.Context, error) {
	perm := actionPerm[req.Kind]
	sys := WithPrincipal(ctx, SystemPrincipal())
	// the site (when given) must belong to the tenant
	if req.SiteID != "" {
		n, err := a.Store.Count(sys, tables.Sites, ports.Query{TenantIDs: []string{req.TenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: req.SiteID}}})
		if err != nil {
			return nil, a.StoreErr(err, "site")
		}
		if n == 0 {
			return nil, problem.NotFound("site")
		}
	}
	if req.ActorUserID == nil || *req.ActorUserID == "" {
		if req.Source != "system" || !systemKinds[req.Kind] {
			return nil, problem.Forbidden("actor_user_id is required for " + req.Kind)
		}
		return sys, nil
	}
	if req.Kind == "alert.raise_platform" {
		return nil, problem.Forbidden("alert.raise_platform is system only")
	}
	p, err := a.LoadPrincipal(ctx, strings.ToLower(*req.ActorUserID))
	if err != nil {
		return nil, problem.Forbidden("actor is not allowed")
	}
	tgt := domain.Target{TenantID: req.TenantID, SiteID: req.SiteID}
	if !p.Can(perm, tgt, a.Now()) {
		return nil, problem.Forbidden("missing permission " + perm)
	}
	return WithPrincipal(ctx, p), nil
}

func (a *App) actionSite(ctx context.Context, req *actionReq) (ports.Row, error) {
	if req.SiteID == "" {
		return nil, problem.Validation("site_id", "site_id is required for "+req.Kind)
	}
	rows, err := a.Store.Find(WithPrincipal(ctx, SystemPrincipal()), tables.Sites, ports.Query{TenantIDs: []string{req.TenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: req.SiteID}}, Limit: 1})
	if err != nil {
		return nil, a.StoreErr(err, "site")
	}
	if len(rows) == 0 {
		return nil, problem.NotFound("site")
	}
	return rows[0], nil
}

func paramStr(p map[string]any, k string) string { s, _ := p[k].(string); return strings.TrimSpace(s) }

func paramTime(p map[string]any, k string) (*time.Time, error) {
	s := paramStr(p, k)
	if s == "" {
		return nil, nil
	}
	t, err := time.Parse(time.RFC3339, s)
	if err != nil {
		return nil, problem.Validation("params."+k, k+" must be an RFC 3339 time")
	}
	return &t, nil
}

func (a *App) runAction(ctx context.Context, req *actionReq) (*actionOutcome, error) {
	p := req.Params
	switch req.Kind {
	case "site.arm", "site.disarm":
		site, err := a.actionSite(ctx, req)
		if err != nil {
			return nil, err
		}
		until, err := paramTime(p, "until")
		if err != nil {
			return nil, err
		}
		armed := req.Kind == "site.arm"
		mode := ""
		if armed {
			mode = orDefault(paramStr(p, "mode"), "manual")
			if !map[string]bool{"away": true, "night": true, "perimeter": true, "manual": true, "auto": true}[mode] {
				return nil, problem.Validation("params.mode", "unknown arm mode")
			}
		}
		if until != nil && !until.After(a.Now()) {
			return nil, problem.Validation("params.until", "until must be in the future")
		}
		row, noop, err := a.SetSiteArm(ctx, site, &armed, mode, until, orDefault(req.Reason, req.Kind+" via "+req.Source), req.Source)
		if err != nil {
			return nil, err
		}
		st := "applied"
		if noop {
			st = "noop"
		}
		return &actionOutcome{status: st, result: map[string]any{"armed": row.Bool("armed"), "armed_mode": row["armed_mode"], "until": row["armed_until"]}}, nil

	case "site.status":
		site, err := a.actionSite(ctx, req)
		if err != nil {
			return nil, err
		}
		return a.siteStatusAction(ctx, site)

	case "schedule.extend_hours", "schedule.holiday":
		site, err := a.actionSite(ctx, req)
		if err != nil {
			return nil, err
		}
		return a.scheduleAction(ctx, req, site)

	case "snooze.create":
		return a.snoozeAction(ctx, req)

	case "emergency":
		return a.emergencyAction(ctx, req)

	case "deterrence.trigger":
		site, err := a.actionSite(ctx, req)
		if err != nil {
			return nil, err
		}
		return a.deterrenceAction(ctx, req, site)

	case "contacts.list":
		site, err := a.actionSite(ctx, req)
		if err != nil {
			return nil, err
		}
		return a.contactsAction(ctx, req, site)

	case "alert.raise_platform":
		site, err := a.actionSite(ctx, req)
		if err != nil {
			return nil, err
		}
		rule := paramStr(p, "rule_id")
		if !platformDutyRules[rule] {
			return nil, problem.Validation("params.rule_id", "only platform.duty.* rules can be raised")
		}
		sev := orDefault(paramStr(p, "severity"), "high")
		if _, ok := sevRank[sev]; !ok {
			return nil, problem.Validation("params.severity", "unknown severity")
		}
		dedup := orDefault(paramStr(p, "dedup_key"), rule+":"+paramStr(p, "duty_run_id"))
		row, publish, err := a.RaiseAlert(ctx, AlertSpec{TenantID: req.TenantID, SiteID: site.Str("id"), RuleID: rule, Severity: sev, DedupeKey: firstN(dedup, 200),
			Vars: map[string]string{"site": site.Str("name"), "slot_at": paramStr(p, "slot_at")}})
		if err != nil {
			return nil, err
		}
		if publish != nil {
			if err := publish(ctx); err != nil {
				return nil, err
			}
		}
		if row == nil {
			return &actionOutcome{status: "noop"}, nil
		}
		return &actionOutcome{status: "applied", result: map[string]any{"alert_id": row.Str("id")}}, nil
	}
	return nil, problem.NotImplemented(req.Kind)
}

func (a *App) siteStatusAction(ctx context.Context, site ports.Row) (*actionOutcome, error) {
	sys := WithPrincipal(ctx, SystemPrincipal())
	tenantID, siteID := site.Str("tenant_id"), site.Str("id")
	snz, err := a.Store.Find(sys, tables.AlertSnoozes, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "cancelled_at", Op: ports.OpIsNull},
		{Col: "expires_at", Op: ports.OpGt, Val: a.Now()}}, OrderBy: []ports.Order{{Col: "expires_at"}}, Limit: 50})
	if err != nil {
		return nil, a.StoreErr(err, "snoozes")
	}
	var camIDs []string
	for _, s := range snz {
		if c := s.Str("camera_id"); c != "" {
			camIDs = append(camIDs, c)
		}
	}
	camName := map[string]ports.Row{}
	if len(camIDs) > 0 {
		cs, err := a.Store.Find(sys, tables.Cameras, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpIn, Val: camIDs}}, Limit: len(camIDs)})
		if err != nil {
			return nil, a.StoreErr(err, "cameras")
		}
		for _, c := range cs {
			camName[c.Str("id")] = c
		}
	}
	snoozes := []any{}
	for _, s := range snz {
		if ss := s.Str("site_id"); ss != "" && ss != siteID {
			continue
		}
		cam := camName[s.Str("camera_id")]
		if s.Str("camera_id") != "" && (cam == nil || cam.Str("site_id") != siteID) {
			continue
		}
		label := orDefault(s.Str("rule_id"), "all alerts")
		var cn any
		if cam != nil {
			cn = cam.Str("name")
			label = cam.Str("name") + " · " + label
		}
		snoozes = append(snoozes, map[string]any{"label": label, "camera_name": cn, "rule_id": s["rule_id"], "until": s["expires_at"]})
	}
	var mutedUntil any
	ems, err := a.Store.Find(sys, tables.EmergencyStates, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "action", Op: ports.OpEq, Val: "mute"},
		{Col: "ended_at", Op: ports.OpIsNull}}, Limit: 50})
	if err != nil {
		return nil, a.StoreErr(err, "emergency states")
	}
	for _, e := range ems {
		applies := e.Str("scope") == "global" || (e.Str("tenant_id") == tenantID && (e.Str("site_id") == "" || e.Str("site_id") == siteID) && e.Str("camera_id") == "")
		if !applies {
			continue
		}
		if x := e.Time("expires_at"); x != nil {
			if !a.Now().Before(*x) {
				continue
			}
			mutedUntil = x.UTC()
		} else if mutedUntil == nil {
			mutedUntil = "indefinite"
		}
	}
	return &actionOutcome{status: "applied", result: map[string]any{"armed": site.Bool("armed"), "armed_mode": site["armed_mode"], "armed_until": site["armed_until"],
		"follows_schedule": site["armed"] == nil, "snoozes": snoozes, "muted_until": mutedUntil}}, nil
}

var hhmm = func(s string) bool {
	_, err := time.Parse("15:04", s)
	return err == nil && len(s) == 5
}

// scheduleAction adds exceptions to the site's business-hours schedule
// (registry format {date, closed?, start?, end?}); vision-worker and the
// notifier reload it on cmd.config.changed kind=schedule.
func (a *App) scheduleAction(ctx context.Context, req *actionReq, site ports.Row) (*actionOutcome, error) {
	p := req.Params
	tenantID, siteID := site.Str("tenant_id"), site.Str("id")
	type exc = map[string]any
	var add []exc
	switch req.Kind {
	case "schedule.extend_hours":
		date, closeAt := paramStr(p, "date"), paramStr(p, "close_at")
		d, err := time.Parse("2006-01-02", date)
		if err != nil || !hhmm(closeAt) {
			return nil, problem.Validation("params", "date (YYYY-MM-DD) and close_at (HH:MM) are required")
		}
		add = append(add, exc{"date": d.Format("2006-01-02"), "end": closeAt})
	case "schedule.holiday":
		dates := toStrings(p["dates"])
		if len(dates) == 0 || len(dates) > 31 {
			return nil, problem.Validation("params.dates", "give 1–31 dates")
		}
		for _, ds := range dates {
			d, err := time.Parse("2006-01-02", ds)
			if err != nil {
				return nil, problem.Validation("params.dates", "dates must be YYYY-MM-DD")
			}
			add = append(add, exc{"date": d.Format("2006-01-02"), "closed": true})
		}
	}
	var out ports.Row
	noop := false
	err := a.Store.Tx(ctx, func(ctx context.Context) error {
		if err := a.Store.Lock(ctx, "schedule:"+siteID); err != nil {
			return a.StoreErr(err, "schedule")
		}
		rows, err := a.Store.Find(ctx, tables.Schedules, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "site_id", Op: ports.OpEq, Val: siteID},
			{Col: "kind", Op: ports.OpEq, Val: "business_hours"}}, OrderBy: []ports.Order{{Col: "created_at"}}, Limit: 1})
		if err != nil {
			return a.StoreErr(err, "schedule")
		}
		if len(rows) == 0 {
			return problem.Conflict("no_schedule", "this site has no business-hours schedule; set one in the app first")
		}
		sch := rows[0]
		byDate := map[string]map[string]any{}
		var order []string
		for _, e := range toAnySlice(sch["exceptions"]) {
			if m, ok := e.(map[string]any); ok {
				d := cfgStr(m, "date", "")
				if _, seen := byDate[d]; !seen {
					order = append(order, d)
				}
				byDate[d] = m
			}
		}
		changed := false
		for _, e := range add {
			d := e["date"].(string)
			cur, ok := byDate[d]
			if ok && cfgBool(cur, "closed", false) == cfgBool(e, "closed", false) && cfgStr(cur, "end", "") == cfgStr(e, "end", "") {
				continue
			}
			if !ok {
				order = append(order, d)
			}
			byDate[d] = e
			changed = true
		}
		if !changed {
			noop, out = true, sch
			return nil
		}
		sort.Strings(order)
		excs := []any{}
		for _, d := range order {
			excs = append(excs, byDate[d])
		}
		if len(excs) > 366 {
			excs = excs[len(excs)-366:]
		}
		up, err := a.Store.Update(ctx, tables.Schedules, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: sch.Str("id")},
			{Col: "version", Op: ports.OpEq, Val: sch.Int("version")}}}, ports.Row{"exceptions": excs, "version": sch.Int("version") + 1})
		if err != nil {
			return a.StoreErr(err, "schedule")
		}
		if len(up) == 0 {
			return problem.Conflict("schedule_changed", "the schedule changed; retry")
		}
		out = up[0]
		return nil
	})
	if err != nil {
		var pe *problem.Error
		if errors.As(err, &pe) && pe.Kind == problem.KindConflict {
			return rejected(pe.Code, pe.Detail), nil
		}
		return nil, err
	}
	if noop {
		return &actionOutcome{status: "noop", result: map[string]any{"schedule_id": out.Str("id")}}, nil
	}
	a.ConfigChanged(ctx, tenantID, siteID, "", "schedule", out.Str("id"), out.Int("version"), "update")
	return &actionOutcome{status: "applied", result: map[string]any{"schedule_id": out.Str("id"), "version": out.Int("version"), "exceptions_added": len(add)}}, nil
}

// snoozeAction creates alert_snoozes rows. Life-safety rules are never
// snoozed (exempt_safety is enforced whatever the request says); a snooze
// without a camera (whole site / tenant for a rule) needs alert:manage.
func (a *App) snoozeAction(ctx context.Context, req *actionReq) (*actionOutcome, error) {
	p := req.Params
	scope := paramStr(p, "scope")
	until, err := paramTime(p, "until")
	if err != nil {
		return nil, err
	}
	if until == nil {
		mins := int64(toF(p["minutes"]))
		if mins <= 0 {
			return nil, problem.Validation("params.until", "until or minutes is required")
		}
		t := a.Now().Add(time.Duration(mins) * time.Minute)
		until = &t
	}
	if !until.After(a.Now()) || until.After(a.Now().Add(7*24*time.Hour)) {
		return nil, problem.Validation("params.until", "a snooze lasts between now and 7 days")
	}
	rules := toStrings(p["rule_ids"])
	if req.RuleID != "" {
		rules = append(rules, req.RuleID)
	}
	var camID, siteID string
	if req.CameraID != "" {
		cams, err := a.Store.Find(WithPrincipal(ctx, SystemPrincipal()), tables.Cameras, ports.Query{TenantIDs: []string{req.TenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: req.CameraID}}, Limit: 1})
		if err != nil {
			return nil, a.StoreErr(err, "camera")
		}
		if len(cams) == 0 {
			return nil, problem.NotFound("camera")
		}
		camID, siteID = cams[0].Str("id"), cams[0].Str("site_id")
	} else if req.AlertID != "" {
		al, err := a.Store.Find(WithPrincipal(ctx, SystemPrincipal()), tables.Alerts, ports.Query{TenantIDs: []string{req.TenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: req.AlertID}}, Limit: 1})
		if err != nil {
			return nil, a.StoreErr(err, "alert")
		}
		if len(al) == 0 {
			return nil, problem.NotFound("alert")
		}
		camID, siteID = al[0].Str("camera_id"), al[0].Str("site_id")
		if len(rules) == 0 && scope != "camera" {
			rules = []string{al[0].Str("rule_id")}
		}
	}
	if siteID == "" {
		siteID = req.SiteID
	}
	if req.SiteID != "" && siteID != req.SiteID {
		return nil, problem.NotFound("camera")
	}
	if scope == "camera" {
		rules = nil
	}
	if scope == "camera" && camID == "" {
		return nil, problem.Validation("params.scope", "a camera snooze needs camera_id or alert_id")
	}
	if scope != "camera" && len(rules) == 0 {
		return nil, problem.Validation("params.rule_ids", "a rule snooze needs rule_ids, rule_id or alert_id")
	}
	if camID == "" {
		if pr := PrincipalFrom(ctx); pr != nil && pr.UserID != "" && !pr.Can(domain.PermAlertsManage, domain.Target{TenantID: req.TenantID, SiteID: siteID}, a.Now()) {
			return nil, problem.Forbidden("missing permission alert:manage")
		}
	}
	var kept, refused []string
	for _, r := range rules {
		if LifeSafetyRule(r) || domain.IsSafetyCritical(r, "critical") {
			refused = append(refused, r)
		} else {
			kept = append(kept, r)
		}
	}
	if scope != "camera" && len(kept) == 0 {
		return rejected("life_safety", "life-safety alerts can never be snoozed"), nil
	}
	channel := orDefault(paramStr(p, "channel"), req.Source)
	if channel != "whatsapp" && channel != "web" && channel != "mobile" {
		channel = "whatsapp"
	}
	base := ports.Row{"tenant_id": req.TenantID, "site_id": nilIfEmpty(siteID), "camera_id": nilIfEmpty(camID), "channel": channel, "reason": nilIfEmpty(firstN(req.Reason, 500)),
		"action_id": nilIfEmpty(req.ActionID), "expires_at": until.UTC()}
	optUser(base, "set_by", ctx)
	var idsOut []string
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		mk := func(rule string) error {
			row := ports.Row{"id": ids.NewV4()}
			for k, v := range base {
				row[k] = v
			}
			switch {
			case rule == "":
				row["scope"] = "camera"
			case camID != "":
				row["scope"], row["rule_id"] = "camera_rule", rule
			default:
				row["scope"], row["rule_id"] = "rule", rule
			}
			if _, _, err := a.Store.Insert(ctx, tables.AlertSnoozes, row, ports.InsertOpts{}); err != nil {
				return a.StoreErr(err, "snooze")
			}
			idsOut = append(idsOut, row.Str("id"))
			return nil
		}
		if scope == "camera" {
			return mk("")
		}
		for _, r := range kept {
			if err := mk(r); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	res := map[string]any{"snooze_id": idsOut[0], "snooze_ids": idsOut, "until": until.UTC()}
	if len(refused) > 0 {
		res["refused_rule_ids"] = refused
	}
	return &actionOutcome{status: "applied", result: res}, nil
}

func (a *App) emergencyAction(ctx context.Context, req *actionReq) (*actionOutcome, error) {
	e := req.Emergency
	if e == nil {
		return nil, problem.Validation("emergency", "emergency is required")
	}
	raw, _ := json.Marshal(e)
	if err := contracts.Validate("cmd.emergency", raw); err != nil {
		return nil, problem.Validation("emergency", err.Error())
	}
	scope, _ := e["scope"].(map[string]any)
	st := cfgStr(scope, "type", "")
	er := EmergencyRequest{Action: cfgStr(e, "action", ""), Scope: st, TenantID: req.TenantID, Reason: firstN(orDefault(cfgStr(e, "reason", ""), req.Reason), 1000), Source: cmdSource(req.Source)}
	if st == "global" {
		return nil, problem.Forbidden("global emergencies cannot be triggered from chat")
	}
	if t := strings.ToLower(cfgStr(scope, "tenant_id", req.TenantID)); t != req.TenantID {
		return nil, problem.Forbidden("emergency scope must be the request tenant")
	}
	if s := strings.ToLower(cfgStr(scope, "site_id", "")); s != "" {
		er.SiteID = s
	} else if st != "tenant" {
		er.SiteID = req.SiteID
	}
	if req.SiteID != "" && er.SiteID != "" && er.SiteID != req.SiteID {
		return nil, problem.Forbidden("emergency scope must be the request site")
	}
	if c := strings.ToLower(cfgStr(scope, "camera_id", "")); c != "" {
		er.CameraID = c
	}
	if er.Action == "arm" || er.Action == "disarm" {
		site, err := a.actionSite(ctx, &actionReq{TenantID: req.TenantID, SiteID: er.SiteID, Kind: req.Kind})
		if err != nil {
			return nil, err
		}
		armed := er.Action == "arm"
		var until *time.Time
		if u, err := time.Parse(time.RFC3339, cfgStr(e, "until", "")); err == nil {
			until = &u
		}
		_, noop, err := a.SetSiteArm(ctx, site, &armed, "manual", until, er.Reason, req.Source)
		if err != nil {
			return nil, err
		}
		if noop {
			return &actionOutcome{status: "noop"}, nil
		}
		return &actionOutcome{status: "applied"}, nil
	}
	if u, err := time.Parse(time.RFC3339, cfgStr(e, "until", "")); err == nil && u.After(a.Now()) {
		er.Duration = u.Sub(a.Now())
	}
	if pr := PrincipalFrom(ctx); pr != nil && pr.UserID != "" && !pr.Can(domain.PermEmergencyTrigger, domain.Target{TenantID: req.TenantID, SiteID: er.SiteID}, a.Now()) {
		return nil, problem.Forbidden("missing permission emergency:trigger")
	}
	row, err := a.TriggerEmergency(ctx, er)
	if err != nil {
		return nil, err
	}
	return &actionOutcome{status: "applied", result: map[string]any{"emergency_id": row.Str("id"), "action": er.Action}}, nil
}

func (a *App) deterrenceAction(ctx context.Context, req *actionReq, site ports.Row) (*actionOutcome, error) {
	p := req.Params
	trigger := orDefault(paramStr(p, "trigger"), "chat")
	key := orDefault(paramStr(p, "message_key"), "warning_recorded")
	if !contains(deterrenceMessageKeys, key) {
		return nil, problem.Validation("params.message_key", "unknown talk-down message")
	}
	sys := WithPrincipal(ctx, SystemPrincipal())
	f := []ports.Filter{{Col: "site_id", Op: ports.OpEq, Val: site.Str("id")}}
	if want := validIDs(toStrings(p["output_ids"])); len(want) > 0 {
		f = append(f, ports.Filter{Col: "id", Op: ports.OpIn, Val: want})
	} else if trigger == "auto_verified" {
		f = append(f, ports.Filter{Col: "auto_trigger", Op: ports.OpEq, Val: true})
	}
	outs, err := a.Store.Find(sys, tables.DeterrenceOutputs, ports.Query{TenantIDs: []string{req.TenantID}, Filters: f, Limit: 8})
	if err != nil {
		return nil, a.StoreErr(err, "deterrence outputs")
	}
	if len(outs) == 0 {
		return rejected("no_outputs", "this site has no siren or speaker set up"), nil
	}
	if req.AlertID != "" {
		al, err := a.Store.Find(sys, tables.Alerts, ports.Query{TenantIDs: []string{req.TenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: req.AlertID}}, Limit: 1})
		if err != nil {
			return nil, a.StoreErr(err, "alert")
		}
		if len(al) == 0 || al[0].Str("site_id") != site.Str("id") {
			return nil, problem.NotFound("alert")
		}
		if trigger == "auto_verified" && (al[0].Bool("is_shadow") || al[0].Str("status") == "resolved" || al[0].Str("ack_action") == "false_alarm") {
			return rejected("alert_closed", "the alert is shadow, resolved or a false alarm"), nil
		}
	}
	source := "chat"
	if req.Source == "system" {
		source = "auto"
	}
	sent, cool, tids, err := a.triggerOutputs(ctx, req.TenantID, outs, "", key, req.AlertID, orDefault(req.Reason, "deterrence "+trigger), source, 10)
	if err != nil {
		return nil, err
	}
	if sent == 0 && cool != nil {
		out := rejected("cooldown", "the siren was used recently")
		out.result = map[string]any{"outputs_triggered": 0, "cooldown_until_local": cool.In(IST).Format("15:04"), "cooldown_until": cool.UTC()}
		return out, nil
	}
	return &actionOutcome{status: "applied", result: map[string]any{"outputs_triggered": sent, "trigger_ids": tids, "message_key": key}}, nil
}

// contactsAction lists the people who can be called for a site: active
// members whose grant covers the site (tenant- or site-scoped).
func (a *App) contactsAction(ctx context.Context, req *actionReq, site ports.Row) (*actionOutcome, error) {
	sys := WithPrincipal(ctx, SystemPrincipal())
	ms, err := a.Store.Find(sys, tables.Memberships, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "tenant_id", Op: ports.OpEq, Val: req.TenantID},
		{Col: "revoked_at", Op: ports.OpIsNull}}, Limit: 500})
	if err != nil {
		return nil, a.StoreErr(err, "memberships")
	}
	var users, roleIDs []string
	roleOf := map[string]string{}
	for _, m := range ms {
		if s := m.Str("site_id"); s != "" && s != site.Str("id") {
			continue
		}
		if x := m.Time("expires_at"); x != nil && !a.Now().Before(*x) {
			continue
		}
		users = append(users, m.Str("user_id"))
		roleIDs = append(roleIDs, m.Str("role_id"))
		roleOf[m.Str("user_id")] = m.Str("role_id")
	}
	contacts := []any{}
	if len(users) == 0 {
		return &actionOutcome{status: "applied", result: map[string]any{"contacts": contacts}}, nil
	}
	roles, err := a.Store.Find(sys, tables.Roles, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpIn, Val: roleIDs}}, Limit: 500})
	if err != nil {
		return nil, a.StoreErr(err, "roles")
	}
	roleName := map[string]string{}
	for _, r := range roles {
		roleName[r.Str("id")] = orDefault(r.Str("name"), r.Str("key"))
	}
	profs, err := a.Store.Find(sys, tables.Profiles, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpIn, Val: users}, {Col: "disabled_at", Op: ports.OpIsNull}}, Limit: 500})
	if err != nil {
		return nil, a.StoreErr(err, "profiles")
	}
	sort.Slice(profs, func(i, j int) bool { return profs[i].Str("full_name") < profs[j].Str("full_name") })
	for _, pr := range profs {
		if pr.Str("phone_e164") == "" || pr.Bool("is_platform_staff") {
			continue
		}
		contacts = append(contacts, map[string]any{"name": orDefault(pr.Str("full_name"), "Member"), "role": roleName[roleOf[pr.Str("id")]], "phone_e164": pr.Str("phone_e164")})
		if len(contacts) == 20 {
			break
		}
	}
	return &actionOutcome{status: "applied", result: map[string]any{"contacts": contacts}}, nil
}
