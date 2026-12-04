package app_test

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/watchman/gateway/internal/app"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
	"github.com/watchman/gateway/internal/testkit"
)

func inviteToken(t *testing.T, w *testkit.World) string {
	t.Helper()
	if len(w.IdP.Redirects) == 0 {
		t.Fatal("no invitation was sent")
	}
	link := w.IdP.Redirects[len(w.IdP.Redirects)-1]
	_, tok, ok := strings.Cut(link, "/invite/")
	if !ok || !strings.HasPrefix(link, "https://api.watchman.test/invite/") || tok == "" {
		t.Fatalf("invitation link %q", link)
	}
	return tok
}

// v1.2.2: an invited user can preview the invitation before accepting; the
// business and site are masked, the inviter shows by first name only.
func TestV122_PublicInvitationPreview(t *testing.T) {
	w := testkit.New(t)
	ctx := context.Background()
	m, err := w.App.Invite(w.Ctx(w.OwnerA), []byte(`{"full_name":"Selvi Raman","email":"selvi@example.in","role_key":"site_manager","scope_type":"site","site_id":"`+w.SiteA2+`","locale":"ta"}`))
	if err != nil {
		t.Fatal(err)
	}
	tok := inviteToken(t, w)
	out, err := w.App.PublicInvitation(ctx, tok)
	if err != nil {
		t.Fatal(err)
	}
	if out["state"] != "valid" || out["tenant_name_masked"] != "Ku***** Je******" || out["role_key"] != "site_manager" || out["scope_type"] != "site" ||
		out["site_name_masked"] != "My******" || out["inviter_first_name"] != "Owner" || out["locale"] != "ta" || out["billing_hold"] != false || out["vertical"] != "jewellery" {
		t.Fatalf("preview %+v", out)
	}
	raw, _ := json.Marshal(out)
	for _, leak := range []string{"Kumaran", "Mylapore", "selvi", w.OwnerA, w.TenantA} {
		if strings.Contains(string(raw), leak) {
			t.Fatalf("preview leaks %q: %s", leak, raw)
		}
	}
	// tampered or unknown tokens are indistinguishable
	for _, bad := range []string{tok + "x", "not-a-token", strings.Replace(tok, ".", "A.", 1)} {
		if _, err := w.App.PublicInvitation(ctx, bad); statusOf(err) != 404 {
			t.Fatalf("%q: %v", bad, err)
		}
	}
	// accepted once the invited user has signed in
	inv := w.Store.Rows("public.invitations")
	if len(inv) != 1 || inv[0].Str("membership_id") != m.Str("id") || inv[0].Str("token_hash") == "" || strings.Contains(inv[0].Str("token_hash"), ".") {
		t.Fatalf("invitation row %+v", inv)
	}
	w.Clock.Advance(8 * 24 * time.Hour)
	if out, _ := w.App.PublicInvitation(ctx, tok); out["state"] != "expired" {
		t.Fatalf("after 8 days: %+v", out)
	}
	if _, err := w.Store.Update(w.Sys(), tables.Profiles, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: inv[0].Str("user_id")}}},
		ports.Row{"last_seen_at": w.Clock.Now()}); err != nil {
		t.Fatal(err)
	}
	if out, _ := w.App.PublicInvitation(ctx, tok); out["state"] != "accepted" {
		t.Fatalf("after sign-in: %+v", out)
	}
	// revoking the granted role revokes the invitation
	if _, err := w.Store.Update(w.Sys(), tables.Memberships, ports.Query{TenantIDs: []string{w.TenantA}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: m.Str("id")}}},
		ports.Row{"revoked_at": w.Clock.Now()}); err != nil {
		t.Fatal(err)
	}
	if out, _ := w.App.PublicInvitation(ctx, tok); out["state"] != "revoked" {
		t.Fatalf("after revoke: %+v", out)
	}
	// an existing user is only granted the role: no invitation link
	before := len(w.IdP.Redirects)
	if _, err := w.App.Invite(w.Ctx(w.OwnerA), []byte(`{"full_name":"Viewer A","phone_e164":"+919800000013","role_key":"viewer","scope_type":"tenant"}`)); err != nil {
		t.Fatal(err)
	}
	if len(w.IdP.Redirects) != before || len(w.Store.Rows("public.invitations")) != 1 {
		t.Fatal("existing users must not get an invitation link")
	}
}

