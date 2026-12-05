package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strings"
	"time"

	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/schema"
	"github.com/watchman/gateway/internal/tables"
)

// DataRequestSchema validates POST /data-requests (DPDP Act 2023, P09).
var DataRequestSchema = schema.Obj(schema.S{"tenant_id": schema.UUID(),
	"request_type": schema.Enum("access", "export", "correction", "erasure", "nomination", "grievance", "withdraw_consent"),
	"subject_type": schema.Enum("staff", "user", "visitor", "contact"), "subject_staff_id": schema.UUID(), "subject_profile_id": schema.UUID(),
	"subject_phone_e164": schema.Phone(), "subject_name": schema.Str(200), "description": schema.Str(5000),
	"received_via": schema.Enum("web", "mobile", "whatsapp", "email", "paper", "phone")}, "request_type", "subject_type")

var dataReqV = schema.MustCompile(DataRequestSchema)

// CreateDataRequest logs a data principal request (30-day due date).
func (a *App) CreateDataRequest(ctx context.Context, raw []byte) (ports.Row, error) {
	body, err := dataReqV.ValidateJSON(raw)
	if err != nil {
		return nil, err
	}
	tenantID, err := a.resolveTenant(ctx, domain.PermDataRequestsWrite, body)
	if err != nil {
		return nil, err
	}
	if err := a.Require(ctx, domain.PermDataRequestsWrite, domain.Target{TenantID: tenantID}); err != nil {
		return nil, err
	}
	st := body["subject_type"].(string)
	if st == "staff" && body["subject_staff_id"] == nil || st == "user" && body["subject_profile_id"] == nil {
		return nil, problem.Validation("data_request.subject", "subject id required for subject_type "+st)
	}
	row := ports.Row{"id": ids.NewV4(), "tenant_id": tenantID, "status": "received", "due_at": a.Now().Add(30 * 24 * time.Hour)}
	for _, k := range []string{"request_type", "subject_type", "subject_staff_id", "subject_profile_id", "subject_phone_e164", "subject_name", "description", "received_via"} {
		if v, ok := body[k]; ok {
			if s, ok := v.(string); ok && strings.HasSuffix(k, "_id") {
				v = strings.ToLower(s)
			}
			row[k] = v
		}
	}
	if p := PrincipalFrom(ctx); p.UserID != "" {
		row["requested_by"] = p.UserID
	}
	var saved ports.Row
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		if sid := row.Str("subject_staff_id"); sid != "" {
			if n, err := a.Store.Count(ctx, tables.Staff, ports.Query{TenantIDs: []string{tenantID}, IncludeDeleted: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: sid}}}); err != nil || n == 0 {
				return problem.Validation("data_request.subject", "staff not found in tenant")
			}
		}
		var err error
		if saved, _, err = a.Store.Insert(ctx, tables.DataRequests, row, ports.InsertOpts{}); err != nil {
			return a.StoreErr(err, "data request")
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, Action: "data_request.create", ResourceType: "data_requests", ResourceID: row.Str("id"), Details: map[string]any{"type": row["request_type"]}})
	})
	return saved, err
}

func (a *App) loadDataRequest(ctx context.Context, id string) (ports.Row, error) {
	n, err := ids.Normalize(id)
	if err != nil {
		return nil, problem.NotFound("data request")
	}
	q, err := a.ScopeQuery(ctx, domain.PermDataRequestsRead, "")
	if err != nil {
		return nil, err
	}
	q.Filters, q.Limit = []ports.Filter{{Col: "id", Op: ports.OpEq, Val: n}}, 1
	rows, err := a.Store.Find(ctx, tables.DataRequests, q)
	if err != nil {
		return nil, a.StoreErr(err, "data request")
	}
	if len(rows) == 0 {
		return nil, problem.NotFound("data request")
	}
	if err := a.Require(ctx, domain.PermDataRequestsExec, domain.Target{TenantID: rows[0].Str("tenant_id")}); err != nil {
		return nil, err
	}
	return rows[0], nil
}

