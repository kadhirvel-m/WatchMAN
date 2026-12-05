package app

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/watchman/gateway/internal/alerttext"
	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/logx"
	"github.com/watchman/gateway/internal/platform/telemetry"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
)

// SystemUserID is used as user_id for automated alert.ack messages (auto-resolve).
const SystemUserID = "00000000-0000-0000-0000-000000000000"

// openStatuses are alert statuses that still need attention.
var openStatuses = []string{"open", "acknowledged", "escalated"}

// AlertSpec is what a caller (event pipeline, health monitor, panic) wants raised.
type AlertSpec struct {
	TenantID, SiteID, CameraID string
	EventID                    string
	EventStartedAt             *time.Time
	RuleID                     string
	Severity                   string
	Vars                       map[string]string
	SnapshotKey                string
	ClipID                     string
	Unverified, StormSummary   bool
	ForceEscalate, Lockdown    bool
	Panic, Shadow, Resolved    bool
	CollapsedCount             int
	DedupeKey                  string
	EscalationPolicyID         string
	IncludeSupport             bool
	SuppressedReason           string // persist as suppressed (no publish)
	ParentAlertID              string
	TemplateKey                string // catalog key overriding RuleID for text
	Drill                      bool   // v1.2.1 emergency drill (flags.drill; never pages support unless WM_DRILL_PAGE_SUPPORT)
}

// Recipient is one alert.raise recipient.
type Recipient struct {
	UserID          string `json:"user_id"`
	PhoneE164       string `json:"phone_e164,omitempty"`
	Channel         string `json:"channel"`
	Locale          string `json:"locale"`
	EscalationLevel int    `json:"escalation_level"`
	Support         bool   `json:"support,omitempty"`
}

// EscalationLevel is the inline policy snapshot sent to the notifier.
type EscalationLevel struct {
	Level    int      `json:"level"`
	AfterS   int      `json:"after_s"`
	Channels []string `json:"channels,omitempty"`
}

func (a *App) siteAndCamera(ctx context.Context, tenantID, siteID, cameraID string) (site, cam ports.Row, err error) {
	sites, err := a.Store.Find(ctx, tables.Sites, ports.Query{TenantIDs: []string{tenantID}, IncludeDeleted: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: siteID}}, Limit: 1})
	if err != nil {
		return nil, nil, err
	}
	if len(sites) == 1 {
		site = sites[0]
	}
	if cameraID != "" {
		cams, err := a.Store.Find(ctx, tables.Cameras, ports.Query{TenantIDs: []string{tenantID}, IncludeDeleted: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: cameraID}}, Limit: 1})
		if err != nil {
			return nil, nil, err
		}
		if len(cams) == 1 {
			cam = cams[0]
		}
	}
	return site, cam, nil
}

// escalationPolicy picks the configured, site default or tenant default policy.
func (a *App) escalationPolicy(ctx context.Context, tenantID, siteID, policyID string) (ports.Row, error) {
	q := ports.Query{TenantIDs: []string{tenantID}, Limit: 20}
	if policyID != "" {
		q.Filters = []ports.Filter{{Col: "id", Op: ports.OpEq, Val: policyID}}
	} else {
		q.Filters = []ports.Filter{{Col: "is_default", Op: ports.OpEq, Val: true}}
	}
	rows, err := a.Store.Find(ctx, tables.EscalationPolicies, q)
	if err != nil || len(rows) == 0 {
		return nil, err
	}
	if policyID != "" {
		return rows[0], nil
	}
	var tenantDefault ports.Row
	for _, r := range rows {
		if r.Str("site_id") == siteID && siteID != "" {
			return r, nil
		}
		if r["site_id"] == nil {
			tenantDefault = r
		}
	}
	return tenantDefault, nil
}

type person struct {
	ID, Phone, Locale string
	OptedOut, Invalid bool
	Support           bool
}

