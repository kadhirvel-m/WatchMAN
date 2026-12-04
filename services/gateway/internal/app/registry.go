package app

import (
	"context"
	"fmt"
	"github.com/watchman/gateway/internal/platform/netguard"
	"strings"
	"time"

	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/ports"
	. "github.com/watchman/gateway/internal/schema" //nolint:revive // schema DSL reads best unqualified
	"github.com/watchman/gateway/internal/tables"
)

var (
	siteKinds     = []string{"shop", "showroom", "warehouse", "yard", "hub", "office", "workshop"}
	cameraKinds   = []string{"general", "entrance", "counter_overhead", "safe", "anpr", "dock", "gate", "perimeter", "workshop", "ptz"}
	zoneKinds     = []string{"entrance", "door_line", "counter_staff", "counter_customer", "counter_surface", "safe", "workshop", "restricted", "staff_area", "gate_lane", "gate_line", "dock", "dock_door_line", "yard", "parking", "walkway", "perimeter", "custom"}
	severities    = []string{"info", "low", "medium", "high", "critical"}
	channels      = []string{"whatsapp", "sms", "voice", "push", "email", "web"}
	vendors       = []string{"xmeye", "dahua", "hikvision", "cpplus", "prama", "uniview", "onvif", "generic"}
	priorities    = []string{"p1", "p2", "p3", "p4"}
	clockRe       = `^([01][0-9]|2[0-3]):[0-5][0-9]$`
	tzRe          = `^[A-Za-z_]+(/[A-Za-z0-9_+-]+)*$`
	rtspRe        = `^rtsps?://[^@\s]+$`
	hostRe        = `^[A-Za-z0-9.:-]{1,253}$`
	point         = S{"type": "array", "items": Num(0, 1), "minItems": 2, "maxItems": 2}
	timeWindow    = Obj(S{"days": S{"type": "array", "items": Int(1, 7), "minItems": 1, "maxItems": 7, "uniqueItems": true}, "start": Pattern(clockRe), "end": Pattern(clockRe)}, "days", "start", "end")
	credentialsIn = Obj(S{"username": StrMin(1, 128), "password": StrMin(1, 256)}, "username", "password")
)

func uuidFilter(col string) FilterParam { return FilterParam{Col: col, Op: ports.OpEq, Kind: "uuid"} }
func enumFilter(col string, vals ...string) FilterParam {
	return FilterParam{Col: col, Op: ports.OpIn, Kind: "enum", Enum: vals}
}
func boolFilter(col string) FilterParam { return FilterParam{Col: col, Op: ports.OpEq, Kind: "bool"} }

// Registry holds every generic resource by URL name.
type Registry struct {
	byName map[string]*Resource
	order  []string
}

// Get returns a resource.
func (r *Registry) Get(name string) *Resource { return r.byName[name] }

// Names returns resource names in registration order.
func (r *Registry) Names() []string { return append([]string(nil), r.order...) }

func (r *Registry) add(res *Resource) {
	if err := res.Compile(); err != nil {
		panic(err)
	}
	r.byName[res.Name] = res
	r.order = append(r.order, res.Name)
}