// VerifyDataRequest records identity verification of the data principal.
func (a *App) VerifyDataRequest(ctx context.Context, id, method string) (ports.Row, error) {
	r, err := a.loadDataRequest(ctx, id)
	if err != nil {
		return nil, err
	}
	if s := r.Str("status"); s != "received" && s != "verifying" {
		return nil, problem.Conflict("data_request.state", "request is "+s)
	}
	p := PrincipalFrom(ctx)
	set := ports.Row{"status": "in_progress", "verified_at": a.Now(), "verification_method": method}
	if p.UserID != "" {
		set["verified_by"] = p.UserID
	}
	return a.updateDataRequest(ctx, r, set, "data_request.verify")
}

// RejectDataRequest closes a request with a reason.
func (a *App) RejectDataRequest(ctx context.Context, id, reason string) (ports.Row, error) {
	r, err := a.loadDataRequest(ctx, id)
	if err != nil {
		return nil, err
	}
	if s := r.Str("status"); s == "completed" || s == "rejected" {
		return nil, problem.Conflict("data_request.state", "request is "+s)
	}
	return a.updateDataRequest(ctx, r, ports.Row{"status": "rejected", "rejection_reason": reason, "completed_at": a.Now()}, "data_request.reject")
}

func (a *App) updateDataRequest(ctx context.Context, r ports.Row, set ports.Row, action string) (ports.Row, error) {
	var out ports.Row
	err := a.Store.Tx(ctx, func(ctx context.Context) error {
		rows, err := a.Store.Update(ctx, tables.DataRequests, ports.Query{TenantIDs: []string{r.Str("tenant_id")}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: r.Str("id")}}}, set)
		if err != nil || len(rows) == 0 {
			return a.StoreErr(err, "data request")
		}
		out = rows[0]
		return a.Audit(ctx, AuditEntry{TenantID: r.Str("tenant_id"), Action: action, ResourceType: "data_requests", ResourceID: r.Str("id")})
	})
	return out, err
}

func certificateHash(cert map[string]any) string {
	b, _ := json.Marshal(cert)
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}

// ExecuteDataRequest fulfils a verified request: erasure via wm.execute_erasure
// (legal-hold aware, certificate with sha256), access/export by compiling the
// subject's records into the result.
func (a *App) ExecuteDataRequest(ctx context.Context, id string) (ports.Row, error) {
	r, err := a.loadDataRequest(ctx, id)
	if err != nil {
		return nil, err
	}
	if r["verified_at"] == nil {
		return nil, problem.Conflict("data_request.unverified", "request must be verified before execution")
	}
	if s := r.Str("status"); s == "completed" || s == "rejected" || s == "cancelled" {
		return r, nil
	}
	tenantID := r.Str("tenant_id")
	switch r.Str("request_type") {
	case "erasure":
		if rpc, ok := a.Store.(ports.RPC); ok && a.DBTriggers() {
			if _, err := rpc.CallJSON(ctx, "wm.execute_erasure", r.Str("id")); err != nil {
				return nil, a.StoreErr(err, "erasure")
			}
		} else if err := a.emulateErasure(ctx, r); err != nil {
			return nil, err
		}
		if sid := r.Str("subject_staff_id"); sid != "" {
			a.ConfigChanged(ctx, tenantID, "", "", "staff", sid, 0, "delete")
		}
	case "access", "export":
		result, err := a.subjectExport(ctx, r)
		if err != nil {
			return nil, err
		}
		cert := map[string]any{"request_id": r.Str("id"), "tenant_id": tenantID, "type": r.Str("request_type"), "executed_at": a.Now(), "records": len(result)}
		if _, err := a.updateDataRequest(ctx, r, ports.Row{"status": "completed", "completed_at": a.Now(), "result": map[string]any{"data": result},
			"certificate": cert, "certificate_sha256": certificateHash(cert)}, "data_request.export_executed"); err != nil {
			return nil, err
		}
	default:
		return nil, problem.Validation("data_request.manual", "correction, nomination and grievance requests are completed manually via PATCH status")
	}
	return a.loadDataRequest(ctx, r.Str("id"))
}

