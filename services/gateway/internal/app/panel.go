package app

// Control-panel operations that previously had no gateway endpoint: camera
// reconnect, assistant history, dealer leads, AI provider tests, manual
// invoice payments, tenant status, retention tier, integration-run retries
// and the ops capacity panel.

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/watchman/gateway/internal/adapters/streamgw"
	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/schema"
	"github.com/watchman/gateway/internal/tables"
)

// PermCameraManage allows forcing a stream reconnect.
const PermCameraManage = "camera:manage"

// ---------------------------------------------------------------------------
// 3. camera reconnect

// ReconnectCamera asks the owning stream-gateway shard to drop and re-open the
// camera's RTSP session (POST /cameras/{id}/reconnect; camera:manage, audited;
// rate-limited per camera: allow is consulted after authorisation so that
// unauthorised callers cannot exhaust another tenant's reconnect budget).
func (a *App) ReconnectCamera(ctx context.Context, cameraID string, allow func(cameraID string) bool) (map[string]any, error) {
	cam, err := a.cameraFor(ctx, cameraID, PermCameraManage)
	if err != nil {
		return nil, err
	}
	if err := a.RequireWritable(ctx, cam.Str("tenant_id"), PermCameraManage); err != nil {
		return nil, err
	}
	if a.Cameras == nil {
		return nil, problem.Unavailable("stream-gateway is not configured", nil)
	}
	if allow != nil && !allow(cam.Str("id")) {
		a.Metrics.RateLimited.WithLabelValues("camera_reconnect").Inc()
		return nil, &problem.Error{Kind: problem.KindRateLimited, Code: "reconnect_rate_limited", Detail: "this camera was reconnected moments ago; wait 30 seconds"}
	}
	res, err := a.Cameras.Reconnect(ctx, cam.Str("tenant_id"), cam.Str("id"))
	outcome := "ok"
	if err != nil {
		outcome = "error"
	}
	a.Metrics.Upstream.WithLabelValues("stream_gateway_reconnect", outcome).Inc()
	if err != nil {
		var pe *problem.Error
		switch {
		case errors.Is(err, streamgw.ErrCameraNotLoaded):
			return nil, problem.Conflict("camera.not_streaming", "the camera is not running on its stream-gateway shard (disabled, or the configuration change is still being applied)")
		case errors.As(err, &pe):
			return nil, err
		}
		return nil, problem.Unavailable("stream-gateway unavailable", err)
	}
	if err := a.Audit(ctx, AuditEntry{TenantID: cam.Str("tenant_id"), SiteID: cam.Str("site_id"), Action: "camera.reconnect", ResourceType: "cameras", ResourceID: cam.Str("id"),
		Details: map[string]any{"shard": res.Shard}}); err != nil {
		return nil, err
	}
	return map[string]any{"camera_id": cam.Str("id"), "status": orDefault(res.Status, "reconnecting"), "shard": res.Shard, "requested_at": a.Now().UTC()}, nil
}

// ---------------------------------------------------------------------------
// 4. assistant conversation history

// ListConversations lists assistant conversations of the active tenant. By
// default the caller's own (assistant:use); scope=tenant lists everyone's and
// needs conversation:read (sensitive, audited).
func (a *App) ListConversations(ctx context.Context, tenantHint, scope, channel string, limit int) (map[string]any, error) {
	p := PrincipalFrom(ctx)
	if p == nil {
		return nil, problem.Unauthorized("authentication required")
	}
	if limit <= 0 || limit > 100 {
		limit = 50
	}
	perm := PermAssistantUse
	if scope == "tenant" {
		perm = domain.PermConversationRead
	} else if scope != "" && scope != "mine" {
		return nil, problem.Validation("scope", "scope must be mine or tenant")
	}
	tenantID, err := a.ActiveTenant(ctx, tenantHint, perm)
	if err != nil {
		return nil, err
	}
	q := ports.Query{TenantIDs: []string{tenantID}, OrderBy: []ports.Order{{Col: "last_message_at", Desc: true}}, Limit: limit}
	if scope != "tenant" {
		if p.UserID == "" {
			return nil, problem.Forbidden("conversation history needs a user session")
		}
		q.Filters = append(q.Filters, ports.Filter{Col: "user_id", Op: ports.OpEq, Val: p.UserID})
	}
	if channel != "" {
		if channel != "web" && channel != "mobile" && channel != "whatsapp" && channel != "mcp" {
			return nil, problem.Validation("channel", "channel must be web, mobile, whatsapp or mcp")
		}
		q.Filters = append(q.Filters, ports.Filter{Col: "channel", Op: ports.OpEq, Val: channel})
	}
	rows, err := a.Store.Find(ctx, tables.Conversations, q)
	if err != nil {
		return nil, a.StoreErr(err, "conversations")
	}
	items := make([]map[string]any, 0, len(rows))
	for _, r := range rows {
		items = append(items, map[string]any{"id": r.Str("id"), "tenant_id": r.Str("tenant_id"), "user_id": r["user_id"], "channel": r.Str("channel"),
			"locale": r.Str("locale"), "status": r.Str("status"), "summary": r["summary"], "started_at": r["started_at"], "last_message_at": r["last_message_at"],
			"own": r.Str("user_id") != "" && r.Str("user_id") == p.UserID})
	}
	if scope == "tenant" {
		if err := a.Audit(ctx, AuditEntry{TenantID: tenantID, Action: "conversation.list_viewed", ResourceType: "conversations", Details: map[string]any{"count": len(items)}}); err != nil {
			return nil, err
		}
	}
	return map[string]any{"items": items, "tenant_id": tenantID}, nil
}

