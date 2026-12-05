// Package testkit builds a seeded in-memory WatchMAN world for tests:
// two tenants, sites, cameras, system roles, users at every scope and a rule
// catalog. Every message published during a test is validated against the
// contract JSON Schemas on cleanup (contract-first).
package testkit

import (
	"context"
	"io"
	"log/slog"
	"strings"
	"testing"
	"time"

	"github.com/watchman/gateway/internal/adapters/memory"
	"github.com/watchman/gateway/internal/app"
	"github.com/watchman/gateway/internal/contracts"
	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/clock"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/telemetry"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
)

// World is a seeded test environment.
type World struct {
	T     testing.TB
	App   *app.App
	Reg   *app.Registry
	Store *memory.Store
	Bus   *memory.Bus
	Clock *clock.Fake
	IdP   *memory.IdP

	TenantA, TenantB           string
	SiteA1, SiteA2, SiteB1     string
	CamA1, CamA2, CamA3, CamB1 string
	RecorderA1                 string
	// users
	SuperAdmin, Support, OwnerA, AdminA, ManagerA1, ViewerA, TechA, OwnerB, DealerAdmin, Auditor string
	DealerID                                                                                     string
	RoleIDs                                                                                      map[string]string
}

// EvidenceKey is the test signing key.
var EvidenceKey = []byte("0123456789abcdef0123456789abcdef-evidence")

// Rule ids used in tests.
const (
	RuleTray    = "jewellery.counter.tray_out_too_long"
	RuleIntrude = "jewellery.security.after_hours_intrusion"
	RuleFire    = "logistics.safety.fire_smoke"
	RuleFoot    = "jewellery.sales.footfall"
)

// Now is the fixed start time of every world (a Tuesday, 18:30 IST).
var Now = time.Date(2026, 12, 1, 13, 0, 0, 0, time.UTC)

// New builds a world.
func New(t testing.TB) *World {
	t.Helper()
	st := memory.New()
	clk := clock.NewFake(Now)
	st.Now = clk.Now
	for tbl, cols := range map[string][][]string{
		"public.alerts":           {{"tenant_id", "dedupe_key"}},
		"public.alert_recipients": {{"alert_id", "user_id", "channel", "escalation_level"}},
		"public.erp_records":      {{"tenant_id", "record_type", "external_id"}},
		"public.tenants":          {{"slug"}},
		"public.sites":            {{"tenant_id", "code"}},
		"public.api_keys":         {{"key_hash"}},
		"public.roles":            {{"tenant_id", "key"}},
		"public.invoices":         {{"number"}},
	} {
		for _, c := range cols {
			st.AddUnique(tbl, c...)
		}
	}
	bus := memory.NewBus()
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	idp := &memory.IdP{}
	a := app.New(st, st, bus, memory.Signer{}, clk, log, telemetry.NewMetrics("wm_test"), app.Config{
		EvidenceKeyID: "test", EvidenceKey: EvidenceKey, APIKeyPepper: []byte("pepper-pepper-pepper-pepper-pepper!!"), APIKeyEnv: "test",
		SupplierStateCode: "33", PublicBaseURL: "https://api.watchman.test",
	})
	a.IdP = idp
	w := &World{T: t, App: a, Reg: app.NewRegistry(), Store: st, Bus: bus, Clock: clk, IdP: idp, RoleIDs: map[string]string{}}
	w.seed()
	t.Cleanup(w.validateMessages)
	return w
}

// Ctx returns a context authenticated as user (loaded from memberships).
func (w *World) Ctx(userID string) context.Context {
	w.T.Helper()
	p, err := w.App.LoadPrincipal(context.Background(), userID)
	if err != nil {
		w.T.Fatalf("load principal %s: %v", userID, err)
	}
	p.MFAVerified = true
	return app.WithPrincipal(context.Background(), p)
}

// Sys returns a system context.
func (w *World) Sys() context.Context {
	return app.WithPrincipal(context.Background(), app.SystemPrincipal())
}

