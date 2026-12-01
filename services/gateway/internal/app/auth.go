package app

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"math/big"
	"net"
	"strings"
	"time"

	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/schema"
	"github.com/watchman/gateway/internal/tables"
)

// LoadPrincipal resolves a user's active grants from memberships, roles and
// role_permissions (custom roles included). Disabled/deleted profiles,
// expired/revoked memberships and deleted roles grant nothing.
func (a *App) LoadPrincipal(ctx context.Context, userID string) (*domain.Principal, error) {
	sys := WithPrincipal(ctx, SystemPrincipal())
	profs, err := a.Store.Find(sys, tables.Profiles, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: userID}}, Limit: 1})
	if err != nil {
		return nil, a.StoreErr(err, "profile")
	}
	if len(profs) == 0 || profs[0]["disabled_at"] != nil {
		return nil, problem.Unauthorized("account is disabled or unknown")
	}
	prof := profs[0]
	ms, err := a.Store.Find(sys, tables.Memberships, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "user_id", Op: ports.OpEq, Val: userID}, {Col: "revoked_at", Op: ports.OpIsNull}}, Limit: 500})
	if err != nil {
		return nil, a.StoreErr(err, "memberships")
	}
	p := &domain.Principal{UserID: userID, Email: prof.Str("email"), Method: domain.AuthJWT, IsPlatformStaff: prof.Bool("is_platform_staff"),
		DealerTenants: map[string][]string{}, SiteTenant: map[string]string{}}
	now := a.Now()
	roleIDs := map[string]bool{}
	for _, m := range ms {
		roleIDs[m.Str("role_id")] = true
	}
	perms := map[string]map[string]bool{}
	roleKeys := map[string]string{}
	if len(roleIDs) > 0 {
		var rids []string
		for r := range roleIDs {
			rids = append(rids, r)
		}
		roles, err := a.Store.Find(sys, tables.Roles, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpIn, Val: rids}}})
		if err != nil {
			return nil, a.StoreErr(err, "roles")
		}
		var live []string
		for _, r := range roles {
			roleKeys[r.Str("id")] = r.Str("key")
			live = append(live, r.Str("id"))
			perms[r.Str("id")] = map[string]bool{}
		}
		if len(live) > 0 {
			rps, err := a.Store.Find(sys, tables.RolePermissions, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "role_id", Op: ports.OpIn, Val: live}}})
			if err != nil {
				return nil, a.StoreErr(err, "role permissions")
			}
			for _, rp := range rps {
				perms[rp.Str("role_id")][rp.Str("permission_key")] = true
			}
		}
	}
	for _, m := range ms {
		ps, ok := perms[m.Str("role_id")]
		if !ok {
			continue // deleted role
		}
		if exp := m.Time("expires_at"); exp != nil && !now.Before(*exp) {
			continue
		}
		g := domain.Grant{RoleKey: roleKeys[m.Str("role_id")], Scope: domain.ScopeType(m.Str("scope_type")), DealerID: m.Str("dealer_id"),
			TenantID: m.Str("tenant_id"), SiteID: m.Str("site_id"), Permissions: ps, ExpiresAt: m.Time("expires_at")}
		p.Grants = append(p.Grants, g)
		if g.Scope == domain.ScopeDealer {
			dts, err := a.Store.Find(sys, tables.DealerTenants, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "dealer_id", Op: ports.OpEq, Val: g.DealerID}, {Col: "ended_at", Op: ports.OpIsNull}}, Limit: 10000})
			if err != nil {
				return nil, a.StoreErr(err, "dealer tenants")
			}
			for _, dt := range dts {
				p.DealerTenants[g.DealerID] = append(p.DealerTenants[g.DealerID], dt.Str("tenant_id"))
			}
		}
		if g.Scope == domain.ScopeSite {
			p.SiteTenant[g.SiteID] = g.TenantID
		}
	}
	return p, nil
}

// TokenRevoked reports whether a JWT id was revoked (P06 revoke list).
func (a *App) TokenRevoked(ctx context.Context, jti string) (bool, error) {
	if jti == "" {
		return false, nil
	}
	n, err := a.Store.Count(WithPrincipal(ctx, SystemPrincipal()), tables.TokenRevocations, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "jti", Op: ports.OpEq, Val: jti}, {Col: "expires_at", Op: ports.OpGt, Val: a.Now()}}})
	return n > 0, err
}

