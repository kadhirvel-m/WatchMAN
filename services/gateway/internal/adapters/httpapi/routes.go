package httpapi

import (
	"context"
	"html"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/watchman/gateway/internal/adapters/whatsapp"
	"github.com/watchman/gateway/internal/app"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/schema"
)

// Route is one documented endpoint (also used to generate contracts/openapi.yaml).
type Route struct {
	Method   string
	Path     string // chi pattern relative to /api/v1 unless Public
	OpID     string
	Summary  string
	Tag      string
	Public   bool     // no auth (webhooks, public links); mounted at root
	Request  schema.S // JSON body schema
	Query    []string // documented query params
	RespList bool     // returns a cursor page
	Status   int      // success status (default 200)
	Upload   bool     // text/csv body
	Resource string   // generic resource name (schema reference)
	Perm     string   // documentation of required permission
	// Resp is the typed JSON success body (required unless Resource, Binary or 204).
	Resp schema.S
	// Multipart documents a multipart/form-data request alternative.
	Multipart schema.S
	// Binary is the success content type of a non-JSON response.
	Binary string
	// Internal marks service-to-service routes under /internal (bearer token).
	Internal bool
	// Stub marks a contract-first operation whose handler enforces auth, permission and
	// tenant scope and then answers 501 until the backend implements it.
	Stub bool
	h    http.HandlerFunc
}

func (s *Server) h(f func(w http.ResponseWriter, r *http.Request) (any, error), status int) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		v, err := f(w, r)
		if err != nil {
			s.fail(w, r, err)
			return
		}
		if status == http.StatusNoContent {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if row, ok := v.(ports.Row); ok {
			if ver := row.Int("version"); ver > 0 {
				w.Header().Set("ETag", `"`+strconv.FormatInt(ver, 10)+`"`)
			} else if ver := row.Int("config_version"); ver > 0 {
				w.Header().Set("ETag", `"`+strconv.FormatInt(ver, 10)+`"`)
			}
		}
		writeJSON(w, status, v)
	}
}

func queryMap(r *http.Request) map[string]string {
	out := map[string]string{}
	for k, v := range r.URL.Query() {
		if len(v) > 0 {
			out[k] = v[0]
		}
	}
	return out
}

func parseTimeParam(r *http.Request, name string, def time.Time) (time.Time, error) {
	v := r.URL.Query().Get(name)
	if v == "" {
		return def, nil
	}
	if t, err := time.Parse(time.RFC3339, v); err == nil {
		return t, nil
	}
	if t, err := time.Parse("2006-01-02", v); err == nil {
		return t, nil
	}
	return time.Time{}, problem.Validation("invalid_"+name, name+" must be RFC3339 or YYYY-MM-DD")
}

