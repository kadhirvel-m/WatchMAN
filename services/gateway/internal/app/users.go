package app

import (
	"context"
	"strings"
	"time"

	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/logx"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/schema"
	"github.com/watchman/gateway/internal/tables"
)

// ---------------------------------------------------------------------------
// Tenants

// TenantCreateSchema validates POST /tenants.
var TenantCreateSchema = schema.Obj(schema.S{
	"slug": schema.Pattern(`^[a-z0-9][a-z0-9-]{1,62}$`), "name": schema.StrMin(2, 200), "legal_name": schema.Str(200),
	"vertical": schema.Enum("jewellery", "logistics", "both"), "timezone": schema.Pattern(`^[A-Za-z_]+(/[A-Za-z0-9_+-]+)*$`),
	"default_locale": schema.Enum("en", "ta"), "gstin": schema.Pattern(`^[0-3][0-9][A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$`),
	"billing_email": schema.Email(), "billing_address": schema.OpenObj(), "state_code": schema.Pattern(`^[0-9]{2}$`),
	"dealer_id": schema.UUID(), "shadow_days": schema.Int(0, 60),
	"owner": schema.Obj(schema.S{"email": schema.Email(), "phone_e164": schema.Phone(), "full_name": schema.StrMin(1, 200)}, "full_name"),
}, "slug", "name", "vertical")

// TenantUpdateSchema validates PATCH /tenants/{id}.
var TenantUpdateSchema = schema.Partial(schema.Obj(schema.S{
	"name": schema.StrMin(2, 200), "legal_name": schema.Str(200), "timezone": schema.Pattern(`^[A-Za-z_]+(/[A-Za-z0-9_+-]+)*$`),
	"default_locale": schema.Enum("en", "ta"), "gstin": schema.Nullable(schema.Pattern(`^[0-3][0-9][A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$`)),
	"billing_email": schema.Email(), "billing_address": schema.OpenObj(), "state_code": schema.Pattern(`^[0-9]{2}$`), "settings": schema.OpenObj(),
}))

var tenantCreateV = schema.MustCompile(TenantCreateSchema)

