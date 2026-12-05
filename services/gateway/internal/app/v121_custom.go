package app

// Contract v1.2.1: BL-11 custom prompt rules (custom.<family>.<key>). The
// database trigger wm.ensure_custom_rule_definition() creates a tenant-owned
// rule_definitions row (custom_tenant_id) whenever a custom rule config is
// written; the gateway mirrors it for the in-memory store and accepts the
// custom.* family generically on the event path, so custom-rule events are
// never dead-lettered while the tenant has a config for them.

import (
	"context"
	"regexp"
	"strings"

	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
)

var customRuleRE = regexp.MustCompile(`^custom\.[a-z0-9_]+\.[a-z0-9_]{1,48}$`)

// IsCustomRule reports whether id is in the custom.* prompt-rule family.
func IsCustomRule(id string) bool { return strings.HasPrefix(id, "custom.") }

func customSpec(th any) map[string]any {
	m, _ := th.(map[string]any)
	spec, _ := m["spec"].(map[string]any)
	return spec
}

// customDefinition is the rule_definitions row for a custom rule config
// (same shape as the DB trigger writes).
func customDefinition(tenantID, ruleID string, cfg ports.Row) ports.Row {
	spec := customSpec(cfg["thresholds"])
	name := strings.TrimSpace(strOf(spec["name"]))
	if name == "" {
		name = strings.TrimSpace(strOf(spec["prompt"]))
	}
	if name == "" {
		name = ruleID
	}
	name = firstN(name, 120)
	sev := cfg.Str("severity")
	if sev == "" {
		sev = strOf(spec["severity"])
	}
	if _, ok := sevRank[sev]; !ok {
		sev = "medium"
	}
	ver := map[string]any{"mode": "none"}
	if spec["vlm"] != nil || spec["vlm_question"] != nil {
		ver = map[string]any{"mode": "vlm", "min_score": 0.6, "frames": 4}
	}
	parts := strings.SplitN(ruleID, ".", 3)
	return ports.Row{"id": ruleID, "pack": "custom." + parts[1], "vertical": "custom", "name": map[string]any{"en": name, "ta": name},
		"description": map[string]any{"en": strOf(spec["prompt"])}, "logic": "BL-11 prompt rule (vision-worker CustomRule)", "default_severity": sev,
		"default_thresholds": map[string]any{}, "default_cooldown_s": int64(300), "default_schedule_kind": "always", "emits_alert": true,
		"phase": "v2", "difficulty": "medium", "verification_default": ver, "enabled": true, "custom_tenant_id": tenantID}
}

// validateCustomRuleConfig checks a custom rule config: a well-formed id that
// no other tenant owns and a compiled spec (thresholds.spec with classes).
func (a *App) validateCustomRuleConfig(ctx context.Context, tenantID, ruleID string, body, existing ports.Row) error {
	if !customRuleRE.MatchString(ruleID) {
		return problem.Validation("rule.custom_id", "custom rule ids look like custom.prompt.<key>", problem.FieldError{Field: "rule_id", Message: "invalid custom rule id"})
	}
	def, err := a.ruleDefinition(WithPrincipal(ctx, SystemPrincipal()), ruleID)
	if err != nil {
		return err
	}
	if def != nil && def.Str("custom_tenant_id") != "" && !strings.EqualFold(def.Str("custom_tenant_id"), tenantID) {
		return problem.Validation("rule.unknown", "unknown rule_id", problem.FieldError{Field: "rule_id", Message: "not in the rule catalog"})
	}
	th := body["thresholds"]
	if th == nil && existing != nil {
		th = existing["thresholds"]
	}
	spec := customSpec(th)
	if spec == nil || (len(toAnySlice(spec["classes"])) == 0 && spec["trigger"] == nil) {
		return problem.Validation("rule.custom_spec", "a custom rule needs the compiled spec in thresholds.spec", problem.FieldError{Field: "thresholds.spec", Message: "missing or without classes"})
	}
	if a.DBTriggers() {
		return nil // wm.ensure_custom_rule_definition() writes the definition
	}
	merged := ports.Row{"thresholds": th, "severity": body["severity"]}
	if merged["severity"] == nil && existing != nil {
		merged["severity"] = existing["severity"]
	}
	row := customDefinition(tenantID, ruleID, merged)
	_, _, err = a.Store.Insert(WithPrincipal(ctx, SystemPrincipal()), tables.RuleDefinitions, row, ports.InsertOpts{OnConflict: []string{"id"},
		Update: []string{"name", "description", "default_severity", "verification_default", "enabled"}})
	return a.StoreErrOrNil(err, "rule definition")
}

// customRuleDefinition resolves the definition of a custom rule event: the
// tenant-owned catalogue row, else (generic family acceptance) one synthesised
// from the tenant's rule config. nil when the tenant has no such rule.
func (a *App) customRuleDefinition(ctx context.Context, tenantID, ruleID string) (ports.Row, error) {
	if !customRuleRE.MatchString(ruleID) {
		return nil, nil
	}
	def, err := a.ruleDefinition(ctx, ruleID)
	if err != nil {
		return nil, err
	}
	if def != nil {
		if o := def.Str("custom_tenant_id"); o != "" && !strings.EqualFold(o, tenantID) {
			return nil, nil
		}
		return def, nil
	}
	cfgs, err := a.Store.Find(ctx, tables.RuleConfigs, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "rule_id", Op: ports.OpEq, Val: ruleID}}, Limit: 1})
	if err != nil {
		return nil, a.StoreErr(err, "rule config")
	}
	if len(cfgs) == 0 {
		return nil, nil
	}
	return customDefinition(tenantID, ruleID, cfgs[0]), nil
}

// PlatformTenantID is the tenant_id of platform-wide wm.cmd.config.changed
// messages (subject suffix "global", scope "platform"; contract v1.2.1).
const PlatformTenantID = "00000000-0000-0000-0000-000000000000"