// ResourceRoutes returns CRUD routes for every generic resource.
func (s *Server) ResourceRoutes() []Route {
	var out []Route
	custom := map[string]bool{"tenants:create": true, "api-keys:create": true, "data-requests:create": true, "evidence-packs:create": true, "clips:create": true}
	for _, name := range s.Reg.Names() {
		res := s.Reg.Get(name)
		tag := strings.ReplaceAll(name, "-", "_")
		base := "/" + name
		var qs []string
		for k := range res.Filters {
			qs = append(qs, k)
		}
		if !res.Global {
			qs = append(qs, "tenant_id")
		}
		qs = append(qs, "cursor", "limit")
		out = append(out, Route{Method: "GET", Path: base, OpID: "list_" + tag, Summary: "List " + strings.ReplaceAll(name, "-", " "), Tag: tag, RespList: true, Resource: name, Query: qs, Perm: res.ReadPerm,
			h: s.h(func(w http.ResponseWriter, r *http.Request) (any, error) {
				limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
				return s.App.List(r.Context(), res, app.ListParams{TenantID: r.URL.Query().Get("tenant_id"), Query: queryMap(r), Cursor: r.URL.Query().Get("cursor"), Limit: limit})
			}, 200)})
		out = append(out, Route{Method: "GET", Path: base + "/{id}", OpID: "get_" + tag, Summary: "Get one " + strings.ReplaceAll(name, "-", " "), Tag: tag, Resource: name, Perm: res.ReadPerm,
			h: s.h(func(w http.ResponseWriter, r *http.Request) (any, error) {
				return s.App.Get(r.Context(), res, chi.URLParam(r, "id"))
			}, 200)})
		if res.CreateValidator() != nil && !custom[name+":create"] {
			out = append(out, Route{Method: "POST", Path: base, OpID: "create_" + tag, Summary: "Create " + strings.ReplaceAll(name, "-", " "), Tag: tag, Request: res.CreateSchema, Status: 201, Resource: name, Perm: res.WritePerm,
				h: s.h(func(w http.ResponseWriter, r *http.Request) (any, error) {
					b, err := s.jsonBody(w, r)
					if err != nil {
						return nil, err
					}
					row, err := s.App.Create(r.Context(), res, b)
					if err == nil {
						w.Header().Set("Location", "/api/v1"+base+"/"+row.Str(res.Table.PK))
					}
					return row, err
				}, 201)})
		}
		if res.UpdateValidator() != nil {
			out = append(out, Route{Method: "PATCH", Path: base + "/{id}", OpID: "update_" + tag, Summary: "Update " + strings.ReplaceAll(name, "-", " ") + " (JSON merge patch; If-Match: version)", Tag: tag, Request: res.UpdateSchema, Resource: name, Perm: res.WritePerm,
				h: s.h(func(w http.ResponseWriter, r *http.Request) (any, error) {
					b, err := s.jsonBody(w, r)
					if err != nil {
						return nil, err
					}
					return s.App.Update(r.Context(), res, chi.URLParam(r, "id"), b, r.Header.Get("If-Match"))
				}, 200)})
		}
		if res.Delete != app.DeleteNone {
			out = append(out, Route{Method: "DELETE", Path: base + "/{id}", OpID: "delete_" + tag, Summary: "Delete " + strings.ReplaceAll(name, "-", " "), Tag: tag, Status: 204, Resource: name, Perm: res.WritePerm,
				h: s.h(func(w http.ResponseWriter, r *http.Request) (any, error) {
					return nil, s.App.Remove(r.Context(), res, chi.URLParam(r, "id"))
				}, 204)})
		}
	}
	return out
}

func body(s *Server, w http.ResponseWriter, r *http.Request) ([]byte, error) { return s.jsonBody(w, r) }