func (a *App) profiles(ctx context.Context, userIDs []string) (map[string]person, error) {
	out := map[string]person{}
	if len(userIDs) == 0 {
		return out, nil
	}
	rows, err := a.Store.Find(ctx, tables.Profiles, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpIn, Val: userIDs}, {Col: "disabled_at", Op: ports.OpIsNull}}})
	if err != nil {
		return nil, err
	}
	for _, r := range rows {
		out[r.Str("id")] = person{ID: r.Str("id"), Phone: r.Str("phone_e164"), Locale: orDefault(r.Str("locale"), "ta"),
			OptedOut: r["whatsapp_opted_out_at"] != nil, Invalid: r["phone_invalid_at"] != nil}
	}
	return out, nil
}

// usersWithRoles returns active members of the tenant (and site) holding one of roleKeys.
func (a *App) usersWithRoles(ctx context.Context, tenantID, siteID string, roleKeys []string) ([]string, error) {
	roles, err := a.Store.Find(ctx, tables.Roles, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "key", Op: ports.OpIn, Val: roleKeys}}})
	if err != nil {
		return nil, err
	}
	var roleIDs []string
	for _, r := range roles {
		if r["tenant_id"] == nil || r.Str("tenant_id") == tenantID {
			roleIDs = append(roleIDs, r.Str("id"))
		}
	}
	if len(roleIDs) == 0 {
		return nil, nil
	}
	ms, err := a.Store.Find(ctx, tables.Memberships, ports.Query{AllTenants: true, Filters: []ports.Filter{
		{Col: "tenant_id", Op: ports.OpEq, Val: tenantID}, {Col: "role_id", Op: ports.OpIn, Val: roleIDs}, {Col: "revoked_at", Op: ports.OpIsNull}}})
	if err != nil {
		return nil, err
	}
	now := a.Now()
	seen := map[string]bool{}
	var out []string
	for _, m := range ms {
		if exp := m.Time("expires_at"); exp != nil && !now.Before(*exp) {
			continue
		}
		if m.Str("scope_type") == "site" && m.Str("site_id") != siteID {
			continue
		}
		if u := m.Str("user_id"); !seen[u] {
			seen[u] = true
			out = append(out, u)
		}
	}
	sort.Strings(out)
	return out, nil
}

