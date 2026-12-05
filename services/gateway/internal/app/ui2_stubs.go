package app

// Contract-first stubs for the UI v2 backend additions (docs/ui-rebuild/PLAN.md
// §5: live video, recorded playback, rule test-on-clip, aggregates, and the
// small gaps listed in docs/ui-rebuild/SCREENS.md). Each guard enforces
// authentication, the documented permission and tenant / camera scope exactly
// like the eventual implementation will, then answers 501 Not Implemented, so
// the web app can mock the operation today and cross-tenant probes keep
// failing closed while the backend is built.

import (
	"context"

	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/problem"
)

// StubTenant authorises perm in the active tenant (explicit hint or the caller's only tenant), then 501.
func (a *App) StubTenant(ctx context.Context, op, explicitTenant, perm string) error {
	if _, err := a.ActiveTenant(ctx, explicitTenant, perm); err != nil {
		return err
	}
	return problem.NotImplemented(op)
}

// StubCamera authorises perm on the camera (404 for other tenants' cameras), then 501.
func (a *App) StubCamera(ctx context.Context, op, cameraID, perm string) error {
	if _, err := a.cameraFor(ctx, cameraID, perm); err != nil {
		return err
	}
	return problem.NotImplemented(op)
}

// StubGlobal authorises a platform (global-scope) permission, then 501.
func (a *App) StubGlobal(ctx context.Context, op, perm string) error {
	if err := a.Require(ctx, perm, domain.Global()); err != nil {
		return err
	}
	return problem.NotImplemented(op)
}

// StubDealerOrGlobal authorises any of perms at dealer or global scope, then 501.
func (a *App) StubDealerOrGlobal(ctx context.Context, op string, perms ...string) error {
	p := PrincipalFrom(ctx)
	if p == nil {
		return problem.Unauthorized("authentication required")
	}
	for _, perm := range perms {
		if ids, all := p.DealerIDs(perm, a.Now()); all || len(ids) > 0 || p.Can(perm, domain.Global(), a.Now()) {
			return problem.NotImplemented(op)
		}
	}
	return problem.Forbidden("missing permission " + perms[0])
}

// StubSelf needs only an authenticated principal (self-scoped operations), then 501.
func (a *App) StubSelf(ctx context.Context, op string) error {
	if PrincipalFrom(ctx) == nil {
		return problem.Unauthorized("authentication required")
	}
	return problem.NotImplemented(op)
}