// CustomRoutes returns the non-CRUD API routes.
func (s *Server) CustomRoutes() []Route {
	A := s.App
	id := func(r *http.Request) string { return chi.URLParam(r, "id") }
	note := func(w http.ResponseWriter, r *http.Request) (string, []byte, error) {
		b, err := body(s, w, r)
		if err != nil || len(b) == 0 {
			return "", b, err
		}
		return "", b, nil
	}
	noteSchema := schema.Obj(schema.S{"note": schema.Str(2000)})
	reasonSchema := schema.Obj(schema.S{"reason": schema.StrMin(3, 1000)}, "reason")
	reasonV := schema.MustCompile(reasonSchema)
	reason := func(w http.ResponseWriter, r *http.Request) (string, error) {
		b, err := body(s, w, r)
		if err != nil {
			return "", err
		}
		m, err := reasonV.ValidateJSON(b)
		if err != nil {
			return "", err
		}
		return m["reason"].(string), nil
	}
	var routes []Route
	add := func(rt Route, f func(w http.ResponseWriter, r *http.Request) (any, error)) {
		st := rt.Status
		if st == 0 {
			st = 200
		}
		rt.h = s.h(f, st)
		routes = append(routes, rt)
	}
	// identity
	add(Route{Method: "GET", Path: "/me", OpID: "get_me", Resp: RespMe, Summary: "Current principal, profile and grants", Tag: "me"}, func(w http.ResponseWriter, r *http.Request) (any, error) { return A.Me(r.Context()) })
	add(Route{Method: "GET", Path: "/me/flags", OpID: "get_my_flags", Resp: RespFlags, Summary: "Effective feature flags", Tag: "me", Query: []string{"tenant_id", "site_id"}}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		return A.EvaluateFlags(r.Context(), r.URL.Query().Get("tenant_id"), r.URL.Query().Get("site_id"))
	})
	add(Route{Method: "GET", Path: "/me/notifications", OpID: "list_my_notifications", Resp: RespNotifications, Summary: "In-app notifications", Tag: "me", Query: []string{"unread"}}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		rows, err := A.MyNotifications(r.Context(), r.URL.Query().Get("unread") == "true")
		return map[string]any{"items": rows}, err
	})
	add(Route{Method: "POST", Path: "/me/notifications/{id}/read", OpID: "read_notification", Summary: "Mark notification read", Tag: "me", Status: 204}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		return nil, A.MarkNotificationRead(r.Context(), id(r))
	})
	add(Route{Method: "POST", Path: "/auth/revoke-session", OpID: "revoke_session", Summary: "Revoke the current session (P06 logout everywhere)", Tag: "auth", Status: 204}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		p := app.PrincipalFrom(r.Context())
		if p.SessionID == "" {
			return nil, problem.Validation("auth.no_session", "token has no session id")
		}
		return nil, A.RevokeToken(r.Context(), p.SessionID, time.Now().Add(7*24*time.Hour), "user_revoked")
	})
	// tenancy
	add(Route{Method: "POST", Path: "/tenants", OpID: "create_tenant", Resource: "tenants", Summary: "Onboard a tenant (platform)", Tag: "tenants", Request: app.TenantCreateSchema, Status: 201, Perm: "tenant:create"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		b, err := body(s, w, r)
		if err != nil {
			return nil, err
		}
		return A.CreateTenant(r.Context(), b)
	})
	add(Route{Method: "GET", Path: "/dealers", OpID: "list_dealers", Resp: RespDealers, Summary: "List dealers", Tag: "dealers"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		rows, err := A.ListDealers(r.Context())
		return map[string]any{"items": rows}, err
	})
	add(Route{Method: "POST", Path: "/dealers", OpID: "create_dealer", Resp: RespDealer, Summary: "Create dealer (platform)", Tag: "dealers", Request: app.DealerSchema, Status: 201}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		b, err := body(s, w, r)
		if err != nil {
			return nil, err
		}
		return A.CreateDealer(r.Context(), b)
	})
	add(Route{Method: "PATCH", Path: "/dealers/{id}", OpID: "update_dealer", Resp: RespDealer, Summary: "Update dealer", Tag: "dealers", Request: schema.Partial(app.DealerSchema)}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		b, err := body(s, w, r)
		if err != nil {
			return nil, err
		}
		return A.UpdateDealer(r.Context(), id(r), b)
	})
	add(Route{Method: "GET", Path: "/dealers/{id}/commissions", OpID: "list_dealer_commissions", Resp: RespCommissions, Summary: "Dealer commissions", Tag: "dealers"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		rows, err := A.ListCommissions(r.Context(), id(r))
		return map[string]any{"items": rows}, err
	})
	linkSchema := schema.Obj(schema.S{"tenant_id": schema.UUID(), "commission_bps": schema.Int(0, 10000)}, "tenant_id")
	linkV := schema.MustCompile(linkSchema)
	add(Route{Method: "POST", Path: "/dealers/{id}/tenants", OpID: "link_dealer_tenant", Resp: RespDealerTenant, Summary: "Link a tenant to a dealer", Tag: "dealers", Request: linkSchema, Status: 201}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		b, err := body(s, w, r)
		if err != nil {
			return nil, err
		}
		m, err := linkV.ValidateJSON(b)
		if err != nil {
			return nil, err
		}
		var bps *int64
		if v, ok := m["commission_bps"].(float64); ok {
			n := int64(v)
			bps = &n
		}
		return A.LinkDealerTenant(r.Context(), strings.ToLower(id(r)), strings.ToLower(m["tenant_id"].(string)), bps)
	})
	// users & roles
	add(Route{Method: "GET", Path: "/members", OpID: "list_members", Resp: RespMembers, Summary: "Tenant members (phones masked without pii:read)", Tag: "users", Query: []string{"tenant_id"}}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		rows, err := A.ListMembers(r.Context(), r.URL.Query().Get("tenant_id"))
		return map[string]any{"items": rows}, err
	})
	add(Route{Method: "POST", Path: "/invitations", OpID: "invite_user", Resp: RespMembership, Summary: "Invite a user by email/phone and grant a role", Tag: "users", Request: app.InviteSchema, Status: 201}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		b, err := body(s, w, r)
		if err != nil {
			return nil, err
		}
		return A.Invite(r.Context(), b)
	})
	add(Route{Method: "POST", Path: "/memberships", OpID: "create_membership", Resp: RespMembership, Summary: "Grant a role at a scope (no privilege escalation)", Tag: "users", Request: app.MembershipSchema, Status: 201}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		b, err := body(s, w, r)
		if err != nil {
			return nil, err
		}
		return A.Grant(r.Context(), b)
	})
	add(Route{Method: "DELETE", Path: "/memberships/{id}", OpID: "revoke_membership", Summary: "Revoke a membership", Tag: "users", Status: 204}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		return nil, A.RevokeMembership(r.Context(), id(r))
	})
	add(Route{Method: "GET", Path: "/roles", OpID: "list_roles", Resp: RespRoles, Summary: "System and custom roles with permissions", Tag: "roles", Query: []string{"tenant_id"}}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		rows, err := A.ListRoles(r.Context(), r.URL.Query().Get("tenant_id"))
		return map[string]any{"items": rows}, err
	})
	add(Route{Method: "POST", Path: "/roles", OpID: "create_role", Resp: RespRole, Summary: "Create custom role", Tag: "roles", Request: app.RoleSchema, Status: 201}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		b, err := body(s, w, r)
		if err != nil {
			return nil, err
		}
		return A.CreateRole(r.Context(), b)
	})
	add(Route{Method: "PATCH", Path: "/roles/{id}", OpID: "update_role", Resp: RespRole, Summary: "Update custom role", Tag: "roles", Request: app.RoleUpdateSchema}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		b, err := body(s, w, r)
		if err != nil {
			return nil, err
		}
		return A.UpdateRole(r.Context(), id(r), b)
	})
	add(Route{Method: "DELETE", Path: "/roles/{id}", OpID: "delete_role", Summary: "Delete custom role", Tag: "roles", Status: 204}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		return nil, A.DeleteRole(r.Context(), id(r))
	})
	add(Route{Method: "GET", Path: "/permissions", OpID: "list_permissions", Resp: RespPermissions, Summary: "Permission catalog", Tag: "roles"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		return map[string]any{"items": permissionsList()}, nil
	})
	add(Route{Method: "POST", Path: "/api-keys", OpID: "create_api_key", Resp: RespAPIKey, Summary: "Create API key (secret shown once)", Tag: "api_keys", Request: app.APIKeySchema, Status: 201}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		b, err := body(s, w, r)
		if err != nil {
			return nil, err
		}
		return A.CreateAPIKey(r.Context(), b)
	})
	add(Route{Method: "POST", Path: "/api-keys/{id}/revoke", OpID: "revoke_api_key", Summary: "Revoke API key", Tag: "api_keys", Status: 204}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		return nil, A.RevokeAPIKey(r.Context(), s.Reg, id(r))
	})
	// alerts
	for verb, action := range app.AckActions {
		verb, action := verb, action
		add(Route{Method: "POST", Path: "/alerts/{id}/" + verb, OpID: "alert_" + action, Resource: "alerts", Summary: "Alert action: " + action + " (publishes wm.alert.ack)", Tag: "alerts", Request: noteSchema}, func(w http.ResponseWriter, r *http.Request) (any, error) {
			_, b, err := note(w, r)
			if err != nil {
				return nil, err
			}
			via := "web"
			if strings.Contains(strings.ToLower(r.UserAgent()), "expo") || r.Header.Get("X-WM-Client") == "mobile" {
				via = "mobile"
			}
			if app.PrincipalFrom(r.Context()).APIKeyID != "" {
				via = "api"
			}
			return A.AckAlert(r.Context(), id(r), action, via, b)
		})
	}
	resolveV := schema.MustCompile(noteSchema)
	add(Route{Method: "POST", Path: "/alerts/{id}/resolve", OpID: "resolve_alert", Resource: "alerts", Summary: "Resolve alert (alert:manage)", Tag: "alerts", Request: noteSchema}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		b, err := body(s, w, r)
		if err != nil {
			return nil, err
		}
		n := ""
		if len(b) > 0 {
			m, err := resolveV.ValidateJSON(b)
			if err != nil {
				return nil, err
			}
			n, _ = m["note"].(string)
		}
		return A.ResolveAlert(r.Context(), id(r), n)
	})
	// clips & evidence
	add(Route{Method: "POST", Path: "/clips", OpID: "request_clip", Resource: "clips", Summary: "Request an on-demand clip (≤120 s; publishes wm.cmd.clip.request)", Tag: "clips", Request: app.ClipRequestSchema, Status: 202}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		b, err := body(s, w, r)
		if err != nil {
			return nil, err
		}
		return A.RequestClip(r.Context(), b)
	})
	add(Route{Method: "GET", Path: "/clips/{id}/url", OpID: "get_clip_url", Resp: RespClipURL, Summary: "Short-lived signed clip URL (audited)", Tag: "clips"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		return A.ClipURL(r.Context(), s.Reg, id(r))
	})
	add(Route{Method: "POST", Path: "/evidence-packs", OpID: "create_evidence_pack", Resource: "evidence-packs", Summary: "Build and seal an evidence pack (sha256 manifest + HMAC signature)", Tag: "evidence_packs", Request: app.EvidenceSchema, Status: 201}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		b, err := body(s, w, r)
		if err != nil {
			return nil, err
		}
		return A.CreateEvidencePack(r.Context(), b)
	})
	add(Route{Method: "GET", Path: "/evidence-packs/{id}/verify", OpID: "verify_evidence_pack", Resp: RespVerifyPack, Summary: "Verify manifest signature and clip hashes", Tag: "evidence_packs"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		return A.VerifyEvidencePack(r.Context(), s.Reg, id(r))
	})
	// staff / consent
	add(Route{Method: "POST", Path: "/staff-consents/{id}/withdraw", OpID: "withdraw_consent", Resource: "staff-consents", Summary: "Withdraw consent (P10: face templates deleted)", Tag: "staff_consents", Request: reasonSchema}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		rs, err := reason(w, r)
		if err != nil {
			return nil, err
		}
		return A.WithdrawConsent(r.Context(), id(r), rs)
	})
	add(Route{Method: "DELETE", Path: "/staff/{id}/face-templates", OpID: "delete_face_templates", Resp: RespDeleted, Summary: "Delete a staff member's face templates", Tag: "staff"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		n, err := A.DeleteFaceTemplates(r.Context(), id(r))
		return map[string]any{"deleted": n}, err
	})
	// integrations
	add(Route{Method: "POST", Path: "/integrations/{id}/upload", OpID: "upload_integration_csv", Resp: RespImport, Summary: "Upload ERP CSV export (bills / trips / e-way bills)", Tag: "integrations", Upload: true}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		r.Body = http.MaxBytesReader(w, r.Body, s.Opt.MaxUploadBytes)
		ct := r.Header.Get("Content-Type")
		if !strings.HasPrefix(ct, "text/csv") && !strings.HasPrefix(ct, "application/csv") {
			return nil, problem.Validation("unsupported_media_type", "Content-Type must be text/csv")
		}
		return A.ImportCSV(r.Context(), id(r), r.Body)
	})
	add(Route{Method: "POST", Path: "/integrations/reconcile", OpID: "reconcile_vehicles", Resp: RespReconcile, Summary: "Reconcile ANPR vehicles against ERP / e-way bills", Tag: "integrations", Query: []string{"tenant_id", "site_id", "from", "to"}}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		from, err := parseTimeParam(r, "from", time.Now().Add(-24*time.Hour))
		if err != nil {
			return nil, err
		}
		to, err := parseTimeParam(r, "to", time.Now())
		if err != nil {
			return nil, err
		}
		return A.Reconcile(r.Context(), strings.ToLower(r.URL.Query().Get("tenant_id")), strings.ToLower(r.URL.Query().Get("site_id")), from, to)
	})
	// reports
	add(Route{Method: "GET", Path: "/reports/summary", OpID: "report_summary", Resp: RespSummary, Summary: "Daily/weekly/monthly aggregates (IST periods)", Tag: "reports", Query: []string{"tenant_id", "site_id", "period", "date"}}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		d, err := parseTimeParam(r, "date", time.Now())
		if err != nil {
			return nil, err
		}
		return A.Summary(r.Context(), strings.ToLower(r.URL.Query().Get("tenant_id")), strings.ToLower(r.URL.Query().Get("site_id")), orDef(r.URL.Query().Get("period"), "daily"), d)
	})
	genSchema := schema.Obj(schema.S{"tenant_id": schema.UUID(), "site_id": schema.UUID(), "kind": schema.Enum("daily_summary", "weekly", "monthly"), "date": schema.Date(), "locale": schema.Enum("en", "ta")}, "tenant_id", "kind")
	genV := schema.MustCompile(genSchema)
	add(Route{Method: "POST", Path: "/reports/generate", OpID: "generate_report", Resource: "reports", Summary: "Generate and store a report", Tag: "reports", Request: genSchema, Status: 201}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		b, err := body(s, w, r)
		if err != nil {
			return nil, err
		}
		m, err := genV.ValidateJSON(b)
		if err != nil {
			return nil, err
		}
		d := time.Now()
		if ds, ok := m["date"].(string); ok {
			d, _ = time.Parse("2006-01-02", ds)
		}
		site, _ := m["site_id"].(string)
		loc, _ := m["locale"].(string)
		return A.GenerateReport(r.Context(), strings.ToLower(m["tenant_id"].(string)), strings.ToLower(site), m["kind"].(string), d, loc)
	})
	// billing
	add(Route{Method: "POST", Path: "/invoices", OpID: "create_invoice", Resource: "invoices", Summary: "Draft GST invoice (18%: CGST+SGST or IGST)", Tag: "invoices", Request: app.InvoiceSchema, Status: 201}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		b, err := body(s, w, r)
		if err != nil {
			return nil, err
		}
		return A.CreateInvoice(r.Context(), b)
	})
	add(Route{Method: "POST", Path: "/invoices/{id}/issue", OpID: "issue_invoice", Resource: "invoices", Summary: "Issue invoice (assigns number)", Tag: "invoices"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		return A.IssueInvoice(r.Context(), id(r))
	})
	// emergency
	add(Route{Method: "POST", Path: "/emergency", OpID: "trigger_emergency", Resp: RespEmergency, Summary: "Mute / pause / force-escalate / lockdown / panic (audited, auto-expiring)", Tag: "emergency", Request: app.EmergencySchema, Status: 201}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		b, err := body(s, w, r)
		if err != nil {
			return nil, err
		}
		src := "web"
		if r.Header.Get("X-WM-Client") == "mobile" {
			src = "mobile"
		} else if app.PrincipalFrom(r.Context()).APIKeyID != "" {
			src = "api"
		}
		row, err := A.TriggerEmergencyJSON(r.Context(), b, src)
		if err != nil {
			return nil, err
		}
		return A.EmergencyView(r.Context(), row), nil
	})
	add(Route{Method: "GET", Path: "/emergency", OpID: "list_emergencies", Resp: RespEmergencyList, Summary: "Active emergency states", Tag: "emergency", Query: []string{"include_ended"}}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		rows, err := A.ListEmergencies(r.Context(), r.URL.Query().Get("include_ended") == "true")
		if err != nil {
			return nil, err
		}
		return map[string]any{"items": s.emergencyItems(r, rows)}, nil
	})
	add(Route{Method: "DELETE", Path: "/emergency/{id}", OpID: "end_emergency", Resp: RespEmergency, Summary: "Lift an emergency state", Tag: "emergency", Query: []string{"reason"}}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		row, err := A.EndEmergency(r.Context(), id(r))
		if err != nil {
			return nil, err
		}
		return A.EmergencyView(r.Context(), row), nil
	})
	// config versioning
	add(Route{Method: "POST", Path: "/config-versions/{id}/rollback", OpID: "rollback_config", Resp: RespRollback, Summary: "Roll back an entity to a configuration version (P13)", Tag: "config_versions"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		return A.Rollback(r.Context(), s.Reg, id(r))
	})
	// DPDP
	add(Route{Method: "POST", Path: "/data-requests", OpID: "create_data_request", Resource: "data-requests", Summary: "Log a DPDP data principal request", Tag: "data_requests", Request: app.DataRequestSchema, Status: 201}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		b, err := body(s, w, r)
		if err != nil {
			return nil, err
		}
		return A.CreateDataRequest(r.Context(), b)
	})
	verSchema := schema.Obj(schema.S{"method": schema.StrMin(3, 200)}, "method")
	verV := schema.MustCompile(verSchema)
	add(Route{Method: "POST", Path: "/data-requests/{id}/verify", OpID: "verify_data_request", Resource: "data-requests", Summary: "Record identity verification", Tag: "data_requests", Request: verSchema}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		b, err := body(s, w, r)
		if err != nil {
			return nil, err
		}
		m, err := verV.ValidateJSON(b)
		if err != nil {
			return nil, err
		}
		return A.VerifyDataRequest(r.Context(), id(r), m["method"].(string))
	})
	add(Route{Method: "POST", Path: "/data-requests/{id}/execute", OpID: "execute_data_request", Resource: "data-requests", Summary: "Execute erasure/export (legal-hold aware, certificate)", Tag: "data_requests"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		return A.ExecuteDataRequest(r.Context(), id(r))
	})
	add(Route{Method: "POST", Path: "/data-requests/{id}/reject", OpID: "reject_data_request", Resource: "data-requests", Summary: "Reject a data request", Tag: "data_requests", Request: reasonSchema}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		rs, err := reason(w, r)
		if err != nil {
			return nil, err
		}
		return A.RejectDataRequest(r.Context(), id(r), rs)
	})
	// admin
	add(Route{Method: "GET", Path: "/admin/health", OpID: "system_health", Resp: RespSystemHealth, Summary: "Platform health overview (platform:ops)", Tag: "admin"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		return A.SystemOverview(r.Context())
	})
	add(Route{Method: "POST", Path: "/admin/sweeps/billing", OpID: "run_billing_sweep", Resp: RespSweep, Summary: "Run the P11 billing state sweep now", Tag: "admin"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		if err := A.Require(r.Context(), "billing:manage", globalTarget()); err != nil {
			return nil, err
		}
		return A.SweepBilling(r.Context())
	})
	routes = append(routes, s.V11Routes()...)
	routes = append(routes, s.PanelRoutes()...)
	routes = append(routes, s.UI2Routes()...)
	routes = append(routes, s.BacklogRoutes()...)
	return routes
}