// ConversationMessages returns the messages of one conversation: the
// conversation's own user (assistant:use) or a conversation:read holder
// (audited as sensitive access).
func (a *App) ConversationMessages(ctx context.Context, convID string, limit int) (map[string]any, error) {
	p := PrincipalFrom(ctx)
	if p == nil {
		return nil, problem.Unauthorized("authentication required")
	}
	n, err := ids.Normalize(convID)
	if err != nil {
		return nil, problem.NotFound("conversation")
	}
	if limit <= 0 || limit > 500 {
		limit = 200
	}
	now := a.Now()
	readTenants, allRead := p.TenantIDs(domain.PermConversationRead, now)
	useTenants, allUse := p.TenantIDs(PermAssistantUse, now)
	q := ports.Query{Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: n}}, Limit: 1}
	if allRead || allUse {
		q.AllTenants = true
	} else {
		q.TenantIDs = append(append([]string{}, readTenants...), useTenants...)
		if len(q.TenantIDs) == 0 {
			return nil, problem.Forbidden("missing permission " + PermAssistantUse)
		}
	}
	rows, err := a.Store.Find(ctx, tables.Conversations, q)
	if err != nil {
		return nil, a.StoreErr(err, "conversation")
	}
	if len(rows) == 0 {
		return nil, problem.NotFound("conversation")
	}
	conv := rows[0]
	tenantID := conv.Str("tenant_id")
	own := conv.Str("user_id") != "" && conv.Str("user_id") == p.UserID && p.Can(PermAssistantUse, domain.Target{TenantID: tenantID}, now)
	if !own {
		if !p.Can(domain.PermConversationRead, domain.Target{TenantID: tenantID}, now) {
			return nil, problem.NotFound("conversation")
		}
		if err := a.Audit(ctx, AuditEntry{TenantID: tenantID, Action: "conversation.viewed", ResourceType: "conversations", ResourceID: n,
			Details: map[string]any{"conversation_user_id": conv["user_id"]}}); err != nil {
			return nil, err
		}
	}
	msgs, err := a.Store.Find(ctx, tables.ChatMessages, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "conversation_id", Op: ports.OpEq, Val: n},
		{Col: "type", Op: ports.OpIn, Val: []string{"text", "audio", "button", "image", "video"}}}, OrderBy: []ports.Order{{Col: "created_at", Desc: true}}, Limit: limit})
	if err != nil {
		return nil, a.StoreErr(err, "chat messages")
	}
	sort.SliceStable(msgs, func(i, j int) bool {
		ti, tj := msgs[i].Time("created_at"), msgs[j].Time("created_at")
		return ti != nil && tj != nil && ti.Before(*tj)
	})
	items := make([]map[string]any, 0, len(msgs))
	for _, m := range msgs {
		role := m.Str("role")
		if role != "user" && role != "assistant" {
			continue
		}
		content := m["content"]
		var parts []map[string]any
		if m["redacted_at"] != nil {
			content = nil
		} else {
			for _, x := range toAnySlice(m["parts"]) {
				if pm, ok := x.(map[string]any); ok {
					parts = append(parts, nonNilMap(pm))
				}
			}
		}
		signed := a.signParts(ctx, tenantID, ports.AssistantResponse{Parts: parts})
		items = append(items, map[string]any{"id": m.Str("id"), "role": role, "type": m.Str("type"), "content": content, "parts": cleanParts(signed.Parts),
			"locale": m["locale"], "cited_event_ids": nonNilStrings(m.Strings("cited_event_ids")), "created_at": m["created_at"], "redacted": m["redacted_at"] != nil})
	}
	return map[string]any{"conversation": map[string]any{"id": n, "tenant_id": tenantID, "user_id": conv["user_id"], "channel": conv.Str("channel"),
		"status": conv.Str("status"), "started_at": conv["started_at"], "last_message_at": conv["last_message_at"], "own": own}, "items": items}, nil
}

// cleanParts keeps the documented part fields only (stored parts may carry
// internal keys such as tool references).
func cleanParts(in []map[string]any) []map[string]any {
	out := make([]map[string]any, 0, len(in))
	for _, p := range in {
		t, _ := p["type"].(string)
		if t != "text" && t != "image" && t != "video" && t != "audio" {
			continue
		}
		c := map[string]any{"type": t}
		for _, k := range []string{"text", "url", "caption", "mime"} {
			if v, ok := p[k].(string); ok {
				c[k] = v
			}
		}
		if v, ok := p["duration_s"].(float64); ok {
			c["duration_s"] = v
		}
		if t != "text" && c["url"] == nil {
			continue // media that could not be signed is dropped, not shown broken
		}
		out = append(out, c)
	}
	return out
}

func toAnySlice(v any) []any {
	switch x := v.(type) {
	case []any:
		return x
	case []map[string]any:
		out := make([]any, len(x))
		for i := range x {
			out[i] = x[i]
		}
		return out
	}
	return nil
}

// ---------------------------------------------------------------------------
// 5. dealer leads

var leadFields = schema.S{
	"dealer_id": schema.UUID(), "business_name": schema.StrMin(2, 200), "contact_name": schema.Nullable(schema.Str(200)),
	"phone_e164": schema.Nullable(schema.Phone()), "email": schema.Nullable(schema.Email()), "city": schema.Nullable(schema.Str(100)),
	"state_code": schema.Nullable(schema.Pattern(`^[0-9]{2}$`)), "vertical": schema.Enum("jewellery", "logistics", "other"),
	"est_sites": schema.Nullable(schema.Int(0, 10000)), "est_cameras": schema.Nullable(schema.Int(0, 100000)),
	"status": schema.Enum("new", "contacted", "qualified", "proposal", "won", "lost"),
	"source": schema.Enum("referral", "walk_in", "website", "event", "cold_call", "other"),
	"notes":  schema.Nullable(schema.Str(4000)), "lost_reason": schema.Nullable(schema.Str(1000)),
	"next_follow_up_at": schema.Nullable(schema.Time()), "converted_tenant_id": schema.Nullable(schema.UUID()), "assigned_to": schema.Nullable(schema.UUID()),
}

// DealerLeadSchema validates POST /dealer-leads.
var DealerLeadSchema = schema.Obj(leadFields, "business_name")

// DealerLeadUpdateSchema validates PATCH /dealer-leads/{id}.
var DealerLeadUpdateSchema = schema.Partial(schema.Obj(leadFields))

var (
	dealerLeadV    = schema.MustCompile(DealerLeadSchema)
	dealerLeadUpdV = schema.MustCompile(DealerLeadUpdateSchema)
)

func (a *App) leadDealerScope(ctx context.Context, perm string) ([]string, bool, error) {
	p := PrincipalFrom(ctx)
	if p == nil {
		return nil, false, problem.Unauthorized("authentication required")
	}
	ds, all := p.DealerIDs(perm, a.Now())
	if !all && len(ds) == 0 {
		return nil, false, problem.Forbidden("missing permission " + perm)
	}
	return ds, all, nil
}