// v1.2.2: the signage QR page shows the notice details; a withdrawn notice
// still names the business; unknown codes are 404.
func TestV122_PublicSignage(t *testing.T) {
	w := testkit.New(t)
	ctx := context.Background()
	w.Insert(tables.PrivacyIntakeCodes, ports.Row{"tenant_id": w.TenantA, "site_id": w.SiteA1, "code": "abcdefgh23456712", "languages": []string{"ta", "en"},
		"grievance": map[string]any{"name": "Meena S", "phone": "+919840011223"}, "created_at": w.Clock.Now()})
	w.Insert(tables.CameraPrivacy, ports.Row{"camera_id": w.CamA1, "tenant_id": w.TenantA, "site_id": w.SiteA1, "purpose": map[string]any{"en": "Counter security", "ta": "கவுண்டர் பாதுகாப்பு"}})
	w.Insert(tables.CameraPrivacy, ports.Row{"camera_id": w.CamA2, "tenant_id": w.TenantA, "site_id": w.SiteA1, "purpose": map[string]any{"en": "Counter security", "ta": "கவுண்டர் பாதுகாப்பு"}})
	out, err := w.App.PublicSignage(ctx, "ABCDEFGH23456712")
	if err != nil {
		t.Fatal(err)
	}
	g := out["grievance"].(map[string]any)
	purposes := out["purposes"].([]any)
	if out["status"] != "active" || out["business_name"] != "Kumaran Jewellers" || out["site_name"] != "T. Nagar" || len(purposes) != 1 ||
		purposes[0].(map[string]any)["ta"] != "கவுண்டர் பாதுகாப்பு" || g["name"] != "Meena S" || g["phone"] != "+919840011223" || g["email"] != nil ||
		!slices.Equal(out["languages"].([]string), []string{"ta", "en"}) {
		t.Fatalf("signage %+v", out)
	}
	if _, err := w.App.PublicSignage(ctx, "zzzzzzzzzzzzzzzz"); statusOf(err) != 404 {
		t.Fatalf("unknown code: %v", err)
	}
	w.Insert(tables.PrivacyIntakeCodes, ports.Row{"tenant_id": w.TenantA, "site_id": w.SiteA2, "code": "oldoldoldoldold2", "revoked_at": w.Clock.Now(), "created_at": w.Clock.Now()})
	out, err = w.App.PublicSignage(ctx, "oldoldoldoldold2")
	if err != nil || out["status"] != "revoked" || out["business_name"] != "Kumaran Jewellers" || out["site_name"] != nil || len(out["purposes"].([]any)) != 0 {
		t.Fatalf("revoked: %v %+v", err, out)
	}
	// a revoked notice no longer takes requests
	if _, err := w.App.PublicPrivacyRequest(ctx, app.Req{Body: map[string]any{"code": "oldoldoldoldold2", "subject_type": "visitor", "request_type": "access", "name": "Ravi"}}); statusOf(err) != 404 {
		t.Fatalf("revoked intake: %v", err)
	}
}

// v1.2.2: withdraw_consent and the declared subject type are stored.
func TestV122_PublicPrivacyWithdrawConsent(t *testing.T) {
	w := testkit.New(t)
	w.Insert(tables.PrivacyIntakeCodes, ports.Row{"tenant_id": w.TenantA, "site_id": w.SiteA1, "code": "abcdefgh23456712"})
	out, err := w.App.PublicPrivacyRequest(context.Background(), app.Req{IP: "49.204.10.20", Body: map[string]any{"code": "ABCDEFGH23456712", "subject_type": "vendor",
		"request_type": "withdraw_consent", "name": "Ravi", "phone": "+919811111111", "details": "Please stop using my face for attendance"}})
	if err != nil {
		t.Fatal(err)
	}
	rows := w.Store.Rows("public.data_requests")
	if len(rows) != 1 || rows[0].Str("request_type") != "withdraw_consent" || rows[0].Str("declared_subject_type") != "vendor" || rows[0].Str("subject_type") != "contact" ||
		!strings.HasPrefix(out["reference"].(string), "DR-") {
		t.Fatalf("%+v %+v", out, rows)
	}
}