// ResolveRecipients expands the escalation policy into concrete recipients.
// Opted-out (N05) or invalid numbers fall back to push; shadow mode sends to
// WatchMAN support only.
func (a *App) ResolveRecipients(ctx context.Context, spec AlertSpec) ([]Recipient, []EscalationLevel, string, error) {
	var levels []EscalationLevel
	type target struct {
		users    []string
		channels []string
		support  bool
	}
	byLevel := map[int][]target{}
	policyID := ""
	defaultTargets := func() error {
		owners, err := a.usersWithRoles(ctx, spec.TenantID, spec.SiteID, []string{"tenant_owner", "tenant_admin", "site_manager"})
		if err != nil {
			return err
		}
		levels = []EscalationLevel{{Level: 0, AfterS: 0, Channels: []string{"whatsapp"}}}
		byLevel[0] = []target{{users: owners, channels: []string{"whatsapp"}}}
		if domain.SeverityRank(spec.Severity) >= domain.SeverityRank("critical") || spec.IncludeSupport {
			levels = append(levels, EscalationLevel{Level: 1, AfterS: 120, Channels: []string{"whatsapp", "voice"}})
			byLevel[1] = []target{{users: a.Cfg.SupportUserIDs, channels: []string{"whatsapp", "voice"}, support: true}}
		}
		return nil
	}
	if spec.Shadow {
		levels = []EscalationLevel{{Level: 0, AfterS: 0, Channels: []string{"whatsapp"}}}
		byLevel[0] = []target{{users: a.Cfg.SupportUserIDs, channels: []string{"whatsapp"}, support: true}}
	} else {
		pol, err := a.escalationPolicy(ctx, spec.TenantID, spec.SiteID, spec.EscalationPolicyID)
		if err != nil {
			return nil, nil, "", err
		}
		if pol == nil {
			if err := defaultTargets(); err != nil {
				return nil, nil, "", err
			}
		} else {
			policyID = pol.Str("id")
			belowMin := domain.SeverityRank(spec.Severity) < domain.SeverityRank(orDefault(pol.Str("min_severity"), "high"))
			lv, _ := pol["levels"].([]any)
			for _, l := range lv {
				m, _ := l.(map[string]any)
				level := int(toF(m["level"]))
				if belowMin && level > 0 && !spec.ForceEscalate {
					continue // below min_severity: notify first level only, no escalation
				}
				chs := toStrings(m["channels"])
				if len(chs) == 0 {
					chs = []string{"whatsapp"}
				}
				levels = append(levels, EscalationLevel{Level: level, AfterS: int(toF(m["after_s"])), Channels: chs})
				tg, _ := m["targets"].([]any)
				for _, t := range tg {
					tm, _ := t.(map[string]any)
					tch := toStrings(tm["channels"])
					if len(tch) == 0 {
						tch = chs
					}
					switch {
					case tm["user_id"] != nil:
						byLevel[level] = append(byLevel[level], target{users: []string{fmt.Sprint(tm["user_id"])}, channels: tch})
					case tm["role"] != nil:
						us, err := a.usersWithRoles(ctx, spec.TenantID, spec.SiteID, []string{fmt.Sprint(tm["role"])})
						if err != nil {
							return nil, nil, "", err
						}
						byLevel[level] = append(byLevel[level], target{users: us, channels: tch})
					case tm["watchman_support"] == true:
						byLevel[level] = append(byLevel[level], target{users: a.Cfg.SupportUserIDs, channels: tch, support: true})
					}
				}
			}
			if spec.IncludeSupport {
				max := 0
				for _, l := range levels {
					if l.Level > max {
						max = l.Level
					}
				}
				byLevel[max] = append(byLevel[max], target{users: a.Cfg.SupportUserIDs, channels: []string{"whatsapp"}, support: true})
			}
		}
	}
	var all []string
	for _, ts := range byLevel {
		for _, t := range ts {
			all = append(all, t.users...)
		}
	}
	people, err := a.profiles(ctx, all)
	if err != nil {
		return nil, nil, "", err
	}
	var out []Recipient
	seen := map[string]bool{}
	lvKeys := make([]int, 0, len(byLevel))
	for k := range byLevel {
		lvKeys = append(lvKeys, k)
	}
	sort.Ints(lvKeys)
	for _, lvl := range lvKeys {
		for _, t := range byLevel[lvl] {
			for _, u := range t.users {
				p, ok := people[u]
				if !ok {
					continue
				}
				for _, ch := range t.channels {
					if ch == "whatsapp" && p.OptedOut {
						ch = "push" // N05: honour opt-out
					}
					if (ch == "whatsapp" || ch == "sms" || ch == "voice") && (p.Phone == "" || p.Invalid) {
						ch = "push"
					}
					key := fmt.Sprintf("%s|%s|%d", u, ch, lvl)
					if seen[key] {
						continue
					}
					seen[key] = true
					r := Recipient{UserID: u, Channel: ch, Locale: p.Locale, EscalationLevel: lvl, Support: t.support}
					if ch != "push" {
						r.PhoneE164 = p.Phone
					}
					out = append(out, r)
				}
			}
		}
	}
	if spec.ForceEscalate || spec.Lockdown || spec.Panic {
		for i := range levels {
			levels[i].AfterS = 0
		}
	}
	return out, levels, policyID, nil
}

func toF(v any) float64 {
	switch x := v.(type) {
	case float64:
		return x
	case int64:
		return float64(x)
	case int:
		return float64(x)
	}
	return 0
}

func toStrings(v any) []string {
	switch x := v.(type) {
	case []string:
		return x
	case []any:
		out := make([]string, 0, len(x))
		for _, e := range x {
			out = append(out, fmt.Sprint(e))
		}
		return out
	}
	return nil
}

func orDefault(s, d string) string {
	if s == "" {
		return d
	}
	return s
}