// ListDealerLeads lists leads of the dealers the caller administers
// (dealer:read; platform staff see all).
func (a *App) ListDealerLeads(ctx context.Context, dealerID, status string, limit int) ([]ports.Row, error) {
	ds, all, err := a.leadDealerScope(ctx, domain.PermDealersRead)
	if err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 500 {
		limit = 200
	}
	q := ports.Query{AllTenants: true, OrderBy: []ports.Order{{Col: "created_at", Desc: true}}, Limit: limit}
	if dealerID != "" {
		n, err := ids.Normalize(dealerID)
		if err != nil {
			return nil, problem.Validation("dealer_id", "dealer_id must be a uuid")
		}
		if !all && !contains(ds, n) {
			return nil, problem.Forbidden("missing permission dealer:read for dealer")
		}
		q.Filters = append(q.Filters, ports.Filter{Col: "dealer_id", Op: ports.OpEq, Val: n})
	} else if !all {
		q.Filters = append(q.Filters, ports.Filter{Col: "dealer_id", Op: ports.OpIn, Val: ds})
	}
	if status != "" {
		q.Filters = append(q.Filters, ports.Filter{Col: "status", Op: ports.OpEq, Val: status})
	}
	rows, err := a.Store.Find(ctx, tables.DealerLeads, q)
	if err != nil {
		return nil, a.StoreErr(err, "dealer leads")
	}
	if rows == nil {
		rows = []ports.Row{}
	}
	return rows, nil
}

func (a *App) validateLead(ctx context.Context, dealerID string, merged ports.Row) error {
	if merged.Str("phone_e164") == "" && merged.Str("email") == "" {
		return problem.Validation("dealer_lead.contact", "a lead needs a phone number or an email", problem.FieldError{Field: "phone_e164", Message: "phone or email required"})
	}
	if merged.Str("status") == "lost" && strings.TrimSpace(merged.Str("lost_reason")) == "" {
		return problem.Validation("dealer_lead.lost_reason", "give a reason when marking a lead lost", problem.FieldError{Field: "lost_reason", Message: "required for lost leads"})
	}
	if t := merged.Str("converted_tenant_id"); t != "" {
		links, err := a.Store.Find(ctx, tables.DealerTenants, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "dealer_id", Op: ports.OpEq, Val: dealerID},
			{Col: "tenant_id", Op: ports.OpEq, Val: strings.ToLower(t)}}, Limit: 1})
		if err != nil {
			return a.StoreErr(err, "dealer tenants")
		}
		if len(links) == 0 {
			return problem.Validation("dealer_lead.converted_tenant", "the converted tenant must be linked to this dealer", problem.FieldError{Field: "converted_tenant_id", Message: "not linked to the dealer"})
		}
	}
	return nil
}

// CreateDealerLead records a lead for a dealer (dealer:write at dealer scope).
func (a *App) CreateDealerLead(ctx context.Context, raw []byte) (ports.Row, error) {
	body, err := dealerLeadV.ValidateJSON(raw)
	if err != nil {
		return nil, err
	}
	ds, all, err := a.leadDealerScope(ctx, domain.PermDealersWrite)
	if err != nil {
		return nil, err
	}
	dealerID, _ := body["dealer_id"].(string)
	dealerID = strings.ToLower(dealerID)
	switch {
	case dealerID == "" && len(ds) == 1 && !all:
		dealerID = ds[0]
	case dealerID == "":
		return nil, problem.Validation("dealer_id", "dealer_id is required", problem.FieldError{Field: "dealer_id", Message: "required"})
	case !all && !contains(ds, dealerID):
		return nil, problem.Forbidden("missing permission dealer:write for dealer")
	}
	row := ports.Row(body)
	row["id"] = ids.NewV4()
	row["dealer_id"] = dealerID
	if p := PrincipalFrom(ctx); p.UserID != "" {
		row["created_by"] = p.UserID
	}
	for k, v := range row {
		if v == nil {
			delete(row, k)
		}
	}
	if err := a.validateLead(ctx, dealerID, row); err != nil {
		return nil, err
	}
	var saved ports.Row
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		var err error
		if saved, _, err = a.Store.Insert(ctx, tables.DealerLeads, row, ports.InsertOpts{}); err != nil {
			return a.StoreErr(err, "dealer lead")
		}
		return a.Audit(ctx, AuditEntry{Action: "dealer_lead.create", ResourceType: "dealer_leads", ResourceID: row.Str("id"), Details: map[string]any{"dealer_id": dealerID}})
	})
	return saved, err
}

func (a *App) loadLead(ctx context.Context, id, perm string) (ports.Row, error) {
	n, err := ids.Normalize(id)
	if err != nil {
		return nil, problem.NotFound("dealer lead")
	}
	ds, all, err := a.leadDealerScope(ctx, perm)
	if err != nil {
		return nil, err
	}
	rows, err := a.Store.Find(ctx, tables.DealerLeads, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: n}}, Limit: 1})
	if err != nil {
		return nil, a.StoreErr(err, "dealer lead")
	}
	if len(rows) == 0 || (!all && !contains(ds, rows[0].Str("dealer_id"))) {
		return nil, problem.NotFound("dealer lead")
	}
	return rows[0], nil
}

// GetDealerLead returns one lead.
func (a *App) GetDealerLead(ctx context.Context, id string) (ports.Row, error) {
	return a.loadLead(ctx, id, domain.PermDealersRead)
}

