package httpapi_test

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"github.com/watchman/gateway/internal/adapters/httpapi"
	"github.com/watchman/gateway/internal/adapters/memory"
	"github.com/watchman/gateway/internal/adapters/streamgw"
	"github.com/watchman/gateway/internal/app"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/pdf"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
)

func mfa(t *testing.T, sub string) string {
	return token(t, sub, func(c jwt.MapClaims) { c["aal"] = "aal2" })
}

func auditActions(e *env) map[string]int {
	out := map[string]int{}
	for _, r := range e.w.Store.Rows("public.audit_logs") {
		out[r.Str("action")]++
	}
	return out
}

func storageOf(e *env) *memory.Storage { return e.w.App.Uploader.(*memory.Storage) }

// ---------------------------------------------------------------- 1. signed URLs

func TestPanel_SignedStorageURLEnforcesBucketPolicyAndTenantPrefix(t *testing.T) {
	e := v11Env(t)
	w := e.w
	owner, ownerB, viewer := mfa(t, w.OwnerA), mfa(t, w.OwnerB), mfa(t, w.ViewerA)
	clipKey := w.TenantA + "/" + w.SiteA1 + "/" + w.CamA1 + "/2026/12/01/clip.mp4"
	b := conforms(t, e.do(t, "GET", "/api/v1/storage/signed-url?bucket=clips&key="+clipKey, owner, ""), 200, httpapi.RespSignedObject)
	if !strings.Contains(b["url"].(string), "clips") || b["ttl_seconds"].(float64) != 300 {
		t.Fatalf("signed: %v", b)
	}
	if auditActions(e)["storage.signed_url"] != 1 {
		t.Fatal("signed URL grants must be audited")
	}
	for name, c := range map[string]struct {
		tok, q string
		want   int
	}{
		"other tenant":        {ownerB, "bucket=clips&key=" + clipKey, 403},
		"traversal":           {owner, "bucket=clips&key=" + w.TenantA + "/../" + w.TenantB + "/x.mp4", 422},
		"no tenant prefix":    {owner, "bucket=clips&key=site/x.mp4", 422},
		"unknown bucket":      {owner, "bucket=secrets&key=" + w.TenantA + "/x", 422},
		"missing key":         {owner, "bucket=clips", 422},
		"viewer invoices":     {viewer, "bucket=exports&key=" + w.TenantA + "/invoices/i/x.pdf", 403},
		"viewer foreign user": {viewer, "bucket=exports&key=" + w.TenantA + "/" + w.OwnerA + "/export.csv", 403},
	} {
		if rec := e.do(t, "GET", "/api/v1/storage/signed-url?"+c.q, c.tok, ""); rec.Code != c.want {
			t.Errorf("%s: got %d want %d: %s", name, rec.Code, c.want, rec.Body.String())
		}
	}
	// own export folder is readable by that user
	conforms(t, e.do(t, "GET", "/api/v1/storage/signed-url?bucket=exports&key="+w.TenantA+"/"+w.ViewerA+"/export.csv", viewer, ""), 200, httpapi.RespSignedObject)
	// site manager reads clips of own site only
	mgr := mfa(t, w.ManagerA1)
	conforms(t, e.do(t, "GET", "/api/v1/storage/signed-url?bucket=clips&key="+clipKey, mgr, ""), 200, httpapi.RespSignedObject)
	if rec := e.do(t, "GET", "/api/v1/storage/signed-url?bucket=clips&key="+w.TenantA+"/"+w.SiteA2+"/c/x.mp4", mgr, ""); rec.Code != 403 {
		t.Fatalf("other site: %d", rec.Code)
	}
}

func TestPanel_AlertSnapshotURL(t *testing.T) {
	e := v11Env(t)
	w := e.w
	mk := func(key string) string {
		id := ids.NewV7()
		row := ports.Row{"id": id, "tenant_id": w.TenantA, "site_id": w.SiteA1, "camera_id": w.CamA1, "rule_id": "jewellery.security.after_hours_intrusion",
			"severity": "critical", "status": "open", "dedupe_key": id, "title": map[string]any{"en": "x"}}
		if key != "" {
			row["snapshot_key"] = key
		}
		w.Insert(tables.Alerts, row)
		return id
	}
	good := mk(w.TenantA + "/" + w.SiteA1 + "/" + w.CamA1 + "/2026/12/01/ev.jpg")
	foreign := mk(w.TenantB + "/" + w.SiteB1 + "/x.jpg")
	none := mk("")
	owner := mfa(t, w.OwnerA)
	b := conforms(t, e.do(t, "GET", "/api/v1/alerts/"+good+"/snapshot-url", owner, ""), 200, httpapi.RespSignedObject)
	if b["bucket"] != "snapshots" {
		t.Fatal(b)
	}
	if rec := e.do(t, "GET", "/api/v1/alerts/"+foreign+"/snapshot-url", owner, ""); rec.Code != 404 {
		t.Fatalf("foreign-prefixed snapshot must not be signed: %d", rec.Code)
	}
	if rec := e.do(t, "GET", "/api/v1/alerts/"+none+"/snapshot-url", owner, ""); rec.Code != 404 {
		t.Fatalf("no snapshot: %d", rec.Code)
	}
	if rec := e.do(t, "GET", "/api/v1/alerts/"+good+"/snapshot-url", mfa(t, w.OwnerB), ""); rec.Code != 404 {
		t.Fatalf("other tenant: %d", rec.Code)
	}
	if auditActions(e)["alert.snapshot_viewed"] != 1 {
		t.Fatal("snapshot view must be audited")
	}
}