// RevokeToken adds a JWT id to the revoke list (logout-everywhere, stolen token).
func (a *App) RevokeToken(ctx context.Context, jti string, exp time.Time, reason string) error {
	p := PrincipalFrom(ctx)
	if p == nil || p.UserID == "" {
		return problem.Unauthorized("authentication required")
	}
	_, _, err := a.Store.Insert(ctx, tables.TokenRevocations, ports.Row{"jti": jti, "user_id": p.UserID, "reason": reason, "expires_at": exp}, ports.InsertOpts{OnConflict: []string{"jti"}, DoNothing: true})
	if err != nil {
		return a.StoreErr(err, "token revocation")
	}
	return a.Audit(ctx, AuditEntry{Action: "auth.token_revoked", ResourceType: "token_revocations", ResourceID: jti, Details: map[string]any{"reason": reason}})
}

// ---------------------------------------------------------------------------
// API keys (P06: hashed with a server-side pepper, scoped, expiring, revocable)

const apiKeyAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"

func randomString(n int) string {
	var sb strings.Builder
	max := big.NewInt(int64(len(apiKeyAlphabet)))
	for i := 0; i < n; i++ {
		v, err := rand.Int(rand.Reader, max)
		if err != nil {
			panic(err)
		}
		sb.WriteByte(apiKeyAlphabet[v.Int64()])
	}
	return sb.String()
}

// HashAPIKey is HMAC-SHA256(pepper, key) hex (matches api_keys.key_hash).
func (a *App) HashAPIKey(key string) string {
	m := hmac.New(sha256.New, a.Cfg.APIKeyPepper)
	m.Write([]byte(key))
	return hex.EncodeToString(m.Sum(nil))
}

// APIKeySchema validates POST /api-keys.
var APIKeySchema = schema.Obj(schema.S{"tenant_id": schema.UUID(), "name": schema.StrMin(1, 100),
	"scopes":   schema.S{"type": "array", "items": schema.Pattern(`^[a-z_]+:[a-z_]+$`), "minItems": 1, "maxItems": 64, "uniqueItems": true},
	"site_ids": schema.Arr(schema.UUID(), 100), "allowed_cidrs": schema.Arr(schema.Str(43), 20), "expires_in_days": schema.Int(1, 366)}, "name", "scopes")

var apiKeyV = schema.MustCompile(APIKeySchema)

// CreateAPIKey issues a key; the plaintext is returned exactly once.
func (a *App) CreateAPIKey(ctx context.Context, raw []byte) (map[string]any, error) {
	body, err := apiKeyV.ValidateJSON(raw)
	if err != nil {
		return nil, err
	}
	tenantID, err := a.resolveTenant(ctx, domain.PermAPIKeysWrite, body)
	if err != nil {
		return nil, err
	}
	if err := a.Require(ctx, domain.PermAPIKeysWrite, domain.Target{TenantID: tenantID}); err != nil {
		return nil, err
	}
	p := PrincipalFrom(ctx)
	if p.Method == domain.AuthAPIKey {
		return nil, problem.Forbidden("API keys cannot mint API keys")
	}
	var scopes []string
	for _, s := range body["scopes"].([]any) {
		k := s.(string)
		if !domain.KnownPermission(k) || domain.PlatformOnly(k) {
			return nil, problem.Validation("api_key.invalid_scope", "unknown or platform-only scope "+k, problem.FieldError{Field: "scopes", Message: k})
		}
		if !p.Can(k, domain.Target{TenantID: tenantID}, a.Now()) {
			return nil, problem.Forbidden("cannot grant a scope you do not hold: " + k)
		}
		scopes = append(scopes, k)
	}
	var cidrs []string
	if cs, ok := body["allowed_cidrs"].([]any); ok {
		for _, c := range cs {
			if _, _, err := net.ParseCIDR(c.(string)); err != nil {
				return nil, problem.Validation("api_key.invalid_cidr", "invalid CIDR", problem.FieldError{Field: "allowed_cidrs", Message: c.(string)})
			}
			cidrs = append(cidrs, c.(string))
		}
	}
	days := 90
	if d, ok := body["expires_in_days"].(float64); ok {
		days = int(d)
	}
	prefix := fmt.Sprintf("wm_%s_%s", a.Cfg.APIKeyEnv, randomString(8))
	secret := prefix + "_" + randomString(40)
	row := ports.Row{"id": ids.NewV4(), "tenant_id": tenantID, "name": body["name"], "prefix": prefix, "key_hash": a.HashAPIKey(secret), "scopes": scopes,
		"expires_at": a.Now().Add(time.Duration(days) * 24 * time.Hour), "created_at": a.Now()}
	if p.UserID != "" {
		row["created_by"] = p.UserID
	}
	if cidrs != nil {
		row["allowed_cidrs"] = cidrs
	}
	if ss, ok := body["site_ids"].([]any); ok && len(ss) > 0 {
		var sites []string
		for _, s := range ss {
			sites = append(sites, strings.ToLower(s.(string)))
		}
		row["site_ids"] = sites
	}
	var saved ports.Row
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		var err error
		if saved, _, err = a.Store.Insert(ctx, tables.ApiKeys, row, ports.InsertOpts{}); err != nil {
			return a.StoreErr(err, "api key")
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, Action: "api_key.create", ResourceType: "api_keys", ResourceID: row.Str("id"), Details: map[string]any{"scopes": scopes, "prefix": prefix}})
	})
	if err != nil {
		return nil, err
	}
	out := map[string]any{}
	for k, v := range saved {
		if k != "key_hash" {
			out[k] = v
		}
	}
	out["key"] = secret
	return out, nil
}