func (a *App) subjectExport(ctx context.Context, r ports.Row) (map[string]any, error) {
	tq := []string{r.Str("tenant_id")}
	out := map[string]any{}
	if sid := r.Str("subject_staff_id"); sid != "" {
		for name, t := range map[string]*ports.Table{"staff": tables.Staff, "staff_consents": tables.StaffConsents, "attendance": tables.Attendance} {
			col := "staff_id"
			if name == "staff" {
				col = "id"
			}
			rows, err := a.Store.Find(ctx, t, ports.Query{TenantIDs: tq, IncludeDeleted: true, Filters: []ports.Filter{{Col: col, Op: ports.OpEq, Val: sid}}, Limit: 5000})
			if err != nil {
				return nil, a.StoreErr(err, name)
			}
			out[name] = rows
		}
	}
	if pid := r.Str("subject_profile_id"); pid != "" {
		ps, err := a.Store.Find(ctx, tables.Profiles, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: pid}}, Limit: 1})
		if err != nil {
			return nil, a.StoreErr(err, "profile")
		}
		out["profile"] = ps
		ms, err := a.Store.Find(ctx, tables.Memberships, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "user_id", Op: ports.OpEq, Val: pid}}})
		if err != nil {
			return nil, a.StoreErr(err, "memberships")
		}
		out["memberships"] = ms
		acks, err := a.Store.Find(ctx, tables.AlertAcks, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "user_id", Op: ports.OpEq, Val: pid}}, Limit: 5000})
		if err != nil {
			return nil, a.StoreErr(err, "acks")
		}
		out["alert_acks"] = acks
	}
	return out, nil
}

// emulateErasure mirrors wm.execute_erasure for the memory store.
func (a *App) emulateErasure(ctx context.Context, r ports.Row) error {
	tenantID := r.Str("tenant_id")
	tq := []string{tenantID}
	counts := map[string]any{}
	return a.Store.Tx(ctx, func(ctx context.Context) error {
		if sid := r.Str("subject_staff_id"); sid != "" {
			holds, err := a.Store.Count(ctx, tables.LegalHolds, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "released_at", Op: ports.OpIsNull}}})
			if err != nil {
				return err
			}
			if holds > 0 {
				_, err := a.Store.Update(ctx, tables.DataRequests, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: r.Str("id")}}},
					ports.Row{"status": "on_hold_legal", "result": map[string]any{"reason": "active legal hold"}})
				return err
			}
			n, err := a.Store.Delete(ctx, tables.StaffFaceTemplates, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "staff_id", Op: ports.OpEq, Val: sid}}}, false)
			if err != nil {
				return err
			}
			counts["face_templates_deleted"] = n
			n, err = a.Store.Delete(ctx, tables.Attendance, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "staff_id", Op: ports.OpEq, Val: sid}}}, false)
			if err != nil {
				return err
			}
			counts["attendance_deleted"] = n
			if _, err := a.Store.Update(ctx, tables.Staff, ports.Query{TenantIDs: tq, IncludeDeleted: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: sid}}},
				ports.Row{"full_name": "Erased staff " + sid[:8], "phone_e164": nil, "employee_code": nil, "erp_salesperson_ref": nil, "designation": nil, "profile_id": nil,
					"active": false, "attendance_mode": "manual", "anonymised_at": a.Now()}); err != nil {
				return err
			}
			counts["staff_anonymised"] = 1
		}
		if pid := r.Str("subject_profile_id"); pid != "" {
			rows, err := a.Store.Update(ctx, tables.Memberships, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "user_id", Op: ports.OpEq, Val: pid}, {Col: "revoked_at", Op: ports.OpIsNull}}}, ports.Row{"revoked_at": a.Now()})
			if err != nil {
				return err
			}
			counts["memberships_revoked"] = len(rows)
		}
		cert := map[string]any{"request_id": r.Str("id"), "tenant_id": tenantID, "subject_type": r.Str("subject_type"), "executed_at": a.Now(), "actions": counts}
		if _, err := a.Store.Update(ctx, tables.DataRequests, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: r.Str("id")}}},
			ports.Row{"status": "completed", "completed_at": a.Now(), "result": counts, "certificate": cert, "certificate_sha256": certificateHash(cert)}); err != nil {
			return err
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, Action: "data_request.erasure_executed", ResourceType: "data_requests", ResourceID: r.Str("id"), Details: counts})
	})
}

// ---------------------------------------------------------------------------
// Staff consent withdrawal (P10)