// CreateTenant onboards a customer (platform staff or dealer with
// dealer:manage_tenants), links the dealer and invites the owner.
func (a *App) CreateTenant(ctx context.Context, raw []byte) (ports.Row, error) {
	body, err := tenantCreateV.ValidateJSON(raw)
	if err != nil {
		return nil, err
	}
	dealerID, _ := body["dealer_id"].(string)
	p := PrincipalFrom(ctx)
	if !p.Can(domain.PermTenantsCreate, domain.Global(), a.Now()) {
		return nil, problem.Forbidden("missing permission " + domain.PermTenantsCreate)
	}
	if g, ok := body["gstin"].(string); ok && !domain.GSTINValid(g) {
		return nil, problem.Validation("tenant.invalid_gstin", "GSTIN checksum is invalid", problem.FieldError{Field: "gstin", Message: "invalid checksum"})
	}
	now := a.Now()
	row := ports.Row{"id": ids.NewV4(), "status": "onboarding"}
	for _, k := range []string{"slug", "name", "legal_name", "vertical", "timezone", "default_locale", "gstin", "billing_email", "billing_address", "state_code"} {
		if v, ok := body[k]; ok {
			row[k] = v
		}
	}
	if row["state_code"] == nil {
		if g, ok := body["gstin"].(string); ok {
			row["state_code"] = domain.StateFromGSTIN(g)
		}
	}
	shadow := 14
	if d, ok := body["shadow_days"].(float64); ok {
		shadow = int(d)
	}
	if shadow > 0 {
		row["shadow_mode_until"] = now.Add(time.Duration(shadow) * 24 * time.Hour)
	}
	var saved ports.Row
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		var err error
		if saved, _, err = a.Store.Insert(ctx, tables.Tenants, row, ports.InsertOpts{}); err != nil {
			return a.StoreErr(err, "tenant")
		}
		if dealerID != "" {
			if _, _, err := a.Store.Insert(ctx, tables.DealerTenants, ports.Row{"dealer_id": strings.ToLower(dealerID), "tenant_id": row["id"]}, ports.InsertOpts{}); err != nil {
				return a.StoreErr(err, "dealer link")
			}
		}
		if err := a.Audit(ctx, AuditEntry{TenantID: row.Str("id"), Action: "tenant.create", ResourceType: "tenants", ResourceID: row.Str("id"), Details: map[string]any{"dealer_id": dealerID}}); err != nil {
			return err
		}
		if owner, ok := body["owner"].(map[string]any); ok {
			_, err := a.invite(ctx, row.Str("id"), owner, "tenant_owner", "tenant", "")
			return err
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return saved, nil
}

// ---------------------------------------------------------------------------
// Invitations and memberships

// InviteSchema validates POST /invitations.
var InviteSchema = schema.Obj(schema.S{"tenant_id": schema.UUID(), "email": schema.Email(), "phone_e164": schema.Phone(), "full_name": schema.StrMin(1, 200),
	"role_key": schema.Pattern(`^[a-z][a-z0-9_]{1,62}$`), "scope_type": schema.Enum("tenant", "site"), "site_id": schema.UUID(),
	"locale": schema.Enum("en", "ta")}, "full_name", "role_key", "scope_type")

var inviteV = schema.MustCompile(InviteSchema)

// Invite invites a user (email and/or phone) and grants a role.
func (a *App) Invite(ctx context.Context, raw []byte) (ports.Row, error) {
	body, err := inviteV.ValidateJSON(raw)
	if err != nil {
		return nil, err
	}
	if body["email"] == nil && body["phone_e164"] == nil {
		return nil, problem.Validation("invite.contact_required", "email or phone_e164 is required")
	}
	tenantID, err := a.resolveTenant(ctx, domain.PermUsersWrite, body)
	if err != nil {
		return nil, err
	}
	siteID, _ := body["site_id"].(string)
	siteID = strings.ToLower(siteID)
	if body["scope_type"] == "site" && siteID == "" {
		return nil, problem.Validation("invite.site_required", "site scope needs site_id", problem.FieldError{Field: "site_id", Message: "required"})
	}
	if err := a.Require(ctx, domain.PermUsersWrite, domain.Target{TenantID: tenantID, SiteID: siteID}); err != nil {
		return nil, err
	}
	var out ports.Row
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		var err error
		out, err = a.invite(ctx, tenantID, body, body["role_key"].(string), body["scope_type"].(string), siteID)
		return err
	})
	return out, err
}

func (a *App) invite(ctx context.Context, tenantID string, who map[string]any, roleKey, scope, siteID string) (ports.Row, error) {
	if a.IdP == nil {
		return nil, problem.Unavailable("identity provider not configured", nil)
	}
	email, _ := who["email"].(string)
	phone, _ := who["phone_e164"].(string)
	name, _ := who["full_name"].(string)
	email = strings.ToLower(email)
	userID := ""
	for col, v := range map[string]string{"email": email, "phone_e164": phone} {
		if v == "" || userID != "" {
			continue
		}
		rows, err := a.Store.Find(ctx, tables.Profiles, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: col, Op: ports.OpEq, Val: v}}, Limit: 1})
		if err != nil {
			return nil, a.StoreErr(err, "profile")
		}
		if len(rows) == 1 {
			userID = rows[0].Str("id") // existing user: just grant the role
		}
	}
	// New users get a previewable invitation link (GET /public/invitations/{token});
	// existing users are only granted the role.
	var inv *pendingInvite
	if userID == "" {
		inv = a.newPendingInvite(tenantID)
		var err error
		if userID, err = a.IdP.InviteUser(ctx, email, phone, name, a.publicURL("/invite/"+inv.Token)); err != nil {
			return nil, problem.Unavailable("could not invite user", err)
		}
	}
	// profile row is created by the auth trigger; make sure it exists (memory/dev)
	if n, err := a.Store.Count(ctx, tables.Profiles, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: userID}}}); err == nil && n == 0 {
		pr := ports.Row{"id": userID, "full_name": name}
		if email != "" {
			pr["email"] = strings.ToLower(email)
		}
		if phone != "" {
			pr["phone_e164"] = phone
		}
		if l, ok := who["locale"].(string); ok {
			pr["locale"] = l
		}
		if _, _, err := a.Store.Insert(ctx, tables.Profiles, pr, ports.InsertOpts{DoNothing: true}); err != nil {
			return nil, a.StoreErr(err, "profile")
		}
	}
	m := map[string]any{"user_id": userID, "role_key": roleKey, "scope_type": scope, "tenant_id": tenantID}
	if siteID != "" {
		m["site_id"] = siteID
	}
	row, err := a.grant(ctx, m)
	if err != nil {
		return nil, err
	}
	if inv != nil {
		locale, _ := who["locale"].(string)
		if err := a.storePendingInvite(ctx, inv, userID, row.Str("id"), roleKey, scope, siteID, locale); err != nil {
			return nil, err
		}
	}
	logx.From(ctx).InfoContext(ctx, "user invited", "tenant_id", tenantID, "user_id", userID, "role", roleKey, "phone", logx.MaskPhone(phone))
	return row, nil
}

