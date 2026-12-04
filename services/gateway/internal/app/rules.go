package app

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"

	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/schema"
	"github.com/watchman/gateway/internal/tables"
)

var thresholdCache sync.Map // rule_id@version -> *schema.Validator

func (a *App) ruleDefinition(ctx context.Context, ruleID string) (ports.Row, error) {
	rows, err := a.Store.Find(ctx, tables.RuleDefinitions, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: ruleID}}, Limit: 1})
	if err != nil {
		return nil, a.StoreErr(err, "rule definition")
	}
	if len(rows) == 0 {
		return nil, nil
	}
	return rows[0], nil
}

// ThresholdValidator compiles (and caches) a rule's threshold JSON Schema.
func ThresholdValidator(def ports.Row) (*schema.Validator, error) {
	key := fmt.Sprintf("%s@%d", def.Str("id"), def.Int("version"))
	if v, ok := thresholdCache.Load(key); ok {
		return v.(*schema.Validator), nil
	}
	doc := def.Map("threshold_schema")
	if len(doc) == 0 {
		doc = map[string]any{"type": "object"}
	}
	v, err := schema.Compile(doc)
	if err != nil {
		return nil, err
	}
	thresholdCache.Store(key, v)
	return v, nil
}

// validateRuleConfig checks the rule exists and is enabled, that thresholds
// (merged over the catalog defaults) satisfy rule_definitions.threshold_schema,
// that a camera-specific config targets a compatible camera kind and that
// referenced zones belong to the same camera (P13: bad config is rejected
// before it can reach vision workers).
func validateRuleConfig(ctx context.Context, a *App, op Op, tenantID string, body, existing ports.Row) error {
	if op == OpDelete {
		return nil
	}
	ruleID := body.Str("rule_id")
	if existing != nil {
		ruleID = existing.Str("rule_id")
	}
	if IsCustomRule(ruleID) {
		return a.validateCustomRuleConfig(ctx, tenantID, ruleID, body, existing)
	}
	def, err := a.ruleDefinition(ctx, ruleID)
	if err != nil {
		return err
	}
	if def == nil {
		return problem.Validation("rule.unknown", "unknown rule_id", problem.FieldError{Field: "rule_id", Message: "not in the rule catalog"})
	}
	if !def.Bool("enabled") && body.Bool("enabled") {
		return problem.Validation("rule.disabled_in_catalog", "this rule is disabled platform-wide", problem.FieldError{Field: "rule_id", Message: "disabled"})
	}
	if raw, ok := body["thresholds"]; ok {
		th, _ := raw.(map[string]any)
		merged := map[string]any{}
		for k, v := range def.Map("default_thresholds") {
			merged[k] = v
		}
		for k, v := range th {
			merged[k] = v
		}
		v, err := ThresholdValidator(def)
		if err != nil {
			return problem.Internal(fmt.Errorf("rule %s threshold schema: %w", ruleID, err))
		}
		if err := v.ValidateValue(merged); err != nil {
			if pe, ok := err.(*problem.Error); ok {
				for i := range pe.Fields {
					pe.Fields[i].Field = "thresholds." + strings.TrimPrefix(pe.Fields[i].Field, "(body)")
				}
				pe.Code = "rule.invalid_thresholds"
				pe.Detail = "thresholds do not match the rule's schema"
			}
			return err
		}
	}
	cameraID := body.Str("camera_id")
	if existing != nil && cameraID == "" {
		cameraID = existing.Str("camera_id")
	}
	if kinds := def.Strings("required_camera_kinds"); cameraID != "" && len(kinds) > 0 {
		cams, err := a.Store.Find(ctx, tables.Cameras, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: cameraID}}, Limit: 1})
		if err != nil {
			return a.StoreErr(err, "camera")
		}
		if len(cams) == 1 && !contains(kinds, cams[0].Str("kind")) {
			return problem.Validation("rule.camera_kind", "rule needs a camera of kind "+strings.Join(kinds, "/"), problem.FieldError{Field: "camera_id", Message: "incompatible camera kind"})
		}
	}
	if zs, ok := body["zone_ids"].([]any); ok && cameraID != "" {
		for _, z := range zs {
			n, err := a.Store.Count(ctx, tables.Zones, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: fmt.Sprint(z)}, {Col: "camera_id", Op: ports.OpEq, Val: cameraID}}})
			if err != nil {
				return a.StoreErr(err, "zone")
			}
			if n == 0 {
				return problem.Validation("rule.zone_camera", "zones must belong to the configured camera", problem.FieldError{Field: "zone_ids", Message: "zone not on camera"})
			}
		}
	}
	return nil
}