// ---------------------------------------------------------------- 2. PDFs

func issueInvoice(t *testing.T, e *env) string {
	t.Helper()
	sa := mfa(t, e.w.SuperAdmin)
	b := conforms(t, e.do(t, "POST", "/api/v1/invoices", sa, `{"tenant_id":"`+e.w.TenantA+`","period_start":"2026-12-01","period_end":"2026-12-31",
		"lines":[{"description":"Jewellery Secure — 16 cameras","sac_code":"998314","quantity":2,"unit_price_paise":900000}]}`), 201, httpapi.S{})
	id := b["id"].(string)
	if rec := e.do(t, "POST", "/api/v1/invoices/"+id+"/issue", sa, ""); rec.Code != 200 {
		t.Fatalf("issue: %d %s", rec.Code, rec.Body.String())
	}
	return id
}

func TestPanel_InvoicePDFIsGSTCompliantStoredAndIdempotent(t *testing.T) {
	e := v11Env(t)
	w := e.w
	sa := mfa(t, w.SuperAdmin)
	draft := conforms(t, e.do(t, "POST", "/api/v1/invoices", sa, `{"tenant_id":"`+w.TenantA+`","lines":[{"description":"x","quantity":1,"unit_price_paise":100}]}`), 201, httpapi.S{})
	if rec := e.do(t, "GET", "/api/v1/invoices/"+draft["id"].(string)+"/pdf", sa, ""); rec.Code != 409 {
		t.Fatalf("draft invoices have no tax invoice: %d", rec.Code)
	}
	id := issueInvoice(t, e)
	owner := mfa(t, w.OwnerA)
	b := conforms(t, e.do(t, "GET", "/api/v1/invoices/"+id+"/pdf", owner, ""), 200, httpapi.RespDocument)
	if b["cached"] != false || !strings.HasPrefix(b["storage_key"].(string), w.TenantA+"/invoices/"+id+"/") || b["bucket"] != "exports" {
		t.Fatalf("first render: %v", b)
	}
	data, ok := storageOf(e).Get("exports", b["storage_key"].(string))
	if !ok {
		t.Fatal("PDF not stored")
	}
	in, err := pdf.Inspect(data)
	if err != nil {
		t.Fatalf("PDF does not parse: %v", err)
	}
	inv := w.Store.Rows("public.invoices")
	var number string
	for _, r := range inv {
		if r.Str("id") == id {
			number = r.Str("number")
			if r.Str("pdf_sha256") != b["sha256"] {
				t.Fatal("sha256 must be recorded on the invoice")
			}
		}
	}
	// 2 × ₹9,000 = ₹18,000 taxable; intra-state (33 → 33): CGST 9% + SGST 9% = ₹1,620 each; total ₹21,240
	for _, want := range []string{"TAX INVOICE", number, "33AAACK1234A1Z5", "Kumaran Jewellers", "998314", "Tamil Nadu (33)", "CGST @ 9%", "SGST @ 9%",
		"1,620.00", "21,240.00", "Rupees Twenty One Thousand Two Hundred Forty Only", "Reverse charge"} {
		if !strings.Contains(in.Text, want) {
			t.Errorf("invoice PDF missing %q", want)
		}
	}
	again := conforms(t, e.do(t, "GET", "/api/v1/invoices/"+id+"/pdf", owner, ""), 200, httpapi.RespDocument)
	if again["cached"] != true || again["sha256"] != b["sha256"] || again["storage_key"] != b["storage_key"] {
		t.Fatalf("second call must reuse the stored PDF: %v", again)
	}
	if rec := e.do(t, "GET", "/api/v1/invoices/"+id+"/pdf", mfa(t, w.OwnerB), ""); rec.Code != 404 {
		t.Fatalf("other tenant: %d", rec.Code)
	}
	a := auditActions(e)
	if a["invoice.pdf_generated"] != 1 || a["invoice.pdf_downloaded"] != 2 {
		t.Fatalf("audit: %v", a)
	}
}

func TestPanel_EvidencePackPDF(t *testing.T) {
	e := v11Env(t)
	w := e.w
	clip := ids.NewV4()
	sha := strings.Repeat("ab", 32)
	from := w.Clock.Now().Add(-time.Hour)
	w.Insert(tables.Clips, ports.Row{"id": clip, "tenant_id": w.TenantA, "site_id": w.SiteA1, "camera_id": w.CamA1, "status": "ok", "sha256": sha, "size_bytes": int64(1024),
		"storage_key": w.TenantA + "/" + w.SiteA1 + "/" + w.CamA1 + "/c.mp4", "from_ts": from, "to_ts": from.Add(30 * time.Second)})
	owner := mfa(t, w.OwnerA)
	p := conforms(t, e.do(t, "POST", "/api/v1/evidence-packs", owner, `{"title":"Counter 1 tray incident","reason":"insurance claim","case_ref":"FIR-42/2026","site_id":"`+w.SiteA1+`","clip_ids":["`+clip+`"]}`), 201, httpapi.S{})
	pack := p["id"].(string)
	b := conforms(t, e.do(t, "GET", "/api/v1/evidence-packs/"+pack+"/download", owner, ""), 200, httpapi.RespDocument)
	if !strings.HasPrefix(b["storage_key"].(string), w.TenantA+"/"+w.SiteA1+"/evidence_packs/"+pack+"/") || b["bucket"] != "evidence" {
		t.Fatal(b)
	}
	data, _ := storageOf(e).Get("evidence", b["storage_key"].(string))
	in, err := pdf.Inspect(data)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"EVIDENCE PACK", "FIR-42/2026", p["manifest_sha256"].(string), p["signature"].(string), sha, clip, "Chain of custody", "evidence.seal"} {
		if !strings.Contains(strings.ReplaceAll(in.Text, "\n", ""), want) {
			t.Errorf("evidence PDF missing %q", want)
		}
	}
	if rec := e.do(t, "GET", "/api/v1/evidence-packs/"+pack+"/download", mfa(t, w.OwnerB), ""); rec.Code != 404 {
		t.Fatalf("other tenant: %d", rec.Code)
	}
	if again := conforms(t, e.do(t, "GET", "/api/v1/evidence-packs/"+pack+"/download", owner, ""), 200, httpapi.RespDocument); again["cached"] != true {
		t.Fatal("must be cached")
	}
}