// UpdateDealerLead edits a lead (dealer:write); moving it to another dealer is platform-only.
func (a *App) UpdateDealerLead(ctx context.Context, id string, raw []byte) (ports.Row, error) {
	body, err := dealerLeadUpdV.ValidateJSON(raw)
	if err != nil {
		return nil, err
	}
	lead, err := a.loadLead(ctx, id, domain.PermDealersWrite)
	if err != nil {
		return nil, err
	}
	dealerID := lead.Str("dealer_id")
	if d, ok := body["dealer_id"].(string); ok && strings.ToLower(d) != dealerID {
		if err := a.Require(ctx, domain.PermDealerTenants, domain.Global()); err != nil {
			return nil, err
		}
		dealerID = strings.ToLower(d)
		body["dealer_id"] = dealerID
	}
	merged := lead.Clone()
	for k, v := range body {
		merged[k] = v
	}
	if err := a.validateLead(ctx, dealerID, merged); err != nil {
		return nil, err
	}
	if len(body) == 0 {
		return lead, nil
	}
	var out ports.Row
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		rows, err := a.Store.Update(ctx, tables.DealerLeads, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: lead.Str("id")}}}, ports.Row(body))
		if err != nil {
			return a.StoreErr(err, "dealer lead")
		}
		if len(rows) == 0 {
			return problem.NotFound("dealer lead")
		}
		out = rows[0]
		return a.Audit(ctx, AuditEntry{Action: "dealer_lead.update", ResourceType: "dealer_leads", ResourceID: lead.Str("id"),
			Details: map[string]any{"dealer_id": dealerID, "changed": keys(ports.Row(body)), "status": out["status"]}})
	})
	return out, err
}

// DeleteDealerLead soft-deletes a lead (dealer:write).
func (a *App) DeleteDealerLead(ctx context.Context, id string) error {
	lead, err := a.loadLead(ctx, id, domain.PermDealersWrite)
	if err != nil {
		return err
	}
	return a.Store.Tx(ctx, func(ctx context.Context) error {
		if _, err := a.Store.Delete(ctx, tables.DealerLeads, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: lead.Str("id")}}}, true); err != nil {
			return a.StoreErr(err, "dealer lead")
		}
		return a.Audit(ctx, AuditEntry{Action: "dealer_lead.delete", ResourceType: "dealer_leads", ResourceID: lead.Str("id"), Details: map[string]any{"dealer_id": lead.Str("dealer_id")}})
	})
}

// ---------------------------------------------------------------------------
// 6. AI provider test

var providerNameRe = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,39}$`)

// ProviderTestSchema validates POST /admin/ai-providers/{provider}/test.
var ProviderTestSchema = schema.Obj(schema.S{"capability": schema.Enum("chat", "vision", "embed", "stt", "tts", "translate"), "model": schema.StrMin(1, 120)})

var providerTestV = schema.MustCompile(ProviderTestSchema)

// TestAIProvider runs a live health check of one ai-brain provider
// (WatchMAN staff with ai_config:manage: super_admin / ops_engineer; audited).
func (a *App) TestAIProvider(ctx context.Context, provider string, raw []byte) (map[string]any, error) {
	if err := a.Require(ctx, domain.PermAIConfigWrite, domain.Global()); err != nil {
		return nil, err
	}
	if p := PrincipalFrom(ctx); !p.HasPlatformRole() {
		return nil, problem.Forbidden("provider tests are restricted to WatchMAN staff")
	}
	provider = strings.ToLower(strings.TrimSpace(provider))
	if !providerNameRe.MatchString(provider) {
		return nil, problem.Validation("provider", "invalid provider name")
	}
	body := map[string]any{}
	if len(strings.TrimSpace(string(raw))) > 0 {
		var err error
		if body, err = providerTestV.ValidateJSON(raw); err != nil {
			return nil, err
		}
	}
	if a.AIProviders == nil {
		return nil, problem.Unavailable("ai-brain is not configured", nil)
	}
	capability, _ := body["capability"].(string)
	model, _ := body["model"].(string)
	start := time.Now()
	res, err := a.AIProviders.TestProvider(ctx, provider, capability, model)
	outcome := "ok"
	if err != nil {
		outcome = "error"
	}
	a.Metrics.Upstream.WithLabelValues("ai_brain_provider_test", outcome).Inc()
	if err != nil {
		var pe *problem.Error
		if errors.As(err, &pe) {
			return nil, err
		}
		return nil, problem.Unavailable("ai-brain unavailable", err)
	}
	ok, _ := res["ok"].(bool)
	out := map[string]any{"provider": provider, "ok": ok, "tested_at": a.Now().UTC(), "round_trip_ms": time.Since(start).Milliseconds()}
	if capability != "" {
		out["capability"] = capability
	}
	if v, ok := res["latency_ms"].(float64); ok {
		out["latency_ms"] = int64(v)
	}
	if v, ok := res["model"].(string); ok {
		out["model"] = v
	}
	if v, ok := res["error"].(string); ok && v != "" {
		if len(v) > 300 {
			v = v[:300]
		}
		out["error"] = v
	}
	if err := a.Audit(ctx, AuditEntry{Action: "ai_provider.test", ResourceType: "ai_providers", Details: map[string]any{"provider": provider, "ok": ok, "capability": capability}}); err != nil {
		return nil, err
	}
	return out, nil
}

// ---------------------------------------------------------------------------
// 7. manual invoice payment

// ManualPaymentSchema validates POST /invoices/{id}/payments.
var ManualPaymentSchema = schema.Obj(schema.S{"method": schema.Enum("cash", "upi", "neft", "rtgs", "cheque"), "reference": schema.StrMin(1, 100),
	"amount_paise": schema.Int(1, 1e12), "paid_at": schema.Time(), "note": schema.Str(500)}, "method", "reference", "amount_paise", "paid_at")

var manualPaymentV = schema.MustCompile(ManualPaymentSchema)

var paymentRefRe = regexp.MustCompile(`^[A-Za-z0-9 ./_#-]{1,100}$`)

// RecordInvoicePayment records an offline payment (cash / UPI / NEFT / RTGS /
// cheque) against an issued invoice (billing:manage, audited). The invoice
// status and the tenant's P11 state are updated; a repeated reference is 409.
func (a *App) RecordInvoicePayment(ctx context.Context, invoiceID string, raw []byte) (map[string]any, error) {
	body, err := manualPaymentV.ValidateJSON(raw)
	if err != nil {
		return nil, err
	}
	inv, err := a.loadInvoice(ctx, invoiceID)
	if err != nil {
		return nil, err
	}
	tenantID, invID := inv.Str("tenant_id"), inv.Str("id")
	if err := a.Require(ctx, domain.PermBillingWrite, domain.Target{TenantID: tenantID}); err != nil {
		return nil, err
	}
	switch inv.Str("status") {
	case "issued", "partially_paid", "overdue":
	default:
		return nil, problem.Conflict("invoice.not_payable", "payments can only be recorded against issued, overdue or partially paid invoices (status "+inv.Str("status")+")")
	}
	ref := strings.TrimSpace(body["reference"].(string))
	if !paymentRefRe.MatchString(ref) {
		return nil, problem.Validation("reference", "reference may contain letters, digits, spaces and . / _ # -", problem.FieldError{Field: "reference", Message: "invalid characters"})
	}
	amount := int64(body["amount_paise"].(float64))
	outstanding := inv.Int("total_paise") - inv.Int("amount_paid_paise")
	if amount > outstanding {
		return nil, problem.Validation("payment.overpayment", fmt.Sprintf("amount exceeds the outstanding balance of %s", FormatINR(outstanding)), problem.FieldError{Field: "amount_paise", Message: "exceeds outstanding"})
	}
	paidAt, _ := time.Parse(time.RFC3339Nano, body["paid_at"].(string))
	if paidAt.After(a.Now().Add(5 * time.Minute)) {
		return nil, problem.Validation("paid_at", "paid_at is in the future", problem.FieldError{Field: "paid_at", Message: "in the future"})
	}
	method := body["method"].(string)
	p := PrincipalFrom(ctx)
	note, _ := body["note"].(string)
	providerRef := "manual:" + method + ":" + strings.ToUpper(ref)
	var pay, updated ports.Row
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		dup, err := a.Store.Find(ctx, tables.Payments, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "provider", Op: ports.OpEq, Val: "manual"},
			{Col: "provider_payment_id", Op: ports.OpEq, Val: providerRef}}, Limit: 1})
		if err != nil {
			return a.StoreErr(err, "payment")
		}
		if len(dup) > 0 {
			return problem.Conflict("payment.duplicate_reference", "a "+method+" payment with this reference is already recorded")
		}
		row := ports.Row{"tenant_id": tenantID, "invoice_id": invID, "provider": "manual", "provider_payment_id": providerRef, "method": method, "amount_paise": amount,
			"status": "captured", "captured_at": paidAt.UTC(), "raw": map[string]any{"reference": ref, "note": note, "recorded_by": p.UserID, "recorded_at": a.Now().UTC().Format(time.RFC3339)}}
		if sid := inv.Str("subscription_id"); sid != "" {
			row["subscription_id"] = sid
		}
		if pay, _, err = a.Store.Insert(ctx, tables.Payments, row, ports.InsertOpts{}); err != nil {
			return a.StoreErr(err, "payment")
		}
		if !a.DBTriggers() {
			if err := a.applyPaymentToInvoice(ctx, tenantID, invID); err != nil {
				return a.StoreErr(err, "invoice")
			}
		}
		if err := a.Audit(ctx, AuditEntry{TenantID: tenantID, Action: "payment.manual_recorded", ResourceType: "payments", ResourceID: pay.Str("id"),
			Details: map[string]any{"invoice_id": invID, "method": method, "reference": ref, "amount_paise": amount}}); err != nil {
			return err
		}
		if _, err := a.refreshTenantBillingState(ctx, tenantID); err != nil {
			return err
		}
		rows, err := a.Store.Find(ctx, tables.Invoices, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: invID}}, Limit: 1})
		if err != nil || len(rows) == 0 {
			return a.StoreErr(err, "invoice")
		}
		updated = rows[0]
		return nil
	})
	if err != nil {
		return nil, err
	}
	return map[string]any{"payment": publicPayment(pay), "invoice": updated}, nil
}

