package app

// Shared plumbing of the contract v1.2 operations (UI v2 + competitor backlog):
// the uniform request envelope, tenant / site / camera loaders that answer 404
// for anything outside the caller's scope, signed public tokens, IP masking,
// time-range parsing, keyset cursors and config documents.

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"strconv"
	"strings"
	"time"

	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
)

// Req is the request envelope of the v1.2 handlers: the tenant hint
// (X-WM-Tenant-Id / tenant_id, never trusted beyond narrowing), the path id(s),
// the validated JSON body, query parameters and request metadata.
type Req struct {
	Tenant  string
	ID      string
	SubID   string
	Body    map[string]any
	Q       map[string]string
	IfMatch string
	IP      string
	UA      string
}

// Str returns a body string ("" when absent).
func (r Req) Str(k string) string { s, _ := r.Body[k].(string); return strings.TrimSpace(s) }

// Has reports whether the body contains k.
func (r Req) Has(k string) bool { _, ok := r.Body[k]; return ok }

// Bool returns a body boolean (def when absent).
func (r Req) Bool(k string, def bool) bool {
	if b, ok := r.Body[k].(bool); ok {
		return b
	}
	return def
}

// Int returns a body integer (def when absent).
func (r Req) Int(k string, def int64) int64 {
	switch v := r.Body[k].(type) {
	case float64:
		return int64(v)
	case int64:
		return v
	case int:
		return int64(v)
	case json.Number:
		n, _ := v.Int64()
		return n
	}
	return def
}

// Num returns a body number (ok=false when absent).
func (r Req) Num(k string) (float64, bool) {
	switch v := r.Body[k].(type) {
	case float64:
		return v, true
	case int64:
		return float64(v), true
	case int:
		return float64(v), true
	case json.Number:
		f, err := v.Float64()
		return f, err == nil
	}
	return 0, false
}

// Strs returns a body string array.
func (r Req) Strs(k string) []string { return toStrings(r.Body[k]) }

// Limit parses the limit query parameter within [1, max] (def when absent).
func (r Req) Limit(def, max int) int {
	n, err := strconv.Atoi(r.Q["limit"])
	if err != nil || n <= 0 {
		return def
	}
	if n > max {
		return max
	}
	return n
}

func uuidParam(field, v string) (string, error) {
	if v == "" {
		return "", nil
	}
	n, err := ids.Normalize(v)
	if err != nil {
		return "", problem.Validation(field, field+" must be a UUID", problem.FieldError{Field: field, Message: "must be a UUID"})
	}
	return n, nil
}

// tenantScope resolves the active tenant for perm and the caller's site restriction (nil = all sites).
func (a *App) tenantScope(ctx context.Context, hint, perm string) (string, []string, error) {
	tenantID, err := a.ActiveTenant(ctx, hint, perm)
	if err != nil {
		return "", nil, err
	}
	return tenantID, a.siteScope(ctx, perm, tenantID), nil
}

// tq builds a tenant query honouring the caller's site restriction for t.
func tq(t *ports.Table, tenantID string, sites []string, f ...ports.Filter) ports.Query {
	q := ports.Query{TenantIDs: []string{tenantID}, Filters: f}
	if sites != nil && t.SiteCol != "" {
		q.SiteIDs = sites
	}
	return q
}

// siteFor loads a site of the caller's scope with perm (404 for other tenants' sites).
func (a *App) siteFor(ctx context.Context, siteID, perm string) (ports.Row, error) {
	n, err := ids.Normalize(siteID)
	if err != nil {
		return nil, problem.NotFound("site")
	}
	q, err := a.ScopeQuery(ctx, perm, "")
	if err != nil {
		return nil, err
	}
	q.Filters, q.Limit = []ports.Filter{{Col: "id", Op: ports.OpEq, Val: n}}, 1
	rows, err := a.Store.Find(ctx, tables.Sites, q)
	if err != nil {
		return nil, a.StoreErr(err, "site")
	}
	if len(rows) == 0 {
		return nil, problem.NotFound("site")
	}
	if err := a.Require(ctx, perm, domain.Target{TenantID: rows[0].Str("tenant_id"), SiteID: rows[0].Str("id")}); err != nil {
		return nil, problem.NotFound("site")
	}
	return rows[0], nil
}

