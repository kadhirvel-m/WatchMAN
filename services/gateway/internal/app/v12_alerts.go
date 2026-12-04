package app

// Contract v1.2 alert-side operations: incident threads (BL-06, persisted
// from the notifier's wm.alert.incident), deterrence (BL-13), overnight
// synopsis (BL-14), the opt-in watch-list (BL-38), association crime alerts
// (BL-43) and the monitoring-centre operator queue (BL-42).

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
)

// featureOn reports whether a feature flag is enabled for the tenant (tenant row wins over the global row).
func (a *App) featureOn(ctx context.Context, key, tenantID string) bool {
	rows, err := a.Store.Find(WithPrincipal(ctx, SystemPrincipal()), tables.FeatureFlags, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "key", Op: ports.OpEq, Val: key}}, Limit: 100})
	if err != nil {
		return false
	}
	on := false
	for _, r := range rows {
		if r.Str("tenant_id") == "" && r.Str("site_id") == "" {
			on = r.Bool("enabled")
		}
	}
	for _, r := range rows {
		if r.Str("tenant_id") == tenantID && r.Str("site_id") == "" {
			on = r.Bool("enabled")
		}
	}
	return on
}

// ---------------------------------------------------------------------------
// BL-06 incident threads

func (a *App) threadView(ctx context.Context, t ports.Row) (map[string]any, error) {
	alerts, err := a.Store.Find(ctx, tables.Alerts, ports.Query{TenantIDs: []string{t.Str("tenant_id")}, Filters: []ports.Filter{{Col: "thread_id", Op: ports.OpEq, Val: t.Str("id")}},
		OrderBy: []ports.Order{{Col: "created_at"}}, Limit: 200})
	if err != nil {
		return nil, a.StoreErr(err, "alerts")
	}
	idsl := make([]string, 0, len(alerts))
	for _, al := range alerts {
		idsl = append(idsl, al.Str("id"))
	}
	title := t["title"]
	if title == nil {
		title = i18n(t.Str("rule_family"), t.Str("rule_family"))
	}
	return map[string]any{"id": t.Str("id"), "tenant_id": t.Str("tenant_id"), "site_id": t.Str("site_id"), "status": t.Str("status"), "severity": t.Str("severity"), "title": title,
		"rule_family": t.Str("rule_family"), "alert_ids": idsl, "alert_count": max(t.Int("alert_count"), int64(len(idsl))), "first_alert_at": t["first_alert_at"], "last_alert_at": t["last_alert_at"],
		"acknowledged_at": t["acknowledged_at"], "acknowledged_by": t["acknowledged_by"], "whatsapp_messages": t.Int("whatsapp_messages")}, nil
}

// ListAlertThreads is GET /alert-threads.
func (a *App) ListAlertThreads(ctx context.Context, r Req) (map[string]any, error) {
	tenantID, sites, err := a.tenantScope(ctx, r.Tenant, domain.PermAlertsRead)
	if err != nil {
		return nil, err
	}
	from, to, err := a.parseRange(r.Q["from"], r.Q["to"], 7*24*time.Hour, 93*24*time.Hour)
	if err != nil {
		return nil, err
	}
	if _, err := uuidParam("site_id", r.Q["site_id"]); err != nil {
		return nil, err
	}
	q := tq(tables.AlertThreads, tenantID, sites, append(rangeFilters("last_alert_at", from, to), optFilters(r, "status", "site_id")...)...)
	rows, next, err := a.page(ctx, tables.AlertThreads, q, "last_alert_at", r, 25, 100, "alert threads")
	if err != nil {
		return nil, err
	}
	items := []map[string]any{}
	for _, t := range rows {
		v, err := a.threadView(ctx, t)
		if err != nil {
			return nil, err
		}
		items = append(items, v)
	}
	return pageResult(items, next), nil
}

// GetAlertThread is GET /alert-threads/{id}.
func (a *App) GetAlertThread(ctx context.Context, r Req) (map[string]any, error) {
	t, err := a.rowFor(ctx, tables.AlertThreads, r.ID, domain.PermAlertsRead, "alert thread")
	if err != nil {
		return nil, err
	}
	return a.threadView(ctx, t)
}

// AckAlertThread is POST /alert-threads/{id}/ack: acknowledges every open child alert.
func (a *App) AckAlertThread(ctx context.Context, r Req) (map[string]any, error) {
	t, err := a.rowFor(ctx, tables.AlertThreads, r.ID, domain.PermAlertsAck, "alert thread")
	if err != nil {
		return nil, err
	}
	tenantID := t.Str("tenant_id")
	alerts, err := a.Store.Find(ctx, tables.Alerts, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "thread_id", Op: ports.OpEq, Val: t.Str("id")},
		{Col: "status", Op: ports.OpIn, Val: []string{"open", "escalated"}}}, Limit: 200})
	if err != nil {
		return nil, a.StoreErr(err, "alerts")
	}
	uid := userID(ctx)
	if uid == "" {
		uid = SystemUserID
	}
	for _, al := range alerts {
		if _, err := a.applyAck(ctx, al, uid, "ack", "web", "thread ack"); err != nil {
			return nil, err
		}
	}
	set := ports.Row{"status": "acknowledged", "acknowledged_at": a.Now(), "ack_action": "ack"}
	optUser(set, "acknowledged_by", ctx)
	rows, err := a.Store.Update(ctx, tables.AlertThreads, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: t.Str("id")}}}, set)
	if err != nil || len(rows) == 0 {
		return nil, a.StoreErr(err, "alert thread")
	}
	if err := a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: t.Str("site_id"), Action: "alert_thread.ack", ResourceType: "alert_threads", ResourceID: t.Str("id"),
		Details: map[string]any{"alerts": len(alerts)}}); err != nil {
		return nil, err
	}
	return a.threadView(ctx, rows[0])
}