// WithdrawConsent withdraws a staff consent. For face_attendance the face
// templates are deleted immediately (well within the 24 h requirement) and
// attendance falls back to manual; vision workers are told to drop the template.
func (a *App) WithdrawConsent(ctx context.Context, id, reason string) (ports.Row, error) {
	n, err := ids.Normalize(id)
	if err != nil {
		return nil, problem.NotFound("consent")
	}
	q, err := a.ScopeQuery(ctx, domain.PermConsentRead, "")
	if err != nil {
		return nil, err
	}
	q.Filters, q.Limit = []ports.Filter{{Col: "id", Op: ports.OpEq, Val: n}}, 1
	rows, err := a.Store.Find(ctx, tables.StaffConsents, q)
	if err != nil {
		return nil, a.StoreErr(err, "consent")
	}
	if len(rows) == 0 {
		return nil, problem.NotFound("consent")
	}
	c := rows[0]
	tenantID := c.Str("tenant_id")
	if err := a.Require(ctx, domain.PermConsentWrite, domain.Target{TenantID: tenantID}); err != nil {
		return nil, err
	}
	if c.Str("status") != "granted" {
		return c, nil
	}
	tq := []string{tenantID}
	var out ports.Row
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		rows, err := a.Store.Update(ctx, tables.StaffConsents, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: n}}},
			ports.Row{"status": "withdrawn", "withdrawn_at": a.Now(), "withdrawal_reason": reason})
		if err != nil || len(rows) == 0 {
			return a.StoreErr(err, "consent")
		}
		out = rows[0]
		if !a.DBTriggers() && c.Str("purpose") == "face_attendance" {
			if _, err := a.Store.Delete(ctx, tables.StaffFaceTemplates, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "staff_id", Op: ports.OpEq, Val: c.Str("staff_id")}}}, false); err != nil {
				return err
			}
			if _, err := a.Store.Update(ctx, tables.Staff, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: c.Str("staff_id")}, {Col: "attendance_mode", Op: ports.OpEq, Val: "face"}}},
				ports.Row{"attendance_mode": "manual"}); err != nil {
				return err
			}
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, Action: "staff_consent.withdraw", ResourceType: "staff_consents", ResourceID: n, Details: map[string]any{"purpose": c.Str("purpose"), "staff_id": c.Str("staff_id")}})
	})
	if err != nil {
		return nil, err
	}
	if c.Str("purpose") == "face_attendance" {
		a.ConfigChanged(ctx, tenantID, "", "", "staff", c.Str("staff_id"), 0, "delete")
	}
	return out, nil
}

// DeleteFaceTemplates removes all face templates of a staff member.
func (a *App) DeleteFaceTemplates(ctx context.Context, staffID string) (int64, error) {
	n, err := ids.Normalize(staffID)
	if err != nil {
		return 0, problem.NotFound("staff")
	}
	q, err := a.ScopeQuery(ctx, domain.PermStaffRead, "")
	if err != nil {
		return 0, err
	}
	q.Filters, q.Limit = []ports.Filter{{Col: "id", Op: ports.OpEq, Val: n}}, 1
	rows, err := a.Store.Find(ctx, tables.Staff, q)
	if err != nil || len(rows) == 0 {
		return 0, problem.NotFound("staff")
	}
	tenantID := rows[0].Str("tenant_id")
	if err := a.Require(ctx, domain.PermFaceTemplateDel, domain.Target{TenantID: tenantID, SiteID: rows[0].Str("site_id")}); err != nil {
		return 0, err
	}
	var deleted int64
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		var err error
		deleted, err = a.Store.Delete(ctx, tables.StaffFaceTemplates, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "staff_id", Op: ports.OpEq, Val: n}}}, false)
		if err != nil {
			return a.StoreErr(err, "face templates")
		}
		if _, err := a.Store.Update(ctx, tables.Staff, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: n}}}, ports.Row{"attendance_mode": "manual"}); err != nil {
			return a.StoreErr(err, "staff")
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, Action: "face_template.delete", ResourceType: "staff", ResourceID: n, Details: map[string]any{"deleted": deleted}})
	})
	if err == nil {
		a.ConfigChanged(ctx, tenantID, "", "", "staff", n, 0, "delete")
	}
	return deleted, err
}