// RaiseAlert persists an alert (+recipients) and publishes wm.alert.raise.
// Must be called inside a transaction; publishing happens via the returned
// closure after commit.
func (a *App) RaiseAlert(ctx context.Context, spec AlertSpec) (ports.Row, func(context.Context) error, error) {
	site, cam, err := a.siteAndCamera(ctx, spec.TenantID, spec.SiteID, spec.CameraID)
	if err != nil {
		return nil, nil, a.StoreErr(err, "site")
	}
	vars := map[string]string{}
	for k, v := range spec.Vars {
		vars[k] = v
	}
	if site != nil {
		vars["site"] = site.Str("name")
	}
	if cam != nil {
		vars["camera"] = cam.Str("name")
	}
	if vars["time"] == "" {
		vars["time"] = alerttext.FormatTime(a.Now())
	}
	if spec.CollapsedCount > 0 {
		vars["count"] = fmt.Sprint(spec.CollapsedCount)
	}
	var ruleName *alerttext.I18n
	def, derr := a.ruleDefinition(ctx, spec.RuleID)
	if derr != nil {
		a.Log.WarnContext(ctx, "rule definition lookup failed; alert text falls back to the rule id", "rule_id", logx.Safe(spec.RuleID), "err", logx.SafeErr(derr))
	}
	if def != nil {
		if n := def.Map("name"); n != nil {
			ruleName = &alerttext.I18n{En: fmt.Sprint(n["en"]), Ta: fmt.Sprint(n["ta"])}
		}
	}
	textKey := spec.RuleID
	if spec.TemplateKey != "" {
		textKey, ruleName = spec.TemplateKey, nil
	}
	title, body := a.Text.Render(textKey, ruleName, vars)
	if spec.Unverified {
		title.En, title.Ta = UnverifiedPrefixEn+title.En, UnverifiedPrefixTa+title.Ta
	}
	if spec.Drill && !strings.HasPrefix(title.En, DrillPrefixEn) {
		title.En, title.Ta = DrillPrefixEn+title.En, DrillPrefixTa+title.Ta
	}
	// BL-04: an active camera/rule snooze suppresses the alert (never life-safety,
	// panic, lockdown or force-escalate; contract v1.2 exempt_safety).
	if spec.SuppressedReason == "" && !spec.Resolved && !spec.Panic && !spec.Lockdown && !spec.ForceEscalate && !domain.IsSafetyCritical(spec.RuleID, spec.Severity) {
		if snoozed, err := a.activeSnooze(ctx, spec.TenantID, spec.CameraID, spec.RuleID); err != nil {
			return nil, nil, a.StoreErr(err, "snoozes")
		} else if snoozed {
			spec.SuppressedReason = "snoozed"
		}
	}
	alertID := ids.NewV7At(a.Now())
	now := a.Now()
	status := "open"
	if spec.SuppressedReason != "" {
		status = "suppressed"
	}
	if spec.Resolved {
		status = "resolved"
	}
	row := ports.Row{"id": alertID, "tenant_id": spec.TenantID, "site_id": spec.SiteID, "rule_id": spec.RuleID, "severity": spec.Severity,
		"status": status, "title": map[string]any{"en": title.En, "ta": title.Ta}, "body": map[string]any{"en": body.En, "ta": body.Ta},
		"dedupe_key": spec.DedupeKey, "unverified": spec.Unverified, "is_shadow": spec.Shadow, "collapsed_count": int64(spec.CollapsedCount),
		"created_at": now}
	if spec.Resolved {
		row["resolved_at"] = now
	}
	if spec.CameraID != "" {
		row["camera_id"] = spec.CameraID
	}
	if spec.EventID != "" && spec.EventStartedAt != nil {
		row["event_id"], row["event_started_at"] = spec.EventID, *spec.EventStartedAt
	}
	if spec.SnapshotKey != "" {
		row["snapshot_key"] = spec.SnapshotKey
	}
	if spec.ClipID != "" {
		row["clip_id"] = spec.ClipID
	}
	if spec.SuppressedReason != "" {
		row["suppressed_reason"] = spec.SuppressedReason
	}
	if spec.ParentAlertID != "" {
		row["parent_alert_id"] = spec.ParentAlertID
	}
	var recips []Recipient
	var levels []EscalationLevel
	if spec.SuppressedReason == "" {
		var policyID string
		recips, levels, policyID, err = a.ResolveRecipients(ctx, spec)
		if err != nil {
			return nil, nil, a.StoreErr(err, "recipients")
		}
		if spec.Drill {
			recips, levels = a.drillRecipients(recips, levels)
		}
		if policyID != "" {
			row["escalation_policy_id"] = policyID
		}
		if len(levels) > 1 && !spec.Resolved {
			row["next_escalation_at"] = now.Add(time.Duration(levels[1].AfterS) * time.Second)
		}
	}
	saved, _, err := a.Store.Insert(ctx, tables.Alerts, row, ports.InsertOpts{})
	if err != nil {
		return nil, nil, a.StoreErr(err, "alert")
	}
	for _, r := range recips {
		rr := ports.Row{"alert_id": alertID, "tenant_id": spec.TenantID, "user_id": r.UserID, "channel": r.Channel, "locale": r.Locale,
			"escalation_level": int64(r.EscalationLevel), "is_watchman_support": r.Support}
		if r.PhoneE164 != "" {
			rr["phone_e164"] = r.PhoneE164
		}
		if _, _, err := a.Store.Insert(ctx, tables.AlertRecipients, rr, ports.InsertOpts{OnConflict: []string{"alert_id", "user_id", "channel", "escalation_level"}, DoNothing: true}); err != nil {
			return nil, nil, a.StoreErr(err, "alert recipient")
		}
	}
	if spec.SuppressedReason != "" {
		a.Metrics.AlertsSuppressed.WithLabelValues(spec.SuppressedReason).Inc()
		return saved, func(context.Context) error { return nil }, nil
	}
	payload := a.alertRaisePayload(ctx, saved, recips, levels, spec, site, cam)
	publish := func(ctx context.Context) error {
		if err := a.Publish(ctx, "wm.alert.raise."+spec.TenantID, alertID, payload); err != nil {
			return err
		}
		a.Metrics.AlertsRaised.WithLabelValues(spec.Severity).Inc()
		a.Log.InfoContext(ctx, "alert raised", "tenant_id", logx.Safe(spec.TenantID), "site_id", logx.Safe(spec.SiteID), "camera_id", logx.Safe(spec.CameraID),
			"alert_id", logx.Safe(alertID), "rule_id", logx.Safe(spec.RuleID), "severity", logx.Safe(spec.Severity), "recipients", len(recips))
		return nil
	}
	return saved, publish, nil
}