// rowFor loads one row of a tenant table by primary key within the caller's
// scope for perm (404 for rows of other tenants or sites).
func (a *App) rowFor(ctx context.Context, t *ports.Table, id, perm, what string) (ports.Row, error) {
	n, err := ids.Normalize(id)
	if err != nil {
		return nil, problem.NotFound(what)
	}
	q, err := a.ScopeQuery(ctx, perm, "")
	if err != nil {
		return nil, err
	}
	if t.SiteCol == "" {
		q.SiteIDs = nil
	}
	q.Filters, q.Limit = []ports.Filter{{Col: t.PK, Op: ports.OpEq, Val: n}}, 1
	rows, err := a.Store.Find(ctx, t, q)
	if err != nil {
		return nil, a.StoreErr(err, what)
	}
	if len(rows) == 0 {
		return nil, problem.NotFound(what)
	}
	tgt := domain.Target{TenantID: rows[0].Str("tenant_id")}
	if t.SiteCol != "" {
		tgt.SiteID = rows[0].Str(t.SiteCol)
	}
	if err := a.Require(ctx, perm, tgt); err != nil {
		return nil, problem.NotFound(what)
	}
	return rows[0], nil
}

// userID returns the calling user (empty for API keys / system).
func userID(ctx context.Context) string {
	if p := PrincipalFrom(ctx); p != nil {
		return p.UserID
	}
	return ""
}

func optUser(row ports.Row, col string, ctx context.Context) {
	if u := userID(ctx); u != "" && ids.Valid(u) {
		row[col] = u
	}
}

// ---------------------------------------------------------------------------
// time ranges (IST reporting)

// IST is Asia/Kolkata.
var IST = func() *time.Location {
	if l, err := time.LoadLocation("Asia/Kolkata"); err == nil {
		return l
	}
	return time.FixedZone("IST", 5*3600+1800)
}()

// parseRange reads from/to (RFC 3339) with a default window ending now and a max span.
func (a *App) parseRange(from, to string, def, max time.Duration) (time.Time, time.Time, error) {
	now := a.Now().UTC()
	t1, t0 := now, now.Add(-def)
	var err error
	if to != "" {
		if t1, err = time.Parse(time.RFC3339, to); err != nil {
			return t0, t1, problem.Validation("to", "to must be an RFC 3339 timestamp", problem.FieldError{Field: "to", Message: "RFC 3339"})
		}
		if from == "" {
			t0 = t1.Add(-def)
		}
	}
	if from != "" {
		if t0, err = time.Parse(time.RFC3339, from); err != nil {
			return t0, t1, problem.Validation("from", "from must be an RFC 3339 timestamp", problem.FieldError{Field: "from", Message: "RFC 3339"})
		}
	}
	t0, t1 = t0.UTC(), t1.UTC()
	if !t1.After(t0) {
		return t0, t1, problem.Validation("range", "to must be after from")
	}
	if max > 0 && t1.Sub(t0) > max {
		return t0, t1, problem.Validation("range", fmt.Sprintf("the range may span at most %s", humanDur(max)))
	}
	return t0, t1, nil
}

func humanDur(d time.Duration) string {
	if d >= 48*time.Hour {
		return strconv.Itoa(int(d.Hours()/24)) + " days"
	}
	if d >= time.Hour {
		return strconv.Itoa(int(d.Hours())) + " hours"
	}
	return strconv.Itoa(int(d.Minutes())) + " minutes"
}

func rangeFilters(col string, from, to time.Time) []ports.Filter {
	return []ports.Filter{{Col: col, Op: ports.OpGte, Val: from}, {Col: col, Op: ports.OpLt, Val: to}}
}

// ---------------------------------------------------------------------------
// keyset cursors: base64url(json([time, id]))

func encodeCursor(t time.Time, id string) string {
	b, _ := json.Marshal([]string{t.UTC().Format(time.RFC3339Nano), id})
	return base64.RawURLEncoding.EncodeToString(b)
}

func decodeCursor(c string) ([]any, error) {
	if c == "" {
		return nil, nil
	}
	b, err := base64.RawURLEncoding.DecodeString(c)
	var parts []string
	if err == nil {
		err = json.Unmarshal(b, &parts)
	}
	if err != nil || len(parts) != 2 || !ids.Valid(parts[1]) {
		return nil, problem.Validation("cursor", "invalid cursor")
	}
	t, err := time.Parse(time.RFC3339Nano, parts[0])
	if err != nil {
		return nil, problem.Validation("cursor", "invalid cursor")
	}
	return []any{t, parts[1]}, nil
}