// RevokeAPIKey revokes a key immediately.
func (a *App) RevokeAPIKey(ctx context.Context, reg *Registry, id string) error {
	k, err := a.load(ctx, reg.Get("api-keys"), domain.PermAPIKeysRead, id)
	if err != nil {
		return err
	}
	if err := a.Require(ctx, domain.PermAPIKeysWrite, domain.Target{TenantID: k.Str("tenant_id")}); err != nil {
		return err
	}
	return a.Store.Tx(ctx, func(ctx context.Context) error {
		if _, err := a.Store.Update(ctx, tables.ApiKeys, ports.Query{TenantIDs: []string{k.Str("tenant_id")}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: k.Str("id")}}},
			ports.Row{"revoked_at": a.Now()}); err != nil {
			return a.StoreErr(err, "api key")
		}
		return a.Audit(ctx, AuditEntry{TenantID: k.Str("tenant_id"), Action: "api_key.revoke", ResourceType: "api_keys", ResourceID: k.Str("id")})
	})
}

// AuthenticateAPIKey resolves an API key into a principal (tenant-confined).
func (a *App) AuthenticateAPIKey(ctx context.Context, key, remoteIP string) (*domain.Principal, error) {
	if !strings.HasPrefix(key, "wm_") || len(key) > 128 {
		return nil, problem.Unauthorized("invalid API key")
	}
	sys := WithPrincipal(ctx, SystemPrincipal())
	rows, err := a.Store.Find(sys, tables.ApiKeys, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "key_hash", Op: ports.OpEq, Val: a.HashAPIKey(key)}}, Limit: 1})
	if err != nil {
		return nil, a.StoreErr(err, "api key")
	}
	if len(rows) == 0 {
		return nil, problem.Unauthorized("invalid API key")
	}
	k := rows[0]
	now := a.Now()
	if k["revoked_at"] != nil {
		return nil, problem.Unauthorized("API key revoked")
	}
	if exp := k.Time("expires_at"); exp == nil || !now.Before(*exp) {
		return nil, problem.Unauthorized("API key expired")
	}
	if cidrs := k.Strings("allowed_cidrs"); len(cidrs) > 0 {
		ip := net.ParseIP(remoteIP)
		ok := false
		for _, c := range cidrs {
			if _, n, err := net.ParseCIDR(c); err == nil && ip != nil && n.Contains(ip) {
				ok = true
			}
		}
		if !ok {
			return nil, problem.Forbidden("API key not allowed from this address")
		}
	}
	scopes := map[string]bool{}
	for _, s := range k.Strings("scopes") {
		scopes[s] = true
	}
	g := domain.Grant{RoleKey: "api_key", Scope: domain.ScopeTenant, TenantID: k.Str("tenant_id"), Permissions: scopes}
	p := &domain.Principal{Method: domain.AuthAPIKey, APIKeyID: k.Str("id"), APIKeyTenant: k.Str("tenant_id"), APIKeyScopes: scopes, Grants: []domain.Grant{g}}
	if sites := k.Strings("site_ids"); len(sites) > 0 {
		p.Grants = nil
		for _, s := range sites {
			p.Grants = append(p.Grants, domain.Grant{RoleKey: "api_key", Scope: domain.ScopeSite, TenantID: k.Str("tenant_id"), SiteID: s, Permissions: scopes})
		}
	}
	// best-effort usage tracking (not on the critical path)
	go func() {
		c, cancel := context.WithTimeout(context.WithoutCancel(sys), 2*time.Second)
		defer cancel()
		set := ports.Row{"last_used_at": now}
		if net.ParseIP(remoteIP) != nil {
			set["last_used_ip"] = remoteIP
		}
		_, _ = a.Store.Update(c, tables.ApiKeys, ports.Query{TenantIDs: []string{k.Str("tenant_id")}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: k.Str("id")}}}, set)
	}()
	return p, nil
}
