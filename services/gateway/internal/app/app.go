// Package app holds the gateway use cases (application layer). It depends only
// on domain types and ports; adapters are injected by cmd/gateway.
package app

import (
	"context"
	"errors"
	"github.com/watchman/gateway/internal/platform/netguard"
	"log/slog"
	"strings"
	"time"

	"github.com/watchman/gateway/internal/alerttext"
	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/clock"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/logx"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/platform/telemetry"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
)

// Config holds use-case tunables (validated in internal/config).
type Config struct {
	StormThreshold       int
	StormWindow          time.Duration
	DefaultCooldown      time.Duration
	EmergencyMaxDuration time.Duration
	EmergencyDefault     time.Duration
	ClipURLTTL           time.Duration
	EvidenceKeyID        string
	EvidenceKey          []byte
	APIKeyPepper         []byte
	APIKeyEnv            string // live | test
	SupportUserIDs       []string
	DrillPageSupport     bool          // v1.2.1: drills may page WatchMAN support
	DrillAckWindow       time.Duration // v1.2.1: drill passes when acked within this window
	SupplierStateCode    string
	SupplierGSTIN        string
	PublicBaseURL        string
	MaxCSVRows           int
	DetentionLimit       time.Duration // default detention threshold (R9)
	VisitPairWindow      time.Duration // open visits older than this are unpaired
	MediaFetchToken      string        // R4 internal media endpoint bearer
	InternalAPIToken     string        // R5 internal bearer
	AIBrainURL           string
	WhatsAppAPIBase      string
	WhatsAppToken        string
	MediaMaxBytes        int64
}

// App is the composition of use cases.
type App struct {
	Store   ports.Store
	Secrets ports.SecretStore
	Pub     ports.Publisher
	Signer  ports.ObjectSigner
	Clock   clock.Clock
	Text    *alerttext.Catalog
	Log     *slog.Logger
	Metrics *telemetry.Metrics
	Cfg     Config
	// Optional adapters (nil-safe).
	IdP       ports.IdentityProvider
	Bus       ports.BusHealth
	Health    *ServiceHealthCache
	Assistant ports.AssistantClient
	Media     ports.MediaFetcher
	Prober    ports.RecorderProber
	DLQ       ports.DLQReplayer
	Uploader  ports.ObjectUploader
	Snapshots ports.SnapshotSource
	// Cameras forces stream reconnects on the owning stream-gateway shard.
	Cameras ports.CameraController
	// AIProviders proxies ai-brain provider tests.
	AIProviders ports.AIProviderTester
	// Prom answers capacity queries (Prometheus HTTP API); nil = unavailable.
	Prom ports.MetricsQuerier
	// Downloader reads retained objects (integration sources for retries).
	Downloader ports.ObjectDownloader
	// NetGuard is the outbound-destination (SSRF) policy for tenant-supplied
	// hosts; nil means netguard.Default().
	NetGuard *netguard.Guard
	// Streams is the stream-gateway media/control API (live, playback, arm, budget, recorder health).
	Streams ports.MediaGateway
	// AI is the ai-brain feature API (prompt rules, narratives, search).
	AI ports.AIFeatures
	// Payments creates hosted payment links (Razorpay).
	Payments ports.PaymentLinker
	// Shares sends shipment proofs over WhatsApp via the notifier (nil: link only).
	Shares ports.ShareSender
}

// netGuard returns the configured SSRF policy or the default one.
func (a *App) netGuard() *netguard.Guard {
	if a.NetGuard != nil {
		return a.NetGuard
	}
	return netguard.Default()
}

// New builds the App with defaults applied.
func New(store ports.Store, secrets ports.SecretStore, pub ports.Publisher, signer ports.ObjectSigner, clk clock.Clock, log *slog.Logger, m *telemetry.Metrics, cfg Config) *App {
	if cfg.StormThreshold <= 0 {
		cfg.StormThreshold = domain.DefaultStormThreshold
	}
	if cfg.StormWindow <= 0 {
		cfg.StormWindow = domain.DefaultStormWindow
	}
	if cfg.DefaultCooldown <= 0 {
		cfg.DefaultCooldown = domain.DefaultCooldown
	}
	if cfg.EmergencyMaxDuration <= 0 {
		cfg.EmergencyMaxDuration = 72 * time.Hour
	}
	if cfg.EmergencyDefault <= 0 {
		cfg.EmergencyDefault = 2 * time.Hour
	}
	if cfg.DrillAckWindow <= 0 {
		cfg.DrillAckWindow = 15 * time.Minute
	}
	if cfg.ClipURLTTL <= 0 {
		cfg.ClipURLTTL = 15 * time.Minute
	}
	if cfg.SupplierStateCode == "" {
		cfg.SupplierStateCode = "33"
	}
	if cfg.APIKeyEnv == "" {
		cfg.APIKeyEnv = "live"
	}
	if cfg.MaxCSVRows <= 0 {
		cfg.MaxCSVRows = 50000
	}
	if cfg.DetentionLimit <= 0 {
		cfg.DetentionLimit = 4 * time.Hour
	}
	if cfg.VisitPairWindow <= 0 {
		cfg.VisitPairWindow = 72 * time.Hour
	}
	if cfg.MediaMaxBytes <= 0 {
		cfg.MediaMaxBytes = 16 << 20
	}
	if m == nil {
		m = telemetry.NewMetrics("wm_gateway")
	}
	return &App{Store: store, Secrets: secrets, Pub: pub, Signer: signer, Clock: clk, Text: alerttext.MustLoad(), Log: log, Metrics: m, Cfg: cfg, Health: NewServiceHealthCache()}
}

