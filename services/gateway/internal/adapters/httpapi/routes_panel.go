package httpapi

// Web panel completion endpoints: storage signed URLs, generated PDFs, camera
// reconnect, assistant history, dealer leads, AI provider tests, manual
// invoice payments, tenant status, retention tier, integration-run retries
// and the ops capacity panel.

import (
	"net/http"
	"strconv"

	"github.com/go-chi/chi/v5"

	"github.com/watchman/gateway/internal/app"
)

// PanelRoutes returns the panel-completion routes.
func (s *Server) PanelRoutes() []Route {
	A := s.App
	var routes []Route
	add := func(rt Route, f func(w http.ResponseWriter, r *http.Request) (any, error)) {
		st := rt.Status
		if st == 0 {
			st = 200
		}
		rt.h = s.h(f, st)
		routes = append(routes, rt)
	}
	id := func(r *http.Request) string { return chi.URLParam(r, "id") }
	limit := func(r *http.Request) int { n, _ := strconv.Atoi(r.URL.Query().Get("limit")); return n }
	optBody := func(w http.ResponseWriter, r *http.Request) ([]byte, error) {
		if r.ContentLength == 0 || r.Body == nil {
			return nil, nil
		}
		return body(s, w, r)
	}

	// 1. storage signed URLs + 2. generated documents
	add(Route{Method: "GET", Path: "/storage/signed-url", OpID: "get_storage_signed_url", Summary: "Short-lived (5 min) signed URL for a stored object the caller may read; bucket policy and tenant prefix enforced, audited",
		Tag: "storage", Query: []string{"bucket", "key"}, Resp: RespSignedObject, Perm: "per bucket: clip:read | event:read | evidence:read | report:read | data_request:read | billing:read | survey:read | integration:read"},
		func(w http.ResponseWriter, r *http.Request) (any, error) {
			return A.SignedStorageURL(r.Context(), r.URL.Query().Get("bucket"), r.URL.Query().Get("key"))
		})
	add(Route{Method: "GET", Path: "/alerts/{id}/snapshot-url", OpID: "get_alert_snapshot_url", Summary: "Signed URL of the alert snapshot (5 min, audited)", Tag: "alerts",
		Resp: RespSignedObject, Perm: "alert:read + event:read"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		return A.AlertSnapshotURL(r.Context(), s.Reg, id(r))
	})
	add(Route{Method: "GET", Path: "/invoices/{id}/pdf", OpID: "get_invoice_pdf", Summary: "GST tax invoice PDF (rendered once, sha256 recorded; signed URL, audited)", Tag: "invoices",
		Resp: RespDocument, Perm: "billing:read"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		return A.InvoicePDF(r.Context(), id(r))
	})
	add(Route{Method: "GET", Path: "/evidence-packs/{id}/download", OpID: "download_evidence_pack", Summary: "Evidence pack PDF report: manifest, clip sha256 list, HMAC signature, chain of custody (signed URL, audited)", Tag: "evidence_packs",
		Resp: RespDocument, Perm: "evidence:read"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		return A.EvidencePackDownload(r.Context(), s.Reg, id(r))
	})
	add(Route{Method: "GET", Path: "/data-requests/{id}/certificate", OpID: "get_data_request_certificate", Summary: "DPDP certificate PDF of an executed request (erasure / export; signed URL, audited)", Tag: "data_requests",
		Resp: RespDocument, Perm: "data_request:read"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		return A.DataRequestCertificate(r.Context(), s.Reg, id(r))
	})

	// 3. camera reconnect (per-camera rate limit on top of the principal limit)
	add(Route{Method: "POST", Path: "/cameras/{id}/reconnect", OpID: "reconnect_camera", Summary: "Force the owning stream-gateway shard to re-open the camera stream (rate-limited, audited)", Tag: "cameras",
		Status: 202, Resp: RespReconnect, Perm: "camera:manage"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		return A.ReconnectCamera(r.Context(), id(r), func(cam string) bool { return s.reconLim.AllowCtx(r.Context(), "reconnect:"+cam) })
	})

	// 4. assistant history
	add(Route{Method: "GET", Path: "/assistant/conversations", OpID: "list_assistant_conversations", Summary: "My assistant conversations (scope=tenant: everyone's, conversation:read, audited)", Tag: "assistant",
		Query: []string{"tenant_id", "scope", "channel", "limit"}, Resp: RespConversations, Perm: "assistant:use | conversation:read"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		q := r.URL.Query()
		return A.ListConversations(r.Context(), tenantQ(r), q.Get("scope"), q.Get("channel"), limit(r))
	})
	add(Route{Method: "GET", Path: "/assistant/conversations/{id}/messages", OpID: "list_assistant_messages", Summary: "Messages of one conversation (own, or conversation:read with audit)", Tag: "assistant",
		Query: []string{"limit"}, Resp: RespConversationMessages, Perm: "assistant:use | conversation:read"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		return A.ConversationMessages(r.Context(), id(r), limit(r))
	})

	// 5. dealer leads
	add(Route{Method: "GET", Path: "/dealer-leads", OpID: "list_dealer_leads", Summary: "Sales leads of the dealers I administer", Tag: "dealers",
		Query: []string{"dealer_id", "status", "limit"}, Resp: RespDealerLeads, Perm: "dealer:read"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		rows, err := A.ListDealerLeads(r.Context(), r.URL.Query().Get("dealer_id"), r.URL.Query().Get("status"), limit(r))
		return map[string]any{"items": rows}, err
	})
	add(Route{Method: "POST", Path: "/dealer-leads", OpID: "create_dealer_lead", Summary: "Record a dealer sales lead", Tag: "dealers", Request: app.DealerLeadSchema, Status: 201,
		Resp: RespDealerLead, Perm: "dealer:write"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		b, err := body(s, w, r)
		if err != nil {
			return nil, err
		}
		row, err := A.CreateDealerLead(r.Context(), b)
		if err == nil {
			w.Header().Set("Location", "/api/v1/dealer-leads/"+row.Str("id"))
		}
		return row, err
	})
	add(Route{Method: "GET", Path: "/dealer-leads/{id}", OpID: "get_dealer_lead", Summary: "One dealer lead", Tag: "dealers", Resp: RespDealerLead, Perm: "dealer:read"},
		func(w http.ResponseWriter, r *http.Request) (any, error) { return A.GetDealerLead(r.Context(), id(r)) })
	add(Route{Method: "PATCH", Path: "/dealer-leads/{id}", OpID: "update_dealer_lead", Summary: "Update a dealer lead (pipeline status, notes, conversion)", Tag: "dealers",
		Request: app.DealerLeadUpdateSchema, Resp: RespDealerLead, Perm: "dealer:write"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		b, err := body(s, w, r)
		if err != nil {
			return nil, err
		}
		return A.UpdateDealerLead(r.Context(), id(r), b)
	})
	add(Route{Method: "DELETE", Path: "/dealer-leads/{id}", OpID: "delete_dealer_lead", Summary: "Delete a dealer lead (soft delete, audited)", Tag: "dealers", Status: 204, Perm: "dealer:write"},
		func(w http.ResponseWriter, r *http.Request) (any, error) {
			return nil, A.DeleteDealerLead(r.Context(), id(r))
		})

	// 6. AI provider test
	add(Route{Method: "POST", Path: "/admin/ai-providers/{provider}/test", OpID: "test_ai_provider", Summary: "Live health check of one ai-brain provider (WatchMAN staff; audited)", Tag: "admin",
		Request: app.ProviderTestSchema, Resp: RespProviderTest, Perm: "ai_config:manage (platform)"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		b, err := optBody(w, r)
		if err != nil {
			return nil, err
		}
		return A.TestAIProvider(r.Context(), chi.URLParam(r, "provider"), b)
	})

	// 7. manual invoice payment
	add(Route{Method: "POST", Path: "/invoices/{id}/payments", OpID: "record_invoice_payment", Summary: "Record an offline payment (cash / UPI / NEFT / RTGS / cheque) against an issued invoice", Tag: "invoices",
		Request: app.ManualPaymentSchema, Status: 201, Resp: RespManualPayment, Perm: "billing:manage"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		b, err := body(s, w, r)
		if err != nil {
			return nil, err
		}
		return A.RecordInvoicePayment(r.Context(), id(r), b)
	})

	// 8. tenant status + 9. retention tier
	add(Route{Method: "PATCH", Path: "/tenants/{id}/status", OpID: "set_tenant_status", Summary: "Set a tenant active / suspended / read-only / closed with a reason (super admin; P11 states, config.changed)", Tag: "tenants",
		Request: app.TenantStatusSchema, Resp: RespTenant, Perm: "tenant:suspend (platform)"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		b, err := body(s, w, r)
		if err != nil {
			return nil, err
		}
		return A.SetTenantStatus(r.Context(), id(r), b)
	})
	add(Route{Method: "GET", Path: "/tenants/{id}/retention", OpID: "get_tenant_retention", Summary: "Video retention tier and the plan limit", Tag: "tenants", Resp: RespRetention, Perm: "retention:read"},
		func(w http.ResponseWriter, r *http.Request) (any, error) { return A.RetentionTier(r.Context(), id(r)) })
	add(Route{Method: "PUT", Path: "/tenants/{id}/retention", OpID: "set_tenant_retention", Summary: "Choose the retention tier (30/90/365 days) within the plan limit (tenant owner; lowering needs confirm_data_loss)", Tag: "tenants",
		Request: app.RetentionTierSchema, Resp: RespRetention, Perm: "tenant:write"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		b, err := body(s, w, r)
		if err != nil {
			return nil, err
		}
		return A.SetRetentionTier(r.Context(), id(r), b)
	})

	// 10. integration run retry
	add(Route{Method: "POST", Path: "/integration-runs/{id}/retry", OpID: "retry_integration_run", Summary: "Re-run a failed / partial import from its retained source (idempotent upserts)", Tag: "integrations",
		Status: 201, Resp: RespImport, Perm: "integration:run"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		return A.RetryIntegrationRun(r.Context(), s.Reg, id(r))
	})

	// 11. capacity
	add(Route{Method: "GET", Path: "/admin/system/capacity", OpID: "system_capacity", Summary: "GPU utilisation / memory (DCGM), NATS consumer backlog and DLQ size from Prometheus (platform:ops)", Tag: "admin",
		Resp: RespCapacity, Perm: "platform:ops"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		return A.SystemCapacity(r.Context())
	})
	return routes
}