// NewRegistry builds and compiles all generic resources.
func NewRegistry() *Registry {
	reg := &Registry{byName: map[string]*Resource{}}
	reg.add(&Resource{Name: "tenants", Table: tables.Tenants, ReadPerm: domain.PermTenantsRead, WritePerm: domain.PermTenantsWrite, UpdateSchema: TenantUpdateSchema,
		Filters: map[string]FilterParam{"status": enumFilter("status", "onboarding", "shadow", "active", "grace", "read_only", "paused", "cancelled"), "q": {Col: "name", Op: ports.OpILike},
			"vertical": enumFilter("vertical", "jewellery", "logistics", "both")},
		Validate: func(ctx context.Context, a *App, op Op, tenantID string, body, existing ports.Row) error {
			if g := body.Str("gstin"); g != "" && !domain.GSTINValid(g) {
				return problem.Validation("tenant.invalid_gstin", "GSTIN checksum is invalid", problem.FieldError{Field: "gstin", Message: "invalid checksum"})
			}
			if tz := body.Str("timezone"); tz != "" {
				if _, err := time.LoadLocation(tz); err != nil {
					return problem.Validation("invalid_timezone", "unknown IANA time zone")
				}
			}
			return nil
		}})
	site := S{
		"tenant_id": UUID(), "code": Pattern(`^[A-Za-z0-9_-]{1,32}$`), "name": StrMin(1, 200), "kind": Enum(siteKinds...),
		"address": OpenObj(), "latitude": Num(-90, 90), "longitude": Num(-180, 180), "timezone": Pattern(tzRe),
		"business_hours": OpenObj(), "connection_mode": Enum("connector", "port_forward", "direct_fibre"),
		"upload_mbps_tested": Num(0, 10000), "risk_ack_signed_at": Nullable(Time()), "shadow_mode_until": Nullable(Time()),
		"status": Enum("onboarding", "shadow", "active", "paused", "decommissioned"),
	}
	reg.add(&Resource{Name: "sites", Table: tables.Sites, ReadPerm: domain.PermSitesRead, WritePerm: domain.PermSitesWrite,
		CreateSchema: Obj(site, "code", "name"), UpdateSchema: Partial(Obj(without(site, "tenant_id"))), Delete: DeleteSoft, ConfigKind: "camera",
		Filters:  map[string]FilterParam{"status": enumFilter("status", "onboarding", "shadow", "active", "paused", "decommissioned"), "q": {Col: "name", Op: ports.OpILike}},
		Validate: validateSite})

	recorder := S{"tenant_id": UUID(), "site_id": UUID(), "name": StrMin(1, 200), "vendor": Enum(vendors...), "model": Str(100), "firmware": Str(100),
		"host": Pattern(hostRe), "rtsp_port": Int(1, 65535), "http_port": Int(1, 65535), "channels": Int(1, 256), "max_sessions": Int(1, 64),
		"credentials": credentialsIn}
	reg.add(&Resource{Name: "recorders", Table: tables.Recorders, ReadPerm: domain.PermCamerasRead, WritePerm: domain.PermCamerasWrite,
		CreateSchema: Obj(recorder, "site_id", "name", "vendor", "host"), UpdateSchema: Partial(Obj(without(recorder, "tenant_id", "site_id"))),
		Delete: DeleteSoft, ConfigKind: "camera", Parents: []ParentRef{{Col: "site_id", Table: tables.Sites}},
		Filters: map[string]FilterParam{"site_id": uuidFilter("site_id")}, Validate: validateCredentials})

	camera := S{"tenant_id": UUID(), "site_id": UUID(), "recorder_id": Nullable(UUID()), "channel": Int(1, 256), "name": StrMin(1, 120),
		"kind": Enum(cameraKinds...), "rtsp_url_main": Nullable(Pattern(rtspRe)), "rtsp_url_sub": Nullable(Pattern(rtspRe)), "onvif_profile": Str(100),
		"analysis_enabled": Bool(), "analysis_fps": Num(0.5, 15), "use_main_stream": Bool(), "resolution": Pattern(`^[0-9]{2,5}x[0-9]{2,5}$`),
		"codec": Enum("h264", "h265", "mjpeg"), "profiles": OpenObj(), "credentials": credentialsIn}
	reg.add(&Resource{Name: "cameras", Table: tables.Cameras, ReadPerm: domain.PermCamerasRead, WritePerm: domain.PermCamerasWrite,
		CreateSchema: Obj(camera, "site_id", "name"), UpdateSchema: Partial(Obj(without(camera, "tenant_id", "site_id"))),
		Delete: DeleteSoft, ConfigKind: "camera", Parents: []ParentRef{{Col: "site_id", Table: tables.Sites}, {Col: "recorder_id", Table: tables.Recorders, SiteMatch: true}},
		Filters: map[string]FilterParam{"site_id": uuidFilter("site_id"), "status": enumFilter("status", "unknown", "online", "degraded", "offline", "tampered", "auth_failed", "unreachable"),
			"kind": enumFilter("kind", cameraKinds...), "analysis_enabled": boolFilter("analysis_enabled")},
		Validate: validateCamera})

	zone := S{"tenant_id": UUID(), "site_id": UUID(), "camera_id": UUID(), "name": StrMin(1, 120), "kind": Enum(zoneKinds...),
		"shape_type": Enum("polygon", "line"), "polygon": S{"type": "array", "items": point, "minItems": 2, "maxItems": 64},
		"direction": Nullable(Enum("in", "out", "both")), "attributes": OpenObj(), "enabled": Bool()}
	reg.add(&Resource{Name: "zones", Table: tables.Zones, ReadPerm: domain.PermZonesRead, WritePerm: domain.PermZonesWrite,
		CreateSchema: Obj(zone, "site_id", "camera_id", "name", "kind", "polygon"), UpdateSchema: Partial(Obj(without(zone, "tenant_id", "site_id", "camera_id"))),
		Delete: DeleteSoft, ConfigKind: "zone", Parents: []ParentRef{{Col: "site_id", Table: tables.Sites}, {Col: "camera_id", Table: tables.Cameras, SiteMatch: true}},
		Filters:  map[string]FilterParam{"site_id": uuidFilter("site_id"), "camera_id": uuidFilter("camera_id"), "kind": enumFilter("kind", zoneKinds...)},
		Validate: validateZone})

	sched := S{"tenant_id": UUID(), "site_id": Nullable(UUID()), "name": StrMin(1, 120), "kind": Enum("business_hours", "after_hours", "always", "custom"),
		"timezone": Pattern(tzRe), "windows": Arr(timeWindow, 28), "exceptions": Arr(Obj(S{"date": Date(), "closed": Bool(), "start": Pattern(clockRe), "end": Pattern(clockRe)}, "date"), 366)}
	reg.add(&Resource{Name: "schedules", Table: tables.Schedules, ReadPerm: domain.PermSchedulesRead, WritePerm: domain.PermSchedulesWrite,
		CreateSchema: Obj(sched, "name"), UpdateSchema: Partial(Obj(without(sched, "tenant_id", "site_id"))), Delete: DeleteSoft, ConfigKind: "rule",
		Parents: []ParentRef{{Col: "site_id", Table: tables.Sites}}, Filters: map[string]FilterParam{"site_id": uuidFilter("site_id")}, Validate: validateSchedule})

	level := Obj(S{"level": Int(0, 10), "after_s": Int(0, 86400), "channels": Arr(Enum("whatsapp", "sms", "voice", "push"), 4),
		"targets": Arr(Obj(S{"user_id": UUID(), "role": Str(64), "watchman_support": Bool(), "channels": Arr(Enum("whatsapp", "sms", "voice", "push"), 4)}), 50)}, "level", "after_s", "targets")
	esc := S{"tenant_id": UUID(), "site_id": Nullable(UUID()), "name": StrMin(1, 120), "levels": S{"type": "array", "items": level, "minItems": 1, "maxItems": 10},
		"min_severity": Enum(severities...), "repeat_last_level": Bool(), "is_default": Bool()}
	reg.add(&Resource{Name: "escalation-policies", Table: tables.EscalationPolicies, ReadPerm: domain.PermNotifyPolicyRead, WritePerm: domain.PermNotifyPolicyWrite,
		CreateSchema: Obj(esc, "name", "levels"), UpdateSchema: Partial(Obj(without(esc, "tenant_id", "site_id"))), Delete: DeleteSoft, ConfigKind: "notify_policy",
		Parents: []ParentRef{{Col: "site_id", Table: tables.Sites}}, Filters: map[string]FilterParam{"site_id": uuidFilter("site_id")}, Validate: validateEscalation})

	np := S{"tenant_id": UUID(), "site_id": Nullable(UUID()), "user_id": Nullable(UUID()),
		"quiet_hours": Arr(timeWindow, 14), "quiet_min_severity_passthrough": Enum("high", "critical"), "digest_enabled": Bool(),
		"digest_time_local": Pattern(clockRe), "channels": S{"type": "array", "items": Enum(channels...), "minItems": 1, "maxItems": 6, "uniqueItems": true},
		"locale": Nullable(Enum("en", "ta")), "max_alerts_per_hour": Int(1, 1000), "daily_summary": Bool()}
	reg.add(&Resource{Name: "notification-policies", Table: tables.NotificationPolicies, ReadPerm: domain.PermNotifyPolicyRead, WritePerm: domain.PermNotifyPolicyWrite,
		CreateSchema: Obj(np), UpdateSchema: Partial(Obj(without(np, "tenant_id", "site_id", "user_id"))), Delete: DeleteSoft, ConfigKind: "notify_policy",
		Parents: []ParentRef{{Col: "site_id", Table: tables.Sites}}, Filters: map[string]FilterParam{"site_id": uuidFilter("site_id"), "user_id": uuidFilter("user_id")}})

	ruleCfg := S{"tenant_id": UUID(), "site_id": Nullable(UUID()), "camera_id": Nullable(UUID()), "rule_id": Pattern(`^(jewellery|logistics|platform)\.[a-z_]+\.[a-z0-9_]+$`),
		"enabled": Bool(), "shadow": Bool(), "severity": Nullable(Enum(severities...)), "thresholds": OpenObj(), "zone_ids": Arr(UUID(), 32),
		"schedule_id": Nullable(UUID()), "cooldown_s": Nullable(Int(0, 86400)), "verification_policy": Nullable(Obj(S{"mode": Enum("none", "classifier", "vlm"), "min_score": Num(0, 1), "frames": Int(1, 8)})),
		"escalation_policy_id": Nullable(UUID()), "notification_policy_id": Nullable(UUID())}
	reg.add(&Resource{Name: "rule-configs", Table: tables.RuleConfigs, ReadPerm: domain.PermRulesRead, WritePerm: domain.PermRulesWrite,
		CreateSchema: Obj(ruleCfg, "rule_id"), UpdateSchema: Partial(Obj(without(ruleCfg, "tenant_id", "site_id", "camera_id", "rule_id"))), Delete: DeleteSoft, ConfigKind: "rule",
		Parents: []ParentRef{{Col: "site_id", Table: tables.Sites}, {Col: "camera_id", Table: tables.Cameras, SiteMatch: true}, {Col: "schedule_id", Table: tables.Schedules},
			{Col: "escalation_policy_id", Table: tables.EscalationPolicies}, {Col: "notification_policy_id", Table: tables.NotificationPolicies}, {Col: "zone_ids", Table: tables.Zones}},
		Filters:  map[string]FilterParam{"site_id": uuidFilter("site_id"), "camera_id": uuidFilter("camera_id"), "rule_id": {Col: "rule_id", Op: ports.OpEq}, "enabled": boolFilter("enabled")},
		Validate: validateRuleConfig})

	reg.add(&Resource{Name: "rule-definitions", Table: tables.RuleDefinitions, ReadPerm: domain.PermRulesRead, WritePerm: domain.PermRuleCatalogWrite, Global: true, PublicRead: true,
		UpdateSchema: Partial(Obj(S{"enabled": Bool(), "default_thresholds": OpenObj(), "threshold_schema": OpenObj(), "default_cooldown_s": Int(0, 86400), "default_severity": Enum(severities...)})),
		Filters:      map[string]FilterParam{"pack": {Col: "pack", Op: ports.OpEq}, "vertical": enumFilter("vertical", "jewellery", "logistics", "platform"), "phase": enumFilter("phase", "v1", "v1.5", "v2")},
		// v1.2.1: tenant-owned custom.* prompt rules never appear in the shared catalogue.
		Scope: func(_ context.Context, q *ports.Query) {
			q.Filters = append(q.Filters, ports.Filter{Col: "custom_tenant_id", Op: ports.OpIsNull})
		},
		OrderCol: "id"})

	staff := S{"tenant_id": UUID(), "site_id": Nullable(UUID()), "profile_id": Nullable(UUID()), "employee_code": Str(64), "full_name": StrMin(1, 200),
		"phone_e164": Nullable(Phone()), "designation": Str(100), "erp_salesperson_ref": Str(100), "attendance_mode": Enum("face", "manual", "pin"),
		"active": Bool(), "joined_on": Nullable(Date()), "left_on": Nullable(Date())}
	reg.add(&Resource{Name: "staff", Table: tables.Staff, ReadPerm: domain.PermStaffRead, WritePerm: domain.PermStaffWrite,
		CreateSchema: Obj(staff, "full_name"), UpdateSchema: Partial(Obj(without(staff, "tenant_id"))), Delete: DeleteSoft, ConfigKind: "staff",
		Parents: []ParentRef{{Col: "site_id", Table: tables.Sites}}, Filters: map[string]FilterParam{"site_id": uuidFilter("site_id"), "active": boolFilter("active"), "q": {Col: "full_name", Op: ports.OpILike}},
		Validate: validateStaff})

	consent := S{"tenant_id": UUID(), "staff_id": UUID(), "purpose": Enum("face_attendance", "monitoring_notice", "whatsapp_contact"), "notice_version": StrMin(1, 32),
		"notice_locale": Enum("en", "ta"), "method": Enum("signed_paper", "e_sign", "in_app", "whatsapp"), "evidence_key": Str(512), "expires_at": Nullable(Time())}
	reg.add(&Resource{Name: "staff-consents", Table: tables.StaffConsents, ReadPerm: domain.PermConsentRead, WritePerm: domain.PermConsentWrite,
		CreateSchema: Obj(consent, "staff_id", "purpose", "notice_version", "method"), Parents: []ParentRef{{Col: "staff_id", Table: tables.Staff}},
		Filters: map[string]FilterParam{"staff_id": uuidFilter("staff_id"), "status": enumFilter("status", "granted", "withdrawn", "expired")}, Validate: validateConsent})

	att := S{"tenant_id": UUID(), "site_id": UUID(), "staff_id": UUID(), "work_date": Date(), "first_in_at": Nullable(Time()), "last_out_at": Nullable(Time()),
		"source": Enum("manual", "pin"), "note": Str(1000)}
	reg.add(&Resource{Name: "attendance", Table: tables.Attendance, ReadPerm: domain.PermAttendanceRead, WritePerm: domain.PermAttendanceWrite,
		CreateSchema: Obj(att, "site_id", "staff_id", "work_date", "source"), UpdateSchema: Partial(Obj(S{"first_in_at": Nullable(Time()), "last_out_at": Nullable(Time()), "note": Str(1000)})),
		Parents: []ParentRef{{Col: "site_id", Table: tables.Sites}, {Col: "staff_id", Table: tables.Staff}}, OrderCol: "work_date",
		Filters: map[string]FilterParam{"site_id": uuidFilter("site_id"), "staff_id": uuidFilter("staff_id"), "from": {Col: "work_date", Op: ports.OpGte, Kind: "string"}, "to": {Col: "work_date", Op: ports.OpLte, Kind: "string"}},
		Validate: func(ctx context.Context, a *App, op Op, tenantID string, body, existing ports.Row) error {
			if op == OpCreate {
				if p := PrincipalFrom(ctx); p != nil && p.UserID != "" {
					body["marked_by"] = p.UserID
				}
			}
			return nil
		}})

	integ := S{"tenant_id": UUID(), "site_id": Nullable(UUID()), "kind": Enum("jewellery_erp", "logistics_erp", "eway_bill", "vahan", "csv_import", "webhook", "tally", "custom_api"),
		"name": StrMin(1, 120), "provider": Str(64), "config": OpenObj(), "schedule_cron": Nullable(Pattern(`^(\S+\s+){4}\S+$`)), "field_mapping": OpenObj(),
		"status": Enum("active", "paused", "disabled"), "credentials": Obj(S{"api_key": Str(512), "username": Str(128), "password": Str(256), "webhook_secret": StrMin(16, 256)})}
	reg.add(&Resource{Name: "integrations", Table: tables.Integrations, ReadPerm: domain.PermIntegrationsRead, WritePerm: domain.PermIntegrationsWrite,
		CreateSchema: Obj(integ, "kind", "name"), UpdateSchema: Partial(Obj(without(integ, "tenant_id", "kind"))), Delete: DeleteSoft,
		Parents: []ParentRef{{Col: "site_id", Table: tables.Sites}}, Filters: map[string]FilterParam{"kind": enumFilter("kind", "jewellery_erp", "logistics_erp", "eway_bill", "vahan", "csv_import", "webhook", "tally", "custom_api")},
		Validate: validateIntegration})
	reg.add(&Resource{Name: "integration-runs", Table: tables.IntegrationRuns, ReadPerm: domain.PermIntegrationsRead, WritePerm: domain.PermIntegrationsWrite,
		Filters: map[string]FilterParam{"integration_id": uuidFilter("integration_id"), "status": enumFilter("status", "queued", "running", "succeeded", "partial", "failed", "cancelled")}})
	reg.add(&Resource{Name: "erp-records", Table: tables.ErpRecords, ReadPerm: domain.PermERPRead, WritePerm: domain.PermIntegrationsWrite, OrderCol: "occurred_at",
		Filters: map[string]FilterParam{"site_id": uuidFilter("site_id"), "record_type": enumFilter("record_type", "bill", "trip", "lr", "waybill", "eway_bill", "scan", "dock_schedule"),
			"vehicle_number": {Col: "vehicle_number", Op: ports.OpEq}, "document_number": {Col: "document_number", Op: ports.OpEq}, "external_id": {Col: "external_id", Op: ports.OpEq},
			"from": {Col: "occurred_at", Op: ports.OpGte, Kind: "time"}, "to": {Col: "occurred_at", Op: ports.OpLt, Kind: "time"}}})
	reg.add(&Resource{Name: "vehicles-seen", Table: tables.VehiclesSeen, ReadPerm: domain.PermVehiclesRead, WritePerm: domain.PermIntegrationsWrite, OrderCol: "created_at",
		Filters: map[string]FilterParam{"site_id": uuidFilter("site_id"), "plate": {Col: "plate", Op: ports.OpEq}, "status": enumFilter("status", "on_site", "exited", "unpaired", "exit_only"),
			"expected": boolFilter("expected"), "from": {Col: "created_at", Op: ports.OpGte, Kind: "time"}, "to": {Col: "created_at", Op: ports.OpLt, Kind: "time"}}})

	mw := S{"tenant_id": UUID(), "site_id": Nullable(UUID()), "camera_id": Nullable(UUID()), "starts_at": Time(), "ends_at": Time(), "reason": StrMin(3, 500), "allow_critical": Bool()}
	reg.add(&Resource{Name: "maintenance-windows", Table: tables.MaintenanceWindows, ReadPerm: domain.PermMaintenanceRead, WritePerm: domain.PermMaintenanceWrite,
		CreateSchema: Obj(mw, "starts_at", "ends_at", "reason"), UpdateSchema: Partial(Obj(S{"ends_at": Time(), "reason": StrMin(3, 500), "allow_critical": Bool()})),
		ConfigKind: "maintenance", Parents: []ParentRef{{Col: "site_id", Table: tables.Sites}, {Col: "camera_id", Table: tables.Cameras, SiteMatch: true}},
		Filters: map[string]FilterParam{"site_id": uuidFilter("site_id")}, Validate: validateMaintenance})

	flag := S{"key": Pattern(`^[a-z0-9_.-]{2,100}$`), "tenant_id": Nullable(UUID()), "site_id": Nullable(UUID()), "enabled": Bool(), "value": S{},
		"rollout_percent": Int(0, 100), "description": Str(500), "is_kill_switch": Bool(), "expires_at": Nullable(Time())}
	reg.add(&Resource{Name: "feature-flags", Table: tables.FeatureFlags, ReadPerm: domain.PermFlagsRead, WritePerm: domain.PermFlagsWrite,
		CreateSchema: Obj(flag, "key", "enabled"), UpdateSchema: Partial(Obj(without(flag, "key", "tenant_id", "site_id"))), Delete: DeleteHard, ConfigKind: "flags",
		Filters: map[string]FilterParam{"key": {Col: "key", Op: ports.OpEq}}, Validate: validateFlag})

	inc := S{"kind": Enum("platform", "security_case"), "tenant_id": Nullable(UUID()), "site_id": Nullable(UUID()), "title": StrMin(3, 300), "description": Str(20000),
		"priority": Enum(priorities...), "status": Enum("open", "investigating", "identified", "monitoring", "resolved", "closed"), "affected_services": Arr(Str(64), 20),
		"alert_ids": Arr(UUID(), 100), "commander_id": Nullable(UUID()), "cert_in_reportable": Bool(), "cert_in_reported_at": Nullable(Time()), "postmortem_url": Str(1000), "legal_hold": Bool()}
	reg.add(&Resource{Name: "incidents", Table: tables.Incidents, ReadPerm: domain.PermIncidentsRead, WritePerm: domain.PermIncidentsWrite,
		CreateSchema: Obj(inc, "kind", "title"), UpdateSchema: Partial(Obj(without(inc, "kind", "tenant_id"))),
		Parents:  []ParentRef{{Col: "site_id", Table: tables.Sites}, {Col: "alert_ids", Table: tables.Alerts}},
		Filters:  map[string]FilterParam{"status": enumFilter("status", "open", "investigating", "identified", "monitoring", "resolved", "closed"), "priority": enumFilter("priority", priorities...)},
		Validate: validateIncident})

	ticket := S{"tenant_id": UUID(), "site_id": Nullable(UUID()), "subject": StrMin(3, 300), "description": Str(20000),
		"category": Enum("general", "camera", "alerts", "billing", "account", "privacy", "integration", "bug", "feature"), "priority": Enum(priorities...),
		"channel": Enum("web", "mobile", "whatsapp", "email", "phone"), "related_alert_id": Nullable(UUID())}
	reg.add(&Resource{Name: "support-tickets", Table: tables.SupportTickets, ReadPerm: domain.PermSupportRead, WritePerm: domain.PermSupportWrite,
		CreateSchema: Obj(ticket, "subject"), UpdateSchema: Partial(Obj(S{"status": Enum("open", "pending_customer", "pending_internal", "resolved", "closed"), "priority": Enum(priorities...),
			"assignee_id": Nullable(UUID()), "category": ticket["category"], "description": Str(20000)})),
		Parents:  []ParentRef{{Col: "site_id", Table: tables.Sites}, {Col: "related_alert_id", Table: tables.Alerts}},
		Filters:  map[string]FilterParam{"status": enumFilter("status", "open", "pending_customer", "pending_internal", "resolved", "closed"), "priority": enumFilter("priority", priorities...)},
		Validate: validateTicket})
	reg.add(&Resource{Name: "support-ticket-comments", Table: tables.SupportTicketComments, ReadPerm: domain.PermSupportRead, WritePerm: domain.PermSupportWrite,
		CreateSchema: Obj(S{"tenant_id": UUID(), "ticket_id": UUID(), "body": StrMin(1, 20000), "internal": Bool(), "attachment_keys": Arr(Str(512), 10)}, "ticket_id", "body"),
		Parents:      []ParentRef{{Col: "ticket_id", Table: tables.SupportTickets}}, Filters: map[string]FilterParam{"ticket_id": uuidFilter("ticket_id")}, Validate: validateTicketComment})

	ai := S{"tenant_id": Nullable(UUID()), "task": Enum("verify", "assistant", "caption", "embed", "summary", "transcribe", "translate", "tts"),
		"chain":              S{"type": "array", "minItems": 1, "maxItems": 8, "items": Obj(S{"provider": Enum("vertex_gemini", "anthropic", "openai", "azure_openai", "bedrock", "vllm", "ollama", "sarvam"), "model": StrMin(1, 128), "timeout_ms": Int(100, 120000), "region": Str(64)}, "provider", "model")},
		"daily_budget_paise": Nullable(Int(0, 1e12)), "monthly_budget_paise": Nullable(Int(0, 1e13)), "alert_at_percent": Int(1, 100),
		"degrade_to": Nullable(OpenObj()), "pii_redaction": Bool(), "allow_cross_border": Bool(), "enabled": Bool(), "credentials": Obj(S{"api_key": StrMin(8, 512)}, "api_key")}
	reg.add(&Resource{Name: "ai-provider-configs", Table: tables.AiProviderConfigs, ReadPerm: domain.PermAIConfigRead, WritePerm: domain.PermAIConfigWrite,
		CreateSchema: Obj(ai, "task", "chain"), UpdateSchema: Partial(Obj(without(ai, "tenant_id", "task"))), Delete: DeleteHard, ConfigKind: "ai_policy",
		Filters: map[string]FilterParam{"task": enumFilter("task", "verify", "assistant", "caption", "embed", "summary", "transcribe", "translate", "tts")}, Validate: validateAIConfig})

	reg.add(&Resource{Name: "site-surveys", Table: tables.SiteSurveys, ReadPerm: domain.PermSurveyRead, WritePerm: domain.PermSurveyWrite,
		CreateSchema: Obj(S{"tenant_id": UUID(), "site_id": UUID(), "checklist": OpenObj(), "upload_mbps": Num(0, 10000), "jitter_ms": Num(0, 100000), "photo_keys": Arr(Str(512), 50), "notes": Str(5000),
			"status": Enum("draft", "submitted")}, "site_id"),
		UpdateSchema: Partial(Obj(S{"checklist": OpenObj(), "upload_mbps": Num(0, 10000), "jitter_ms": Num(0, 100000), "photo_keys": Arr(Str(512), 50), "notes": Str(5000), "status": Enum("draft", "submitted", "approved", "rejected")})),
		Parents:      []ParentRef{{Col: "site_id", Table: tables.Sites}}, Filters: map[string]FilterParam{"site_id": uuidFilter("site_id")},
		Validate: func(ctx context.Context, a *App, op Op, tenantID string, body, existing ports.Row) error {
			if op == OpCreate {
				if p := PrincipalFrom(ctx); p != nil && p.UserID != "" {
					body["technician_id"] = p.UserID
				}
			}
			return nil
		}})
	reg.add(&Resource{Name: "site-connectors", Table: tables.SiteConnectors, ReadPerm: domain.PermConnectorRead, WritePerm: domain.PermConnectorWrite,
		CreateSchema: Obj(S{"tenant_id": UUID(), "site_id": UUID(), "serial": Str(64), "public_key": Pattern(`^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw480]=$`), "tunnel_ip": S{"type": "string", "format": "ipv4"},
			"allowed_ips": Arr(Pattern(`^[0-9.]+/[0-9]{1,2}$`), 16)}, "site_id", "public_key", "tunnel_ip"),
		UpdateSchema: Partial(Obj(S{"status": Enum("provisioned", "online", "offline", "revoked"), "serial": Str(64)})),
		Parents:      []ParentRef{{Col: "site_id", Table: tables.Sites}}, Filters: map[string]FilterParam{"site_id": uuidFilter("site_id")}})

	reg.add(&Resource{Name: "plans", Table: tables.Plans, ReadPerm: domain.PermBillingRead, WritePerm: domain.PermPlansWrite, Global: true, PublicRead: true,
		CreateSchema: Obj(S{"code": Pattern(`^[a-z0-9_]{2,64}$`), "vertical": Enum("jewellery", "logistics", "any"), "kind": Enum("base", "addon", "setup", "usage", "deposit"),
			"name": I18n(200), "description": Str(2000), "price_paise": Int(0, 1e12), "billing_period": Enum("month", "one_time", "usage"),
			"unit": Enum("site", "store", "hq", "camera", "lane", "export", "unit"), "max_cameras": Int(1, 10000), "included_packs": Arr(Str(64), 32),
			"retention_days": Enum2Int(30, 90, 365), "min_term_months": Int(0, 60), "features": OpenObj(), "active": Bool()}, "code", "vertical", "kind", "name", "price_paise", "billing_period"),
		UpdateSchema: Partial(Obj(S{"name": I18n(200), "description": Str(2000), "price_paise": Int(0, 1e12), "active": Bool(), "features": OpenObj(),
			"retention_days": Nullable(Enum2Int(30, 90, 365)), "max_cameras": Nullable(Int(1, 10000))})),
		Filters: map[string]FilterParam{"vertical": enumFilter("vertical", "jewellery", "logistics", "any"), "active": boolFilter("active")}})
	reg.add(&Resource{Name: "subscriptions", Table: tables.Subscriptions, ReadPerm: domain.PermBillingRead, WritePerm: domain.PermBillingWrite,
		CreateSchema: Obj(S{"tenant_id": UUID(), "plan_id": UUID(), "quantity": Int(1, 10000), "billing_interval": Enum("month", "year"), "retention_days": Enum2Int(30, 90, 365),
			"current_period_start": Time(), "current_period_end": Time(), "trial_end": Nullable(Time()), "dealer_id": Nullable(UUID()), "status": Enum("trialing", "active")}, "tenant_id", "plan_id", "current_period_end"),
		UpdateSchema: Partial(Obj(S{"quantity": Int(1, 10000), "retention_days": Enum2Int(30, 90, 365), "cancel_at": Nullable(Time()), "plan_id": UUID()})),
		Parents:      []ParentRef{{Col: "plan_id", Table: tables.Plans}}, Filters: map[string]FilterParam{"status": enumFilter("status", "trialing", "active", "past_due", "grace", "read_only", "paused", "cancelled", "expired")},
		ConfigKind: "subscription"})
	reg.add(&Resource{Name: "invoices", Table: tables.Invoices, ReadPerm: domain.PermBillingRead, WritePerm: domain.PermBillingWrite,
		Filters: map[string]FilterParam{"status": enumFilter("status", "draft", "issued", "paid", "partially_paid", "void", "overdue", "written_off")}})
	reg.add(&Resource{Name: "invoice-lines", Table: tables.InvoiceLines, ReadPerm: domain.PermBillingRead, WritePerm: domain.PermBillingWrite,
		Filters: map[string]FilterParam{"invoice_id": uuidFilter("invoice_id")}})
	reg.add(&Resource{Name: "payments", Table: tables.Payments, ReadPerm: domain.PermBillingRead, WritePerm: domain.PermBillingWrite, Hidden: []string{"raw"},
		Filters: map[string]FilterParam{"invoice_id": uuidFilter("invoice_id"), "status": enumFilter("status", "created", "authorized", "captured", "failed", "refunded", "partially_refunded")}})
	reg.add(&Resource{Name: "reports", Table: tables.Reports, ReadPerm: domain.PermReportsRead, WritePerm: domain.PermReportsRead, OrderCol: "period_start",
		Filters: map[string]FilterParam{"site_id": uuidFilter("site_id"), "kind": enumFilter("kind", "daily_summary", "weekly", "monthly", "sla", "custom")}})
	reg.add(&Resource{Name: "clips", Table: tables.Clips, ReadPerm: domain.PermClipsRead, WritePerm: domain.PermClipsRequest,
		Filters: map[string]FilterParam{"site_id": uuidFilter("site_id"), "camera_id": uuidFilter("camera_id"), "event_id": uuidFilter("event_id"), "status": enumFilter("status", "requested", "ok", "partial", "failed", "purged")}})
	reg.add(&Resource{Name: "evidence-packs", Table: tables.EvidencePacks, ReadPerm: domain.PermEvidenceRead, WritePerm: domain.PermEvidenceCreate,
		Filters: map[string]FilterParam{"site_id": uuidFilter("site_id"), "status": enumFilter("status", "building", "sealed", "failed"), "case_ref": {Col: "case_ref", Op: ports.OpEq}}})
	reg.add(&Resource{Name: "camera-health", Table: tables.CameraHealth, ReadPerm: domain.PermCamerasRead, WritePerm: domain.PermSystemAdmin, OrderCol: "reported_at",
		Filters: map[string]FilterParam{"site_id": uuidFilter("site_id"), "status": enumFilter("status", "unknown", "online", "degraded", "offline", "tampered", "auth_failed", "unreachable")}})
	reg.add(&Resource{Name: "config-versions", Table: tables.ConfigVersions, ReadPerm: domain.PermConfigRead, WritePerm: domain.PermConfigRollback,
		Filters: map[string]FilterParam{"entity_type": enumFilter("entity_type", "cameras", "zones", "rule_configs", "schedules", "sites", "escalation_policies", "notification_policies", "recorders"),
			"entity_id": uuidFilter("entity_id"), "site_id": uuidFilter("site_id")}})
	reg.add(&Resource{Name: "audit-logs", Table: tables.AuditLogs, ReadPerm: domain.PermAuditRead, WritePerm: domain.PermSystemAdmin, OrderCol: "occurred_at",
		Filters: map[string]FilterParam{"actor_id": uuidFilter("actor_id"), "resource_type": {Col: "resource_type", Op: ports.OpEq}, "resource_id": {Col: "resource_id", Op: ports.OpEq},
			"action": {Col: "action", Op: ports.OpEq}, "site_id": uuidFilter("site_id"), "from": {Col: "occurred_at", Op: ports.OpGte, Kind: "time"}, "to": {Col: "occurred_at", Op: ports.OpLt, Kind: "time"}}})
	reg.add(&Resource{Name: "alert-deliveries", Table: tables.AlertDeliveries, ReadPerm: domain.PermAlertsRead, WritePerm: domain.PermSystemAdmin, OrderCol: "at",
		Filters: map[string]FilterParam{"alert_id": uuidFilter("alert_id"), "status": enumFilter("status", "queued", "sent", "delivered", "read", "failed")}})
	reg.add(&Resource{Name: "incident-timeline", Table: tables.IncidentTimeline, ReadPerm: domain.PermIncidentsRead, WritePerm: domain.PermIncidentsWrite, OrderCol: "at",
		CreateSchema: Obj(S{"incident_id": UUID(), "tenant_id": Nullable(UUID()), "kind": Enum("note", "status_change", "notification", "action", "evidence"), "body": StrMin(1, 20000), "internal": Bool(), "data": OpenObj()}, "incident_id", "kind", "body"),
		Parents:      []ParentRef{{Col: "incident_id", Table: tables.Incidents}}, Filters: map[string]FilterParam{"incident_id": uuidFilter("incident_id")},
		Validate: func(ctx context.Context, a *App, op Op, tenantID string, body, existing ports.Row) error {
			if p := PrincipalFrom(ctx); p != nil && p.UserID != "" && op == OpCreate {
				body["actor_id"] = p.UserID
			}
			if body.Bool("internal") && !PrincipalFrom(ctx).HasPlatformRole() {
				return problem.Forbidden("only WatchMAN staff may add internal notes")
			}
			return nil
		}})
	reg.add(&Resource{Name: "events", Table: tables.Events, ReadPerm: domain.PermEventsRead, WritePerm: domain.PermSystemAdmin, OrderCol: "started_at",
		Filters: map[string]FilterParam{"site_id": uuidFilter("site_id"), "camera_id": uuidFilter("camera_id"), "rule_id": {Col: "rule_id", Op: ports.OpEq}, "pack": {Col: "pack", Op: ports.OpEq},
			"severity": enumFilter("severity", severities...), "verification_status": enumFilter("verification_status", "verified", "rejected", "skipped", "pending", "unverified"),
			"feedback": enumFilter("feedback", "ok", "real_incident", "false_alarm"), "from": {Col: "started_at", Op: ports.OpGte, Kind: "time"}, "to": {Col: "started_at", Op: ports.OpLt, Kind: "time"},
			"zone_id": {Col: "zone_ids", Op: ports.OpContains, Kind: "uuid"}}})
	reg.add(&Resource{Name: "alerts", Table: tables.Alerts, ReadPerm: domain.PermAlertsRead, WritePerm: domain.PermAlertsManage,
		Filters: map[string]FilterParam{"site_id": uuidFilter("site_id"), "camera_id": uuidFilter("camera_id"), "rule_id": {Col: "rule_id", Op: ports.OpEq},
			"severity": enumFilter("severity", severities...), "status": enumFilter("status", "open", "acknowledged", "escalated", "resolved", "false_alarm", "suppressed", "expired"),
			"event_id": uuidFilter("event_id"), "from": {Col: "created_at", Op: ports.OpGte, Kind: "time"}, "to": {Col: "created_at", Op: ports.OpLt, Kind: "time"}, "is_shadow": boolFilter("is_shadow")},
		Scope: func(ctx context.Context, q *ports.Query) {
			if !PrincipalFrom(ctx).HasPlatformRole() {
				q.Filters = append(q.Filters, ports.Filter{Col: "is_shadow", Op: ports.OpEq, Val: false}) // shadow alerts are WatchMAN-only
			}
		}})
	reg.add(&Resource{Name: "alert-acks", Table: tables.AlertAcks, ReadPerm: domain.PermAlertsRead, WritePerm: domain.PermAlertsAck, OrderCol: "at",
		Filters: map[string]FilterParam{"alert_id": uuidFilter("alert_id")}})
	reg.add(&Resource{Name: "api-keys", Table: tables.ApiKeys, ReadPerm: domain.PermAPIKeysRead, WritePerm: domain.PermAPIKeysWrite, Hidden: []string{"key_hash"}})
	reg.add(&Resource{Name: "data-requests", Table: tables.DataRequests, ReadPerm: domain.PermDataRequestsRead, WritePerm: domain.PermDataRequestsExec,
		UpdateSchema: Partial(Obj(S{"status": Enum("verifying", "on_hold_legal", "completed", "cancelled"), "description": Str(5000), "result": OpenObj()})),
		Filters: map[string]FilterParam{"status": enumFilter("status", "received", "verifying", "in_progress", "on_hold_legal", "completed", "rejected", "cancelled"),
			"request_type": enumFilter("request_type", "access", "export", "correction", "erasure", "nomination", "grievance")},
		Validate: func(ctx context.Context, a *App, op Op, tenantID string, body, existing ports.Row) error {
			if s := body.Str("status"); s == "completed" {
				if existing["verified_at"] == nil {
					return problem.Validation("data_request.unverified", "verify the request first")
				}
				body["completed_at"] = a.Now()
			}
			return nil
		}})
	reg.add(&Resource{Name: "legal-holds", Table: tables.LegalHolds, ReadPerm: domain.PermLegalHoldRead, WritePerm: domain.PermLegalHoldManage,
		CreateSchema: Obj(S{"tenant_id": UUID(), "scope": Enum("tenant", "site", "camera", "staff", "records"), "site_id": UUID(), "camera_id": UUID(), "staff_id": UUID(),
			"record_ids": Arr(UUID(), 1000), "from_ts": Time(), "to_ts": Time(), "reason": StrMin(3, 2000), "case_ref": Str(100)}, "scope", "reason"),
		UpdateSchema: Partial(Obj(S{"released": S{"const": true}, "reason": StrMin(3, 2000), "case_ref": Str(100)})),
		Parents:      []ParentRef{{Col: "site_id", Table: tables.Sites}, {Col: "camera_id", Table: tables.Cameras}, {Col: "staff_id", Table: tables.Staff}},
		Filters:      map[string]FilterParam{"scope": enumFilter("scope", "tenant", "site", "camera", "staff", "records")},
		Validate: func(ctx context.Context, a *App, op Op, tenantID string, body, existing ports.Row) error {
			if _, ok := body["released"]; ok {
				delete(body, "released")
				body["released_at"] = a.Now()
				if p := PrincipalFrom(ctx); p.UserID != "" {
					body["released_by"] = p.UserID
				}
			}
			return nil
		}})
	reg.add(&Resource{Name: "retention-policies", Table: tables.RetentionPolicies, ReadPerm: domain.PermRetentionRead, WritePerm: domain.PermRetentionManage,
		CreateSchema: Obj(S{"tenant_id": Nullable(UUID()), "data_class": Enum("events", "clips", "alerts", "chat_messages", "conversations", "attendance", "camera_status_changes", "ai_usage",
			"erp_records", "vehicles_seen", "notifications", "integration_runs", "reports", "former_staff", "audit_logs", "config_versions"),
			"retention_days": Int(1, 3650), "action": Enum("delete", "anonymise"), "enabled": Bool()}, "data_class", "retention_days"),
		UpdateSchema: Partial(Obj(S{"retention_days": Int(1, 3650), "action": Enum("delete", "anonymise"), "enabled": Bool()})), Delete: DeleteHard})
	reg.add(&Resource{Name: "ai-usage", Table: tables.AiUsage, ReadPerm: domain.PermAIUsageRead, WritePerm: domain.PermAIConfigWrite, OrderCol: "at",
		Filters: map[string]FilterParam{"task": enumFilter("task", "verify", "assistant", "caption", "embed", "summary", "transcribe", "translate", "tts"),
			"from": {Col: "at", Op: ports.OpGte, Kind: "time"}, "to": {Col: "at", Op: ports.OpLt, Kind: "time"}}})
	hideInternal := func(ctx context.Context, q *ports.Query) {
		if !PrincipalFrom(ctx).HasPlatformRole() {
			q.Filters = append(q.Filters, ports.Filter{Col: "internal", Op: ports.OpEq, Val: false})
		}
	}
	reg.Get("support-ticket-comments").Scope = hideInternal
	reg.Get("incident-timeline").Scope = hideInternal
	reg.InstallVersioning()
	return reg
}