func contains(xs []string, v string) bool {
	for _, x := range xs {
		if x == v {
			return true
		}
	}
	return false
}

// ---------------------------------------------------------------------------
// Configuration versioning and rollback (P13)

// versionedTables maps config_versions.entity_type to the table and resource.
var versionedTables = map[string]string{
	"cameras": "cameras", "recorders": "recorders", "zones": "zones", "schedules": "schedules", "rule_configs": "rule-configs",
	"escalation_policies": "escalation-policies", "notification_policies": "notification-policies", "sites": "sites",
}

// versionCapturer is implemented by stores that snapshot config via DB triggers.
type triggerStore interface{ DBTriggers() bool }

// DBTriggers reports whether the store maintains derived rows itself; when
// false (memory store) the app emulates the database triggers.
func (a *App) DBTriggers() bool {
	ts, ok := a.Store.(triggerStore)
	return ok && ts.DBTriggers()
}

func (a *App) captureVersion(ctx context.Context, entityType, op string, row ports.Row) error {
	if a.DBTriggers() {
		return nil
	}
	snap := map[string]any{}
	for k, v := range row {
		if k != "credential_secret_id" {
			snap[k] = v
		}
	}
	b, _ := json.Marshal(snap)
	var decoded map[string]any
	_ = json.Unmarshal(b, &decoded)
	tenant := row.Str("tenant_id")
	r := ports.Row{"tenant_id": tenant, "entity_type": entityType, "entity_id": row.Str("id"), "operation": op, "snapshot": decoded, "created_at": a.Now()}
	if entityType == "sites" {
		r["site_id"] = row.Str("id")
	} else if s := row.Str("site_id"); s != "" {
		r["site_id"] = s
	}
	if p := PrincipalFrom(ctx); p != nil && p.UserID != "" {
		r["changed_by"] = p.UserID
	}
	_, _, err := a.Store.Insert(ctx, tables.ConfigVersions, r, ports.InsertOpts{})
	return err
}

// InstallVersioning wraps After hooks of versioned resources.
func (reg *Registry) InstallVersioning() {
	for entity, name := range versionedTables {
		res := reg.Get(name)
		if res == nil {
			continue
		}
		prev := res.After
		et := entity
		res.After = func(ctx context.Context, a *App, op Op, row ports.Row) error {
			if prev != nil {
				if err := prev(ctx, a, op, row); err != nil {
					return err
				}
			}
			dbOp := map[Op]string{OpCreate: "INSERT", OpUpdate: "UPDATE", OpDelete: "DELETE"}[op]
			return a.captureVersion(ctx, et, dbOp, row)
		}
	}
}

// rollbackable lists the columns restored by a rollback per entity type
// (identity, tenant, credentials and runtime status columns are excluded).
var rollbackExcluded = map[string]bool{
	"id": true, "tenant_id": true, "created_at": true, "updated_at": true, "version": true, "config_version": true,
	"credential_secret_id": true, "credentials_updated_at": true, "status": true, "status_reason": true, "last_frame_at": true,
	"last_seen_at": true, "auth_failures": true, "created_by": true, "updated_by": true,
}