func orDef(s, d string) string {
	if s == "" {
		return d
	}
	return s
}

// PublicRoutes are unauthenticated (signature-verified) endpoints.
func (s *Server) PublicRoutes() []Route {
	var routes []Route
	routes = append(routes, Route{Method: "GET", Path: "/webhooks/whatsapp", OpID: "whatsapp_verify", Summary: "WhatsApp webhook verification (hub.challenge)", Tag: "webhooks", Public: true,
		Query: []string{"hub.mode", "hub.verify_token", "hub.challenge"}, h: s.whatsappVerify})
	routes = append(routes, s.BacklogPublicRoutes()...)
	routes = append(routes, Route{Method: "POST", Path: "/webhooks/whatsapp", OpID: "whatsapp_inbound", Resp: RespProcessed, Summary: "WhatsApp inbound messages and statuses (X-Hub-Signature-256)", Tag: "webhooks", Public: true, h: s.whatsappInbound})
	routes = append(routes, Route{Method: "POST", Path: "/webhooks/razorpay", OpID: "razorpay_webhook", Resp: RespOK, Summary: "Razorpay payment webhook (X-Razorpay-Signature)", Tag: "webhooks", Public: true, h: s.razorpayWebhook})
	routes = append(routes, Route{Method: "POST", Path: "/webhooks/integrations/{id}", OpID: "integration_webhook", Resp: RespImport, Summary: "ERP push webhook (X-WM-Signature: sha256=HMAC)", Tag: "webhooks", Public: true, h: s.integrationWebhook})
	routes = append(routes, Route{Method: "POST", Path: "/connectors/enroll", OpID: "connector_enroll", Summary: "Connector device redeems a single-use enrollment code and registers its WireGuard key", Tag: "webhooks", Public: true,
		Request: enrollSchema, Status: 201, Resp: RespConnectorEnrolled, h: s.connectorEnroll})
	routes = append(routes, Route{Method: "GET", Path: "/c/{token}", OpID: "open_clip_link", Resp: RespClipPend, Summary: "Expiring signed clip link from WhatsApp alerts", Tag: "webhooks", Public: true, h: s.clipLink})
	return routes
}