func (w *World) insert(t *ports.Table, r ports.Row) ports.Row {
	w.T.Helper()
	row, _, err := w.Store.Insert(context.Background(), t, r, ports.InsertOpts{})
	if err != nil {
		w.T.Fatalf("seed %s: %v", t.Name, err)
	}
	return row
}

// Insert exposes seeding to tests.
func (w *World) Insert(t *ports.Table, r ports.Row) ports.Row { return w.insert(t, r) }

func (w *World) user(name, phone string, staff bool) string {
	id := ids.NewV4()
	r := ports.Row{"id": id, "full_name": name, "email": strings.ToLower(strings.ReplaceAll(name, " ", ".")) + "@example.in", "locale": "ta", "is_platform_staff": staff}
	if phone != "" {
		r["phone_e164"] = phone
	}
	w.insert(tables.Profiles, r)
	return id
}

// Grant adds a membership.
func (w *World) Grant(user, role, scope, tenant, site, dealer string) {
	r := ports.Row{"user_id": user, "role_id": w.RoleIDs[role], "scope_type": scope}
	if tenant != "" {
		r["tenant_id"] = tenant
	}
	if site != "" {
		r["site_id"] = site
	}
	if dealer != "" {
		r["dealer_id"] = dealer
	}
	w.insert(tables.Memberships, r)
}