func TestPanel_DPDPErasureCertificatePDF(t *testing.T) {
	e := v11Env(t)
	w := e.w
	id := ids.NewV4()
	now := w.Clock.Now()
	cert := map[string]any{"request_id": id, "tenant_id": w.TenantA, "subject_type": "visitor", "executed_at": now, "actions": map[string]any{"face_templates_deleted": 2, "events_anonymised": 14}}
	w.Insert(tables.DataRequests, ports.Row{"id": id, "tenant_id": w.TenantA, "request_type": "erasure", "status": "completed", "subject_type": "visitor", "subject_phone_e164": "+919812345678",
		"verified_at": now.Add(-time.Hour), "verification_method": "aadhaar seen", "completed_at": now, "certificate": cert, "certificate_sha256": strings.Repeat("cd", 32)})
	pending := ids.NewV4()
	w.Insert(tables.DataRequests, ports.Row{"id": pending, "tenant_id": w.TenantA, "request_type": "erasure", "status": "received", "subject_type": "visitor"})
	owner := mfa(t, w.OwnerA)
	if rec := e.do(t, "GET", "/api/v1/data-requests/"+pending+"/certificate", owner, ""); rec.Code != 409 {
		t.Fatalf("no certificate before execution: %d", rec.Code)
	}
	b := conforms(t, e.do(t, "GET", "/api/v1/data-requests/"+id+"/certificate", owner, ""), 200, httpapi.RespDocument)
	data, _ := storageOf(e).Get("exports", b["storage_key"].(string))
	in, err := pdf.Inspect(data)
	if err != nil {
		t.Fatal(err)
	}
	text := strings.ReplaceAll(in.Text, "\n", "")
	for _, want := range []string{"CERTIFICATE OF ERASURE", "Digital Personal Data Protection Act, 2023", id, strings.Repeat("cd", 32), "face templates deleted", "hmac-sha256:", "5678"} {
		if !strings.Contains(text, want) {
			t.Errorf("certificate missing %q", want)
		}
	}
	if strings.Contains(text, "9812345678") {
		t.Fatal("subject phone must be masked")
	}
	if rec := e.do(t, "GET", "/api/v1/data-requests/"+id+"/certificate", mfa(t, w.ViewerA), ""); rec.Code != 403 && rec.Code != 404 {
		t.Fatalf("viewer lacks data_request:read: %d", rec.Code)
	}
}

// ---------------------------------------------------------------- 3. reconnect

type fakeCameras struct {
	mu    sync.Mutex
	calls []string
	err   error
}

func (f *fakeCameras) Reconnect(_ context.Context, tenantID, cameraID string) (ports.ReconnectResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, tenantID+"/"+cameraID)
	if f.err != nil {
		return ports.ReconnectResult{}, f.err
	}
	return ports.ReconnectResult{CameraID: cameraID, Status: "reconnecting", Shard: 2}, nil
}

func TestPanel_CameraReconnectRBACRateLimitAndAudit(t *testing.T) {
	e := v11Env(t)
	w := e.w
	fc := &fakeCameras{}
	if rec := e.do(t, "POST", "/api/v1/cameras/"+w.CamA1+"/reconnect", mfa(t, w.OwnerA), ""); rec.Code != 503 {
		t.Fatalf("not configured: %d", rec.Code)
	}
	w.App.Cameras = fc
	if rec := e.do(t, "POST", "/api/v1/cameras/"+w.CamA1+"/reconnect", mfa(t, w.ViewerA), ""); rec.Code != 403 {
		t.Fatalf("viewer lacks camera:manage: %d", rec.Code)
	}
	if rec := e.do(t, "POST", "/api/v1/cameras/"+w.CamA1+"/reconnect", mfa(t, w.OwnerB), ""); rec.Code != 404 {
		t.Fatalf("other tenant: %d", rec.Code)
	}
	b := conforms(t, e.do(t, "POST", "/api/v1/cameras/"+w.CamA1+"/reconnect", mfa(t, w.TechA), ""), 202, httpapi.RespReconnect)
	if b["status"] != "reconnecting" || b["shard"].(float64) != 2 || len(fc.calls) != 1 || fc.calls[0] != w.TenantA+"/"+w.CamA1 {
		t.Fatalf("%v %v", b, fc.calls)
	}
	if rec := e.do(t, "POST", "/api/v1/cameras/"+w.CamA1+"/reconnect", mfa(t, w.OwnerA), ""); rec.Code != 429 {
		t.Fatalf("second reconnect within 30 s must be rate limited: %d", rec.Code)
	}
	fc.err = streamgw.ErrCameraNotLoaded
	if rec := e.do(t, "POST", "/api/v1/cameras/"+w.CamA2+"/reconnect", mfa(t, w.OwnerA), ""); rec.Code != 409 {
		t.Fatalf("not loaded: %d", rec.Code)
	}
	fc.err = errors.New("dial tcp: connection refused")
	if rec := e.do(t, "POST", "/api/v1/cameras/"+w.CamA3+"/reconnect", mfa(t, w.OwnerA), ""); rec.Code != 503 {
		t.Fatalf("upstream down: %d", rec.Code)
	}
	if auditActions(e)["camera.reconnect"] != 1 {
		t.Fatal("reconnect must be audited")
	}
}