func (a *App) alertRaisePayload(ctx context.Context, alert ports.Row, recips []Recipient, levels []EscalationLevel, spec AlertSpec, site, cam ports.Row) map[string]any {
	rs := make([]map[string]any, 0, len(recips))
	for _, r := range recips {
		m := map[string]any{"user_id": r.UserID, "channel": r.Channel, "locale": r.Locale, "escalation_level": r.EscalationLevel}
		if r.PhoneE164 != "" {
			m["phone_e164"] = r.PhoneE164
		}
		rs = append(rs, m)
	}
	if len(levels) == 0 {
		levels = []EscalationLevel{{Level: 0, AfterS: 0, Channels: []string{"whatsapp"}}}
	}
	p := map[string]any{
		"schema_version": 1, "alert_id": alert.Str("id"), "tenant_id": spec.TenantID, "site_id": spec.SiteID,
		"rule_id": spec.RuleID, "severity": spec.Severity, "title": alert["title"], "body": alert["body"], "recipients": rs,
		"dedupe_key": spec.DedupeKey, "created_at": alert.Time("created_at").UTC().Format(time.RFC3339Nano),
		"escalation_policy": map[string]any{"levels": levels}, "trace_id": telemetry.TraceID(ctx),
		"flags": map[string]any{"unverified": spec.Unverified, "storm_summary": spec.StormSummary, "collapsed_count": spec.CollapsedCount,
			"lockdown": spec.Lockdown, "panic": spec.Panic, "force_escalate": spec.ForceEscalate, "shadow_mode": spec.Shadow, "resolved": spec.Resolved, "drill": spec.Drill},
	}
	if spec.EventID != "" {
		p["event_id"] = spec.EventID
	} else {
		p["event_id"] = nil
	}
	if spec.CameraID != "" {
		p["camera_id"] = spec.CameraID
	} else {
		p["camera_id"] = nil
	}
	if pid := alert.Str("escalation_policy_id"); pid != "" {
		p["escalation_policy_id"] = pid
	} else {
		p["escalation_policy_id"] = nil
	}
	if d := a.deterrenceFor(ctx, spec); d != nil {
		p["deterrence"] = d // BL-13 (notifier.md §4)
	}
	if site != nil {
		p["site_name"] = site.Str("name")
	}
	if cam != nil {
		p["camera_name"] = cam.Str("name")
	}
	if spec.SnapshotKey != "" && a.Signer != nil {
		if u, err := a.Signer.SignedURL(ctx, "snapshots", spec.SnapshotKey, time.Hour); err == nil {
			p["snapshot_url"] = u
		}
	}
	if spec.ClipID != "" && a.Cfg.PublicBaseURL != "" && len(a.Cfg.EvidenceKey) > 0 {
		p["clip_url"] = a.ClipLink(spec.TenantID, spec.ClipID, alert.Str("id"), 24*time.Hour)
	}
	return p
}