func (w *World) seed() {
	for _, p := range domain.PermissionCatalog {
		w.insert(tables.Permissions, ports.Row{"key": p.Key, "description": p.Key, "platform_only": p.PlatformOnly, "sensitive": p.Sensitive})
	}
	scopes := map[string][]string{"super_admin": {"global"}, "support_agent": {"global"}, "ops_engineer": {"global"}, "dealer_admin": {"dealer"}, "dealer_agent": {"dealer"},
		"tenant_owner": {"tenant"}, "tenant_admin": {"tenant"}, "site_manager": {"tenant", "site"}, "viewer": {"tenant", "site"}, "auditor": {"global", "tenant"},
		"technician": {"global", "dealer", "tenant", "site"}}
	for role, perms := range domain.SystemRoles {
		id := ids.NewV4()
		w.RoleIDs[role] = id
		w.insert(tables.Roles, ports.Row{"id": id, "key": role, "name": role, "is_system": true, "allowed_scopes": scopes[role]})
		for p := range perms {
			w.insert(tables.RolePermissions, ports.Row{"role_id": id, "permission_key": p})
		}
	}
	w.TenantA, w.TenantB = ids.NewV4(), ids.NewV4()
	w.insert(tables.Tenants, ports.Row{"id": w.TenantA, "slug": "kumaran-jewellers", "name": "Kumaran Jewellers", "vertical": "jewellery", "status": "active", "state_code": "33", "gstin": "33AAACK1234A1Z5"})
	w.insert(tables.Tenants, ports.Row{"id": w.TenantB, "slug": "speed-logistics", "name": "Speed Logistics", "vertical": "logistics", "status": "active", "state_code": "29"})
	w.SiteA1, w.SiteA2, w.SiteB1 = ids.NewV4(), ids.NewV4(), ids.NewV4()
	w.insert(tables.Sites, ports.Row{"id": w.SiteA1, "tenant_id": w.TenantA, "code": "TNAGAR", "name": "T. Nagar", "status": "active"})
	w.insert(tables.Sites, ports.Row{"id": w.SiteA2, "tenant_id": w.TenantA, "code": "MYLAPORE", "name": "Mylapore", "status": "active"})
	w.insert(tables.Sites, ports.Row{"id": w.SiteB1, "tenant_id": w.TenantB, "code": "HOSUR", "name": "Hosur Hub", "status": "active"})
	w.RecorderA1 = ids.NewV4()
	w.insert(tables.Recorders, ports.Row{"id": w.RecorderA1, "tenant_id": w.TenantA, "site_id": w.SiteA1, "name": "DVR-1", "vendor": "xmeye", "host": "10.8.0.2"})
	w.CamA1, w.CamA2, w.CamA3, w.CamB1 = ids.NewV4(), ids.NewV4(), ids.NewV4(), ids.NewV4()
	w.insert(tables.Cameras, ports.Row{"id": w.CamA1, "tenant_id": w.TenantA, "site_id": w.SiteA1, "recorder_id": w.RecorderA1, "channel": 1, "name": "Counter 1", "kind": "counter_overhead"})
	w.insert(tables.Cameras, ports.Row{"id": w.CamA2, "tenant_id": w.TenantA, "site_id": w.SiteA1, "recorder_id": w.RecorderA1, "channel": 2, "name": "Entrance", "kind": "entrance"})
	w.insert(tables.Cameras, ports.Row{"id": w.CamA3, "tenant_id": w.TenantA, "site_id": w.SiteA2, "rtsp_url_sub": "rtsp://10.8.0.3:554/sub", "name": "Safe", "kind": "safe"})
	w.insert(tables.Cameras, ports.Row{"id": w.CamB1, "tenant_id": w.TenantB, "site_id": w.SiteB1, "rtsp_url_sub": "rtsp://10.9.0.2:554/sub", "name": "Gate 1", "kind": "anpr"})
	w.DealerID = ids.NewV4()
	w.insert(tables.Dealers, ports.Row{"id": w.DealerID, "name": "Chennai Secure Systems"})
	w.insert(tables.DealerTenants, ports.Row{"dealer_id": w.DealerID, "tenant_id": w.TenantA})

	w.SuperAdmin = w.user("Super Admin", "+919800000001", true)
	w.Support = w.user("Support Desk", "+919800000002", true)
	w.OwnerA = w.user("Owner A", "+919800000010", false)
	w.AdminA = w.user("Admin A", "+919800000011", false)
	w.ManagerA1 = w.user("Manager A1", "+919800000012", false)
	w.ViewerA = w.user("Viewer A", "+919800000013", false)
	w.TechA = w.user("Tech A", "+919800000014", false)
	w.OwnerB = w.user("Owner B", "+919800000020", false)
	w.DealerAdmin = w.user("Dealer Admin", "+919800000030", false)
	w.Auditor = w.user("Auditor A", "", false)
	w.Grant(w.SuperAdmin, "super_admin", "global", "", "", "")
	w.Grant(w.Support, "support_agent", "global", "", "", "")
	w.Grant(w.OwnerA, "tenant_owner", "tenant", w.TenantA, "", "")
	w.Grant(w.AdminA, "tenant_admin", "tenant", w.TenantA, "", "")
	w.Grant(w.ManagerA1, "site_manager", "site", w.TenantA, w.SiteA1, "")
	w.Grant(w.ViewerA, "viewer", "tenant", w.TenantA, "", "")
	w.Grant(w.TechA, "technician", "site", w.TenantA, w.SiteA1, "")
	w.Grant(w.OwnerB, "tenant_owner", "tenant", w.TenantB, "", "")
	w.Grant(w.DealerAdmin, "dealer_admin", "dealer", "", "", w.DealerID)
	w.Grant(w.Auditor, "auditor", "tenant", w.TenantA, "", "")
	w.App.Cfg.SupportUserIDs = []string{w.Support}

	rule := func(id, sev string, emits bool, schema map[string]any, defaults map[string]any, kinds []string) {
		parts := strings.Split(id, ".")
		w.insert(tables.RuleDefinitions, ports.Row{"id": id, "pack": parts[0] + "." + parts[1], "vertical": parts[0], "name": map[string]any{"en": id, "ta": id},
			"logic": "test", "default_severity": sev, "default_thresholds": defaults, "threshold_schema": schema, "default_cooldown_s": int64(300),
			"emits_alert": emits, "phase": "v1", "difficulty": "easy", "enabled": true, "required_camera_kinds": kinds})
	}
	trayschema := map[string]any{"type": "object", "properties": map[string]any{"max_minutes": map[string]any{"type": "integer", "minimum": 1, "maximum": 60}}, "required": []any{"max_minutes"}}
	rule(RuleTray, "medium", true, trayschema, map[string]any{"max_minutes": 5}, []string{"counter_overhead"})
	rule(RuleIntrude, "critical", true, map[string]any{"type": "object"}, map[string]any{}, nil)
	rule(RuleFire, "critical", true, map[string]any{"type": "object"}, map[string]any{}, nil)
	rule(RuleFoot, "info", false, map[string]any{"type": "object"}, map[string]any{}, nil)
	rule("logistics.gate.anpr_entry_exit", "info", false, map[string]any{"type": "object"}, map[string]any{}, nil)
	rule("logistics.gate.plate_seen", "info", false, map[string]any{"type": "object"}, map[string]any{}, nil)
	rule("logistics.gate.unknown_vehicle", "high", true, map[string]any{"type": "object"}, map[string]any{}, nil)
	rule("logistics.gate.detention_exceeded", "medium", true, map[string]any{"type": "object"}, map[string]any{"max_hours": 4}, nil)
	for _, r := range []string{domain.RuleSiteOffline, domain.RuleCameraOffline, domain.RuleAuthFailed, domain.RuleTamper, domain.RuleAlertStorm, domain.RulePanic, domain.RuleDegraded, domain.RuleFrozen} {
		rule(r, "high", true, map[string]any{"type": "object"}, map[string]any{}, nil)
	}
	// v1.2.1 recorder / quality / drill rules (migration 20261205000100)
	for _, r := range []string{app.RuleHDDError, app.RuleRecordingStopped, app.RuleRecordingGap, app.RuleClockDrift, app.RuleRecorderUnreach, app.RuleRecorderAuth, app.RuleImageQuality, app.RuleDrill} {
		sev := "high"
		if r == app.RuleImageQuality || r == app.RuleClockDrift {
			sev = "low"
		}
		rule(r, sev, true, map[string]any{"type": "object"}, map[string]any{}, nil)
	}
}