// ---------------------------------------------------------------- 4. assistant history

func TestPanel_AssistantConversationHistory(t *testing.T) {
	e := v11Env(t)
	w := e.w
	conv, other := ids.NewV4(), ids.NewV4()
	now := w.Clock.Now()
	w.Insert(tables.Conversations, ports.Row{"id": conv, "tenant_id": w.TenantA, "user_id": w.OwnerA, "channel": "web", "locale": "en", "status": "open", "started_at": now.Add(-time.Hour), "last_message_at": now})
	w.Insert(tables.Conversations, ports.Row{"id": other, "tenant_id": w.TenantA, "user_id": w.ViewerA, "channel": "whatsapp", "locale": "ta", "status": "open", "started_at": now, "last_message_at": now})
	for i, m := range []ports.Row{
		{"role": "user", "content": "How many visitors today?"},
		{"role": "assistant", "content": "142 visitors.", "parts": []any{map[string]any{"type": "text", "text": "142 visitors."},
			map[string]any{"type": "image", "storage_key": w.TenantA + "/" + w.SiteA1 + "/s.jpg", "internal": "x"},
			map[string]any{"type": "video", "storage_key": w.TenantB + "/x/clip.mp4"}}},
		{"role": "assistant", "type": "tool_call", "content": "internal"},
		{"role": "user", "content": "secret", "redacted_at": now},
	} {
		m["id"], m["tenant_id"], m["conversation_id"], m["created_at"] = ids.NewV7(), w.TenantA, conv, now.Add(time.Duration(i)*time.Second)
		if m["type"] == nil {
			m["type"] = "text"
		}
		w.Insert(tables.ChatMessages, m)
	}
	owner := mfa(t, w.OwnerA)
	l := conforms(t, e.do(t, "GET", "/api/v1/assistant/conversations", owner, ""), 200, httpapi.RespConversations)
	if items := l["items"].([]any); len(items) != 1 || items[0].(map[string]any)["id"] != conv {
		t.Fatalf("mine: %v", l)
	}
	msgs := conforms(t, e.do(t, "GET", "/api/v1/assistant/conversations/"+conv+"/messages", owner, ""), 200, httpapi.RespConversationMessages)
	items := msgs["items"].([]any)
	if len(items) != 3 {
		t.Fatalf("tool calls must be hidden, redacted kept without content: %v", items)
	}
	parts := items[1].(map[string]any)["parts"].([]any)
	if len(parts) != 2 || strings.Contains(msgs2str(msgs), w.TenantB) || strings.Contains(msgs2str(msgs), "storage_key") {
		t.Fatalf("parts must be signed in-tenant only: %v", parts)
	}
	if items[2].(map[string]any)["content"] != nil {
		t.Fatal("redacted content must not be returned")
	}
	// tenant_admin has no conversation:read (privacy): own only
	if rec := e.do(t, "GET", "/api/v1/assistant/conversations?scope=tenant", mfa(t, w.AdminA), ""); rec.Code != 403 {
		t.Fatalf("tenant_admin scope=tenant: %d", rec.Code)
	}
	if rec := e.do(t, "GET", "/api/v1/assistant/conversations/"+conv+"/messages", mfa(t, w.ViewerA), ""); rec.Code != 404 {
		t.Fatalf("another user's conversation: %d", rec.Code)
	}
	// owner (conversation:read) sees the tenant's conversations, audited
	all := conforms(t, e.do(t, "GET", "/api/v1/assistant/conversations?scope=tenant", owner, ""), 200, httpapi.RespConversations)
	if len(all["items"].([]any)) != 2 {
		t.Fatalf("tenant scope: %v", all)
	}
	conforms(t, e.do(t, "GET", "/api/v1/assistant/conversations/"+other+"/messages", owner, ""), 200, httpapi.RespConversationMessages)
	a := auditActions(e)
	if a["conversation.list_viewed"] != 1 || a["conversation.viewed"] != 1 {
		t.Fatalf("sensitive access must be audited: %v", a)
	}
	if rec := e.do(t, "GET", "/api/v1/assistant/conversations/"+conv+"/messages", mfa(t, w.OwnerB), ""); rec.Code != 404 {
		t.Fatalf("other tenant: %d", rec.Code)
	}
}

func msgs2str(m map[string]any) string {
	var sb strings.Builder
	for _, it := range m["items"].([]any) {
		for _, p := range it.(map[string]any)["parts"].([]any) {
			for k, v := range p.(map[string]any) {
				sb.WriteString(k + "=" + strings.TrimSpace(strings.ReplaceAll(toS(v), "\n", "")) + ";")
			}
		}
	}
	return sb.String()
}

func toS(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	return ""
}

// ---------------------------------------------------------------- 5. dealer leads