// v1.2.2: the shipment proof shows the seal number, the sharer (masked) and
// the custody trail with actors by role only.
func TestV122_PublicProofSealAndCustody(t *testing.T) {
	w := testkit.New(t)
	erp := w.Insert(tables.ErpRecords, ports.Row{"tenant_id": w.TenantB, "site_id": w.SiteB1, "record_type": "lr", "external_id": "LR-77", "seal_number": "SL-889911",
		"occurred_at": w.Clock.Now()})
	sh := w.Insert(tables.Shipments, ports.Row{"tenant_id": w.TenantB, "site_id": w.SiteB1, "lr_number": "LR-77", "dock": "D1", "direction": "load",
		"started_at": w.Clock.Now().Add(-time.Hour), "ended_at": w.Clock.Now(), "proof_status": "ready", "erp_record_id": erp.Str("id")})
	share, err := w.App.ShareShipmentProof(w.Ctx(w.OwnerB), app.Req{ID: sh.Str("id"), Body: map[string]any{"contact_name": "Ravi"}})
	if err != nil {
		t.Fatal(err)
	}
	tok := share["url"].(string)[strings.LastIndex(share["url"].(string), "/")+1:]
	out, err := w.App.PublicShipmentProof(context.Background(), tok, "49.204.10.20")
	if err != nil {
		t.Fatal(err)
	}
	if out["seal_number"] != "SL-889911" || out["shared_by_masked"] != "Ow*****" || out["sealed_at"] == nil {
		t.Fatalf("proof %+v", out)
	}
	custody := out["custody"].([]map[string]any)
	if len(custody) < 1 || custody[0]["action"] != "shipment.share" || custody[0]["actor_role"] != "tenant_owner" {
		t.Fatalf("custody %+v", custody)
	}
	raw, _ := json.Marshal(out)
	if strings.Contains(string(raw), w.OwnerB) || strings.Contains(string(raw), "Owner B") || strings.Contains(string(raw), "49.204") {
		t.Fatalf("proof leaks identities: %s", raw)
	}
}

// v1.2.2: public verification of a sealed pack carries the custody trail.
func TestV122_PublicVerifyCustody(t *testing.T) {
	w := testkit.New(t)
	sha := strings.Repeat("c", 64)
	pack := w.Insert(tables.EvidencePacks, ports.Row{"tenant_id": w.TenantA, "site_id": w.SiteA1, "title": "Counter theft", "status": "sealed", "manifest_sha256": sha,
		"sealed_at": w.Clock.Now(), "created_by": w.ManagerA1})
	for _, a := range []struct{ actor, typ, action string }{{w.ManagerA1, "user", "evidence_pack.create"}, {w.ManagerA1, "user", "evidence.seal"}, {"", "system", "evidence.pdf"}} {
		row := ports.Row{"id": ids.NewV4(), "tenant_id": w.TenantA, "actor_type": a.typ, "action": a.action, "resource_type": "evidence_packs", "resource_id": pack.Str("id"),
			"occurred_at": w.Clock.Now(), "actor_ip": "10.0.0.9"}
		if a.actor != "" {
			row["actor_id"] = a.actor
		}
		w.Insert(tables.AuditLogs, row)
		w.Clock.Advance(time.Minute)
	}
	out, err := w.App.PublicVerify(context.Background(), sha)
	if err != nil {
		t.Fatal(err)
	}
	custody := out["custody"].([]map[string]any)
	if out["match"] != true || len(custody) != 3 || custody[1]["actor_role"] != "site_manager" || custody[2]["actor_role"] != "system" {
		t.Fatalf("verify %+v", out)
	}
	raw, _ := json.Marshal(out)
	if strings.Contains(string(raw), w.ManagerA1) || strings.Contains(string(raw), "10.0.0.9") {
		t.Fatalf("verify leaks identities: %s", raw)
	}
	if out, _ := w.App.PublicVerify(context.Background(), strings.Repeat("d", 64)); out["match"] != false || len(out["custody"].([]map[string]any)) != 0 {
		t.Fatalf("unknown hash: %+v", out)
	}
}

