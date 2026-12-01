package app

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/watchman/gateway/internal/contracts"
	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/platform/telemetry"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/schema"
	"github.com/watchman/gateway/internal/tables"
)

// AckSchema validates alert actions from web/mobile/API.
var AckSchema = schema.Obj(schema.S{"note": schema.Str(2000)})

var ackV = schema.MustCompile(AckSchema)

// AckActions maps URL verbs to alert.ack actions.
var AckActions = map[string]string{"ack": "ack", "false-alarm": "false_alarm", "real-incident": "real_incident", "escalate": "escalate"}

// AckAlert records an acknowledgement (or false alarm / real incident /
// escalate) and publishes wm.alert.ack so the notifier stops (or forces)
// escalation (N03).
func (a *App) AckAlert(ctx context.Context, alertID, action, via string, raw []byte) (ports.Row, error) {
	var note string
	if len(raw) > 0 {
		body, err := ackV.ValidateJSON(raw)
		if err != nil {
			return nil, err
		}
		note, _ = body["note"].(string)
	}
	if _, err := ids.Normalize(alertID); err != nil {
		return nil, problem.NotFound("alert")
	}
	q, err := a.ScopeQuery(ctx, domain.PermAlertsRead, "")
	if err != nil {
		return nil, err
	}
	q.Filters = []ports.Filter{{Col: "id", Op: ports.OpEq, Val: strings.ToLower(alertID)}}
	q.Limit = 1
	rows, err := a.Store.Find(ctx, tables.Alerts, q)
	if err != nil {
		return nil, a.StoreErr(err, "alert")
	}
	if len(rows) == 0 {
		return nil, problem.NotFound("alert")
	}
	alert := rows[0]
	if err := a.Require(ctx, domain.PermAlertsAck, domain.Target{TenantID: alert.Str("tenant_id"), SiteID: alert.Str("site_id")}); err != nil {
		return nil, err
	}
	p := PrincipalFrom(ctx)
	userID := p.UserID
	if userID == "" {
		userID = SystemUserID
	}
	return a.applyAck(ctx, alert, userID, action, via, note)
}

func (a *App) applyAck(ctx context.Context, alert ports.Row, userID, action, via, note string) (ports.Row, error) {
	tenantID := alert.Str("tenant_id")
	now := a.Now()
	var updated ports.Row
	err := a.Store.Tx(ctx, func(ctx context.Context) error {
		ack := ports.Row{"alert_id": alert.Str("id"), "tenant_id": tenantID, "action": action, "via": via, "at": now}
		if userID != SystemUserID {
			ack["user_id"] = userID
		}
		if note != "" {
			ack["note"] = note
		}
		if _, _, err := a.Store.Insert(ctx, tables.AlertAcks, ack, ports.InsertOpts{}); err != nil {
			return a.StoreErr(err, "alert ack")
		}
		if !a.DBTriggers() {
			// emulate wm.apply_alert_ack()
			set := ports.Row{}
			st := alert.Str("status")
			switch action {
			case "ack", "real_incident":
				if st == "open" || st == "escalated" {
					set["status"] = "acknowledged"
				}
			case "false_alarm":
				set["status"] = "false_alarm"
			case "escalate":
				set["status"] = "escalated"
				set["next_escalation_at"] = now
			}
			if action != "escalate" {
				set["next_escalation_at"] = nil
				if alert["acknowledged_at"] == nil {
					set["acknowledged_at"] = now
					if userID != SystemUserID {
						set["acknowledged_by"] = userID
					}
				}
			}
			if _, err := a.Store.Update(ctx, tables.Alerts, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: alert.Str("id")}}}, set); err != nil {
				return err
			}
			if ev := alert.Str("event_id"); ev != "" && action != "escalate" {
				fb := map[string]string{"ack": "ok", "false_alarm": "false_alarm", "real_incident": "real_incident"}[action]
				if _, err := a.Store.Update(ctx, tables.Events, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: ev}}}, ports.Row{"feedback": fb}); err != nil {
					return err
				}
			}
		}
		rows, err := a.Store.Find(ctx, tables.Alerts, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: alert.Str("id")}}, Limit: 1})
		if err != nil {
			return err
		}
		updated = rows[0]
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: alert.Str("site_id"), Action: "alert." + action, ResourceType: "alerts", ResourceID: alert.Str("id"),
			Details: map[string]any{"via": via}})
	})
	if err != nil {
		return nil, err
	}
	payload := map[string]any{"schema_version": 1, "tenant_id": tenantID, "alert_id": alert.Str("id"), "user_id": userID, "action": action,
		"via": via, "at": now.Format(time.RFC3339Nano), "trace_id": telemetry.TraceID(ctx)}
	if note != "" {
		payload["note"] = note
	}
	if err := a.Publish(ctx, "wm.alert.ack."+tenantID, ids.NewV7(), payload); err != nil {
		return nil, err
	}
	return updated, nil
}