func publicPayment(p ports.Row) ports.Row {
	out := p.Clone()
	delete(out, "raw")
	return out
}

// ---------------------------------------------------------------------------
// 8. tenant status

// TenantStatusSchema validates PATCH /tenants/{id}/status.
var TenantStatusSchema = schema.Obj(schema.S{"status": schema.Enum("active", "suspended", "read_only", "closed"), "reason": schema.StrMin(3, 1000)}, "status", "reason")

var tenantStatusV = schema.MustCompile(TenantStatusSchema)

// tenantStatusMap maps panel statuses to public.tenant_status (P11 states).
var tenantStatusMap = map[string]domain.SubscriptionState{"active": domain.SubActive, "suspended": domain.SubPaused, "read_only": domain.SubReadOnly, "closed": domain.SubCanceled}

// SetTenantStatus changes a tenant's commercial state by hand (super_admin;
// tenant:suspend). suspended → paused (analysis stops, data kept), read_only →
// configuration frozen, closed → cancelled; active clears the override and
// hands the tenant back to the P11 billing sweep. Owners are notified,
// config.changed(kind=subscription) is published and the change is audited.
func (a *App) SetTenantStatus(ctx context.Context, tenantID string, raw []byte) (ports.Row, error) {
	body, err := tenantStatusV.ValidateJSON(raw)
	if err != nil {
		return nil, err
	}
	n, err := ids.Normalize(tenantID)
	if err != nil {
		return nil, problem.NotFound("tenant")
	}
	if err := a.Require(ctx, domain.PermTenantsSuspend, domain.Global()); err != nil {
		return nil, err
	}
	p := PrincipalFrom(ctx)
	if !p.HasPlatformRole() || p.UserID == "" {
		return nil, problem.Forbidden("tenant status changes are restricted to WatchMAN super admins")
	}
	rows, err := a.Store.Find(ctx, tables.Tenants, ports.Query{TenantIDs: []string{n}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: n}}, Limit: 1})
	if err != nil {
		return nil, a.StoreErr(err, "tenant")
	}
	if len(rows) == 0 {
		return nil, problem.NotFound("tenant")
	}
	t := rows[0]
	req := body["status"].(string)
	reason := strings.TrimSpace(body["reason"].(string))
	next := tenantStatusMap[req]
	cur := domain.SubscriptionState(t.Str("status"))
	if cur == domain.SubCanceled && next != domain.SubCanceled && next != domain.SubActive {
		return nil, problem.Conflict("tenant.closed", "a closed tenant can only be reactivated")
	}
	now := a.Now()
	set := ports.Row{"status": string(next), "status_reason": reason, "status_changed_at": now, "status_changed_by": p.UserID, "status_override": next != domain.SubActive}
	subStatus := ""
	switch next {
	case domain.SubPaused:
		set["paused_since"] = now
		subStatus = "paused"
	case domain.SubReadOnly:
		set["read_only_since"] = now
		subStatus = "read_only"
	case domain.SubCanceled:
		subStatus = "cancelled"
	case domain.SubActive:
		set["grace_until"], set["read_only_since"], set["paused_since"] = nil, nil, nil
		subStatus = "active"
	}
	var out ports.Row
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		if _, err := a.Store.Update(ctx, tables.Tenants, ports.Query{TenantIDs: []string{n}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: n}}}, set); err != nil {
			return a.StoreErr(err, "tenant")
		}
		subSet := ports.Row{"status": subStatus}
		live := []string{"trialing", "active", "past_due", "grace", "read_only", "paused"}
		if next == domain.SubActive {
			live = []string{"past_due", "grace", "read_only", "paused"}
		}
		if next == domain.SubCanceled {
			subSet["cancelled_at"] = now
		}
		if _, err := a.Store.Update(ctx, tables.Subscriptions, ports.Query{TenantIDs: []string{n}, Filters: []ports.Filter{{Col: "status", Op: ports.OpIn, Val: live}}}, subSet); err != nil {
			return a.StoreErr(err, "subscriptions")
		}
		if err := a.Audit(ctx, AuditEntry{TenantID: n, Action: "tenant.status_changed", ResourceType: "tenants", ResourceID: n,
			Details: map[string]any{"from": string(cur), "to": string(next), "requested": req, "reason": reason}}); err != nil {
			return err
		}
		if next == domain.SubActive {
			// resume billing-driven P11 states (unpaid invoices may re-apply grace / read-only)
			if _, err := a.refreshTenantBillingState(ctx, n); err != nil {
				return err
			}
		}
		owners, err := a.usersWithRoles(ctx, n, "", []string{"tenant_owner", "tenant_admin"})
		if err != nil {
			return err
		}
		msg := map[domain.SubscriptionState][2]string{
			domain.SubActive:   {"Your WatchMAN account is active again.", "உங்கள் WatchMAN கணக்கு மீண்டும் செயலில் உள்ளது."},
			domain.SubPaused:   {"Your WatchMAN account is suspended: video analysis is paused. Your data is safe. Contact support.", "உங்கள் WatchMAN கணக்கு இடைநிறுத்தப்பட்டது: வீடியோ பகுப்பாய்வு நிறுத்தப்பட்டுள்ளது. உங்கள் தரவு பாதுகாப்பாக உள்ளது. ஆதரவைத் தொடர்பு கொள்ளவும்."},
			domain.SubReadOnly: {"Your WatchMAN account is read-only: settings cannot be changed. Contact support.", "உங்கள் WatchMAN கணக்கு படிக்க மட்டும்: அமைப்புகளை மாற்ற முடியாது. ஆதரவைத் தொடர்பு கொள்ளவும்."},
			domain.SubCanceled: {"Your WatchMAN account is closed. Data is kept until the retention period ends.", "உங்கள் WatchMAN கணக்கு மூடப்பட்டது. தக்கவைப்பு காலம் முடியும் வரை தரவு வைக்கப்படும்."},
		}[next]
		for _, o := range owners {
			if _, _, err := a.Store.Insert(ctx, tables.NotificationsInbox, ports.Row{"tenant_id": n, "user_id": o, "kind": "billing", "title": map[string]any{"en": msg[0], "ta": msg[1]}}, ports.InsertOpts{}); err != nil {
				return a.StoreErr(err, "notification")
			}
		}
		rows, err := a.Store.Find(ctx, tables.Tenants, ports.Query{TenantIDs: []string{n}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: n}}, Limit: 1})
		if err != nil || len(rows) == 0 {
			return a.StoreErr(err, "tenant")
		}
		out = rows[0]
		return nil
	})
	if err != nil {
		return nil, err
	}
	a.ConfigChanged(ctx, n, "", "", "subscription", n, 0, "upsert")
	return out, nil
}