// v1.2.2: one rejection-reason enum, in contracts/schemas/face.enrol.result.json.
func TestFaceReasonsMatchContract(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "contracts", "schemas", "face.enrol.result.json"))
	if err != nil {
		t.Fatal(err)
	}
	var s struct {
		Defs struct {
			Reason struct {
				Enum []string `json:"enum"`
			} `json:"rejection_reason"`
		} `json:"$defs"`
		Properties struct {
			Error struct {
				Enum []any `json:"enum"`
			} `json:"error"`
		} `json:"properties"`
	}
	if err := json.Unmarshal(raw, &s); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(s.Defs.Reason.Enum, app.FaceRejectionReasons) {
		t.Fatalf("gateway %v != contract %v", app.FaceRejectionReasons, s.Defs.Reason.Enum)
	}
	var errs []string
	for _, e := range s.Properties.Error.Enum {
		if v, ok := e.(string); ok {
			errs = append(errs, v)
		}
	}
	if !slices.Equal(errs, app.FaceEnrolJobErrors) {
		t.Fatalf("gateway %v != contract %v", app.FaceEnrolJobErrors, errs)
	}
}

// v1.2.2: GET /staff/{id}/face-templates/jobs/{job_id} passes the worker's
// reasons through by upload index (legacy names mapped to the contract).
func TestV122_FaceEnrolmentJobReasons(t *testing.T) {
	w := testkit.New(t)
	staff := w.Insert(tables.Staff, ports.Row{"tenant_id": w.TenantA, "site_id": w.SiteA1, "full_name": "Kavya", "employee_code": "E-7", "active": true})
	job := w.Insert(tables.FaceEnrolmentJobs, ports.Row{"tenant_id": w.TenantA, "site_id": w.SiteA1, "staff_id": staff.Str("id"), "status": "failed", "accepted": int64(4),
		"error": "no_usable_face", "created_at": w.Clock.Now(), "finished_at": w.Clock.Now(),
		"rejected": []any{
			map[string]any{"index": float64(4), "reason": "too_large"},
			map[string]any{"key": "0.jpg", "reason": "face_too_small"},
			map[string]any{"key": "1.png", "reason": "blurry"},
			map[string]any{"key": "2.jpg", "reason": "not_an_image"},
			map[string]any{"key": "3.jpg", "reason": "low_confidence"},
			map[string]any{"key": "evil", "reason": "no_face"},
		}})
	out, err := w.App.FaceEnrolmentJob(w.Ctx(w.ManagerA1), app.Req{SubID: staff.Str("id"), ID: job.Str("id")})
	if err != nil {
		t.Fatal(err)
	}
	got := map[int]string{}
	for _, r := range out["rejected"].([]map[string]any) {
		got[r["index"].(int)] = r["reason"].(string)
	}
	want := map[int]string{0: "face_too_small", 1: "blurry", 2: "unsupported_type", 3: "low_confidence", 4: "too_large"}
	if len(got) != len(want) || out["status"] != "failed" || out["error"] != "no_usable_face" {
		t.Fatalf("job %+v", out)
	}
	for k, v := range want {
		if got[k] != v {
			t.Fatalf("index %d: %q want %q (%+v)", k, got[k], v, out)
		}
	}
	// another tenant's owner cannot read it; a wrong staff id is 404
	if _, err := w.App.FaceEnrolmentJob(w.Ctx(w.OwnerB), app.Req{SubID: staff.Str("id"), ID: job.Str("id")}); statusOf(err) != 404 {
		t.Fatalf("cross-tenant: %v", err)
	}
	other := w.Insert(tables.Staff, ports.Row{"tenant_id": w.TenantA, "site_id": w.SiteA1, "full_name": "Arun", "employee_code": "E-8", "active": true})
	if _, err := w.App.FaceEnrolmentJob(w.Ctx(w.ManagerA1), app.Req{SubID: other.Str("id"), ID: job.Str("id")}); statusOf(err) != 404 {
		t.Fatalf("wrong staff: %v", err)
	}
}