func TestPanel_DealerLeadsCRUDScopedToDealer(t *testing.T) {
	e := v11Env(t)
	w := e.w
	da := mfa(t, w.DealerAdmin)
	l := conforms(t, e.do(t, "POST", "/api/v1/dealer-leads", da, `{"business_name":"Sri Murugan Jewellers","phone_e164":"+919876543210","city":"Madurai","est_cameras":16}`), 201, httpapi.RespDealerLead)
	if l["dealer_id"] != w.DealerID || l["status"] != "new" {
		t.Fatalf("lead: %v", l)
	}
	id := l["id"].(string)
	if rec := e.do(t, "POST", "/api/v1/dealer-leads", da, `{"business_name":"No contact"}`); rec.Code != 422 {
		t.Fatalf("contact required: %d", rec.Code)
	}
	if rec := e.do(t, "POST", "/api/v1/dealer-leads", da, `{"business_name":"Elsewhere","email":"a@b.in","dealer_id":"`+ids.NewV4()+`"}`); rec.Code != 403 {
		t.Fatalf("other dealer: %d", rec.Code)
	}
	if rec := e.do(t, "PATCH", "/api/v1/dealer-leads/"+id, da, `{"status":"lost"}`); rec.Code != 422 {
		t.Fatalf("lost needs reason: %d", rec.Code)
	}
	if rec := e.do(t, "PATCH", "/api/v1/dealer-leads/"+id, da, `{"converted_tenant_id":"`+w.TenantB+`","status":"won"}`); rec.Code != 422 {
		t.Fatalf("conversion to unlinked tenant: %d", rec.Code)
	}
	u := conforms(t, e.do(t, "PATCH", "/api/v1/dealer-leads/"+id, da, `{"status":"won","converted_tenant_id":"`+w.TenantA+`"}`), 200, httpapi.RespDealerLead)
	if u["status"] != "won" {
		t.Fatal(u)
	}
	list := conforms(t, e.do(t, "GET", "/api/v1/dealer-leads", da, ""), 200, httpapi.RespDealerLeads)
	if len(list["items"].([]any)) != 1 {
		t.Fatal(list)
	}
	if rec := e.do(t, "GET", "/api/v1/dealer-leads", mfa(t, w.OwnerA), ""); rec.Code != 403 {
		t.Fatalf("tenant owner: %d", rec.Code)
	}
	if rec := e.do(t, "GET", "/api/v1/dealer-leads/"+id, mfa(t, w.OwnerA), ""); rec.Code != 403 {
		t.Fatalf("tenant owner get: %d", rec.Code)
	}
	all := conforms(t, e.do(t, "GET", "/api/v1/dealer-leads", mfa(t, w.SuperAdmin), ""), 200, httpapi.RespDealerLeads)
	if len(all["items"].([]any)) != 1 {
		t.Fatal(all)
	}
	if rec := e.do(t, "DELETE", "/api/v1/dealer-leads/"+id, da, ""); rec.Code != 204 {
		t.Fatalf("delete: %d", rec.Code)
	}
	if rec := e.do(t, "GET", "/api/v1/dealer-leads/"+id, da, ""); rec.Code != 404 {
		t.Fatalf("deleted lead: %d", rec.Code)
	}
	a := auditActions(e)
	if a["dealer_lead.create"] != 1 || a["dealer_lead.update"] != 1 || a["dealer_lead.delete"] != 1 {
		t.Fatalf("audit: %v", a)
	}
}

// ---------------------------------------------------------------- 6. provider test

type fakeProviders struct{ got []string }

func (f *fakeProviders) TestProvider(_ context.Context, provider, capability, model string) (map[string]any, error) {
	f.got = append(f.got, provider+"|"+capability+"|"+model)
	if provider == "bedrock" {
		return map[string]any{"provider": provider, "ok": false, "error": "auth failed: invalid credentials"}, nil
	}
	return map[string]any{"provider": provider, "ok": true, "latency_ms": 321.0, "model": "gemini-2.5-flash"}, nil
}

func TestPanel_AIProviderTestStaffOnly(t *testing.T) {
	e := v11Env(t)
	w := e.w
	fp := &fakeProviders{}
	sa := mfa(t, w.SuperAdmin)
	if rec := e.do(t, "POST", "/api/v1/admin/ai-providers/vertex-gemini/test", sa, ""); rec.Code != 503 {
		t.Fatalf("not configured: %d", rec.Code)
	}
	w.App.AIProviders = fp
	b := conforms(t, e.do(t, "POST", "/api/v1/admin/ai-providers/vertex-gemini/test", sa, `{"capability":"chat"}`), 200, httpapi.RespProviderTest)
	if b["ok"] != true || b["latency_ms"].(float64) != 321 || fp.got[0] != "vertex-gemini|chat|" {
		t.Fatal(b, fp.got)
	}
	bad := conforms(t, e.do(t, "POST", "/api/v1/admin/ai-providers/bedrock/test", sa, ""), 200, httpapi.RespProviderTest)
	if bad["ok"] != false || !strings.Contains(bad["error"].(string), "auth failed") {
		t.Fatal(bad)
	}
	for _, u := range []string{w.OwnerA, w.Support} {
		if rec := e.do(t, "POST", "/api/v1/admin/ai-providers/vertex-gemini/test", mfa(t, u), ""); rec.Code != 403 {
			t.Fatalf("%s: %d", u, rec.Code)
		}
	}
	if rec := e.do(t, "POST", "/api/v1/admin/ai-providers/Bad%20Name/test", sa, ""); rec.Code != 422 {
		t.Fatalf("invalid provider: %d", rec.Code)
	}
	if auditActions(e)["ai_provider.test"] != 2 {
		t.Fatal("provider tests must be audited")
	}
}

// ---------------------------------------------------------------- 7. manual payment