// Enum2Int is an integer enum.
func Enum2Int(vals ...int) S { return S{"type": "integer", "enum": vals} }

func without(s S, drop ...string) S {
	out := S{}
	for k, v := range s {
		out[k] = v
	}
	for _, d := range drop {
		delete(out, d)
	}
	return out
}

// ---------------------------------------------------------------------------
// validation hooks

func validateSite(_ context.Context, a *App, op Op, _ string, body, existing ports.Row) error {
	mode := body.Str("connection_mode")
	ack := body["risk_ack_signed_at"]
	if existing != nil {
		if mode == "" {
			mode = existing.Str("connection_mode")
		}
		if _, set := body["risk_ack_signed_at"]; !set {
			ack = existing["risk_ack_signed_at"]
		}
	}
	if mode == "port_forward" && ack == nil {
		return problem.Validation("site.port_forward_requires_ack", "port forwarding requires a signed risk acknowledgement (risk_ack_signed_at)",
			problem.FieldError{Field: "risk_ack_signed_at", Message: "required for connection_mode=port_forward"})
	}
	if tz := body.Str("timezone"); tz != "" {
		if _, err := time.LoadLocation(tz); err != nil {
			return problem.Validation("invalid_timezone", "unknown IANA time zone", problem.FieldError{Field: "timezone", Message: "unknown"})
		}
	}
	return nil
}