// validateMessages checks every published payload against its contract schema.
func (w *World) validateMessages() {
	prefixes := []struct{ prefix, schema string }{
		{"wm.alert.raise.", "alert.raise"}, {"wm.alert.ack.", "alert.ack"}, {"wm.alert.delivery.", "alert.delivery"}, {"wm.cmd.clip.request.", "cmd.clip.request"},
		{"wm.cmd.config.changed.", "cmd.config.changed"}, {"wm.cmd.emergency.", "cmd.emergency"}, {"wm.chat.inbound.", "chat.inbound"},
		{"wm.health.service.", "health.service"}, {"wm.dlq.", "dlq"},
	}
	for _, m := range w.Bus.Messages {
		for _, p := range prefixes {
			if strings.HasPrefix(m.Subject, p.prefix) {
				if err := contracts.Validate(p.schema, m.Raw); err != nil {
					w.T.Errorf("published %s violates contract: %v\n%s", m.Subject, err, m.Raw)
				}
			}
		}
	}
}

// EventJSON builds a valid event.detected payload.
func (w *World) EventJSON(tenant, site, cam, rule, sev string, at time.Time, extra map[string]any) map[string]any {
	ev := map[string]any{"schema_version": 1, "event_id": ids.NewV7At(at), "tenant_id": tenant, "site_id": site, "camera_id": cam, "rule_id": rule,
		"pack": strings.Join(strings.Split(rule, ".")[:2], "."), "severity": sev, "started_at": at.UTC().Format(time.RFC3339Nano), "ended_at": nil,
		"detected_at": at.Add(2 * time.Second).UTC().Format(time.RFC3339Nano), "confidence": 0.91,
		"verification": map[string]any{"status": "verified", "provider": "vertex-gemini", "model": "gemini-2.5-flash", "score": 0.88},
		"zone_ids":     []any{}, "objects": []any{map[string]any{"track_id": "t1", "class": "person", "bbox": []any{0.1, 0.1, 0.2, 0.4}, "score": 0.9}},
		"attributes": map[string]any{"duration_s": 312}, "snapshot_key": tenant + "/snap/1.jpg", "clip_request_id": nil}
	for k, v := range extra {
		ev[k] = v
	}
	return ev
}