// MembershipSchema validates POST /memberships.
var MembershipSchema = schema.Obj(schema.S{"user_id": schema.UUID(), "role_id": schema.UUID(), "role_key": schema.Pattern(`^[a-z][a-z0-9_]{1,62}$`),
	"scope_type": schema.Enum("global", "dealer", "tenant", "site"), "dealer_id": schema.UUID(), "tenant_id": schema.UUID(), "site_id": schema.UUID(),
	"expires_at": schema.Time()}, "user_id", "scope_type")

var membershipV = schema.MustCompile(MembershipSchema)

// Grant creates a membership (role at scope) with privilege-escalation checks.
func (a *App) Grant(ctx context.Context, raw []byte) (ports.Row, error) {
	body, err := membershipV.ValidateJSON(raw)
	if err != nil {
		return nil, err
	}
	var out ports.Row
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		var err error
		out, err = a.grant(ctx, body)
		return err
	})
	return out, err
}

func (a *App) grant(ctx context.Context, body map[string]any) (ports.Row, error) {
	p := PrincipalFrom(ctx)
	scope, _ := body["scope_type"].(string)
	tenantID, _ := body["tenant_id"].(string)
	siteID, _ := body["site_id"].(string)
	dealerID, _ := body["dealer_id"].(string)
	tenantID, siteID, dealerID = strings.ToLower(tenantID), strings.ToLower(siteID), strings.ToLower(dealerID)
	target := domain.Target{TenantID: tenantID, SiteID: siteID, DealerID: dealerID}
	switch scope {
	case "global":
		target = domain.Global()
		tenantID, siteID, dealerID = "", "", ""
	case "dealer":
		if dealerID == "" {
			return nil, problem.Validation("membership.scope", "dealer scope needs dealer_id")
		}
		tenantID, siteID = "", ""
		target = domain.Target{DealerID: dealerID}
	case "tenant":
		if tenantID == "" {
			return nil, problem.Validation("membership.scope", "tenant scope needs tenant_id")
		}
		siteID, dealerID = "", ""
	case "site":
		if tenantID == "" || siteID == "" {
			return nil, problem.Validation("membership.scope", "site scope needs tenant_id and site_id")
		}
		dealerID = ""
	}
	if err := a.Require(ctx, domain.PermUsersWrite, target); err != nil {
		return nil, err
	}
	rq := ports.Query{AllTenants: true, Limit: 1}
	if id, ok := body["role_id"].(string); ok {
		rq.Filters = []ports.Filter{{Col: "id", Op: ports.OpEq, Val: strings.ToLower(id)}}
	} else if key, ok := body["role_key"].(string); ok {
		rq.Filters = []ports.Filter{{Col: "key", Op: ports.OpEq, Val: key}}
		rq.Limit = 10
	} else {
		return nil, problem.Validation("membership.role_required", "role_id or role_key is required")
	}
	roles, err := a.Store.Find(ctx, tables.Roles, rq)
	if err != nil {
		return nil, a.StoreErr(err, "role")
	}
	var role ports.Row
	for _, r := range roles {
		if r["tenant_id"] == nil || r.Str("tenant_id") == tenantID {
			if role == nil || r["tenant_id"] != nil { // prefer tenant custom role with same key
				role = r
			}
		}
	}
	if role == nil {
		return nil, problem.Validation("membership.unknown_role", "role not found for this tenant", problem.FieldError{Field: "role_key", Message: "not found"})
	}
	if !contains(role.Strings("allowed_scopes"), scope) {
		return nil, problem.Validation("membership.scope_not_allowed", "role cannot be granted at "+scope+" scope")
	}
	// privilege escalation guard: the granter must hold every permission of the role at the target.
	rps, err := a.Store.Find(ctx, tables.RolePermissions, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "role_id", Op: ports.OpEq, Val: role.Str("id")}}})
	if err != nil {
		return nil, a.StoreErr(err, "role permissions")
	}
	now := a.Now()
	for _, rp := range rps {
		if !p.Can(rp.Str("permission_key"), target, now) {
			return nil, problem.Forbidden("cannot grant a role with permissions you do not hold (" + rp.Str("permission_key") + ")")
		}
	}
	if role["tenant_id"] == nil && len(rps) == 0 {
		if def, ok := domain.SystemRoles[role.Str("key")]; ok {
			for perm := range def {
				if !p.Can(perm, target, now) {
					return nil, problem.Forbidden("cannot grant a role with permissions you do not hold (" + perm + ")")
				}
			}
		}
	}
	row := ports.Row{"id": ids.NewV4(), "user_id": strings.ToLower(body["user_id"].(string)), "role_id": role.Str("id"), "scope_type": scope}
	if tenantID != "" {
		row["tenant_id"] = tenantID
	}
	if siteID != "" {
		row["site_id"] = siteID
	}
	if dealerID != "" {
		row["dealer_id"] = dealerID
	}
	if p.UserID != "" {
		row["granted_by"] = p.UserID
	}
	if e, ok := body["expires_at"].(string); ok {
		t, _ := time.Parse(time.RFC3339Nano, e)
		row["expires_at"] = t.UTC()
	}
	if tenantID != "" && siteID != "" {
		if n, err := a.Store.Count(ctx, tables.Sites, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: siteID}}}); err != nil || n == 0 {
			return nil, problem.Validation("membership.site", "site does not belong to tenant", problem.FieldError{Field: "site_id", Message: "not in tenant"})
		}
	}
	saved, _, err := a.Store.Insert(ctx, tables.Memberships, row, ports.InsertOpts{})
	if err != nil {
		return nil, a.StoreErr(err, "membership")
	}
	return saved, a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: siteID, Action: "membership.grant", ResourceType: "memberships", ResourceID: row.Str("id"),
		Details: map[string]any{"role": role.Str("key"), "scope": scope, "user_id": row["user_id"]}})
}