// ---------------------------------------------------------------------------
// 9. retention tier (tenant owner, within the plan limit)

var retentionTiers = []int64{30, 90, 365}

// RetentionTierSchema validates PUT /tenants/{id}/retention.
var RetentionTierSchema = schema.Obj(schema.S{"retention_days": Enum2Int(30, 90, 365), "confirm_data_loss": schema.Bool()}, "retention_days")

var retentionTierV = schema.MustCompile(RetentionTierSchema)

var liveSubStatuses = []string{"trialing", "active", "past_due", "grace", "read_only", "paused"}

func (a *App) retentionView(ctx context.Context, tenantID string) (map[string]any, []ports.Row, error) {
	subs, err := a.Store.Find(ctx, tables.Subscriptions, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "status", Op: ports.OpIn, Val: liveSubStatuses}}, Limit: 50})
	if err != nil {
		return nil, nil, a.StoreErr(err, "subscriptions")
	}
	var current, maxDays int64
	var planIDs []string
	for _, s := range subs {
		if d := s.Int("retention_days"); d > current {
			current = d
		}
		if pid := s.Str("plan_id"); pid != "" {
			planIDs = append(planIDs, pid)
		}
	}
	if len(planIDs) > 0 {
		plans, err := a.Store.Find(ctx, tables.Plans, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpIn, Val: planIDs}}})
		if err != nil {
			return nil, nil, a.StoreErr(err, "plans")
		}
		for _, pl := range plans {
			d := pl.Int("retention_days")
			if d == 0 {
				d = 30 // plans without a tier include the 30-day default
			}
			if d > maxDays {
				maxDays = d
			}
		}
	}
	options := []int64{}
	for _, t := range retentionTiers {
		if t <= maxDays {
			options = append(options, t)
		}
	}
	if current == 0 {
		current = 30
	}
	return map[string]any{"tenant_id": tenantID, "retention_days": current, "max_retention_days": maxDays, "options": options,
		"subscriptions": len(subs), "can_change": a.can(ctx, domain.PermTenantsWrite, tenantID) && len(subs) > 0}, subs, nil
}