// storeCredentials moves write-only credentials into the secret store.
func storeCredentials(ctx context.Context, a *App, body, existing ports.Row, name string) error {
	raw, ok := body["credentials"]
	if !ok {
		return nil
	}
	delete(body, "credentials")
	tenant, site := body.Str("tenant_id"), body.Str("site_id")
	if existing != nil {
		tenant, site = existing.Str("tenant_id"), existing.Str("site_id")
	}
	if !PrincipalFrom(ctx).Can(domain.PermCameraCredsWrite, domain.Target{TenantID: tenant, SiteID: site}, a.Now()) {
		return problem.Forbidden("missing permission " + domain.PermCameraCredsWrite)
	}
	m, _ := raw.(map[string]any)
	secret, err := jsonString(m)
	if err != nil {
		return problem.Validation("invalid_credentials", "credentials are malformed")
	}
	prev := ""
	if existing != nil {
		prev = existing.Str("credential_secret_id")
	}
	if a.Secrets == nil {
		return problem.Unavailable("secret store unavailable", nil)
	}
	id, err := a.Secrets.PutSecret(ctx, prev, name, secret)
	if err != nil {
		return a.StoreErr(err, "credentials")
	}
	body["credential_secret_id"] = id
	return nil
}

func firstNonEmpty(xs ...string) string {
	for _, x := range xs {
		if x != "" {
			return x
		}
	}
	return ""
}