// RevokeMembership revokes a membership.
func (a *App) RevokeMembership(ctx context.Context, id string) error {
	n, err := ids.Normalize(id)
	if err != nil {
		return problem.NotFound("membership")
	}
	rows, err := a.Store.Find(ctx, tables.Memberships, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: n}, {Col: "revoked_at", Op: ports.OpIsNull}}, Limit: 1})
	if err != nil {
		return a.StoreErr(err, "membership")
	}
	if len(rows) == 0 {
		return problem.NotFound("membership")
	}
	m := rows[0]
	target := domain.Target{TenantID: m.Str("tenant_id"), SiteID: m.Str("site_id"), DealerID: m.Str("dealer_id")}
	p := PrincipalFrom(ctx)
	if !p.Can(domain.PermUsersRead, target, a.Now()) {
		return problem.NotFound("membership")
	}
	if err := a.Require(ctx, domain.PermUsersWrite, target); err != nil {
		return err
	}
	if m.Str("user_id") == p.UserID {
		return problem.Validation("membership.self_revoke", "you cannot revoke your own membership")
	}
	return a.Store.Tx(ctx, func(ctx context.Context) error {
		if _, err := a.Store.Update(ctx, tables.Memberships, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: n}}}, ports.Row{"revoked_at": a.Now()}); err != nil {
			return a.StoreErr(err, "membership")
		}
		return a.Audit(ctx, AuditEntry{TenantID: m.Str("tenant_id"), SiteID: m.Str("site_id"), Action: "membership.revoke", ResourceType: "memberships", ResourceID: n})
	})
}