// RetentionTier returns the tenant's video retention tier and the plan limit.
func (a *App) RetentionTier(ctx context.Context, tenantID string) (map[string]any, error) {
	n, err := ids.Normalize(tenantID)
	if err != nil {
		return nil, problem.NotFound("tenant")
	}
	if err := a.Require(ctx, domain.PermRetentionRead, domain.Target{TenantID: n}); err != nil {
		return nil, err
	}
	v, _, err := a.retentionView(ctx, n)
	return v, err
}

// SetRetentionTier lets the tenant owner (tenant:write) pick 30/90/365 days
// of video/event retention, up to the plan limit. Lowering the tier needs
// confirm_data_loss=true because older footage is purged at the next sweep.
// Raw retention policy edits stay platform-only (retention:manage).
func (a *App) SetRetentionTier(ctx context.Context, tenantID string, raw []byte) (map[string]any, error) {
	body, err := retentionTierV.ValidateJSON(raw)
	if err != nil {
		return nil, err
	}
	n, err := ids.Normalize(tenantID)
	if err != nil {
		return nil, problem.NotFound("tenant")
	}
	if err := a.Require(ctx, domain.PermTenantsWrite, domain.Target{TenantID: n}); err != nil {
		return nil, err
	}
	if err := a.RequireWritable(ctx, n, domain.PermTenantsWrite); err != nil {
		return nil, err
	}
	want := int64(body["retention_days"].(float64))
	v, subs, err := a.retentionView(ctx, n)
	if err != nil {
		return nil, err
	}
	if len(subs) == 0 {
		return nil, problem.Conflict("retention.no_subscription", "the tenant has no live subscription")
	}
	if want > v["max_retention_days"].(int64) {
		return nil, problem.Validation("retention.above_plan", fmt.Sprintf("the plan allows at most %d days; upgrade the plan for longer retention", v["max_retention_days"]),
			problem.FieldError{Field: "retention_days", Message: "above plan limit"})
	}
	cur := v["retention_days"].(int64)
	if want < cur {
		if ok, _ := body["confirm_data_loss"].(bool); !ok {
			return nil, problem.Validation("retention.confirm_data_loss", fmt.Sprintf("lowering retention from %d to %d days deletes older footage at the next retention sweep; resend with confirm_data_loss=true", cur, want),
				problem.FieldError{Field: "confirm_data_loss", Message: "required when lowering retention"})
		}
	}
	if want != cur {
		err = a.Store.Tx(ctx, func(ctx context.Context) error {
			if _, err := a.Store.Update(ctx, tables.Subscriptions, ports.Query{TenantIDs: []string{n}, Filters: []ports.Filter{{Col: "status", Op: ports.OpIn, Val: liveSubStatuses}}},
				ports.Row{"retention_days": want}); err != nil {
				return a.StoreErr(err, "subscriptions")
			}
			return a.Audit(ctx, AuditEntry{TenantID: n, Action: "tenant.retention_tier", ResourceType: "tenants", ResourceID: n, Details: map[string]any{"from": cur, "to": want}})
		})
		if err != nil {
			return nil, err
		}
		a.ConfigChanged(ctx, n, "", "", "subscription", n, 0, "upsert")
	}
	out, _, err := a.retentionView(ctx, n)
	return out, err
}

// ---------------------------------------------------------------------------
// 10. integration run retry

// RetryIntegrationRun re-imports the retained source of a failed / partial
// run (POST /integration-runs/{id}/retry; integration:run, audited). Imports
// are idempotent upserts, so rows that succeeded before are not duplicated.
func (a *App) RetryIntegrationRun(ctx context.Context, reg *Registry, runID string) (ImportResult, error) {
	run, err := a.Get(ctx, reg.Get("integration-runs"), runID)
	if err != nil {
		return ImportResult{}, err
	}
	switch run.Str("status") {
	case "failed", "partial", "cancelled":
	default:
		return ImportResult{}, problem.Conflict("integration_run.not_retryable", "only failed, partial or cancelled runs can be retried (status "+run.Str("status")+")")
	}
	integ, err := a.loadIntegration(ctx, run.Str("integration_id"), domain.PermIntegrationsRun)
	if err != nil {
		return ImportResult{}, err
	}
	if err := a.RequireWritable(ctx, integ.Str("tenant_id"), domain.PermIntegrationsRun); err != nil {
		return ImportResult{}, err
	}
	key := run.Str("source_file_key")
	if key == "" || !strings.HasPrefix(key, integ.Str("tenant_id")+"/") {
		return ImportResult{}, problem.Conflict("integration_run.no_source", "the source of this run was not retained; upload the file again")
	}
	if a.Downloader == nil {
		return ImportResult{}, problem.Unavailable("import storage is not configured", nil)
	}
	data, err := a.Downloader.Download(ctx, "imports", key, 64<<20)
	if err != nil {
		if errors.Is(err, ports.ErrNotFound) {
			return ImportResult{}, problem.Conflict("integration_run.source_expired", "the retained source has expired; upload the file again")
		}
		return ImportResult{}, problem.Unavailable("import storage unavailable", err)
	}
	var recs []map[string]string
	if strings.HasSuffix(key, ".json") {
		var payload struct {
			Records []map[string]any `json:"records"`
		}
		if err := jsonUnmarshal(data, &payload); err != nil {
			return ImportResult{}, problem.Validation("integration_run.source", "retained source is not valid JSON")
		}
		recs = webhookRecords(payload.Records)
	} else if recs, err = a.parseCSV(data); err != nil {
		return ImportResult{}, err
	}
	return a.importRecords(ctx, integ, recs, importOpts{trigger: "manual", sourceKey: key, retryOf: run.Str("id")})
}

// ---------------------------------------------------------------------------
// 11. ops capacity (GPU, queue depth, DLQ) from Prometheus

type capQuery struct {
	name, promql string
}

var capacityQueries = []capQuery{
	{"gpu_util", `avg by (Hostname, gpu, modelName) (DCGM_FI_DEV_GPU_UTIL)`},
	{"gpu_mem_used", `max by (Hostname, gpu) (DCGM_FI_DEV_FB_USED)`},
	{"gpu_mem_free", `max by (Hostname, gpu) (DCGM_FI_DEV_FB_FREE)`},
	{"gpu_temp", `max by (Hostname, gpu) (DCGM_FI_DEV_GPU_TEMP)`},
	{"consumer_pending", `sum by (stream_name, consumer_name) (jetstream_consumer_num_pending)`},
	{"consumer_ack_pending", `sum by (stream_name, consumer_name) (jetstream_consumer_num_ack_pending)`},
	{"dlq_messages", `sum(jetstream_stream_total_messages{stream_name="WM_DLQ"})`},
}