// Now returns the current UTC time.
func (a *App) Now() time.Time { return a.Clock.Now() }

// ---------------------------------------------------------------------------
// principal on context

type principalKey struct{}

// WithPrincipal stores the caller.
func WithPrincipal(ctx context.Context, p *domain.Principal) context.Context {
	ctx = context.WithValue(ctx, principalKey{}, p)
	if p != nil && p.UserID != "" {
		ctx = ports.WithActor(ctx, ports.Actor{UserID: p.UserID})
	}
	return ctx
}

// PrincipalFrom returns the caller or nil.
func PrincipalFrom(ctx context.Context) *domain.Principal {
	p, _ := ctx.Value(principalKey{}).(*domain.Principal)
	return p
}

// SystemPrincipal is used by consumers/sweepers (all permissions, no user).
func SystemPrincipal() *domain.Principal {
	return &domain.Principal{Method: domain.AuthSystem, Grants: []domain.Grant{{RoleKey: "system", Scope: domain.ScopeGlobal, Permissions: map[string]bool{"*:*": true}}}}
}

// ---------------------------------------------------------------------------
// authorization helpers

// Require returns 403 unless the principal holds perm on target.
func (a *App) Require(ctx context.Context, perm string, t domain.Target) error {
	p := PrincipalFrom(ctx)
	if p == nil {
		return problem.Unauthorized("authentication required")
	}
	if !p.Can(perm, t, a.Now()) {
		return problem.Forbidden("missing permission " + perm)
	}
	return nil
}

// ScopeQuery builds the tenant/site restriction for listing with perm. A
// tenant filter requested by the caller narrows (never widens) the scope.
func (a *App) ScopeQuery(ctx context.Context, perm string, tenantFilter string) (ports.Query, error) {
	p := PrincipalFrom(ctx)
	if p == nil {
		return ports.Query{}, problem.Unauthorized("authentication required")
	}
	now := a.Now()
	ids, all := p.TenantIDs(perm, now)
	q := ports.Query{}
	switch {
	case tenantFilter != "":
		if !p.Can(perm, domain.Target{TenantID: tenantFilter}, now) {
			return q, problem.Forbidden("missing permission " + perm + " for tenant")
		}
		q.TenantIDs = []string{tenantFilter}
		if sites := p.SiteRestriction(perm, tenantFilter, now); sites != nil {
			q.SiteIDs, q.SiteNullOK = sites, strings.HasSuffix(perm, ":read")
		}
	case all:
		q.AllTenants = true
	default:
		if len(ids) == 0 {
			return q, problem.Forbidden("missing permission " + perm)
		}
		q.TenantIDs = ids
		// site-only principals: restrict to their sites across tenants
		var sites []string
		restricted := false
		for _, t := range ids {
			if s := p.SiteRestriction(perm, t, now); s != nil {
				restricted = true
				sites = append(sites, s...)
			} else {
				restricted = false
				break
			}
		}
		if restricted {
			q.SiteIDs, q.SiteNullOK = sites, strings.HasSuffix(perm, ":read")
		}
	}
	if p.Method == domain.AuthAPIKey && p.APIKeyTenant != "" {
		q.AllTenants = false
		q.TenantIDs = []string{p.APIKeyTenant}
	}
	return q, nil
}

// RequireWritable enforces P11 read-only for frozen tenants on mutations.
func (a *App) RequireWritable(ctx context.Context, tenantID, perm string) error {
	if tenantID == "" || domain.AllowedWhenFrozen(perm) {
		return nil
	}
	rows, err := a.Store.Find(ctx, tables.Tenants, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: tenantID}}, Limit: 1})
	if err != nil {
		return a.StoreErr(err, "tenant")
	}
	if len(rows) == 0 {
		return problem.NotFound("tenant")
	}
	if p := PrincipalFrom(ctx); p != nil && p.HasPlatformRole() {
		return nil
	}
	if !domain.SubscriptionState(rows[0].Str("status")).AllowsWrites() {
		return problem.PaymentRequired("tenant is " + rows[0].Str("status") + ": configuration is read-only until payment is received")
	}
	return nil
}

