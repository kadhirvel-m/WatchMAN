package domain

import (
	"strings"
	"time"
)

// ScopeType is the membership scope (contracts §5: global|dealer|tenant|site).
type ScopeType string

// Scope types.
const (
	ScopeGlobal ScopeType = "global"
	ScopeDealer ScopeType = "dealer"
	ScopeTenant ScopeType = "tenant"
	ScopeSite   ScopeType = "site"
)

// Grant is one active membership resolved to its permission set.
type Grant struct {
	RoleKey     string
	Scope       ScopeType
	DealerID    string
	TenantID    string
	SiteID      string
	Permissions map[string]bool // "resource:action"; "*:*" or "resource:*" allowed for system roles
	ExpiresAt   *time.Time
}

// AuthMethod says how the principal authenticated.
type AuthMethod string

// Auth methods.
const (
	AuthJWT    AuthMethod = "jwt"
	AuthAPIKey AuthMethod = "api_key"
	AuthSystem AuthMethod = "system"
)

// Principal is the authenticated caller, built once per request.
type Principal struct {
	UserID          string
	Email           string
	Method          AuthMethod
	IsPlatformStaff bool
	MFAVerified     bool // JWT aal2
	Grants          []Grant
	// DealerTenants maps dealer_id -> tenant ids currently managed by that dealer.
	DealerTenants map[string][]string
	// SiteTenant maps site_id -> tenant_id for site-scoped grants.
	SiteTenant map[string]string
	// APIKey restrictions (only when Method == AuthAPIKey).
	APIKeyID     string
	APIKeyTenant string
	APIKeyScopes map[string]bool
	SessionID    string
	IssuedAt     time.Time
	// ReadOnly is set for support view-as sessions (X-WM-View-As): only safe
	// (GET/HEAD) requests are allowed. ImpersonatedBy is the staff user id.
	ReadOnly       bool
	ImpersonatedBy string
}

// Target is the object a permission is checked against.
type Target struct {
	TenantID string
	SiteID   string
	DealerID string
}

// Global returns a target meaning "platform-wide".
func Global() Target { return Target{} }

// permMatch checks exact and wildcard permission entries.
func permMatch(set map[string]bool, perm string) bool {
	if set[perm] || set["*:*"] {
		return true
	}
	if i := strings.IndexByte(perm, ':'); i > 0 {
		if set[perm[:i]+":*"] {
			return true
		}
	}
	return false
}

func isReadPerm(perm string) bool { return strings.HasSuffix(perm, ":read") }

// Can reports whether p holds perm on target t at time now.
//
// Rules:
//   - global grants apply everywhere;
//   - dealer grants apply to the dealer itself and to tenants (and their sites) the dealer manages;
//   - tenant grants apply to the tenant and all of its sites;
//   - site grants apply to that site; ":read" permissions granted at site scope
//     also apply to tenant-level rows of the same tenant (target without SiteID);
//   - API keys are confined to their tenant and to the intersection of their scopes.
func (p *Principal) Can(perm string, t Target, now time.Time) bool {
	if p == nil {
		return false
	}
	if p.Method == AuthAPIKey {
		if t.TenantID == "" || t.TenantID != p.APIKeyTenant || !permMatch(p.APIKeyScopes, perm) {
			return false
		}
	}
	for i := range p.Grants {
		g := &p.Grants[i]
		if g.ExpiresAt != nil && !now.Before(*g.ExpiresAt) {
			continue
		}
		if !permMatch(g.Permissions, perm) {
			continue
		}
		switch g.Scope {
		case ScopeGlobal:
			return true
		case ScopeDealer:
			if t.DealerID != "" && t.DealerID == g.DealerID && t.TenantID == "" {
				return true
			}
			if t.TenantID != "" {
				for _, tid := range p.DealerTenants[g.DealerID] {
					if tid == t.TenantID {
						return true
					}
				}
			}
		case ScopeTenant:
			if t.TenantID != "" && t.TenantID == g.TenantID {
				return true
			}
		case ScopeSite:
			if t.TenantID == "" || t.TenantID != g.TenantID {
				continue
			}
			if t.SiteID != "" && t.SiteID == g.SiteID {
				return true
			}
			if t.SiteID == "" && isReadPerm(perm) {
				return true
			}
		}
	}
	return false
}