// ListMembers lists memberships of a tenant with masked profile contact data
// (full phone only with pii:read, audited).
func (a *App) ListMembers(ctx context.Context, tenantID string) ([]ports.Row, error) {
	q, err := a.ScopeQuery(ctx, domain.PermUsersRead, tenantID)
	if err != nil {
		return nil, err
	}
	q.Filters = append(q.Filters, ports.Filter{Col: "revoked_at", Op: ports.OpIsNull})
	q.Limit = 1000
	ms, err := a.Store.Find(ctx, tables.Memberships, q)
	if err != nil {
		return nil, a.StoreErr(err, "memberships")
	}
	var uids, rids []string
	for _, m := range ms {
		uids = append(uids, m.Str("user_id"))
		rids = append(rids, m.Str("role_id"))
	}
	profs := map[string]ports.Row{}
	roles := map[string]string{}
	if len(uids) > 0 {
		ps, err := a.Store.Find(ctx, tables.Profiles, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpIn, Val: uids}}})
		if err != nil {
			return nil, a.StoreErr(err, "profiles")
		}
		for _, p := range ps {
			profs[p.Str("id")] = p
		}
		rs, err := a.Store.Find(ctx, tables.Roles, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpIn, Val: rids}}})
		if err != nil {
			return nil, a.StoreErr(err, "roles")
		}
		for _, r := range rs {
			roles[r.Str("id")] = r.Str("key")
		}
	}
	p := PrincipalFrom(ctx)
	out := make([]ports.Row, 0, len(ms))
	for _, m := range ms {
		pr := profs[m.Str("user_id")]
		phone := pr.Str("phone_e164")
		if phone != "" && !p.Can(domain.PermPIIRead, domain.Target{TenantID: m.Str("tenant_id")}, a.Now()) {
			phone = logx.MaskPhone(phone)
		}
		out = append(out, ports.Row{"membership_id": m.Str("id"), "user_id": m.Str("user_id"), "role_key": roles[m.Str("role_id")], "scope_type": m.Str("scope_type"),
			"tenant_id": m["tenant_id"], "site_id": m["site_id"], "expires_at": m["expires_at"], "full_name": pr["full_name"], "email": pr["email"],
			"phone_e164": phone, "locale": pr["locale"], "whatsapp_opted_out": pr["whatsapp_opted_out_at"] != nil, "phone_invalid": pr["phone_invalid_at"] != nil})
	}
	return out, nil
}

// ---------------------------------------------------------------------------
// Custom roles

// RoleSchema validates POST /roles and PATCH /roles/{id}.
var RoleSchema = schema.Obj(schema.S{"tenant_id": schema.UUID(), "key": schema.Pattern(`^[a-z][a-z0-9_]{1,62}$`), "name": schema.StrMin(1, 100), "description": schema.Str(500),
	"allowed_scopes": schema.S{"type": "array", "items": schema.Enum("tenant", "site"), "minItems": 1, "maxItems": 2, "uniqueItems": true},
	"permissions":    schema.S{"type": "array", "items": schema.Pattern(`^[a-z_]+:[a-z_]+$`), "minItems": 1, "maxItems": 128, "uniqueItems": true}},
	"key", "name", "allowed_scopes", "permissions")

// RoleUpdateSchema validates PATCH /roles/{id}.
var RoleUpdateSchema = schema.Partial(schema.Obj(schema.S{"name": schema.StrMin(1, 100), "description": schema.Str(500),
	"permissions": schema.S{"type": "array", "items": schema.Pattern(`^[a-z_]+:[a-z_]+$`), "minItems": 1, "maxItems": 128, "uniqueItems": true}}))

var roleV, roleUpdV = schema.MustCompile(RoleSchema), schema.MustCompile(RoleUpdateSchema)

func (a *App) checkGrantablePerms(ctx context.Context, tenantID string, perms []any) ([]string, error) {
	p := PrincipalFrom(ctx)
	out := make([]string, 0, len(perms))
	for _, x := range perms {
		k := x.(string)
		if !domain.KnownPermission(k) || domain.PlatformOnly(k) {
			return nil, problem.Validation("role.invalid_permission", "unknown or platform-only permission "+k, problem.FieldError{Field: "permissions", Message: k})
		}
		if !p.Can(k, domain.Target{TenantID: tenantID}, a.Now()) {
			return nil, problem.Forbidden("cannot add a permission you do not hold: " + k)
		}
		out = append(out, k)
	}
	return out, nil
}