func TestPanel_ManualInvoicePayment(t *testing.T) {
	e := v11Env(t)
	w := e.w
	id := issueInvoice(t, e) // total ₹21,240
	sa := mfa(t, w.SuperAdmin)
	if rec := e.do(t, "POST", "/api/v1/invoices/"+id+"/payments", mfa(t, w.OwnerA), `{"method":"upi","reference":"UTR1","amount_paise":100,"paid_at":"2026-12-01T10:00:00Z"}`); rec.Code != 403 {
		t.Fatalf("tenant owner cannot record payments: %d", rec.Code)
	}
	if rec := e.do(t, "POST", "/api/v1/invoices/"+id+"/payments", sa, `{"method":"upi","reference":"UTR1","amount_paise":99999999,"paid_at":"2026-12-01T10:00:00Z"}`); rec.Code != 422 {
		t.Fatalf("overpayment: %d", rec.Code)
	}
	if rec := e.do(t, "POST", "/api/v1/invoices/"+id+"/payments", sa, `{"method":"upi","reference":"UTR1","amount_paise":100,"paid_at":"2027-12-01T10:00:00Z"}`); rec.Code != 422 {
		t.Fatalf("future payment: %d", rec.Code)
	}
	if rec := e.do(t, "POST", "/api/v1/invoices/"+id+"/payments", sa, `{"method":"bitcoin","reference":"x","amount_paise":100,"paid_at":"2026-12-01T10:00:00Z"}`); rec.Code != 422 {
		t.Fatalf("method: %d", rec.Code)
	}
	b := conforms(t, e.do(t, "POST", "/api/v1/invoices/"+id+"/payments", sa, `{"method":"cash","reference":"RCPT-001","amount_paise":1000000,"paid_at":"2026-12-01T10:00:00Z","note":"collected at store"}`), 201, httpapi.RespManualPayment)
	if b["invoice"].(map[string]any)["status"] != "partially_paid" || b["payment"].(map[string]any)["provider"] != "manual" {
		t.Fatal(b)
	}
	if rec := e.do(t, "POST", "/api/v1/invoices/"+id+"/payments", sa, `{"method":"cash","reference":"rcpt-001","amount_paise":100,"paid_at":"2026-12-01T10:00:00Z"}`); rec.Code != 409 {
		t.Fatalf("duplicate reference: %d", rec.Code)
	}
	b = conforms(t, e.do(t, "POST", "/api/v1/invoices/"+id+"/payments", sa, `{"method":"neft","reference":"HDFC/N123","amount_paise":1124000,"paid_at":"2026-12-01T11:00:00Z"}`), 201, httpapi.RespManualPayment)
	if inv := b["invoice"].(map[string]any); inv["status"] != "paid" || inv["amount_paid_paise"].(float64) != 2124000 {
		t.Fatal(inv)
	}
	if rec := e.do(t, "POST", "/api/v1/invoices/"+id+"/payments", sa, `{"method":"cash","reference":"late","amount_paise":1,"paid_at":"2026-12-01T10:00:00Z"}`); rec.Code != 409 {
		t.Fatalf("paid invoice: %d", rec.Code)
	}
	if auditActions(e)["payment.manual_recorded"] != 2 {
		t.Fatal("audit")
	}
}

// ---------------------------------------------------------------- 8. tenant status

func TestPanel_TenantStatusSuperAdminOnly(t *testing.T) {
	e := v11Env(t)
	w := e.w
	sa := mfa(t, w.SuperAdmin)
	for _, u := range []string{w.OwnerA, w.Support} {
		if rec := e.do(t, "PATCH", "/api/v1/tenants/"+w.TenantA+"/status", mfa(t, u), `{"status":"suspended","reason":"chargeback"}`); rec.Code != 403 {
			t.Fatalf("%s: %d", u, rec.Code)
		}
	}
	if rec := e.do(t, "PATCH", "/api/v1/tenants/"+w.TenantA+"/status", sa, `{"status":"suspended"}`); rec.Code != 422 {
		t.Fatalf("reason required: %d", rec.Code)
	}
	w.Bus.Reset()
	b := conforms(t, e.do(t, "PATCH", "/api/v1/tenants/"+w.TenantA+"/status", sa, `{"status":"suspended","reason":"chargeback dispute"}`), 200, httpapi.RespTenant)
	if b["status"] != "paused" || b["status_override"] != true || b["status_reason"] != "chargeback dispute" {
		t.Fatal(b)
	}
	msgs := w.Bus.BySubjectPrefix("wm.cmd.config.changed." + w.TenantA)
	if len(msgs) != 1 || msgs[0].Payload["kind"] != "subscription" {
		t.Fatalf("config.changed: %v", msgs)
	}
	// the P11 sweep must not undo a manual suspension
	if _, err := w.App.SweepBilling(context.Background()); err != nil {
		t.Fatal(err)
	}
	for _, r := range w.Store.Rows("public.tenants") {
		if r.Str("id") == w.TenantA && r.Str("status") != "paused" {
			t.Fatalf("sweep reverted manual status: %s", r.Str("status"))
		}
	}
	// read-only tenants cannot change configuration
	if rec := e.do(t, "PATCH", "/api/v1/tenants/"+w.TenantA+"/status", sa, `{"status":"read_only","reason":"audit"}`); rec.Code != 200 {
		t.Fatal(rec.Code)
	}
	if rec := e.do(t, "PATCH", "/api/v1/cameras/"+w.CamA1, mfa(t, w.OwnerA), `{"name":"Renamed"}`); rec.Code != 402 {
		t.Fatalf("read-only tenant mutation: %d", rec.Code)
	}
	b = conforms(t, e.do(t, "PATCH", "/api/v1/tenants/"+w.TenantA+"/status", sa, `{"status":"active","reason":"resolved"}`), 200, httpapi.RespTenant)
	if b["status"] != "active" || b["status_override"] != false {
		t.Fatal(b)
	}
	b = conforms(t, e.do(t, "PATCH", "/api/v1/tenants/"+w.TenantA+"/status", sa, `{"status":"closed","reason":"customer left"}`), 200, httpapi.RespTenant)
	if b["status"] != "cancelled" {
		t.Fatal(b)
	}
	if rec := e.do(t, "PATCH", "/api/v1/tenants/"+w.TenantA+"/status", sa, `{"status":"read_only","reason":"x y z"}`); rec.Code != 409 {
		t.Fatalf("closed tenant can only be reactivated: %d", rec.Code)
	}
	n := 0
	for _, r := range w.Store.Rows("public.notifications_inbox") {
		if r.Str("tenant_id") == w.TenantA && r.Str("kind") == "billing" {
			n++
		}
	}
	if n == 0 || auditActions(e)["tenant.status_changed"] != 4 {
		t.Fatalf("owners notified (%d) and audited (%v)", n, auditActions(e))
	}
}