// page runs a keyset-paginated query ordered by (col desc, id desc).
func (a *App) page(ctx context.Context, t *ports.Table, q ports.Query, col string, r Req, def, max int, what string) ([]ports.Row, string, error) {
	limit := r.Limit(def, max)
	after, err := decodeCursor(r.Q["cursor"])
	if err != nil {
		return nil, "", err
	}
	q.OrderBy = []ports.Order{{Col: col, Desc: true}, {Col: "id", Desc: true}}
	q.After, q.Limit = after, limit+1
	rows, err := a.Store.Find(ctx, t, q)
	if err != nil {
		return nil, "", a.StoreErr(err, what)
	}
	next := ""
	if len(rows) > limit {
		rows = rows[:limit]
		last := rows[len(rows)-1]
		if tt := last.Time(col); tt != nil {
			next = encodeCursor(*tt, last.Str("id"))
		}
	}
	return rows, next, nil
}

func pageResult(items []map[string]any, next string) map[string]any {
	out := map[string]any{"items": items}
	if next != "" {
		out["next_cursor"] = next
	}
	return out
}

// ---------------------------------------------------------------------------
// signed public tokens (live shares, shipment proof): base64url(payload).mac,
// payload = kind|tenant|subject|exp. The MAC key is derived from the evidence
// key; the DB stores sha256(token) so a link can be revoked and looked up
// without storing the bearer secret.

func (a *App) tokenKey(kind string) []byte {
	m := hmac.New(sha256.New, a.Cfg.EvidenceKey)
	m.Write([]byte("wm-public-token-v1:" + kind))
	return m.Sum(nil)
}

func (a *App) signToken(kind, tenantID, subject string, exp time.Time) string {
	payload := kind + "|" + tenantID + "|" + subject + "|" + strconv.FormatInt(exp.Unix(), 10) + "|" + ids.NewV4()[:8]
	m := hmac.New(sha256.New, a.tokenKey(kind))
	m.Write([]byte(payload))
	return base64.RawURLEncoding.EncodeToString([]byte(payload)) + "." + base64.RawURLEncoding.EncodeToString(m.Sum(nil)[:24])
}

var errBadToken = errors.New("invalid token")

// verifyToken checks the MAC and expiry of a public token of kind.
func (a *App) verifyToken(kind, tok string) (tenantID, subject string, exp time.Time, err error) {
	tenantID, subject, exp, err = a.parseToken(kind, tok)
	if err != nil {
		return "", "", exp, err
	}
	if !a.Now().Before(exp) {
		return "", "", exp, errBadToken
	}
	return tenantID, subject, exp, nil
}

// parseToken checks the MAC of a public token of kind but not its expiry
// (invitation previews report "expired" instead of hiding the link).
func (a *App) parseToken(kind, tok string) (tenantID, subject string, exp time.Time, err error) {
	if len(tok) > 512 {
		return "", "", exp, errBadToken
	}
	enc, mac, ok := strings.Cut(tok, ".")
	if !ok {
		return "", "", exp, errBadToken
	}
	raw, err1 := base64.RawURLEncoding.DecodeString(enc)
	sig, err2 := base64.RawURLEncoding.DecodeString(mac)
	if err1 != nil || err2 != nil {
		return "", "", exp, errBadToken
	}
	m := hmac.New(sha256.New, a.tokenKey(kind))
	m.Write(raw)
	if !hmac.Equal(m.Sum(nil)[:24], sig) {
		return "", "", exp, errBadToken
	}
	parts := strings.Split(string(raw), "|")
	if len(parts) != 5 || parts[0] != kind || !ids.Valid(parts[1]) || !ids.Valid(parts[2]) {
		return "", "", exp, errBadToken
	}
	sec, err := strconv.ParseInt(parts[3], 10, 64)
	if err != nil {
		return "", "", exp, errBadToken
	}
	exp = time.Unix(sec, 0).UTC()
	return parts[1], parts[2], exp, nil
}

func tokenHash(tok string) string {
	s := sha256.Sum256([]byte(tok))
	return hex.EncodeToString(s[:])
}

func (a *App) publicURL(path string) string {
	return strings.TrimSuffix(a.Cfg.PublicBaseURL, "/") + path
}

// MaskIP keeps the network part of an address (IPv4 /24, IPv6 /48).
func MaskIP(ip string) string {
	if h, _, err := net.SplitHostPort(ip); err == nil {
		ip = h
	}
	p := net.ParseIP(strings.TrimSpace(ip))
	if p == nil {
		return ""
	}
	if v4 := p.To4(); v4 != nil {
		return fmt.Sprintf("%d.%d.%d.x", v4[0], v4[1], v4[2])
	}
	return p.Mask(net.CIDRMask(48, 128)).String() + "/48"
}

// ---------------------------------------------------------------------------
// configuration documents (site_configs / tenant_configs)