// CreateRole creates a tenant custom role.
func (a *App) CreateRole(ctx context.Context, raw []byte) (ports.Row, error) {
	body, err := roleV.ValidateJSON(raw)
	if err != nil {
		return nil, err
	}
	tenantID, err := a.resolveTenant(ctx, domain.PermRolesWrite, body)
	if err != nil {
		return nil, err
	}
	if err := a.Require(ctx, domain.PermRolesWrite, domain.Target{TenantID: tenantID}); err != nil {
		return nil, err
	}
	if _, isSystem := domain.SystemRoles[body["key"].(string)]; isSystem {
		return nil, problem.Conflict("role.reserved_key", "role key is reserved for a system role")
	}
	perms, err := a.checkGrantablePerms(ctx, tenantID, body["permissions"].([]any))
	if err != nil {
		return nil, err
	}
	row := ports.Row{"id": ids.NewV4(), "tenant_id": tenantID, "key": body["key"], "name": body["name"], "is_system": false, "allowed_scopes": toStrings(body["allowed_scopes"])}
	if d, ok := body["description"]; ok {
		row["description"] = d
	}
	var saved ports.Row
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		var err error
		if saved, _, err = a.Store.Insert(ctx, tables.Roles, row, ports.InsertOpts{}); err != nil {
			return a.StoreErr(err, "role")
		}
		for _, k := range perms {
			if _, _, err := a.Store.Insert(ctx, tables.RolePermissions, ports.Row{"role_id": row["id"], "permission_key": k}, ports.InsertOpts{DoNothing: true}); err != nil {
				return a.StoreErr(err, "role permission")
			}
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, Action: "role.create", ResourceType: "roles", ResourceID: row.Str("id"), Details: map[string]any{"permissions": perms}})
	})
	if err != nil {
		return nil, err
	}
	saved["permissions"] = perms
	return saved, nil
}

// UpdateRole edits a custom role (system roles are immutable via the API).
func (a *App) UpdateRole(ctx context.Context, id string, raw []byte) (ports.Row, error) {
	body, err := roleUpdV.ValidateJSON(raw)
	if err != nil {
		return nil, err
	}
	role, err := a.customRole(ctx, id)
	if err != nil {
		return nil, err
	}
	tenantID := role.Str("tenant_id")
	if err := a.Require(ctx, domain.PermRolesWrite, domain.Target{TenantID: tenantID}); err != nil {
		return nil, err
	}
	var perms []string
	if ps, ok := body["permissions"].([]any); ok {
		if perms, err = a.checkGrantablePerms(ctx, tenantID, ps); err != nil {
			return nil, err
		}
	}
	var out ports.Row
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		set := ports.Row{}
		for _, k := range []string{"name", "description"} {
			if v, ok := body[k]; ok {
				set[k] = v
			}
		}
		rows, err := a.Store.Update(ctx, tables.Roles, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: role.Str("id")}}}, set)
		if err != nil || len(rows) == 0 {
			return a.StoreErr(err, "role")
		}
		out = rows[0]
		if perms != nil {
			if _, err := a.Store.Delete(ctx, tables.RolePermissions, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "role_id", Op: ports.OpEq, Val: role.Str("id")}}}, false); err != nil {
				return a.StoreErr(err, "role permissions")
			}
			for _, k := range perms {
				if _, _, err := a.Store.Insert(ctx, tables.RolePermissions, ports.Row{"role_id": role.Str("id"), "permission_key": k}, ports.InsertOpts{DoNothing: true}); err != nil {
					return a.StoreErr(err, "role permission")
				}
			}
			out["permissions"] = perms
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, Action: "role.update", ResourceType: "roles", ResourceID: role.Str("id"), Details: map[string]any{"permissions": perms}})
	})
	return out, err
}

// DeleteRole soft-deletes a custom role (memberships with it stop granting).
func (a *App) DeleteRole(ctx context.Context, id string) error {
	role, err := a.customRole(ctx, id)
	if err != nil {
		return err
	}
	if err := a.Require(ctx, domain.PermRolesWrite, domain.Target{TenantID: role.Str("tenant_id")}); err != nil {
		return err
	}
	return a.Store.Tx(ctx, func(ctx context.Context) error {
		if _, err := a.Store.Delete(ctx, tables.Roles, ports.Query{TenantIDs: []string{role.Str("tenant_id")}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: role.Str("id")}}}, true); err != nil {
			return a.StoreErr(err, "role")
		}
		return a.Audit(ctx, AuditEntry{TenantID: role.Str("tenant_id"), Action: "role.delete", ResourceType: "roles", ResourceID: role.Str("id")})
	})
}