// Rollback re-applies a config_versions snapshot to its entity (P13).
func (a *App) Rollback(ctx context.Context, reg *Registry, versionID string) (ports.Row, error) {
	q, err := a.ScopeQuery(ctx, domain.PermConfigRead, "")
	if err != nil {
		return nil, err
	}
	var vid any = versionID
	if n, perr := parseInt(versionID); perr == nil {
		vid = n
	} else {
		return nil, problem.NotFound("config version")
	}
	q.Filters = []ports.Filter{{Col: "id", Op: ports.OpEq, Val: vid}}
	q.Limit = 1
	rows, err := a.Store.Find(ctx, tables.ConfigVersions, q)
	if err != nil {
		return nil, a.StoreErr(err, "config version")
	}
	if len(rows) == 0 {
		return nil, problem.NotFound("config version")
	}
	v := rows[0]
	tenantID := v.Str("tenant_id")
	if err := a.Require(ctx, domain.PermConfigRollback, domain.Target{TenantID: tenantID, SiteID: v.Str("site_id")}); err != nil {
		return nil, err
	}
	resName, ok := versionedTables[v.Str("entity_type")]
	if !ok {
		return nil, problem.Validation("config.not_rollbackable", "entity type cannot be rolled back")
	}
	res := reg.Get(resName)
	snap := v.Map("snapshot")
	if snap == nil {
		return nil, problem.Validation("config.empty_snapshot", "snapshot is empty")
	}
	patch := ports.Row{}
	for k, val := range snap {
		if rollbackExcluded[k] || !res.Table.Has(k) {
			continue
		}
		if c, _ := res.Table.Col(k); c.Type == ports.TTextArr || c.Type == ports.TUUIDArr || c.Type == ports.TEnumArr {
			if arr, ok := val.([]any); ok {
				ss := make([]string, len(arr))
				for i, e := range arr {
					ss[i] = fmt.Sprint(e)
				}
				val = ss
			}
		}
		patch[k] = val
	}
	entityID := v.Str("entity_id")
	if !ids.Valid(entityID) {
		return nil, problem.Validation("config.bad_entity", "snapshot entity id is invalid")
	}
	// Validate as an update so rollbacks pass the same checks as edits.
	existing, err := a.Store.Find(ctx, res.Table, ports.Query{TenantIDs: []string{tenantID}, IncludeDeleted: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: entityID}}, Limit: 1})
	if err != nil {
		return nil, a.StoreErr(err, res.Name)
	}
	if len(existing) == 0 {
		return nil, problem.NotFound(res.Name)
	}
	if res.Table.SoftDelete {
		patch["deleted_at"] = nil
	}
	var out ports.Row
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		if res.Validate != nil {
			vp := patch.Clone()
			if err := res.Validate(ctx, a, OpUpdate, tenantID, vp, existing[0]); err != nil {
				return err
			}
		}
		rows, err := a.Store.Update(ctx, res.Table, ports.Query{TenantIDs: []string{tenantID}, IncludeDeleted: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: entityID}}}, patch)
		if err != nil {
			return a.StoreErr(err, res.Name)
		}
		if len(rows) == 0 {
			return problem.NotFound(res.Name)
		}
		out = rows[0]
		if err := a.captureVersion(ctx, v.Str("entity_type"), "UPDATE", out); err != nil {
			return err
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: v.Str("site_id"), Action: "config.rollback", ResourceType: v.Str("entity_type"),
			ResourceID: entityID, Details: map[string]any{"config_version_id": v["id"]}})
	})
	if err != nil {
		return nil, err
	}
	a.ConfigChanged(ctx, tenantID, out.Str("site_id"), out.Str("camera_id"), res.ConfigKind, entityID, versionOf(out), "rollback")
	return res.Public(out), nil
}

func parseInt(s string) (int64, error) {
	var n int64
	_, err := fmt.Sscan(s, &n)
	if err != nil || fmt.Sprint(n) != s {
		return 0, fmt.Errorf("not an int")
	}
	return n, nil
}