// ResolveAlert marks an alert resolved (alert:manage) and stops escalation.
func (a *App) ResolveAlert(ctx context.Context, alertID string, note string) (ports.Row, error) {
	q, err := a.ScopeQuery(ctx, domain.PermAlertsRead, "")
	if err != nil {
		return nil, err
	}
	n, err := ids.Normalize(alertID)
	if err != nil {
		return nil, problem.NotFound("alert")
	}
	q.Filters, q.Limit = []ports.Filter{{Col: "id", Op: ports.OpEq, Val: n}}, 1
	rows, err := a.Store.Find(ctx, tables.Alerts, q)
	if err != nil {
		return nil, a.StoreErr(err, "alert")
	}
	if len(rows) == 0 {
		return nil, problem.NotFound("alert")
	}
	al := rows[0]
	if err := a.Require(ctx, domain.PermAlertsManage, domain.Target{TenantID: al.Str("tenant_id"), SiteID: al.Str("site_id")}); err != nil {
		return nil, err
	}
	p := PrincipalFrom(ctx)
	return a.resolveAlertRow(ctx, al, p.UserID, note)
}

func (a *App) resolveAlertRow(ctx context.Context, al ports.Row, userID, note string) (ports.Row, error) {
	tenantID := al.Str("tenant_id")
	var out ports.Row
	err := a.Store.Tx(ctx, func(ctx context.Context) error {
		set := ports.Row{"status": "resolved", "resolved_at": a.Now(), "next_escalation_at": nil}
		if userID != "" && userID != SystemUserID {
			set["resolved_by"] = userID
		}
		if note != "" {
			set["resolution_note"] = note
		}
		rows, err := a.Store.Update(ctx, tables.Alerts, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: al.Str("id")}}}, set)
		if err != nil || len(rows) == 0 {
			return a.StoreErr(err, "alert")
		}
		out = rows[0]
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: al.Str("site_id"), Action: "alert.resolved", ResourceType: "alerts", ResourceID: al.Str("id"), Details: map[string]any{"note": note}})
	})
	if err != nil {
		return nil, err
	}
	uid := userID
	if uid == "" {
		uid = SystemUserID
	}
	n := "resolved"
	if note != "" {
		n = "resolved: " + note
	}
	_ = a.Publish(ctx, "wm.alert.ack."+tenantID, ids.NewV7(), map[string]any{"schema_version": 1, "tenant_id": tenantID, "alert_id": al.Str("id"),
		"user_id": uid, "action": "ack", "via": "api", "at": a.Now().Format(time.RFC3339Nano), "note": n})
	return out, nil
}

// HandleDelivery persists wm.alert.delivery receipts (idempotent).
func (a *App) HandleDelivery(ctx context.Context, subjectTenant string, raw []byte) error {
	if err := contracts.Validate("alert.delivery", raw); err != nil {
		return Permanent(err)
	}
	var d contracts.AlertDelivery
	if err := json.Unmarshal(raw, &d); err != nil {
		return Permanent(err)
	}
	if subjectTenant != "" && subjectTenant != d.TenantID {
		return Permanent(fmt.Errorf("tenant mismatch"))
	}
	ctx = WithPrincipal(ctx, SystemPrincipal())
	status := d.Status
	switch status {
	case "suppressed", "opted_out":
		status = "failed" // DB enum has no suppressed/opted_out; keep reason in error
		if d.Error == nil {
			e := d.Status
			d.Error = &e
		}
	}
	att := d.Attempt
	if att <= 0 {
		att = 1
	}
	n, err := a.Store.Count(ctx, tables.Alerts, ports.Query{TenantIDs: []string{d.TenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: d.AlertID}}})
	if err != nil {
		return err
	}
	if n == 0 {
		return Permanent(fmt.Errorf("unknown alert %s", d.AlertID))
	}
	row := ports.Row{"alert_id": d.AlertID, "tenant_id": d.TenantID, "recipient_user_id": d.RecipientUserID, "channel": d.Channel, "status": status,
		"attempt": int64(att), "at": d.At.UTC()}
	if d.RecipientUserID == SystemUserID {
		delete(row, "recipient_user_id")
	}
	if d.ProviderMessageID != nil {
		row["provider_message_id"] = *d.ProviderMessageID
	}
	if d.Error != nil {
		row["error"] = *d.Error
	}
	_, _, err = a.Store.Insert(ctx, tables.AlertDeliveries, row, ports.InsertOpts{DoNothing: true})
	if err != nil {
		var ce *ports.ConstraintError
		if asConstraint(err, &ce) {
			return Permanent(err)
		}
		return err
	}
	if d.Status == "opted_out" {
		return a.markOptOut(ctx, d.RecipientUserID, "delivery receipt")
	}
	return nil
}