var sevRank = map[string]int{"info": 0, "low": 1, "medium": 2, "high": 3, "critical": 4}

// HandleAlertIncident persists wm.alert.incident.<tenant> (notifier BL-06):
// upserts the thread and links alerts.thread_id. Idempotent.
func (a *App) HandleAlertIncident(ctx context.Context, subjectTenant string, raw []byte) error {
	var m struct {
		TenantID    string    `json:"tenant_id"`
		IncidentID  string    `json:"incident_id"`
		SiteID      string    `json:"site_id"`
		Status      string    `json:"status"`
		AlertIDs    []string  `json:"alert_ids"`
		MaxSeverity string    `json:"max_severity"`
		Family      string    `json:"family"`
		OpenedAt    time.Time `json:"opened_at"`
		At          time.Time `json:"at"`
		AckAction   string    `json:"ack_action"`
		AckedBy     string    `json:"acked_by"`
	}
	if err := json.Unmarshal(raw, &m); err != nil || !strings.EqualFold(m.TenantID, subjectTenant) || !ids.Valid(m.IncidentID) || !ids.Valid(m.SiteID) {
		return fmt.Errorf("%w: incident tenant mismatch or invalid", ErrPermanent)
	}
	tenantID := strings.ToLower(subjectTenant)
	ctx = WithPrincipal(ctx, SystemPrincipal())
	var valid []string
	for _, id := range m.AlertIDs {
		if ids.Valid(id) {
			valid = append(valid, strings.ToLower(id))
		}
	}
	var first ports.Row
	if len(valid) > 0 {
		rows, err := a.Store.Find(ctx, tables.Alerts, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: valid[0]}}, Limit: 1})
		if err != nil {
			return a.StoreErr(err, "alert")
		}
		if len(rows) == 1 {
			first = rows[0]
		}
	}
	return a.Store.Tx(ctx, func(ctx context.Context) error {
		cur, err := a.Store.Find(ctx, tables.AlertThreads, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: strings.ToLower(m.IncidentID)}}, Limit: 1, ForUpdate: true})
		if err != nil {
			return a.StoreErr(err, "alert thread")
		}
		status := "open"
		if m.Status == "acknowledged" {
			status = "acknowledged"
			if m.AckAction == "resolve" {
				status = "resolved"
			}
		}
		row := ports.Row{"status": status, "severity": orDefault(m.MaxSeverity, "medium"), "rule_family": orDefault(m.Family, "unknown"), "alert_count": int64(len(valid)),
			"last_alert_at": m.At}
		if status != "open" {
			row["acknowledged_at"], row["ack_action"] = m.At, nilIfEmpty(m.AckAction)
			if ids.Valid(m.AckedBy) {
				row["acknowledged_by"] = strings.ToLower(m.AckedBy)
			}
		}
		if len(cur) == 1 {
			c := cur[0]
			if c.Str("status") != "open" && status == "open" {
				delete(row, "status") // never reopen an acknowledged thread on a late update
			}
			if sevRank[c.Str("severity")] > sevRank[orDefault(m.MaxSeverity, "medium")] {
				row["severity"] = c.Str("severity")
			}
			if t := c.Time("last_alert_at"); t != nil && t.After(m.At) {
				row["last_alert_at"] = *t
			}
			if c.Int("alert_count") > int64(len(valid)) {
				row["alert_count"] = c.Int("alert_count")
			}
			if _, err := a.Store.Update(ctx, tables.AlertThreads, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: c.Str("id")}}}, row); err != nil {
				return a.StoreErr(err, "alert thread")
			}
		} else {
			row["id"], row["tenant_id"], row["site_id"], row["first_alert_at"] = strings.ToLower(m.IncidentID), tenantID, strings.ToLower(m.SiteID), m.OpenedAt
			if first != nil {
				row["title"] = first["title"]
			}
			if _, _, err := a.Store.Insert(ctx, tables.AlertThreads, row, ports.InsertOpts{OnConflict: []string{"id"}, DoNothing: true}); err != nil {
				if err == ports.ErrConstraint {
					return nil // unknown site of the tenant
				}
				return a.StoreErr(err, "alert thread")
			}
		}
		if len(valid) > 0 {
			if _, err := a.Store.Update(ctx, tables.Alerts, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpIn, Val: valid},
				{Col: "site_id", Op: ports.OpEq, Val: strings.ToLower(m.SiteID)}}}, ports.Row{"thread_id": strings.ToLower(m.IncidentID)}); err != nil {
				return a.StoreErr(err, "alerts")
			}
		}
		return nil
	})
}

// ---------------------------------------------------------------------------
// BL-13 deterrence

var deterrenceMessageKeys = []string{"warning_recorded", "police_informed", "shop_closed", "move_away_vehicle", "staff_coming", "fire_evacuate"}