// SystemCapacity aggregates GPU utilisation / memory (DCGM), NATS consumer
// backlog and DLQ size from Prometheus (GET /admin/system/capacity;
// platform:ops). Each panel degrades to status "unavailable" on its own.
func (a *App) SystemCapacity(ctx context.Context) (map[string]any, error) {
	if err := a.Require(ctx, domain.PermSystemAdmin, domain.Global()); err != nil {
		return nil, err
	}
	out := map[string]any{"at": a.Now().UTC(), "source": "prometheus"}
	if a.Prom == nil {
		out["status"] = "unavailable"
		out["reason"] = "WM_PROMETHEUS_URL is not configured"
		out["gpus"] = map[string]any{"status": "unavailable", "items": []any{}}
		out["queues"] = map[string]any{"status": "unavailable", "items": []any{}}
		out["dlq"] = map[string]any{"status": "unavailable", "messages": nil}
		return out, nil
	}
	qctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	type result struct {
		samples []ports.MetricSample
		err     error
	}
	res := make(map[string]result, len(capacityQueries))
	var mu sync.Mutex
	var wg sync.WaitGroup
	for _, q := range capacityQueries {
		wg.Add(1)
		go func(q capQuery) {
			defer wg.Done()
			s, err := a.Prom.Query(qctx, q.promql)
			mu.Lock()
			res[q.name] = result{s, err}
			mu.Unlock()
			outcome := "ok"
			if err != nil {
				outcome = "error"
			}
			a.Metrics.Upstream.WithLabelValues("prometheus", outcome).Inc()
		}(q)
	}
	wg.Wait()
	failed := 0
	for name, r := range res {
		if r.err != nil {
			failed++
			a.Log.WarnContext(ctx, "capacity query failed", "query", name, "err", r.err)
		}
	}
	// GPUs
	type gpuKey struct{ host, gpu string }
	gpus := map[gpuKey]map[string]any{}
	get := func(l map[string]string) map[string]any {
		k := gpuKey{orDefault(l["Hostname"], l["instance"]), l["gpu"]}
		g, ok := gpus[k]
		if !ok {
			g = map[string]any{"host": k.host, "gpu": k.gpu, "model": nil, "util_percent": nil, "mem_used_mib": nil, "mem_total_mib": nil, "temp_c": nil}
			gpus[k] = g
		}
		return g
	}
	for _, s := range res["gpu_util"].samples {
		g := get(s.Labels)
		g["util_percent"] = round1(s.Value)
		if m := s.Labels["modelName"]; m != "" {
			g["model"] = m
		}
	}
	used := map[gpuKey]float64{}
	for _, s := range res["gpu_mem_used"].samples {
		g := get(s.Labels)
		g["mem_used_mib"] = int64(s.Value)
		used[gpuKey{g["host"].(string), g["gpu"].(string)}] = s.Value
	}
	for _, s := range res["gpu_mem_free"].samples {
		g := get(s.Labels)
		g["mem_total_mib"] = int64(s.Value + used[gpuKey{g["host"].(string), g["gpu"].(string)}])
	}
	for _, s := range res["gpu_temp"].samples {
		get(s.Labels)["temp_c"] = round1(s.Value)
	}
	gpuItems := make([]map[string]any, 0, len(gpus))
	for _, g := range gpus {
		gpuItems = append(gpuItems, g)
	}
	sort.Slice(gpuItems, func(i, j int) bool {
		return fmt.Sprint(gpuItems[i]["host"], "/", gpuItems[i]["gpu"]) < fmt.Sprint(gpuItems[j]["host"], "/", gpuItems[j]["gpu"])
	})
	gpuStatus := "ok"
	if res["gpu_util"].err != nil {
		gpuStatus = "unavailable"
	} else if len(gpuItems) == 0 {
		gpuStatus = "no_data"
	}
	out["gpus"] = map[string]any{"status": gpuStatus, "items": gpuItems}
	// queues
	type qKey struct{ stream, consumer string }
	queues := map[qKey]map[string]any{}
	for _, s := range res["consumer_pending"].samples {
		k := qKey{s.Labels["stream_name"], s.Labels["consumer_name"]}
		queues[k] = map[string]any{"stream": k.stream, "consumer": k.consumer, "pending": int64(s.Value), "ack_pending": nil}
	}
	for _, s := range res["consumer_ack_pending"].samples {
		k := qKey{s.Labels["stream_name"], s.Labels["consumer_name"]}
		if q, ok := queues[k]; ok {
			q["ack_pending"] = int64(s.Value)
		}
	}
	qItems := make([]map[string]any, 0, len(queues))
	for _, q := range queues {
		qItems = append(qItems, q)
	}
	sort.Slice(qItems, func(i, j int) bool {
		pi, pj := qItems[i]["pending"].(int64), qItems[j]["pending"].(int64)
		if pi != pj {
			return pi > pj
		}
		return fmt.Sprint(qItems[i]["stream"], qItems[i]["consumer"]) < fmt.Sprint(qItems[j]["stream"], qItems[j]["consumer"])
	})
	qStatus := "ok"
	if res["consumer_pending"].err != nil {
		qStatus = "unavailable"
	} else if len(qItems) == 0 {
		qStatus = "no_data"
	}
	out["queues"] = map[string]any{"status": qStatus, "items": qItems}
	dlq := map[string]any{"status": "ok", "messages": nil}
	if r := res["dlq_messages"]; r.err != nil {
		dlq["status"] = "unavailable"
	} else if len(r.samples) == 0 {
		dlq["status"] = "no_data"
	} else {
		dlq["messages"] = int64(r.samples[0].Value)
	}
	out["dlq"] = dlq
	switch {
	case failed == len(capacityQueries):
		out["status"] = "unavailable"
		out["reason"] = "Prometheus did not answer"
	case failed > 0:
		out["status"] = "degraded"
	default:
		out["status"] = "ok"
	}
	return out, nil
}

func round1(f float64) float64 { return float64(int64(f*10+0.5)) / 10 }