func (a *App) customRole(ctx context.Context, id string) (ports.Row, error) {
	n, err := ids.Normalize(id)
	if err != nil {
		return nil, problem.NotFound("role")
	}
	q, err := a.ScopeQuery(ctx, domain.PermRolesRead, "")
	if err != nil {
		return nil, err
	}
	q.Filters, q.Limit = []ports.Filter{{Col: "id", Op: ports.OpEq, Val: n}}, 1
	rows, err := a.Store.Find(ctx, tables.Roles, q)
	if err != nil {
		return nil, a.StoreErr(err, "role")
	}
	if len(rows) == 0 || rows[0].Bool("is_system") {
		return nil, problem.NotFound("role")
	}
	return rows[0], nil
}

// ListRoles returns system roles plus the tenant's custom roles with permissions.
func (a *App) ListRoles(ctx context.Context, tenantID string) ([]ports.Row, error) {
	p := PrincipalFrom(ctx)
	if p == nil {
		return nil, problem.Unauthorized("authentication required")
	}
	filters := []ports.Filter{}
	rows, err := a.Store.Find(ctx, tables.Roles, ports.Query{AllTenants: true, Filters: filters, Limit: 500})
	if err != nil {
		return nil, a.StoreErr(err, "roles")
	}
	var out []ports.Row
	var ids []string
	for _, r := range rows {
		if r["tenant_id"] != nil {
			if tenantID == "" || r.Str("tenant_id") != tenantID || !p.Can(domain.PermRolesRead, domain.Target{TenantID: tenantID}, a.Now()) {
				continue
			}
		}
		out = append(out, r)
		ids = append(ids, r.Str("id"))
	}
	if len(ids) > 0 {
		rps, err := a.Store.Find(ctx, tables.RolePermissions, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "role_id", Op: ports.OpIn, Val: ids}}})
		if err != nil {
			return nil, a.StoreErr(err, "role permissions")
		}
		byRole := map[string][]string{}
		for _, rp := range rps {
			byRole[rp.Str("role_id")] = append(byRole[rp.Str("role_id")], rp.Str("permission_key"))
		}
		for _, r := range out {
			r["permissions"] = nonNilStrings(byRole[r.Str("id")])
		}
	}
	return out, nil
}

// ---------------------------------------------------------------------------
// Dealers

// DealerSchema validates POST /dealers.
var DealerSchema = schema.Obj(schema.S{"name": schema.StrMin(2, 200), "legal_name": schema.Str(200), "gstin": schema.Pattern(`^[0-3][0-9][A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$`),
	"pan": schema.Pattern(`^[A-Z]{5}[0-9]{4}[A-Z]$`), "contact_email": schema.Email(), "contact_phone_e164": schema.Phone(),
	"default_commission_bps": schema.Int(0, 10000), "state_code": schema.Pattern(`^[0-9]{2}$`), "status": schema.Enum("active", "suspended", "terminated")}, "name")

var dealerV, dealerUpdV = schema.MustCompile(DealerSchema), schema.MustCompile(schema.Partial(DealerSchema))

// ListDealers lists dealers visible to the caller.
func (a *App) ListDealers(ctx context.Context) ([]ports.Row, error) {
	p := PrincipalFrom(ctx)
	if p == nil {
		return nil, problem.Unauthorized("authentication required")
	}
	rows, err := a.Store.Find(ctx, tables.Dealers, ports.Query{AllTenants: true, OrderBy: []ports.Order{{Col: "name"}}, Limit: 1000})
	if err != nil {
		return nil, a.StoreErr(err, "dealers")
	}
	out := []ports.Row{}
	for _, d := range rows {
		if p.Can(domain.PermDealersRead, domain.Target{DealerID: d.Str("id")}, a.Now()) {
			out = append(out, d)
		}
	}
	return out, nil
}