// deterrenceFor builds alert.raise.deterrence from the site's auto outputs (notifier.md §4).
func (a *App) deterrenceFor(ctx context.Context, spec AlertSpec) map[string]any {
	if spec.Severity != "high" && spec.Severity != "critical" || spec.SiteID == "" {
		return nil
	}
	rows, err := a.Store.Find(WithPrincipal(ctx, SystemPrincipal()), tables.DeterrenceOutputs, ports.Query{TenantIDs: []string{spec.TenantID}, Filters: []ports.Filter{
		{Col: "site_id", Op: ports.OpEq, Val: spec.SiteID}, {Col: "auto_trigger", Op: ports.OpEq, Val: true}}, Limit: 8})
	if err != nil || len(rows) == 0 {
		return nil
	}
	outs := []string{}
	cool := int64(120)
	for _, o := range rows {
		outs = append(outs, o.Str("id"))
		if c := o.Int("cooldown_s"); c > cool {
			cool = c
		}
	}
	if cool > 3600 {
		cool = 3600
	}
	key := "warning_recorded"
	if strings.Contains(spec.RuleID, "fire") || strings.Contains(spec.RuleID, "smoke") {
		key = "fire_evacuate"
	} else if strings.HasPrefix(spec.RuleID, "logistics.") {
		key = "move_away_vehicle"
	}
	return map[string]any{"auto": true, "output_ids": outs, "message_key": key, "cooldown_s": cool}
}

// ListDeterrenceOutputs is GET /deterrence/outputs.
func (a *App) ListDeterrenceOutputs(ctx context.Context, r Req) (map[string]any, error) {
	tenantID, sites, err := a.tenantScope(ctx, r.Tenant, domain.PermCamerasRead)
	if err != nil {
		return nil, err
	}
	if _, err := uuidParam("site_id", r.Q["site_id"]); err != nil {
		return nil, err
	}
	q := tq(tables.DeterrenceOutputs, tenantID, sites, optFilters(r, "site_id")...)
	q.OrderBy, q.Limit = []ports.Order{{Col: "name"}}, 500
	rows, err := a.Store.Find(ctx, tables.DeterrenceOutputs, q)
	if err != nil {
		return nil, a.StoreErr(err, "deterrence outputs")
	}
	items := []map[string]any{}
	for _, o := range rows {
		items = append(items, map[string]any{"id": o.Str("id"), "tenant_id": tenantID, "site_id": o.Str("site_id"), "name": o.Str("name"), "kind": o.Str("kind"), "recorder_id": o["recorder_id"],
			"channel": o["channel"], "status": orDefault(o.Str("status"), "unknown"), "cooldown_s": o.Int("cooldown_s"), "auto_trigger": o.Bool("auto_trigger"), "last_triggered_at": o["last_triggered_at"]})
	}
	return map[string]any{"items": items}, nil
}

// ListDeterrenceMessages is GET /deterrence/messages (built-in + tenant).
func (a *App) ListDeterrenceMessages(ctx context.Context, r Req) (map[string]any, error) {
	tenantID, err := a.ActiveTenant(ctx, r.Tenant, domain.PermCamerasRead)
	if err != nil {
		return nil, err
	}
	sys := WithPrincipal(ctx, SystemPrincipal())
	f := []ports.Filter{}
	if l := r.Q["language"]; l != "" {
		f = append(f, ports.Filter{Col: "language", Op: ports.OpEq, Val: l})
	}
	rows, err := a.Store.Find(sys, tables.DeterrenceMessages, ports.Query{AllTenants: true, Filters: f, OrderBy: []ports.Order{{Col: "created_at"}}, Limit: 500})
	if err != nil {
		return nil, a.StoreErr(err, "deterrence messages")
	}
	items := []map[string]any{}
	for _, m := range rows {
		t := m.Str("tenant_id")
		if t != "" && t != tenantID {
			continue
		}
		var url any = a.publicURL("/static/deterrence/" + m.Str("audio_key"))
		if t != "" {
			url = a.signKey(ctx, tenantID, "assistant", m.Str("audio_key"))
			if url == nil {
				url = ""
			}
		}
		items = append(items, map[string]any{"id": m.Str("id"), "tenant_id": nilIfEmpty(t), "name": m["name"], "language": m.Str("language"), "duration_s": m.Float("duration_s"),
			"builtin": m.Bool("builtin"), "audio_url": url, "created_at": m["created_at"]})
	}
	return map[string]any{"items": items}, nil
}

