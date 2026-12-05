package app

import (
	"context"
	"sort"
	"strings"
	"time"

	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
)

// Contract v1.2.2: public link completion. Invitation previews, the signage
// notice behind the DPDP intake QR code, and the custody trail on public
// verification / shipment proof. Every public answer masks people: names are
// reduced to a first name or "Ab******", actors are shown by role only, and
// unknown, tampered or revoked tokens are indistinguishable (404).

// InviteTTL is how long an invitation link can be redeemed.
const InviteTTL = 7 * 24 * time.Hour

type pendingInvite struct {
	ID       string
	TenantID string
	Token    string
	Exp      time.Time
}

func (a *App) newPendingInvite(tenantID string) *pendingInvite {
	id := ids.NewV4()
	exp := a.Now().Add(InviteTTL).UTC().Truncate(time.Second)
	return &pendingInvite{ID: id, TenantID: tenantID, Token: a.signToken("invite", tenantID, id, exp), Exp: exp}
}

func (a *App) storePendingInvite(ctx context.Context, inv *pendingInvite, userID, membershipID, roleKey, scope, siteID, locale string) error {
	row := ports.Row{"id": inv.ID, "tenant_id": inv.TenantID, "user_id": userID, "role_key": roleKey, "scope_type": scope,
		"token_hash": tokenHash(inv.Token), "expires_at": inv.Exp}
	if membershipID != "" {
		row["membership_id"] = membershipID
	}
	if scope == "site" && siteID != "" {
		row["site_id"] = siteID
	}
	if locale == "en" || locale == "ta" {
		row["locale"] = locale
	}
	optUser(row, "invited_by", ctx)
	if _, _, err := a.Store.Insert(ctx, tables.Invitations, row, ports.InsertOpts{}); err != nil {
		return a.StoreErr(err, "invitation")
	}
	return nil
}

// firstName is the first word of a person's name ("" when unknown).
func firstName(full string) string {
	f := strings.Fields(full)
	if len(f) == 0 {
		return ""
	}
	r := []rune(f[0])
	if len(r) > 40 {
		r = r[:40]
	}
	return string(r)
}

// maskBusiness masks every word of a business name ("Lakshmi Jewellers" ->
// "La***** Je******"), keeping enough for the invitee to recognise it.
func maskBusiness(s string) string {
	words := strings.Fields(s)
	if len(words) == 0 {
		return "***"
	}
	out := make([]string, 0, len(words))
	for _, w := range words {
		out = append(out, maskName(w))
	}
	return strings.Join(out, " ")
}

func (a *App) findOne(ctx context.Context, t *ports.Table, q ports.Query) ports.Row {
	q.Limit = 1
	rows, err := a.Store.Find(ctx, t, q)
	if err != nil || len(rows) == 0 {
		return nil
	}
	return rows[0]
}

// PublicInvitation is GET /public/invitations/{token}: what the invitee sees
// before accepting (masked business name, role, inviter's first name, state).
func (a *App) PublicInvitation(ctx context.Context, token string) (map[string]any, error) {
	ctx = WithPrincipal(ctx, SystemPrincipal())
	tenantID, invID, _, err := a.parseToken("invite", token)
	if err != nil {
		return nil, problem.NotFound("invitation")
	}
	inv := a.findOne(ctx, tables.Invitations, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{
		{Col: "id", Op: ports.OpEq, Val: invID}, {Col: "token_hash", Op: ports.OpEq, Val: tokenHash(token)}}})
	if inv == nil {
		return nil, problem.NotFound("invitation")
	}
	tenant := a.findOne(ctx, tables.Tenants, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: tenantID}}})
	if tenant == nil || tenant["deleted_at"] != nil {
		return nil, problem.NotFound("invitation")
	}
	now := a.Now()
	state := "valid"
	revoked := inv["revoked_at"] != nil
	if !revoked {
		mid := inv.Str("membership_id")
		ms := a.findOne(ctx, tables.Memberships, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: mid}}})
		revoked = mid == "" || ms == nil || ms["revoked_at"] != nil || (ms.Time("expires_at") != nil && !now.Before(*ms.Time("expires_at")))
	}
	user := a.findOne(ctx, tables.Profiles, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: inv.Str("user_id")}}})
	created := inv.Time("created_at")
	accepted := inv["accepted_at"] != nil || (user != nil && user.Time("last_seen_at") != nil && created != nil && user.Time("last_seen_at").After(*created))
	switch {
	case revoked:
		state = "revoked"
	case accepted:
		state = "accepted"
	case inv.Time("expires_at") == nil || !now.Before(*inv.Time("expires_at")):
		state = "expired"
	}
	inviter := ""
	if by := inv.Str("invited_by"); by != "" {
		if p := a.findOne(ctx, tables.Profiles, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: by}}}); p != nil {
			if p.Bool("is_platform_staff") {
				inviter = "WatchMAN"
			} else {
				inviter = firstName(p.Str("full_name"))
			}
		}
	}
	var site any
	if sid := inv.Str("site_id"); sid != "" {
		if s := a.findOne(ctx, tables.Sites, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: sid}}}); s != nil {
			site = maskBusiness(s.Str("name"))
		}
	}
	status := tenant.Str("status")
	locale := any(nil)
	if l := inv.Str("locale"); l != "" {
		locale = l
	} else if l := tenant.Str("default_locale"); l != "" {
		locale = l
	}
	return map[string]any{
		"state": state, "tenant_name_masked": maskBusiness(tenant.Str("name")), "vertical": nilIfEmpty(tenant.Str("vertical")),
		"billing_hold": status == "read_only" || status == "paused", "role_key": inv.Str("role_key"), "scope_type": inv.Str("scope_type"),
		"site_name_masked": site, "inviter_first_name": nilIfEmpty(inviter), "expires_at": inv["expires_at"], "locale": locale,
	}, nil
}