func validateCredentials(ctx context.Context, a *App, op Op, tenantID string, body, existing ports.Row) error {
	if op == OpDelete {
		return nil
	}
	if h := body.Str("host"); h != "" {
		// SSRF (security audit SA-02): the stream-gateway dials this host from inside the cluster.
		if err := a.netGuard().CheckLiteral(ctx, h); err != nil {
			return problem.Validation("recorder.host_not_allowed", "recorder host is not an allowed destination",
				problem.FieldError{Field: "host", Message: err.Error()})
		}
	}
	if _, ok := body["credentials"]; ok {
		body["credentials_updated_at"] = a.Now()
		body["auth_failures"] = int64(0) // V02: retries resume only after a credential change
	}
	return storeCredentials(ctx, a, body, existing, "recorder:"+tenantID)
}

func validateCamera(ctx context.Context, a *App, op Op, tenantID string, body, existing ports.Row) error {
	if op == OpDelete {
		return nil
	}
	recorder := body["recorder_id"]
	mainURL, subURL := body["rtsp_url_main"], body["rtsp_url_sub"]
	if existing != nil {
		if _, ok := body["recorder_id"]; !ok {
			recorder = existing["recorder_id"]
		}
		if _, ok := body["rtsp_url_main"]; !ok {
			mainURL = existing["rtsp_url_main"]
		}
		if _, ok := body["rtsp_url_sub"]; !ok {
			subURL = existing["rtsp_url_sub"]
		}
	}
	if recorder == nil && mainURL == nil && subURL == nil {
		return problem.Validation("camera.no_source", "camera needs recorder_id+channel or an RTSP url", problem.FieldError{Field: "recorder_id", Message: "or rtsp_url_main/rtsp_url_sub required"})
	}
	for _, k := range []string{"rtsp_url_main", "rtsp_url_sub"} {
		if s := body.Str(k); s != "" && (strings.Contains(strings.ToLower(s), "password=") || strings.Contains(s, "@")) {
			return problem.Validation("camera.credentials_in_url", "RTSP urls must not contain credentials; use the write-only credentials field",
				problem.FieldError{Field: k, Message: "contains credentials"})
		}
		if s := body.Str(k); s != "" {
			// SSRF (security audit SA-02): the stream-gateway dials this URL from inside the cluster.
			h, ok := netguard.HostOfURL(s)
			if !ok {
				return problem.Validation("camera.invalid_url", "RTSP url has no host", problem.FieldError{Field: k, Message: "no host"})
			}
			if err := a.netGuard().CheckLiteral(ctx, h); err != nil {
				return problem.Validation("camera.host_not_allowed", "RTSP url host is not an allowed destination",
					problem.FieldError{Field: k, Message: err.Error()})
			}
		}
	}
	if _, ok := body["credentials"]; ok {
		body["credentials_updated_at"] = a.Now()
	}
	return storeCredentials(ctx, a, body, existing, "camera:"+tenantID)
}