// triggerOutputs records deterrence triggers (cooldown enforced per output)
// and publishes wm.cmd.deterrence.<tenant> for the site's output driver.
func (a *App) triggerOutputs(ctx context.Context, tenantID string, outputs []ports.Row, messageID, messageKey, alertID, reason, source string, duration int64) (sent int, cooldownUntil *time.Time, triggerIDs []string, err error) {
	now := a.Now()
	for _, o := range outputs {
		var last time.Time
		if t := o.Time("last_triggered_at"); t != nil {
			last = *t
		}
		until := last.Add(time.Duration(max(o.Int("cooldown_s"), 30)) * time.Second)
		tid := ids.NewV4()
		row := ports.Row{"id": tid, "tenant_id": tenantID, "site_id": o.Str("site_id"), "output_id": o.Str("id"), "status": "sent", "duration_s": min(max(duration, 3), 120), "reason": nilIfEmpty(firstN(reason, 500)),
			"source": deterrenceDBSource(source), "triggered_at": now, "exec_status": "pending"}
		if ids.Valid(messageID) {
			row["message_id"] = messageID
		}
		if ids.Valid(alertID) {
			row["alert_id"] = alertID
		}
		optUser(row, "triggered_by", ctx)
		if now.Before(until) {
			row["status"], row["cooldown_until"], row["exec_status"] = "cooldown", until, nil
			if cooldownUntil == nil || until.Before(*cooldownUntil) {
				u := until
				cooldownUntil = &u
			}
		}
		e := a.Store.Tx(ctx, func(ctx context.Context) error {
			if _, _, err := a.Store.Insert(ctx, tables.DeterrenceTriggers, row, ports.InsertOpts{}); err != nil {
				return a.StoreErr(err, "deterrence trigger")
			}
			if row["status"] == "sent" {
				if _, err := a.Store.Update(ctx, tables.DeterrenceOutputs, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: o.Str("id")}}},
					ports.Row{"last_triggered_at": now}); err != nil {
					return a.StoreErr(err, "deterrence output")
				}
			}
			return a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: o.Str("site_id"), Action: "deterrence.trigger", ResourceType: "deterrence_outputs", ResourceID: o.Str("id"),
				Details: map[string]any{"trigger_id": tid, "status": row["status"], "source": source, "alert_id": alertID}})
		})
		if e != nil {
			return sent, cooldownUntil, triggerIDs, e
		}
		triggerIDs = append(triggerIDs, tid)
		if row["status"] == "sent" {
			sent++
			cfg := o.Map("config")
			if cfg == nil {
				cfg = map[string]any{}
			}
			_ = a.Publish(ctx, "wm.cmd.deterrence."+tenantID, "deter:"+tid, map[string]any{"schema_version": 1, "trigger_id": tid, "tenant_id": tenantID, "site_id": o.Str("site_id"),
				"output_id": o.Str("id"), "kind": o.Str("kind"), "recorder_id": o["recorder_id"], "camera_id": o["camera_id"], "channel": o["channel"], "config": cfg,
				"message_id": row["message_id"], "message_key": nilIfEmpty(messageKey), "duration_s": duration, "audio": a.deterrenceAudio(ctx, tenantID, messageID, messageKey),
				"alert_id": row["alert_id"], "source": source, "at": now.UTC()})
		}
	}
	return sent, cooldownUntil, triggerIDs, nil
}

// deterrenceDBSource maps the cmd.deterrence source vocabulary (web|chat|auto)
// onto deterrence_triggers.source (manual|auto|assistant|drill).
func deterrenceDBSource(s string) string {
	switch s {
	case "auto", "drill", "manual", "assistant":
		return s
	case "chat":
		return "assistant"
	}
	return "manual"
}

// deterrenceAudio resolves the talk-down clip(s) for the output driver: a
// chosen message, else the built-in messages of the key (Tamil first, then
// English). URLs are short-lived signed URLs (tenant messages) or the public
// static path (built-in catalogue).
func (a *App) deterrenceAudio(ctx context.Context, tenantID, messageID, messageKey string) []any {
	sys := WithPrincipal(ctx, SystemPrincipal())
	var rows []ports.Row
	switch {
	case ids.Valid(messageID):
		rows, _ = a.Store.Find(sys, tables.DeterrenceMessages, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: messageID}}, Limit: 1})
	case messageKey != "":
		all, _ := a.Store.Find(sys, tables.DeterrenceMessages, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "builtin", Op: ports.OpEq, Val: true}}, Limit: 200})
		for _, lang := range []string{"ta", "en"} {
			for _, m := range all {
				if m.Str("language") == lang && strings.Contains(m.Str("audio_key"), "/"+messageKey+"_") {
					rows = append(rows, m)
				}
			}
		}
	}
	out := []any{}
	for _, m := range rows {
		t := m.Str("tenant_id")
		var u any
		switch {
		case t == "":
			u = a.publicURL("/static/deterrence/" + m.Str("audio_key"))
		case t == tenantID:
			u = a.signKey(sys, tenantID, "assistant", m.Str("audio_key"))
		}
		if s, ok := u.(string); ok && strings.HasPrefix(s, "http") {
			out = append(out, map[string]any{"message_id": m.Str("id"), "language": m.Str("language"), "url": s, "duration_s": m.Float("duration_s")})
		}
	}
	return out
}