// CreateDealer creates a channel partner (platform only).
func (a *App) CreateDealer(ctx context.Context, raw []byte) (ports.Row, error) {
	body, err := dealerV.ValidateJSON(raw)
	if err != nil {
		return nil, err
	}
	if err := a.Require(ctx, domain.PermDealerTenants, domain.Global()); err != nil {
		return nil, err
	}
	row := ports.Row(body)
	row["id"] = ids.NewV4()
	var saved ports.Row
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		var err error
		if saved, _, err = a.Store.Insert(ctx, tables.Dealers, row, ports.InsertOpts{}); err != nil {
			return a.StoreErr(err, "dealer")
		}
		return a.Audit(ctx, AuditEntry{Action: "dealer.create", ResourceType: "dealers", ResourceID: row.Str("id")})
	})
	return saved, err
}

// UpdateDealer edits a dealer (dealer:write at dealer scope).
func (a *App) UpdateDealer(ctx context.Context, id string, raw []byte) (ports.Row, error) {
	body, err := dealerUpdV.ValidateJSON(raw)
	if err != nil {
		return nil, err
	}
	n, err := ids.Normalize(id)
	if err != nil {
		return nil, problem.NotFound("dealer")
	}
	if err := a.Require(ctx, domain.PermDealersWrite, domain.Target{DealerID: n}); err != nil {
		return nil, err
	}
	if _, ok := body["default_commission_bps"]; ok {
		if err := a.Require(ctx, domain.PermCommissionsWrite, domain.Global()); err != nil {
			return nil, err
		}
	}
	if _, ok := body["status"]; ok {
		if err := a.Require(ctx, domain.PermDealerTenants, domain.Global()); err != nil {
			return nil, err
		}
	}
	var out ports.Row
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		rows, err := a.Store.Update(ctx, tables.Dealers, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: n}}}, ports.Row(body))
		if err != nil {
			return a.StoreErr(err, "dealer")
		}
		if len(rows) == 0 {
			return problem.NotFound("dealer")
		}
		out = rows[0]
		return a.Audit(ctx, AuditEntry{Action: "dealer.update", ResourceType: "dealers", ResourceID: n, Details: map[string]any{"changed": keys(ports.Row(body))}})
	})
	return out, err
}

// ListCommissions lists dealer commissions.
func (a *App) ListCommissions(ctx context.Context, dealerID string) ([]ports.Row, error) {
	n, err := ids.Normalize(dealerID)
	if err != nil {
		return nil, problem.NotFound("dealer")
	}
	if err := a.Require(ctx, domain.PermCommissionsRead, domain.Target{DealerID: n}); err != nil {
		return nil, err
	}
	rows, err := a.Store.Find(ctx, tables.Commissions, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "dealer_id", Op: ports.OpEq, Val: n}},
		OrderBy: []ports.Order{{Col: "period_month", Desc: true}}, Limit: 1000})
	if err != nil {
		return nil, a.StoreErr(err, "commissions")
	}
	return rows, nil
}

// LinkDealerTenant links a tenant to a dealer (ends any previous link).
func (a *App) LinkDealerTenant(ctx context.Context, dealerID, tenantID string, commissionBps *int64) (ports.Row, error) {
	if err := a.Require(ctx, domain.PermDealerTenants, domain.Global()); err != nil {
		return nil, err
	}
	var out ports.Row
	err := a.Store.Tx(ctx, func(ctx context.Context) error {
		if _, err := a.Store.Update(ctx, tables.DealerTenants, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "ended_at", Op: ports.OpIsNull}}}, ports.Row{"ended_at": a.Now()}); err != nil {
			return a.StoreErr(err, "dealer link")
		}
		row := ports.Row{"dealer_id": dealerID, "tenant_id": tenantID, "started_at": a.Now()}
		if commissionBps != nil {
			row["commission_bps"] = *commissionBps
		}
		var err error
		if out, _, err = a.Store.Insert(ctx, tables.DealerTenants, row, ports.InsertOpts{}); err != nil {
			return a.StoreErr(err, "dealer link")
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, Action: "dealer.link_tenant", ResourceType: "dealer_tenants", ResourceID: out.Str("id"), Details: map[string]any{"dealer_id": dealerID}})
	})
	return out, err
}