func (a *App) siteConfig(ctx context.Context, tenantID, siteID, kind string) (map[string]any, ports.Row, error) {
	rows, err := a.Store.Find(ctx, tables.SiteConfigs, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{
		{Col: "site_id", Op: ports.OpEq, Val: siteID}, {Col: "kind", Op: ports.OpEq, Val: kind}}, Limit: 1})
	if err != nil {
		return nil, nil, a.StoreErr(err, "site config")
	}
	if len(rows) == 0 {
		return map[string]any{}, nil, nil
	}
	cfg, _ := rows[0]["config"].(map[string]any)
	if cfg == nil {
		cfg = map[string]any{}
	}
	return cfg, rows[0], nil
}

func ifMatchVersion(ifMatch string) (int64, bool, error) {
	if ifMatch == "" || ifMatch == "*" {
		return 0, false, nil
	}
	v, err := strconv.ParseInt(strings.Trim(ifMatch, `"W/ `), 10, 64)
	if err != nil {
		return 0, false, &problem.Error{Kind: problem.KindPrecondition, Code: "precondition_failed", Detail: "If-Match must be the resource version (ETag)"}
	}
	return v, true, nil
}

var errVersion = &problem.Error{Kind: problem.KindPrecondition, Code: "version_mismatch", Detail: "the settings were changed by someone else; reload and retry"}

// putSiteConfig upserts a site configuration document (If-Match → 412), audits it.
func (a *App) putSiteConfig(ctx context.Context, site ports.Row, kind string, cfg map[string]any, ifMatch string) (ports.Row, error) {
	tenantID, siteID := site.Str("tenant_id"), site.Str("id")
	want, check, err := ifMatchVersion(ifMatch)
	if err != nil {
		return nil, err
	}
	var out ports.Row
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		if err := a.Store.Lock(ctx, "site_config:"+siteID+":"+kind); err != nil {
			return a.StoreErr(err, "site config")
		}
		_, cur, err := a.siteConfig(ctx, tenantID, siteID, kind)
		if err != nil {
			return err
		}
		if check && (cur == nil || cur.Int("version") != want) {
			return errVersion
		}
		row := ports.Row{"config": cfg}
		optUser(row, "updated_by", ctx)
		if cur == nil {
			row["id"], row["tenant_id"], row["site_id"], row["kind"], row["version"] = ids.NewV4(), tenantID, siteID, kind, int64(1)
			if out, _, err = a.Store.Insert(ctx, tables.SiteConfigs, row, ports.InsertOpts{}); err != nil {
				return a.StoreErr(err, "site config")
			}
		} else {
			row["version"] = cur.Int("version") + 1
			rows, err := a.Store.Update(ctx, tables.SiteConfigs, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{
				{Col: "id", Op: ports.OpEq, Val: cur.Str("id")}, {Col: "version", Op: ports.OpEq, Val: cur.Int("version")}}}, row)
			if err != nil {
				return a.StoreErr(err, "site config")
			}
			if len(rows) == 0 {
				return errVersion
			}
			out = rows[0]
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: siteID, Action: "site_config." + kind + ".update", ResourceType: "site_configs", ResourceID: out.Str("id"),
			Details: map[string]any{"kind": kind, "version": out.Int("version"), "keys": mapKeys(cfg)}})
	})
	if err != nil {
		return nil, err
	}
	a.configDocChanged(ctx, tenantID, siteID, "site_config", kind, out.Str("id"), out.Int("version"))
	return out, nil
}

func (a *App) tenantConfig(ctx context.Context, tenantID, kind string) (map[string]any, ports.Row, error) {
	rows, err := a.Store.Find(ctx, tables.TenantConfigs, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "kind", Op: ports.OpEq, Val: kind}}, Limit: 1})
	if err != nil {
		return nil, nil, a.StoreErr(err, "tenant config")
	}
	if len(rows) == 0 {
		return map[string]any{}, nil, nil
	}
	cfg, _ := rows[0]["config"].(map[string]any)
	if cfg == nil {
		cfg = map[string]any{}
	}
	return cfg, rows[0], nil
}