// PublicSignage is GET /public/signage/{code}: the DPDP CCTV notice behind
// the QR code (business, site, purposes, retention, grievance contact). A
// withdrawn notice keeps answering with status "revoked" and the business
// name only, so the visitor still knows whom to contact.
func (a *App) PublicSignage(ctx context.Context, code string) (map[string]any, error) {
	ctx = WithPrincipal(ctx, SystemPrincipal())
	code = strings.ToLower(strings.TrimSpace(code))
	if len(code) < 4 || len(code) > 64 {
		return nil, problem.NotFound("privacy notice")
	}
	c := a.findOne(ctx, tables.PrivacyIntakeCodes, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "code", Op: ports.OpEq, Val: code}}})
	if c == nil {
		return nil, problem.NotFound("privacy notice")
	}
	tenantID, siteID := c.Str("tenant_id"), c.Str("site_id")
	tenant := a.findOne(ctx, tables.Tenants, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: tenantID}}})
	if tenant == nil || tenant["deleted_at"] != nil {
		return nil, problem.NotFound("privacy notice")
	}
	business := orDefault(tenant.Str("legal_name"), tenant.Str("name"))
	out := map[string]any{"code": c.Str("code"), "status": "active", "business_name": business, "site_name": nil, "purposes": []any{},
		"retention_days": nil, "grievance": map[string]any{"name": nil, "phone": nil, "email": nil}, "languages": []string{}, "generated_at": c["created_at"]}
	if c["revoked_at"] != nil {
		out["status"] = "revoked"
		return out, nil
	}
	if s := a.findOne(ctx, tables.Sites, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: siteID}}}); s != nil {
		out["site_name"] = s.Str("name")
	}
	purposes := []any{}
	seen := map[string]bool{}
	privs, err := a.Store.Find(ctx, tables.CameraPrivacy, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "site_id", Op: ports.OpEq, Val: siteID}}, Limit: 200})
	if err != nil {
		return nil, a.StoreErr(err, "privacy notice")
	}
	for _, p := range privs {
		m := p.Map("purpose")
		en, _ := m["en"].(string)
		if en == "" || seen[en] {
			continue
		}
		seen[en] = true
		ta, _ := m["ta"].(string)
		purposes = append(purposes, i18n(en, orDefault(ta, en)))
	}
	sort.SliceStable(purposes, func(i, j int) bool {
		return purposes[i].(map[string]any)["en"].(string) < purposes[j].(map[string]any)["en"].(string)
	})
	if len(purposes) == 0 {
		purposes = append(purposes, i18n("Security and safety of people and property; theft and fire prevention", "மக்கள் மற்றும் சொத்துகளின் பாதுகாப்பு; திருட்டு மற்றும் தீ தடுப்பு"))
	}
	out["purposes"] = purposes
	if ret, _, err := a.retentionView(ctx, tenantID); err == nil {
		out["retention_days"] = ret["retention_days"]
	}
	g := c.Map("grievance")
	str := func(k string) any {
		if v, ok := g[k].(string); ok && v != "" {
			return v
		}
		return nil
	}
	out["grievance"] = map[string]any{"name": str("name"), "phone": str("phone"), "email": str("email")}
	langs := c.Strings("languages")
	if len(langs) == 0 {
		langs = []string{"ta", "en"}
	}
	out["languages"] = langs
	return out, nil
}

// custodyTrail is the audit trail of a resource for a public page: when,
// what, and the actor's role (never a name, id or IP).
func (a *App) custodyTrail(ctx context.Context, tenantID string, resourceIDs ...string) []map[string]any {
	out := []map[string]any{}
	if tenantID == "" || len(resourceIDs) == 0 {
		return out
	}
	rows, err := a.Store.Find(ctx, tables.AuditLogs, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "resource_id", Op: ports.OpIn, Val: resourceIDs}},
		OrderBy: []ports.Order{{Col: "occurred_at"}, {Col: "id"}}, Limit: 50})
	if err != nil {
		return out
	}
	roles := map[string]string{}
	role := func(r ports.Row) string {
		if r.Str("actor_type") != "user" || r.Str("actor_id") == "" {
			return "system"
		}
		id := r.Str("actor_id")
		if v, ok := roles[id]; ok {
			return v
		}
		v := "member"
		if p := a.findOne(ctx, tables.Profiles, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: id}}}); p != nil && p.Bool("is_platform_staff") {
			v = "watchman_staff"
		} else if ms, err := a.Store.Find(ctx, tables.Memberships, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "user_id", Op: ports.OpEq, Val: id},
			{Col: "revoked_at", Op: ports.OpIsNull}}, Limit: 5}); err == nil && len(ms) > 0 {
			if rr := a.findOne(ctx, tables.Roles, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: ms[0].Str("role_id")}}}); rr != nil && rr.Str("key") != "" {
				v = rr.Str("key")
			}
		}
		roles[id] = v
		return v
	}
	for _, r := range rows {
		out = append(out, map[string]any{"at": r["occurred_at"], "action": r.Str("action"), "actor_role": role(r)})
	}
	return out
}