// TenantIDs returns tenants the principal can see for a permission
// (nil + true means "all tenants" — global grant).
func (p *Principal) TenantIDs(perm string, now time.Time) (ids []string, all bool) {
	seen := map[string]bool{}
	add := func(id string) {
		if id != "" && !seen[id] {
			seen[id] = true
			ids = append(ids, id)
		}
	}
	for i := range p.Grants {
		g := &p.Grants[i]
		if g.ExpiresAt != nil && !now.Before(*g.ExpiresAt) {
			continue
		}
		if !permMatch(g.Permissions, perm) {
			continue
		}
		switch g.Scope {
		case ScopeGlobal:
			if p.Method == AuthAPIKey {
				add(p.APIKeyTenant)
				continue
			}
			return nil, true
		case ScopeDealer:
			for _, t := range p.DealerTenants[g.DealerID] {
				add(t)
			}
		case ScopeTenant, ScopeSite:
			add(g.TenantID)
		}
	}
	if p.Method == AuthAPIKey {
		if !permMatch(p.APIKeyScopes, perm) {
			return nil, false
		}
		var out []string
		for _, id := range ids {
			if id == p.APIKeyTenant {
				out = append(out, id)
			}
		}
		return out, false
	}
	return ids, false
}

// SiteRestriction returns, for a tenant, the set of site ids the principal is
// limited to (nil = whole tenant).
func (p *Principal) SiteRestriction(perm, tenantID string, now time.Time) []string {
	if p.Can(perm, Target{TenantID: tenantID}, now) && !p.onlySiteGrants(perm, tenantID, now) {
		return nil
	}
	var sites []string
	for _, g := range p.Grants {
		if g.Scope == ScopeSite && g.TenantID == tenantID && permMatch(g.Permissions, perm) &&
			(g.ExpiresAt == nil || now.Before(*g.ExpiresAt)) {
			sites = append(sites, g.SiteID)
		}
	}
	if sites == nil {
		sites = []string{}
	}
	return sites
}

func (p *Principal) onlySiteGrants(perm, tenantID string, now time.Time) bool {
	for _, g := range p.Grants {
		if g.ExpiresAt != nil && !now.Before(*g.ExpiresAt) || !permMatch(g.Permissions, perm) {
			continue
		}
		switch g.Scope {
		case ScopeGlobal:
			return false
		case ScopeTenant:
			if g.TenantID == tenantID {
				return false
			}
		case ScopeDealer:
			for _, t := range p.DealerTenants[g.DealerID] {
				if t == tenantID {
					return false
				}
			}
		}
	}
	return true
}

// HasPlatformRole reports whether p has any global-scope grant.
func (p *Principal) HasPlatformRole() bool {
	for _, g := range p.Grants {
		if g.Scope == ScopeGlobal {
			return true
		}
	}
	return false
}

// DealerIDs returns the dealers the principal holds perm for (all=true for a
// global grant).
func (p *Principal) DealerIDs(perm string, now time.Time) (ids []string, all bool) {
	if p == nil || p.Method == AuthAPIKey {
		return nil, false
	}
	seen := map[string]bool{}
	for _, g := range p.Grants {
		if g.ExpiresAt != nil && !now.Before(*g.ExpiresAt) || !permMatch(g.Permissions, perm) {
			continue
		}
		switch g.Scope {
		case ScopeGlobal:
			return nil, true
		case ScopeDealer:
			if g.DealerID != "" && !seen[g.DealerID] {
				seen[g.DealerID] = true
				ids = append(ids, g.DealerID)
			}
		}
	}
	return ids, false
}