// HandleDeterrenceResult consumes wm.event.deterrence.<tenant> (stream-gateway
// output driver): records the result on the trigger row, the output health
// and an audit / timeline entry. Idempotent on trigger_id (the first terminal
// result wins).
func (a *App) HandleDeterrenceResult(ctx context.Context, subjectTenant string, raw []byte) error {
	m, err := ValidatedMap("event.deterrence.result", subjectTenant, raw)
	if err != nil {
		return err
	}
	ctx = WithPrincipal(ctx, SystemPrincipal())
	tenantID := strings.ToLower(cfgStr(m, "tenant_id", ""))
	tid := strings.ToLower(cfgStr(m, "trigger_id", ""))
	tq := []string{tenantID}
	return a.Store.Tx(ctx, func(ctx context.Context) error {
		rows, err := a.Store.Find(ctx, tables.DeterrenceTriggers, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: tid}}, Limit: 1, ForUpdate: true})
		if err != nil {
			return a.StoreErr(err, "deterrence trigger")
		}
		if len(rows) == 0 {
			return nil // trigger of another tenant or deleted: ignore
		}
		tr := rows[0]
		if st := tr.Str("exec_status"); st != "" && st != "pending" {
			return nil
		}
		status := cfgStr(m, "status", "failed")
		at := a.Now()
		if t, err := time.Parse(time.RFC3339Nano, cfgStr(m, "at", "")); err == nil {
			at = t
		}
		result := map[string]any{}
		for _, k := range []string{"api", "actions", "audio_played", "duration_ms", "shard"} {
			if v, ok := m[k]; ok {
				result[k] = v
			}
		}
		set := ports.Row{"exec_status": status, "executed_at": at.UTC(), "exec_result": result, "exec_error": nilIfEmpty(firstN(cfgStr(m, "error", ""), 500))}
		if _, err := a.Store.Update(ctx, tables.DeterrenceTriggers, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: tid}}}, set); err != nil {
			return a.StoreErr(err, "deterrence trigger")
		}
		outStatus := "ok"
		switch status {
		case "failed":
			outStatus = "offline"
		case "unsupported":
			outStatus = "unknown"
		}
		if _, err := a.Store.Update(ctx, tables.DeterrenceOutputs, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: tr.Str("output_id")}}},
			ports.Row{"status": outStatus}); err != nil {
			return a.StoreErr(err, "deterrence output")
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: tr.Str("site_id"), Action: "deterrence.executed", ResourceType: "deterrence_outputs", ResourceID: tr.Str("output_id"),
			Details: map[string]any{"trigger_id": tid, "status": status, "alert_id": tr.Str("alert_id"), "error": firstN(cfgStr(m, "error", ""), 200)}})
	})
}

// TriggerDeterrence is POST /deterrence/outputs/{id}/trigger.
func (a *App) TriggerDeterrence(ctx context.Context, r Req) (map[string]any, error) {
	o, err := a.rowFor(ctx, tables.DeterrenceOutputs, r.ID, domain.PermEmergencyTrigger, "deterrence output")
	if err != nil {
		return nil, err
	}
	if r.Str("alert_id") != "" {
		if _, err := a.rowFor(ctx, tables.Alerts, r.Str("alert_id"), domain.PermAlertsRead, "alert"); err != nil {
			return nil, err
		}
	}
	msg := r.Str("message_id")
	if msg != "" {
		rows, err := a.Store.Find(WithPrincipal(ctx, SystemPrincipal()), tables.DeterrenceMessages, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: strings.ToLower(msg)}}, Limit: 1})
		if err != nil {
			return nil, a.StoreErr(err, "deterrence message")
		}
		if len(rows) == 0 || (rows[0].Str("tenant_id") != "" && rows[0].Str("tenant_id") != o.Str("tenant_id")) {
			return nil, problem.NotFound("deterrence message")
		}
	}
	sent, cool, tids, err := a.triggerOutputs(ctx, o.Str("tenant_id"), []ports.Row{o}, strings.ToLower(msg), "", strings.ToLower(r.Str("alert_id")), r.Str("reason"), "web", r.Int("duration_s", 10))
	if err != nil {
		return nil, err
	}
	status := "sent"
	if sent == 0 {
		status = "cooldown"
	}
	out := map[string]any{"output_id": o.Str("id"), "trigger_id": tids[0], "status": status, "message_id": nilIfEmpty(strings.ToLower(msg)), "triggered_at": a.Now().UTC(), "cooldown_until": nil}
	if cool != nil {
		out["cooldown_until"] = cool.UTC()
	}
	return out, nil
}

// ---------------------------------------------------------------------------
// BL-14 synopsis

// ListSynopsisReels is GET /synopsis-reels.
func (a *App) ListSynopsisReels(ctx context.Context, r Req) (map[string]any, error) {
	return a.listSiteRows(ctx, r, domain.PermClipsRead, tables.SynopsisReels, "armed_from", nil, func(s ports.Row) map[string]any {
		items := []any{}
		for _, it := range toAnySlice(s["items"]) {
			if m, ok := it.(map[string]any); ok {
				items = append(items, map[string]any{"at": m["at"], "camera_id": m["camera_id"], "class": m["class"], "clip_id": m["clip_id"]})
			}
		}
		sum := s["summary"]
		if sum == nil {
			sum = i18n("", "")
		}
		return map[string]any{"id": s.Str("id"), "tenant_id": s.Str("tenant_id"), "site_id": s.Str("site_id"), "night": s.Str("night"), "armed_from": s["armed_from"], "armed_to": s["armed_to"],
			"status": s.Str("status"), "objects": s.Int("objects"), "duration_s": s["duration_s"], "video_url": a.signKey(ctx, s.Str("tenant_id"), "clips", s.Str("video_key")),
			"thumbnail_url": a.signKey(ctx, s.Str("tenant_id"), "snapshots", s.Str("thumbnail_key")), "summary": sum, "items": items}
	})
}

// ---------------------------------------------------------------------------
// BL-38 watch-list (off by default; 409 unless enabled)