func validateZone(_ context.Context, _ *App, op Op, _ string, body, existing ports.Row) error {
	if op == OpDelete {
		return nil
	}
	shape := body.Str("shape_type")
	if shape == "" && existing != nil {
		shape = existing.Str("shape_type")
	}
	if shape == "" {
		shape = "polygon"
	}
	raw, ok := body["polygon"]
	if !ok {
		if existing != nil && body["shape_type"] != nil {
			raw = existing["polygon"]
		} else {
			return nil
		}
	}
	pts, err := toPoints(raw)
	if err != nil {
		return problem.Validation("zone.invalid_polygon", err.Error(), problem.FieldError{Field: "polygon", Message: err.Error()})
	}
	if shape == "line" {
		err = domain.ValidateLine(pts)
	} else {
		err = domain.ValidatePolygon(pts)
	}
	if err != nil {
		return problem.Validation("zone.invalid_polygon", err.Error(), problem.FieldError{Field: "polygon", Message: err.Error()})
	}
	return nil
}

func toPoints(raw any) ([]domain.Point, error) {
	arr, ok := raw.([]any)
	if !ok {
		return nil, fmt.Errorf("polygon must be an array of [x,y] points")
	}
	pts := make([]domain.Point, 0, len(arr))
	for i, p := range arr {
		xy, ok := p.([]any)
		if !ok || len(xy) != 2 {
			return nil, fmt.Errorf("point %d must be [x,y]", i)
		}
		x, ok1 := xy[0].(float64)
		y, ok2 := xy[1].(float64)
		if !ok1 || !ok2 {
			return nil, fmt.Errorf("point %d must be numeric", i)
		}
		pts = append(pts, domain.Point{x, y})
	}
	return pts, nil
}