// hubChallengeRe is the shape of Meta's hub.challenge (an opaque integer
// token); anything else is rejected rather than echoed.
var hubChallengeRe = regexp.MustCompile(`^[A-Za-z0-9_.-]*$`)

func (s *Server) whatsappVerify(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	if q.Get("hub.mode") != "subscribe" || !whatsapp.VerifyToken(s.Opt.WhatsAppVerifyToken, q.Get("hub.verify_token")) {
		s.fail(w, r, problem.Forbidden("verification failed"))
		return
	}
	ch := q.Get("hub.challenge")
	if len(ch) > 128 {
		s.fail(w, r, problem.Validation("challenge", "challenge too long"))
		return
	}
	if !hubChallengeRe.MatchString(ch) {
		s.fail(w, r, problem.Validation("challenge", "challenge must be alphanumeric"))
		return
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	// the allow-list above already excludes HTML metacharacters; escaping keeps
	// the echo inert even if the response passes through a wrapping writer
	_, _ = w.Write([]byte(html.EscapeString(ch)))
}

func (s *Server) whatsappInbound(w http.ResponseWriter, r *http.Request) {
	b, err := readBody(w, r, 1<<20)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if !whatsapp.VerifySignature(s.Opt.WhatsAppAppSecret, b, r.Header.Get("X-Hub-Signature-256")) {
		s.App.Metrics.AuthFailures.WithLabelValues("whatsapp_signature").Inc()
		s.fail(w, r, problem.Unauthorized("invalid signature"))
		return
	}
	msgs, sts, err := whatsapp.Parse(b)
	if err != nil {
		// acknowledge non-message payloads so Meta does not retry forever
		w.WriteHeader(http.StatusOK)
		return
	}
	ctx := r.Context()
	res := s.App.HandleWhatsAppInbound(ctx, msgs)
	s.App.HandleWhatsAppStatuses(ctx, sts)
	for _, x := range res {
		if x.Outcome == "error" {
			// let Meta retry; already-processed messages are deduplicated
			s.fail(w, r, problem.Unavailable("temporary failure", nil))
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"processed": len(res)})
}

func (s *Server) razorpayWebhook(w http.ResponseWriter, r *http.Request) {
	b, err := readBody(w, r, 1<<20)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if !app.VerifyRazorpaySignature(s.Opt.RazorpaySecret, b, r.Header.Get("X-Razorpay-Signature")) {
		s.App.Metrics.AuthFailures.WithLabelValues("razorpay_signature").Inc()
		s.fail(w, r, problem.Unauthorized("invalid signature"))
		return
	}
	if err := s.App.HandleRazorpayWebhook(r.Context(), r.Header.Get("X-Razorpay-Event-Id"), b); err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) integrationWebhook(w http.ResponseWriter, r *http.Request) {
	b, err := readBody(w, r, s.Opt.MaxUploadBytes)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	res, err := s.App.HandleIntegrationWebhook(r.Context(), chi.URLParam(r, "id"), r.Header.Get("X-WM-Signature"), b)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) clipLink(w http.ResponseWriter, r *http.Request) {
	st, err := s.App.ResolveClipLink(r.Context(), chi.URLParam(r, "token"))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if st.URL != "" {
		w.Header().Set("Cache-Control", "no-store")
		http.Redirect(w, r, st.URL, http.StatusFound)
		return
	}
	w.Header().Set("Retry-After", "10")
	writeJSON(w, http.StatusAccepted, map[string]any{"status": st.Status, "message": map[string]string{
		"en": "The video clip is still being prepared. Please try again in a few seconds.",
		"ta": "வீடியோ இன்னும் தயாராகிறது. சில விநாடிகளில் மீண்டும் முயற்சிக்கவும்."}})
}

// AllRoutes returns every documented route.
func (s *Server) AllRoutes() []Route {
	out := append(s.CustomRoutes(), s.ResourceRoutes()...)
	out = append(out, s.PublicRoutes()...)
	return append(out, s.InternalRoutes()...)
}

func (s *Server) routes() chi.Router {
	r := chi.NewRouter()
	r.Use(s.base, s.cors)
	r.Get("/healthz", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, map[string]any{"status": "ok", "version": s.Opt.Version})
	})
	r.Get("/readyz", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		if s.Ready != nil {
			if err := s.Ready(ctx); err != nil {
				writeJSON(w, http.StatusServiceUnavailable, map[string]any{"status": "unavailable", "error": err.Error()})
				return
			}
		}
		writeJSON(w, 200, map[string]any{"status": "ready"})
	})
	r.Handle("/metrics", s.App.Metrics.Handler())
	r.Group(func(pr chi.Router) {
		pr.Use(s.ipRateLimit(s.webLim, "webhook"), s.timeout)
		for _, rt := range s.PublicRoutes() {
			pr.Method(rt.Method, rt.Path, rt.h)
		}
	})
	// live / playback media proxy (signed stream-gateway token in the path; no
	// request timeout so MJPEG / blocking HLS reloads can stream)
	r.Get("/media/{camera_id}/{token}/*", s.mediaProxy)
	r.Group(func(ir chi.Router) {
		ir.Use(s.ipRateLimit(s.webLim, "internal"), s.timeout, s.internalAuth(s.Opt.InternalToken, s.Opt.MediaFetchToken))
		for _, rt := range s.InternalRoutes() {
			ir.Method(rt.Method, rt.Path, rt.h)
		}
	})
	r.Route("/api/v1", func(api chi.Router) {
		api.Use(s.ipRateLimit(s.ipLim, "ip"), s.timeout, s.activeTenant, s.authenticate, s.idempotency)
		seen := map[string]bool{}
		for _, rt := range append(s.CustomRoutes(), s.ResourceRoutes()...) {
			k := rt.Method + " " + rt.Path
			if seen[k] {
				continue // custom routes override generic ones
			}
			seen[k] = true
			api.Method(rt.Method, rt.Path, rt.h)
		}
	})
	r.NotFound(func(w http.ResponseWriter, r *http.Request) { s.fail(w, r, problem.NotFound("route")) })
	r.MethodNotAllowed(func(w http.ResponseWriter, r *http.Request) {
		s.fail(w, r, &problem.Error{Kind: problem.KindValidation, Code: "method_not_allowed", Detail: "method not allowed"})
	})
	return r
}