// ---------------------------------------------------------------- 9. retention

func TestPanel_PlanRetentionAndTenantRetentionTier(t *testing.T) {
	e := v11Env(t)
	w := e.w
	sa := mfa(t, w.SuperAdmin)
	plan := ids.NewV4()
	w.Insert(tables.Plans, ports.Row{"id": plan, "code": "jewel_secure", "vertical": "jewellery", "kind": "base", "name": map[string]any{"en": "Jewellery Secure"},
		"price_paise": int64(900000), "billing_period": "month", "retention_days": int64(30)})
	w.Insert(tables.Subscriptions, ports.Row{"tenant_id": w.TenantA, "plan_id": plan, "status": "active", "retention_days": int64(30),
		"current_period_start": w.Clock.Now(), "current_period_end": w.Clock.Now().AddDate(0, 1, 0)})
	owner := mfa(t, w.OwnerA)
	v := conforms(t, e.do(t, "GET", "/api/v1/tenants/"+w.TenantA+"/retention", owner, ""), 200, httpapi.RespRetention)
	if v["max_retention_days"].(float64) != 30 || len(v["options"].([]any)) != 1 {
		t.Fatal(v)
	}
	if rec := e.do(t, "PUT", "/api/v1/tenants/"+w.TenantA+"/retention", owner, `{"retention_days":90}`); rec.Code != 422 {
		t.Fatalf("above plan: %d", rec.Code)
	}
	if rec := e.do(t, "PATCH", "/api/v1/plans/"+plan, owner, `{"retention_days":90}`); rec.Code != 403 {
		t.Fatalf("plan edits are platform-only: %d", rec.Code)
	}
	if rec := e.do(t, "PATCH", "/api/v1/plans/"+plan, sa, `{"retention_days":90}`); rec.Code != 200 {
		t.Fatalf("plan retention: %d %s", rec.Code, rec.Body.String())
	}
	if rec := e.do(t, "PUT", "/api/v1/tenants/"+w.TenantA+"/retention", mfa(t, w.AdminA), `{"retention_days":90}`); rec.Code != 403 {
		t.Fatalf("tenant_admin cannot choose the tier: %d", rec.Code)
	}
	v = conforms(t, e.do(t, "PUT", "/api/v1/tenants/"+w.TenantA+"/retention", owner, `{"retention_days":90}`), 200, httpapi.RespRetention)
	if v["retention_days"].(float64) != 90 {
		t.Fatal(v)
	}
	if rec := e.do(t, "PUT", "/api/v1/tenants/"+w.TenantA+"/retention", owner, `{"retention_days":30}`); rec.Code != 422 {
		t.Fatalf("lowering needs confirmation: %d", rec.Code)
	}
	conforms(t, e.do(t, "PUT", "/api/v1/tenants/"+w.TenantA+"/retention", owner, `{"retention_days":30,"confirm_data_loss":true}`), 200, httpapi.RespRetention)
	if rec := e.do(t, "POST", "/api/v1/retention-policies", owner, `{"data_class":"clips","retention_days":3650}`); rec.Code != 403 {
		t.Fatalf("raw retention policies stay platform-only: %d", rec.Code)
	}
	if auditActions(e)["tenant.retention_tier"] != 2 {
		t.Fatal("audit")
	}
}

// ---------------------------------------------------------------- 10. integration retry