func validateSchedule(_ context.Context, _ *App, op Op, _ string, body, _ ports.Row) error {
	if op == OpDelete {
		return nil
	}
	if tz := body.Str("timezone"); tz != "" {
		if _, err := time.LoadLocation(tz); err != nil {
			return problem.Validation("invalid_timezone", "unknown IANA time zone", problem.FieldError{Field: "timezone", Message: "unknown"})
		}
	}
	if ws, ok := body["windows"].([]any); ok {
		for i, w := range ws {
			m, _ := w.(map[string]any)
			if m == nil {
				continue
			}
			if m["start"] == m["end"] {
				return problem.Validation("schedule.empty_window", "window start and end must differ", problem.FieldError{Field: fmt.Sprintf("windows.%d", i), Message: "start == end"})
			}
		}
	}
	return nil
}

func validateEscalation(_ context.Context, _ *App, op Op, _ string, body, _ ports.Row) error {
	if op == OpDelete {
		return nil
	}
	lv, ok := body["levels"].([]any)
	if !ok {
		return nil
	}
	prevAfter, prevLevel := -1.0, -1.0
	for i, l := range lv {
		m, _ := l.(map[string]any)
		after, _ := m["after_s"].(float64)
		level, _ := m["level"].(float64)
		if level <= prevLevel || after < prevAfter {
			return problem.Validation("escalation.order", "levels must be strictly increasing with non-decreasing after_s",
				problem.FieldError{Field: fmt.Sprintf("levels.%d", i), Message: "out of order"})
		}
		if i == 0 && after != 0 {
			return problem.Validation("escalation.first_level", "the first level must fire immediately (after_s = 0)", problem.FieldError{Field: "levels.0.after_s", Message: "must be 0"})
		}
		prevAfter, prevLevel = after, level
	}
	return nil
}