func watchView(w ports.Row, now time.Time) map[string]any {
	st := w.Str("status")
	if st == "active" {
		if e := w.Time("expires_at"); e != nil && !now.Before(*e) {
			st = "expired"
		}
	}
	return map[string]any{"id": w.Str("id"), "tenant_id": w.Str("tenant_id"), "label": w.Str("label"), "incident_id": w.Str("incident_id"), "reason": w.Str("reason"),
		"photo_count": int64(len(w.Strings("photo_keys"))), "status": st, "created_by": w["created_by"], "created_at": w["created_at"], "expires_at": w["expires_at"], "matches": w.Int("matches")}
}

// ListWatchlist is GET /watchlist.
func (a *App) ListWatchlist(ctx context.Context, r Req) (map[string]any, error) {
	tenantID, err := a.ActiveTenant(ctx, r.Tenant, domain.PermIncidentsRead)
	if err != nil {
		return nil, err
	}
	rows, err := a.Store.Find(ctx, tables.WatchlistEntries, ports.Query{TenantIDs: []string{tenantID}, Filters: optFilters(r, "status"), OrderBy: []ports.Order{{Col: "created_at", Desc: true}}, Limit: 500})
	if err != nil {
		return nil, a.StoreErr(err, "watch-list")
	}
	items := []map[string]any{}
	for _, w := range rows {
		items = append(items, watchView(w, a.Now()))
	}
	return map[string]any{"items": items}, nil
}

// CreateWatchlistEntry is POST /watchlist.
func (a *App) CreateWatchlistEntry(ctx context.Context, r Req) (map[string]any, error) {
	tenantID, err := a.ActiveTenant(ctx, r.Tenant, domain.PermIncidentsWrite)
	if err != nil {
		return nil, err
	}
	if !a.featureOn(ctx, "watchlist.enabled", tenantID) {
		return nil, problem.Conflict("watchlist_disabled", "the face watch-list is off for this organisation (it needs a DPIA and WatchMAN enablement)")
	}
	if err := a.RequireWritable(ctx, tenantID, domain.PermIncidentsWrite); err != nil {
		return nil, err
	}
	inc, err := a.rowFor(ctx, tables.Incidents, r.Str("incident_id"), domain.PermIncidentsRead, "incident")
	if err != nil || inc.Str("tenant_id") != tenantID {
		return nil, problem.NotFound("incident")
	}
	row := ports.Row{"id": ids.NewV4(), "tenant_id": tenantID, "incident_id": inc.Str("id"), "label": r.Str("label"), "reason": r.Str("reason"), "photo_keys": []string{}, "status": "active",
		"matches": int64(0), "expires_at": a.Now().Add(time.Duration(r.Int("expires_days", 30)) * 24 * time.Hour)}
	optUser(row, "created_by", ctx)
	var saved ports.Row
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		var err error
		if saved, _, err = a.Store.Insert(ctx, tables.WatchlistEntries, row, ports.InsertOpts{}); err != nil {
			return a.StoreErr(err, "watch-list")
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, Action: "watchlist.create", ResourceType: "watchlist_entries", ResourceID: row.Str("id"), Details: map[string]any{"incident_id": inc.Str("id")}})
	})
	if err != nil {
		return nil, err
	}
	return watchView(saved, a.Now()), nil
}

// ListWatchlistMatches is GET /watchlist/matches.
func (a *App) ListWatchlistMatches(ctx context.Context, r Req) (map[string]any, error) {
	return a.listSiteRows(ctx, r, domain.PermIncidentsRead, tables.WatchlistMatches, "at", optFiltersAs(r, map[string]string{"review": "review"}), func(m ports.Row) map[string]any {
		return map[string]any{"id": m.Str("id"), "entry_id": m.Str("entry_id"), "camera_id": m.Str("camera_id"), "site_id": m.Str("site_id"), "at": m["at"], "score": m.Float("score"),
			"snapshot_url": a.signKey(ctx, m.Str("tenant_id"), "snapshots", m.Str("snapshot_key")), "review": orDefault(m.Str("review"), "pending"), "reviewed_by": m["reviewed_by"]}
	})
}

func optFiltersAs(r Req, m map[string]string) []ports.Filter {
	var out []ports.Filter
	for q, col := range m {
		if v := r.Q[q]; v != "" {
			out = append(out, ports.Filter{Col: col, Op: ports.OpEq, Val: v})
		}
	}
	return out
}

// ---------------------------------------------------------------------------
// BL-43 crime alerts (cross-tenant published feed, author masked)

func (a *App) crimeView(ctx context.Context, c ports.Row, viewerTenant string, full bool) map[string]any {
	now := a.Now()
	st := c.Str("status")
	if e := c.Time("expires_at"); st == "published" && e != nil && !now.Before(*e) {
		st = "expired"
	}
	author := "Member shop"
	var tenant any
	if full || c.Str("tenant_id") == viewerTenant {
		tenant = c.Str("tenant_id")
	}
	rows, err := a.Store.Find(WithPrincipal(ctx, SystemPrincipal()), tables.Tenants, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: c.Str("tenant_id")}}, Limit: 1})
	if err == nil && len(rows) == 1 {
		author = maskName(rows[0].Str("name"))
		if full || c.Str("tenant_id") == viewerTenant {
			author = rows[0].Str("name")
		}
	}
	stills := []string{}
	for _, k := range c.Strings("still_keys") {
		if u := a.signKey(ctx, c.Str("tenant_id"), "snapshots", k); u != nil {
			stills = append(stills, u.(string))
		}
	}
	return map[string]any{"id": c.Str("id"), "tenant_id": tenant, "author_masked": author, "title": c.Str("title"), "body": c.Str("body"), "plates": strsOrEmpty(c["plates"]),
		"district": c["district"], "occurred_at": c["occurred_at"], "stills": stills, "status": st, "created_at": c["created_at"], "expires_at": c["expires_at"]}
}