// StoreErr maps store errors to problems.
func (a *App) StoreErr(err error, what string) error {
	if err == nil {
		return nil
	}
	var pe *problem.Error
	if errors.As(err, &pe) {
		return err
	}
	var ce *ports.ConstraintError
	switch {
	case errors.Is(err, ports.ErrNotFound):
		return problem.NotFound(what)
	case errors.As(err, &ce) && errors.Is(err, ports.ErrConflict):
		return problem.Conflict("conflict", what+" conflicts with an existing record ("+ce.Constraint+")")
	case errors.As(err, &ce):
		d := ce.Detail
		if d == "" {
			d = ce.Constraint
		}
		return problem.Validation("constraint_violation", what+": "+d)
	case errors.Is(err, ports.ErrUnavailable):
		return problem.Unavailable("database unavailable", err)
	case errors.Is(err, ports.ErrTenantScope):
		return problem.Internal(err)
	}
	return problem.Internal(err)
}

// ---------------------------------------------------------------------------
// audit

// AuditEntry is one append-only audit record.
type AuditEntry struct {
	TenantID     string
	SiteID       string
	Action       string // e.g. "alert.ack"
	ResourceType string
	ResourceID   string
	Details      map[string]any
}

type reqMetaKey struct{}

// RequestMeta carries request attribution for audit rows.
type RequestMeta struct {
	IP, UserAgent, RequestID string
}

// WithRequestMeta stores request metadata.
func WithRequestMeta(ctx context.Context, m RequestMeta) context.Context {
	return context.WithValue(ctx, reqMetaKey{}, m)
}

// Audit appends an audit log entry. Failures are logged and returned so
// callers inside a transaction roll back (no mutation without audit).
func (a *App) Audit(ctx context.Context, e AuditEntry) error {
	p := PrincipalFrom(ctx)
	row := ports.Row{
		"id": ids.NewV7(), "occurred_at": a.Now(), "action": e.Action, "resource_type": e.ResourceType,
		"details": nonNilMap(e.Details), "trace_id": telemetry.TraceID(ctx),
	}
	if e.ResourceID != "" {
		row["resource_id"] = e.ResourceID
	}
	if e.TenantID != "" {
		row["tenant_id"] = e.TenantID
	}
	if e.SiteID != "" {
		row["site_id"] = e.SiteID
	}
	actorType := "system"
	if p != nil {
		switch p.Method {
		case domain.AuthJWT:
			actorType = "user"
			row["actor_id"] = p.UserID
		case domain.AuthAPIKey:
			actorType = "api_key"
			row["details"].(map[string]any)["api_key_id"] = p.APIKeyID
		case domain.AuthSystem:
			actorType = "service"
		}
	}
	row["actor_type"] = actorType
	if m, ok := ctx.Value(reqMetaKey{}).(RequestMeta); ok {
		if m.IP != "" {
			row["actor_ip"] = m.IP
		}
		if m.UserAgent != "" {
			ua := m.UserAgent
			if len(ua) > 300 {
				ua = ua[:300]
			}
			row["user_agent"] = ua
		}
		if m.RequestID != "" {
			row["request_id"] = m.RequestID
		}
	}
	if _, _, err := a.Store.Insert(ctx, tables.AuditLogs, row, ports.InsertOpts{}); err != nil {
		a.Log.ErrorContext(ctx, "audit insert failed", "action", logx.Safe(e.Action), "err", logx.SafeErr(err))
		return a.StoreErr(err, "audit log")
	}
	return nil
}

func nonNilMap(m map[string]any) map[string]any {
	if m == nil {
		return map[string]any{}
	}
	out := make(map[string]any, len(m))
	for k, v := range m {
		out[k] = v
	}
	return out
}

// ---------------------------------------------------------------------------
// publishing

// Publish sends a payload and records metrics; subject prefix label only.
func (a *App) Publish(ctx context.Context, subject, msgID string, payload any) error {
	label := subject
	if parts := strings.Split(subject, "."); len(parts) > 3 {
		label = strings.Join(parts[:3], ".")
	}
	if a.Pub == nil {
		return errors.New("publisher not configured")
	}
	if err := a.Pub.Publish(ctx, subject, msgID, payload); err != nil {
		a.Metrics.Published.WithLabelValues(label, "error").Inc()
		return problem.Unavailable("message bus unavailable", err)
	}
	a.Metrics.Published.WithLabelValues(label, "ok").Inc()
	return nil
}

// ConfigChanged publishes wm.cmd.config.changed for hot reload.
func (a *App) ConfigChanged(ctx context.Context, tenantID, siteID, cameraID, kind, entityID string, version int64, op string) {
	payload := map[string]any{"schema_version": 1, "tenant_id": tenantID, "kind": kind, "version": version, "op": op,
		"at": a.Now().Format(time.RFC3339Nano), "trace_id": telemetry.TraceID(ctx)}
	if siteID != "" {
		payload["site_id"] = siteID
	}
	if cameraID != "" {
		payload["camera_id"] = cameraID
	}
	if entityID != "" {
		payload["entity_id"] = entityID
	}
	if err := a.Publish(ctx, "wm.cmd.config.changed."+tenantID, ids.NewV7(), payload); err != nil {
		// config is persisted; consumers also poll config_version, so log only.
		a.Log.WarnContext(ctx, "config.changed publish failed", "tenant_id", logx.Safe(tenantID), "kind", logx.Safe(kind), "err", logx.SafeErr(err))
	}
}