// v1.2.2: POST /snoozes from web/mobile shares the WhatsApp snooze rules and
// is scoped like an acknowledgement.
func TestV122_CreateSnooze(t *testing.T) {
	w := testkit.New(t)
	ctx := w.Ctx(w.ManagerA1)
	out, err := w.App.CreateSnooze(ctx, app.Req{Body: map[string]any{"scope": "camera_rule", "camera_id": w.CamA1, "rule_id": "jewellery.counter.loiter", "minutes": float64(30), "channel": "mobile"}})
	if err != nil {
		t.Fatal(err)
	}
	ids, _ := out["snooze_ids"].([]string)
	if len(ids) != 1 || out["snooze_id"] != ids[0] {
		t.Fatalf("created %+v", out)
	}
	rows, _ := w.Store.Find(w.Ctx(w.SuperAdmin), tables.AlertSnoozes, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: ids[0]}}})
	if len(rows) != 1 || rows[0].Str("channel") != "mobile" || rows[0].Str("scope") != "camera_rule" || rows[0].Str("set_by") != w.ManagerA1 || rows[0]["action_id"] != nil {
		t.Fatalf("row %+v", rows)
	}
	list, err := w.App.ListSnoozes(ctx, app.Req{Q: map[string]string{}})
	if err != nil || len(list["items"].([]map[string]any)) != 1 {
		t.Fatalf("list %v %+v", err, list)
	}
	// life-safety rules are never snoozed
	if _, err := w.App.CreateSnooze(ctx, app.Req{Body: map[string]any{"scope": "camera_rule", "camera_id": w.CamA1, "rule_id": "panic", "minutes": float64(30)}}); statusOf(err) != 422 {
		t.Fatalf("life safety: %v", err)
	}
	// more than 7 days is refused
	if _, err := w.App.CreateSnooze(ctx, app.Req{Body: map[string]any{"scope": "camera", "camera_id": w.CamA1, "minutes": float64(8 * 24 * 60)}}); statusOf(err) != 422 {
		t.Fatalf("too long: %v", err)
	}
	// viewers may (they can acknowledge), but a rule snooze for the whole tenant needs alert:manage
	if _, err := w.App.CreateSnooze(w.Ctx(w.ViewerA), app.Req{Body: map[string]any{"scope": "camera", "camera_id": w.CamA1, "minutes": float64(30)}}); err != nil {
		t.Fatalf("viewer camera snooze: %v", err)
	}
	if _, err := w.App.CreateSnooze(w.Ctx(w.ViewerA), app.Req{Body: map[string]any{"scope": "rule", "rule_id": "jewellery.counter.loiter", "minutes": float64(30)}}); statusOf(err) != 403 {
		t.Fatalf("viewer tenant-wide rule snooze: %v", err)
	}
	// auditors cannot snooze; other tenants' cameras are invisible
	if _, err := w.App.CreateSnooze(w.Ctx(w.Auditor), app.Req{Body: map[string]any{"scope": "camera", "camera_id": w.CamA1, "minutes": float64(30)}}); statusOf(err) != 403 {
		t.Fatalf("viewer: %v", err)
	}
	if _, err := w.App.CreateSnooze(ctx, app.Req{Body: map[string]any{"scope": "camera", "camera_id": w.CamB1, "minutes": float64(30)}}); statusOf(err) != 404 {
		t.Fatalf("cross tenant: %v", err)
	}
}