// ListCrimeAlerts is GET /crime-alerts: published alerts of the association + own submissions.
func (a *App) ListCrimeAlerts(ctx context.Context, r Req) (map[string]any, error) {
	tenantID, err := a.ActiveTenant(ctx, r.Tenant, domain.PermAlertsRead)
	if err != nil {
		return nil, err
	}
	sys := WithPrincipal(ctx, SystemPrincipal())
	f := []ports.Filter{{Col: "status", Op: ports.OpEq, Val: "published"}, {Col: "expires_at", Op: ports.OpGt, Val: a.Now()}}
	if d := r.Q["district"]; d != "" {
		f = append(f, ports.Filter{Col: "district", Op: ports.OpILike, Val: d})
	}
	pub, err := a.Store.Find(sys, tables.CrimeAlerts, ports.Query{AllTenants: true, Filters: f, OrderBy: []ports.Order{{Col: "created_at", Desc: true}}, Limit: 200})
	if err != nil {
		return nil, a.StoreErr(err, "crime alerts")
	}
	own, err := a.Store.Find(ctx, tables.CrimeAlerts, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "status", Op: ports.OpNeq, Val: "published"}},
		OrderBy: []ports.Order{{Col: "created_at", Desc: true}}, Limit: 50})
	if err != nil {
		return nil, a.StoreErr(err, "crime alerts")
	}
	items := []map[string]any{}
	for _, c := range append(own, pub...) {
		items = append(items, a.crimeView(ctx, c, tenantID, false))
	}
	return map[string]any{"items": items}, nil
}

// CreateCrimeAlert is POST /crime-alerts (pending moderation; 30-day expiry).
func (a *App) CreateCrimeAlert(ctx context.Context, r Req) (map[string]any, error) {
	tenantID, err := a.ActiveTenant(ctx, r.Tenant, domain.PermIncidentsWrite)
	if err != nil {
		return nil, err
	}
	if err := a.RequireWritable(ctx, tenantID, domain.PermIncidentsWrite); err != nil {
		return nil, err
	}
	stills := []string{}
	for _, id := range r.Strs("still_ids") {
		ev, err := a.rowFor(ctx, tables.Events, id, domain.PermEventsRead, "event")
		if err != nil || ev.Str("tenant_id") != tenantID || ev.Str("snapshot_key") == "" {
			return nil, problem.Validation("still_ids", "still "+id+" is not an event snapshot of this organisation")
		}
		stills = append(stills, ev.Str("snapshot_key"))
	}
	plates := []string{}
	for _, p := range r.Strs("plates") {
		plates = append(plates, strings.ToUpper(strings.ReplaceAll(p, " ", "")))
	}
	row := ports.Row{"id": ids.NewV4(), "tenant_id": tenantID, "title": r.Str("title"), "body": r.Str("body"), "plates": plates, "district": nilIfEmpty(r.Str("district")),
		"still_keys": stills, "status": "pending", "expires_at": a.Now().Add(30 * 24 * time.Hour)}
	if t := r.Str("occurred_at"); t != "" {
		row["occurred_at"] = t
	}
	optUser(row, "author_id", ctx)
	var saved ports.Row
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		var err error
		if saved, _, err = a.Store.Insert(ctx, tables.CrimeAlerts, row, ports.InsertOpts{}); err != nil {
			return a.StoreErr(err, "crime alert")
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, Action: "crime_alert.create", ResourceType: "crime_alerts", ResourceID: row.Str("id")})
	})
	if err != nil {
		return nil, err
	}
	return a.crimeView(ctx, saved, tenantID, false), nil
}

// AdminListCrimeAlerts is GET /admin/crime-alerts.
func (a *App) AdminListCrimeAlerts(ctx context.Context, r Req) (map[string]any, error) {
	if err := a.Require(ctx, domain.PermSystemAdmin, domain.Global()); err != nil {
		return nil, err
	}
	rows, err := a.Store.Find(ctx, tables.CrimeAlerts, ports.Query{AllTenants: true, Filters: optFilters(r, "status"), OrderBy: []ports.Order{{Col: "created_at", Desc: true}}, Limit: 500})
	if err != nil {
		return nil, a.StoreErr(err, "crime alerts")
	}
	items := []map[string]any{}
	for _, c := range rows {
		items = append(items, a.crimeView(ctx, c, "", true))
	}
	return map[string]any{"items": items}, nil
}