func TestPanel_IntegrationRunRetry(t *testing.T) {
	e := v11Env(t)
	w := e.w
	w.App.Downloader = storageOf(e)
	owner := mfa(t, w.OwnerA)
	in := conforms(t, e.do(t, "POST", "/api/v1/integrations", owner, `{"kind":"csv_import","name":"Tally bills","field_mapping":{"bill_no":"external_id","date":"occurred_at"}}`), 201, httpapi.S{})
	csv := "bill_no,date,amount\nB1,2026-12-01T10:00:00Z,100\n,not-a-date,5\n"
	rec := doRaw(e, "POST", "/api/v1/integrations/"+in["id"].(string)+"/upload", owner, "text/csv", []byte(csv))
	if rec.Code != 200 {
		t.Fatalf("upload: %d %s", rec.Code, rec.Body.String())
	}
	var run ports.Row
	for _, r := range w.Store.Rows("public.integration_runs") {
		run = r
	}
	if run.Str("status") != "partial" || run.Str("source_file_key") == "" || !strings.HasPrefix(run.Str("source_file_key"), w.TenantA+"/") {
		t.Fatalf("run: %v", run)
	}
	list := conforms(t, e.do(t, "GET", "/api/v1/integration-runs?integration_id="+in["id"].(string), owner, ""), 200, httpapi.S{})
	if len(list["items"].([]any)) != 1 {
		t.Fatal(list)
	}
	if rec := e.do(t, "POST", "/api/v1/integration-runs/"+run.Str("id")+"/retry", mfa(t, w.ViewerA), ""); rec.Code != 403 && rec.Code != 404 {
		t.Fatalf("viewer: %d", rec.Code)
	}
	r := conforms(t, e.do(t, "POST", "/api/v1/integration-runs/"+run.Str("id")+"/retry", owner, ""), 201, httpapi.RespImport)
	if r["rows_read"].(float64) != 2 {
		t.Fatal(r)
	}
	var retried ports.Row
	for _, x := range w.Store.Rows("public.integration_runs") {
		if x.Str("id") == r["run_id"] {
			retried = x
		}
	}
	if retried.Str("retry_of") != run.Str("id") || retried.Str("trigger") != "manual" {
		t.Fatalf("retry run: %v", retried)
	}
	// a succeeded run is not retryable
	ok := ids.NewV4()
	w.Insert(tables.IntegrationRuns, ports.Row{"id": ok, "tenant_id": w.TenantA, "integration_id": in["id"], "status": "succeeded", "trigger": "upload"})
	if rec := e.do(t, "POST", "/api/v1/integration-runs/"+ok+"/retry", owner, ""); rec.Code != 409 {
		t.Fatalf("succeeded run: %d", rec.Code)
	}
	if rec := e.do(t, "POST", "/api/v1/integration-runs/"+run.Str("id")+"/retry", mfa(t, w.OwnerB), ""); rec.Code != 404 {
		t.Fatalf("other tenant: %d", rec.Code)
	}
}

// ---------------------------------------------------------------- 11. capacity

type fakeProm struct {
	fail map[string]bool
}

func (f fakeProm) Query(ctx context.Context, q string) ([]ports.MetricSample, error) {
	for k := range f.fail {
		if strings.Contains(q, k) {
			return nil, errors.New("prometheus timeout")
		}
	}
	switch {
	case strings.Contains(q, "GPU_UTIL"):
		return []ports.MetricSample{{Labels: map[string]string{"Hostname": "gpu-1", "gpu": "0", "modelName": "NVIDIA L4"}, Value: 71.26}}, nil
	case strings.Contains(q, "FB_USED"):
		return []ports.MetricSample{{Labels: map[string]string{"Hostname": "gpu-1", "gpu": "0"}, Value: 9000}}, nil
	case strings.Contains(q, "FB_FREE"):
		return []ports.MetricSample{{Labels: map[string]string{"Hostname": "gpu-1", "gpu": "0"}, Value: 14034}}, nil
	case strings.Contains(q, "GPU_TEMP"):
		return []ports.MetricSample{{Labels: map[string]string{"Hostname": "gpu-1", "gpu": "0"}, Value: 63}}, nil
	case strings.Contains(q, "consumer_num_pending"):
		return []ports.MetricSample{{Labels: map[string]string{"stream_name": "WM_EVENTS", "consumer_name": "gateway-events"}, Value: 12}}, nil
	case strings.Contains(q, "ack_pending"):
		return []ports.MetricSample{{Labels: map[string]string{"stream_name": "WM_EVENTS", "consumer_name": "gateway-events"}, Value: 3}}, nil
	case strings.Contains(q, "WM_DLQ"):
		return []ports.MetricSample{{Labels: map[string]string{}, Value: 4}}, nil
	}
	return nil, nil
}

func TestPanel_SystemCapacityFromPrometheus(t *testing.T) {
	e := v11Env(t)
	w := e.w
	sa := mfa(t, w.SuperAdmin)
	b := conforms(t, e.do(t, "GET", "/api/v1/admin/system/capacity", sa, ""), 200, httpapi.RespCapacity)
	if b["status"] != "unavailable" {
		t.Fatal(b)
	}
	if rec := e.do(t, "GET", "/api/v1/admin/system/capacity", mfa(t, w.OwnerA), ""); rec.Code != 403 {
		t.Fatalf("tenant owner: %d", rec.Code)
	}
	w.App.Prom = fakeProm{}
	b = conforms(t, e.do(t, "GET", "/api/v1/admin/system/capacity", sa, ""), 200, httpapi.RespCapacity)
	g := b["gpus"].(map[string]any)["items"].([]any)[0].(map[string]any)
	if b["status"] != "ok" || g["util_percent"].(float64) != 71.3 || g["mem_total_mib"].(float64) != 23034 || g["model"] != "NVIDIA L4" {
		t.Fatal(b)
	}
	if q := b["queues"].(map[string]any)["items"].([]any)[0].(map[string]any); q["pending"].(float64) != 12 || q["ack_pending"].(float64) != 3 {
		t.Fatal(q)
	}
	if b["dlq"].(map[string]any)["messages"].(float64) != 4 {
		t.Fatal(b["dlq"])
	}
	w.App.Prom = fakeProm{fail: map[string]bool{"DCGM": true}}
	b = conforms(t, e.do(t, "GET", "/api/v1/admin/system/capacity", sa, ""), 200, httpapi.RespCapacity)
	if b["status"] != "degraded" || b["gpus"].(map[string]any)["status"] != "unavailable" || b["queues"].(map[string]any)["status"] != "ok" {
		t.Fatal(b)
	}
	w.App.Prom = fakeProm{fail: map[string]bool{"DCGM": true, "jetstream": true}}
	b = conforms(t, e.do(t, "GET", "/api/v1/admin/system/capacity", sa, ""), 200, httpapi.RespCapacity)
	if b["status"] != "unavailable" {
		t.Fatal(b)
	}
}

var _ = app.StorageURLTTL