// lastRaised returns the newest non-suppressed alert for (site, camera|site-wide, rule).
// alerts.dedupe_key is unique per alert (idempotency), so cooldown lookups use columns.
func (a *App) lastRaised(ctx context.Context, tenantID, siteID, cameraID, ruleID string) (ports.Row, error) {
	f := []ports.Filter{{Col: "rule_id", Op: ports.OpEq, Val: ruleID}, {Col: "site_id", Op: ports.OpEq, Val: siteID}, {Col: "status", Op: ports.OpNeq, Val: "suppressed"}}
	if cameraID == "" {
		f = append(f, ports.Filter{Col: "camera_id", Op: ports.OpIsNull})
	} else {
		f = append(f, ports.Filter{Col: "camera_id", Op: ports.OpEq, Val: cameraID})
	}
	rows, err := a.Store.Find(ctx, tables.Alerts, ports.Query{TenantIDs: []string{tenantID}, Filters: f,
		OrderBy: []ports.Order{{Col: "created_at", Desc: true}}, Limit: 1})
	if err != nil || len(rows) == 0 {
		return nil, err
	}
	return rows[0], nil
}

// openAlerts returns unresolved alerts for a rule at a camera (or site-wide).
func (a *App) openAlerts(ctx context.Context, tenantID, siteID, cameraID, ruleID string) ([]ports.Row, error) {
	f := []ports.Filter{{Col: "rule_id", Op: ports.OpEq, Val: ruleID}, {Col: "site_id", Op: ports.OpEq, Val: siteID}, {Col: "status", Op: ports.OpIn, Val: openStatuses}}
	if cameraID == "" {
		f = append(f, ports.Filter{Col: "camera_id", Op: ports.OpIsNull})
	} else {
		f = append(f, ports.Filter{Col: "camera_id", Op: ports.OpEq, Val: cameraID})
	}
	return a.Store.Find(ctx, tables.Alerts, ports.Query{TenantIDs: []string{tenantID}, Filters: f, Limit: 50})
}

// Title prefixes for alerts raised on unverified events (contract v1.1 R3:
// all verifiers failed and severity >= high).
const (
	DrillPrefixEn      = "DRILL: "
	DrillPrefixTa      = "பயிற்சி: "
	UnverifiedPrefixEn = "Unverified: "
	UnverifiedPrefixTa = "சரிபார்க்கப்படவில்லை: "
)