// ModerateCrimeAlert is PATCH /admin/crime-alerts/{id}.
func (a *App) ModerateCrimeAlert(ctx context.Context, r Req) (map[string]any, error) {
	if err := a.Require(ctx, domain.PermSystemAdmin, domain.Global()); err != nil {
		return nil, err
	}
	set := ports.Row{"status": r.Str("status"), "moderated_at": a.Now(), "moderation_note": nilIfEmpty(r.Str("note"))}
	optUser(set, "moderated_by", ctx)
	var out ports.Row
	err := a.Store.Tx(ctx, func(ctx context.Context) error {
		rows, err := a.Store.Update(ctx, tables.CrimeAlerts, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: strings.ToLower(r.ID)}}}, set)
		if err != nil {
			return a.StoreErr(err, "crime alert")
		}
		if len(rows) == 0 {
			return problem.NotFound("crime alert")
		}
		out = rows[0]
		return a.Audit(ctx, AuditEntry{TenantID: out.Str("tenant_id"), Action: "crime_alert.moderate", ResourceType: "crime_alerts", ResourceID: out.Str("id"), Details: map[string]any{"status": r.Str("status")}})
	})
	if err != nil {
		return nil, err
	}
	return a.crimeView(ctx, out, "", true), nil
}

// ---------------------------------------------------------------------------
// BL-42 operator queue

func (a *App) operatorView(ctx context.Context, q ports.Row) map[string]any {
	sys := WithPrincipal(ctx, SystemPrincipal())
	tenantName, siteName := "", ""
	title := any(i18n("Alert", "எச்சரிக்கை"))
	if rows, err := a.Store.Find(sys, tables.Tenants, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: q.Str("tenant_id")}}, Limit: 1}); err == nil && len(rows) == 1 {
		tenantName = rows[0].Str("name")
	}
	if rows, err := a.Store.Find(sys, tables.Sites, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: q.Str("site_id")}}, Limit: 1}); err == nil && len(rows) == 1 {
		siteName = rows[0].Str("name")
	}
	if rows, err := a.Store.Find(sys, tables.Alerts, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: q.Str("alert_id")}}, Limit: 1}); err == nil && len(rows) == 1 && rows[0]["title"] != nil {
		title = rows[0]["title"]
	}
	sop := i18n("1. Watch the clip. 2. Call the site contact. 3. If a real threat, call police (100/112) and trigger the siren. 4. Record the disposition.",
		"1. கிளிப்பைப் பார்க்கவும். 2. தள தொடர்பை அழைக்கவும். 3. உண்மையான அச்சுறுத்தல் எனில் காவல்துறையை (100/112) அழைத்து சைரனை இயக்கவும். 4. முடிவைப் பதிவு செய்யவும்.")
	return map[string]any{"id": q.Str("id"), "alert_id": q.Str("alert_id"), "tenant_id": q.Str("tenant_id"), "tenant_name": tenantName, "site_id": q.Str("site_id"), "site_name": siteName,
		"severity": q.Str("severity"), "title": title, "priority": q.Int("priority"), "created_at": q["created_at"], "sla_due_at": q["sla_due_at"], "claimed_by": q["claimed_by"],
		"status": q.Str("status"), "sop": sop, "disposition": q["disposition"]}
}

// OperatorQueue is GET /admin/operator/queue (support_ticket:manage, global).
func (a *App) OperatorQueue(ctx context.Context, r Req) (map[string]any, error) {
	if err := a.Require(ctx, domain.PermSupportManage, domain.Global()); err != nil {
		return nil, err
	}
	f := optFilters(r, "status")
	if len(f) == 0 {
		f = []ports.Filter{{Col: "status", Op: ports.OpIn, Val: []string{"waiting", "claimed"}}}
	}
	rows, err := a.Store.Find(ctx, tables.OperatorQueueItems, ports.Query{AllTenants: true, Filters: f, OrderBy: []ports.Order{{Col: "priority", Desc: true}, {Col: "sla_due_at"}}, Limit: 200})
	if err != nil {
		return nil, a.StoreErr(err, "operator queue")
	}
	items := []map[string]any{}
	for _, q := range rows {
		items = append(items, a.operatorView(ctx, q))
	}
	return map[string]any{"items": items}, nil
}

// OperatorDisposition is POST /admin/operator/queue/{id}/disposition.
func (a *App) OperatorDisposition(ctx context.Context, r Req) (map[string]any, error) {
	if err := a.Require(ctx, domain.PermSupportManage, domain.Global()); err != nil {
		return nil, err
	}
	now := a.Now()
	set := ports.Row{"status": "done", "disposition": r.Str("code"), "note": nilIfEmpty(r.Str("note")), "talk_down": r.Bool("talk_down", false),
		"called_customer": r.Bool("called_customer", false), "disposed_at": now}
	optUser(set, "disposed_by", ctx)
	var out ports.Row
	err := a.Store.Tx(ctx, func(ctx context.Context) error {
		rows, err := a.Store.Update(ctx, tables.OperatorQueueItems, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: strings.ToLower(r.ID)},
			{Col: "status", Op: ports.OpNeq, Val: "done"}}}, set)
		if err != nil {
			return a.StoreErr(err, "operator queue")
		}
		if len(rows) == 0 {
			return problem.Conflict("already_disposed", "this queue item is unknown or already done")
		}
		out = rows[0]
		return a.Audit(ctx, AuditEntry{TenantID: out.Str("tenant_id"), SiteID: out.Str("site_id"), Action: "operator.disposition", ResourceType: "operator_queue_items", ResourceID: out.Str("id"),
			Details: map[string]any{"code": r.Str("code"), "alert_id": out.Str("alert_id")}})
	})
	if err != nil {
		return nil, err
	}
	return a.operatorView(ctx, out), nil
}