// putTenantConfig upserts a tenant configuration document (If-Match → 412), audits it.
func (a *App) putTenantConfig(ctx context.Context, tenantID, kind string, cfg map[string]any, extra ports.Row, ifMatch string) (ports.Row, error) {
	want, check, err := ifMatchVersion(ifMatch)
	if err != nil {
		return nil, err
	}
	var out ports.Row
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		if err := a.Store.Lock(ctx, "tenant_config:"+tenantID+":"+kind); err != nil {
			return a.StoreErr(err, "tenant config")
		}
		_, cur, err := a.tenantConfig(ctx, tenantID, kind)
		if err != nil {
			return err
		}
		if check && (cur == nil || cur.Int("version") != want) {
			return errVersion
		}
		row := ports.Row{"config": cfg}
		for k, v := range extra {
			row[k] = v
		}
		optUser(row, "updated_by", ctx)
		if cur == nil {
			row["id"], row["tenant_id"], row["kind"], row["version"] = ids.NewV4(), tenantID, kind, int64(1)
			if out, _, err = a.Store.Insert(ctx, tables.TenantConfigs, row, ports.InsertOpts{}); err != nil {
				return a.StoreErr(err, "tenant config")
			}
		} else {
			row["version"] = cur.Int("version") + 1
			rows, err := a.Store.Update(ctx, tables.TenantConfigs, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{
				{Col: "id", Op: ports.OpEq, Val: cur.Str("id")}, {Col: "version", Op: ports.OpEq, Val: cur.Int("version")}}}, row)
			if err != nil {
				return a.StoreErr(err, "tenant config")
			}
			if len(rows) == 0 {
				return errVersion
			}
			out = rows[0]
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, Action: "tenant_config." + kind + ".update", ResourceType: "tenant_configs", ResourceID: out.Str("id"),
			Details: map[string]any{"kind": kind, "version": out.Int("version"), "keys": mapKeys(cfg)}})
	})
	if err != nil {
		return nil, err
	}
	a.configDocChanged(ctx, tenantID, "", "tenant_config", kind, out.Str("id"), out.Int("version"))
	return out, nil
}

// configDocChanged publishes cmd.config.changed kind=site_config|tenant_config
// with config_kind naming the document (escrow, checklists, bandwidth, patrol,
// emergency, packing_stations, billing_exception_rules, sso, ...).
func (a *App) configDocChanged(ctx context.Context, tenantID, siteID, kind, configKind, entityID string, version int64) {
	payload := map[string]any{"schema_version": 1, "tenant_id": tenantID, "kind": kind, "config_kind": configKind, "version": version, "op": "update",
		"at": a.Now().Format(time.RFC3339Nano), "entity_id": entityID}
	if siteID != "" {
		payload["site_id"] = siteID
	}
	if err := a.Publish(ctx, "wm.cmd.config.changed."+tenantID, ids.NewV7(), payload); err != nil {
		a.Log.WarnContext(ctx, "config.changed publish failed", "tenant_id", tenantID, "kind", kind, "err", err)
	}
}

func mapKeys(m map[string]any) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sortStrings(out)
	return out
}

func sortStrings(s []string) {
	for i := 1; i < len(s); i++ {
		for j := i; j > 0 && s[j] < s[j-1]; j-- {
			s[j], s[j-1] = s[j-1], s[j]
		}
	}
}

// withVersion copies a config document and adds a version for the ETag.
func withVersion(view map[string]any, row ports.Row) ports.Row {
	out := ports.Row(view)
	if row != nil {
		out["version"] = row.Int("version")
		out["updated_at"] = row["updated_at"]
	} else {
		out["updated_at"] = nil
	}
	return out
}

func cfgBool(m map[string]any, k string, def bool) bool {
	if b, ok := m[k].(bool); ok {
		return b
	}
	return def
}

func cfgInt(m map[string]any, k string, def int64) int64 {
	switch v := m[k].(type) {
	case float64:
		return int64(v)
	case int64:
		return v
	case int:
		return int64(v)
	}
	return def
}

func cfgNum(m map[string]any, k string) any {
	switch v := m[k].(type) {
	case float64, int64, int:
		return v
	}
	return nil
}

func cfgStr(m map[string]any, k, def string) string {
	if s, ok := m[k].(string); ok && s != "" {
		return s
	}
	return def
}

func cfgList(m map[string]any, k string) []any {
	if v, ok := m[k].([]any); ok {
		return v
	}
	return []any{}
}

func strsOrEmpty(v any) []string {
	s := toStrings(v)
	if s == nil {
		return []string{}
	}
	return s
}

func i18n(en, ta string) map[string]any {
	return map[string]any{"en": en, "ta": ta}
}

// upstreamErr maps a stream-gateway / ai-brain failure (metrics + problem).
func (a *App) upstreamErr(op string, err error, notFound string) error {
	a.Metrics.Upstream.WithLabelValues(op, "error").Inc()
	var pe *problem.Error
	switch {
	case errors.Is(err, ports.ErrUpstreamNotFound):
		return problem.Conflict(op+".not_available", notFound)
	case errors.As(err, &pe):
		return err
	}
	return problem.Unavailable(op+" unavailable", err)
}