func validateStaff(_ context.Context, _ *App, op Op, _ string, body, existing ports.Row) error {
	if op == OpDelete {
		return nil
	}
	if body.Str("attendance_mode") == "face" {
		return problem.Validation("staff.face_requires_consent", "face attendance is enabled automatically after a face_attendance consent is recorded and a template enrolled",
			problem.FieldError{Field: "attendance_mode", Message: "use POST /staff-consents"})
	}
	return nil
}

func validateConsent(ctx context.Context, a *App, op Op, _ string, body, _ ports.Row) error {
	if op != OpCreate {
		return nil
	}
	body["status"] = "granted"
	if p := PrincipalFrom(ctx); p != nil && p.UserID != "" {
		body["recorded_by"] = p.UserID
	}
	if tbl := tables.StaffConsents; tbl.Has("granted_at") {
		body["granted_at"] = a.Now()
	}
	return nil
}

func validateIntegration(ctx context.Context, a *App, op Op, tenantID string, body, existing ports.Row) error {
	if op == OpDelete {
		return nil
	}
	if cfg, ok := body["config"].(map[string]any); ok {
		for k := range cfg {
			lk := strings.ToLower(k)
			for _, bad := range []string{"password", "secret", "api_key", "token", "client_secret"} {
				if lk == bad {
					return problem.Validation("integration.secret_in_config", "secrets must be sent in the write-only credentials field", problem.FieldError{Field: "config." + k, Message: "not allowed"})
				}
			}
		}
	}
	if raw, ok := body["credentials"]; ok {
		delete(body, "credentials")
		m, _ := raw.(map[string]any)
		s, err := jsonString(m)
		if err != nil {
			return problem.Validation("invalid_credentials", "credentials are malformed")
		}
		prev := ""
		if existing != nil {
			prev = existing.Str("credential_secret_id")
		}
		id, err := a.Secrets.PutSecret(ctx, prev, "integration:"+tenantID, s)
		if err != nil {
			return a.StoreErr(err, "credentials")
		}
		body["credential_secret_id"] = id
	}
	return nil
}

func validateMaintenance(_ context.Context, a *App, op Op, _ string, body, existing ports.Row) error {
	if op == OpDelete {
		return nil
	}
	start, end := body.Time("starts_at"), body.Time("ends_at")
	if existing != nil {
		if start == nil {
			start = existing.Time("starts_at")
		}
		if end == nil {
			end = existing.Time("ends_at")
		}
	}
	if start == nil || end == nil {
		st, _ := parseTimeAny(body["starts_at"])
		en, _ := parseTimeAny(body["ends_at"])
		if start == nil {
			start = st
		}
		if end == nil {
			end = en
		}
	}
	if start != nil && end != nil {
		if !end.After(*start) {
			return problem.Validation("maintenance.order", "ends_at must be after starts_at", problem.FieldError{Field: "ends_at", Message: "must be after starts_at"})
		}
		if end.Sub(*start) > 7*24*time.Hour {
			return problem.Validation("maintenance.too_long", "maintenance windows are limited to 7 days", problem.FieldError{Field: "ends_at", Message: "max 7 days"})
		}
	}
	if body.Str("camera_id") != "" && body.Str("site_id") == "" && (existing == nil || existing.Str("site_id") == "") {
		return problem.Validation("maintenance.camera_needs_site", "camera_id requires site_id", problem.FieldError{Field: "site_id", Message: "required with camera_id"})
	}
	return nil
}

func parseTimeAny(v any) (*time.Time, bool) {
	switch x := v.(type) {
	case time.Time:
		return &x, true
	case string:
		t, err := time.Parse(time.RFC3339Nano, x)
		if err != nil {
			return nil, false
		}
		return &t, true
	}
	return nil, false
}

func validateFlag(ctx context.Context, a *App, op Op, _ string, body, _ ports.Row) error {
	if op == OpDelete {
		return nil
	}
	if body.Str("site_id") != "" && body.Str("tenant_id") == "" {
		return problem.Validation("flag.site_needs_tenant", "site_id requires tenant_id")
	}
	return nil
}

func validateIncident(ctx context.Context, a *App, op Op, tenantID string, body, existing ports.Row) error {
	p := PrincipalFrom(ctx)
	if op == OpCreate && body.Str("kind") == "platform" && !p.HasPlatformRole() {
		return problem.Forbidden("only WatchMAN staff can open platform incidents")
	}
	if op == OpCreate && body.Str("kind") == "security_case" && body.Str("tenant_id") == "" && tenantID == "" {
		return problem.Validation("incident.tenant_required", "security cases need tenant_id")
	}
	if s := body.Str("status"); s == "resolved" || s == "closed" {
		body["resolved_at"] = a.Now()
	}
	return nil
}

func validateTicket(ctx context.Context, a *App, op Op, _ string, body, _ ports.Row) error {
	if op == OpCreate {
		if p := PrincipalFrom(ctx); p != nil && p.UserID != "" {
			body["opened_by"] = p.UserID
		}
		pr := body.Str("priority")
		if pr == "" {
			pr = "p3"
		}
		sla := map[string]time.Duration{"p1": 4 * time.Hour, "p2": 24 * time.Hour, "p3": 72 * time.Hour, "p4": 7 * 24 * time.Hour}[pr]
		body["sla_due_at"] = a.Now().Add(sla)
	}
	if s := body.Str("status"); s == "resolved" || s == "closed" {
		body["resolved_at"] = a.Now()
	}
	if _, ok := body["assignee_id"]; ok && !PrincipalFrom(ctx).HasPlatformRole() {
		return problem.Forbidden("only WatchMAN staff can assign tickets")
	}
	return nil
}

func validateTicketComment(ctx context.Context, _ *App, op Op, _ string, body, _ ports.Row) error {
	p := PrincipalFrom(ctx)
	if op == OpCreate && p != nil && p.UserID != "" {
		body["author_id"] = p.UserID
	}
	if body.Bool("internal") && !p.HasPlatformRole() {
		return problem.Forbidden("only WatchMAN staff may add internal notes")
	}
	return nil
}

func validateAIConfig(ctx context.Context, a *App, op Op, tenantID string, body, existing ports.Row) error {
	if op == OpDelete {
		return nil
	}
	if body.Bool("allow_cross_border") && !PrincipalFrom(ctx).HasPlatformRole() {
		return problem.Forbidden("cross-border AI processing can only be enabled by WatchMAN staff after a DPDP review")
	}
	if raw, ok := body["credentials"]; ok {
		delete(body, "credentials")
		s, err := jsonString(raw.(map[string]any))
		if err != nil {
			return problem.Validation("invalid_credentials", "credentials are malformed")
		}
		prev := ""
		if existing != nil {
			prev = existing.Str("credential_secret_id")
		}
		id, err := a.Secrets.PutSecret(ctx, prev, "ai:"+tenantID, s)
		if err != nil {
			return a.StoreErr(err, "credentials")
		}
		body["credential_secret_id"] = id
	}
	return nil
}
