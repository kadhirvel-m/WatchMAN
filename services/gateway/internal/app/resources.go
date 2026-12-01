package app

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/schema"
	"github.com/watchman/gateway/internal/tables"
)

// Op is a mutation kind passed to hooks.
type Op string

// Mutation kinds.
const (
	OpCreate Op = "create"
	OpUpdate Op = "update"
	OpDelete Op = "delete"
)

// DeleteMode controls DELETE semantics.
type DeleteMode int

// Delete modes.
const (
	DeleteNone DeleteMode = iota
	DeleteSoft
	DeleteHard
)

// FilterParam maps a query-string parameter to a column predicate.
type FilterParam struct {
	Col  string
	Op   ports.Op
	Kind string // uuid | string | bool | time | int | enum
	Enum []string
}

// ParentRef verifies that a referenced id belongs to the same tenant (blocks
// cross-tenant references, P05).
type ParentRef struct {
	Col   string
	Table *ports.Table
	// SiteMatch also requires the parent's site_id to equal the row's site_id.
	SiteMatch bool
}

// Resource is a generic tenant-scoped REST resource.
type Resource struct {
	Name         string // URL segment, e.g. "sites"
	Table        *ports.Table
	ReadPerm     string
	WritePerm    string
	Global       bool // catalog tables (no tenant scope)
	PublicRead   bool // any authenticated principal may read (plans, rule definitions)
	CreateSchema schema.S
	UpdateSchema schema.S
	Hidden       []string
	Filters      map[string]FilterParam
	Delete       DeleteMode
	ConfigKind   string // publish wm.cmd.config.changed on mutation
	Parents      []ParentRef
	// Validate may transform the body (e.g. move credentials into the secret
	// store) and reject invalid input. existing is nil on create.
	Validate func(ctx context.Context, a *App, op Op, tenantID string, body ports.Row, existing ports.Row) error
	// After runs inside the transaction after a successful write.
	After func(ctx context.Context, a *App, op Op, row ports.Row) error
	// OrderCol defaults to created_at.
	OrderCol string
	// Scope adds caller-dependent filters to every read (e.g. hide internal notes).
	Scope func(ctx context.Context, q *ports.Query)

	createV, updateV *schema.Validator
}

// Compile compiles the resource schemas.
func (r *Resource) Compile() error {
	if r.CreateSchema != nil {
		v, err := schema.Compile(r.CreateSchema)
		if err != nil {
			return fmt.Errorf("%s create schema: %w", r.Name, err)
		}
		r.createV = v
	}
	if r.UpdateSchema != nil {
		v, err := schema.Compile(r.UpdateSchema)
		if err != nil {
			return fmt.Errorf("%s update schema: %w", r.Name, err)
		}
		r.updateV = v
	}
	return nil
}

// CreateValidator returns the compiled create validator (nil = no create).
func (r *Resource) CreateValidator() *schema.Validator { return r.createV }

// UpdateValidator returns the compiled update validator (nil = no update).
func (r *Resource) UpdateValidator() *schema.Validator { return r.updateV }

func (r *Resource) orderCol() string {
	if r.OrderCol != "" {
		return r.OrderCol
	}
	if r.Table.Has("created_at") {
		return "created_at"
	}
	return r.Table.PK
}

// Public strips hidden columns from a row for API output.
func (r *Resource) Public(row ports.Row) ports.Row {
	if row == nil {
		return nil
	}
	out := row.Clone()
	for _, h := range r.Hidden {
		delete(out, h)
	}
	for _, c := range []string{"credential_secret_id", "key_hash", "template_ciphertext", "nonce"} {
		if _, ok := out[c]; ok {
			delete(out, c)
		}
	}
	if r.Table.Has("credential_secret_id") {
		out["has_credentials"] = row["credential_secret_id"] != nil
	}
	return out
}

// ListParams are generic list inputs.
type ListParams struct {
	TenantID string
	Query    map[string]string
	Cursor   string
	Limit    int
}

// Page is a cursor page.
type Page struct {
	Items      []ports.Row `json:"items"`
	NextCursor string      `json:"next_cursor,omitempty"`
}

// EncodeCursor encodes keyset values.
func EncodeCursor(vals ...any) string {
	for i, v := range vals {
		if t, ok := v.(time.Time); ok {
			vals[i] = t.UTC().Format(time.RFC3339Nano)
		}
	}
	b, _ := json.Marshal(vals)
	return base64.RawURLEncoding.EncodeToString(b)
}

// DecodeCursor decodes keyset values.
func DecodeCursor(c string, n int) ([]any, error) {
	b, err := base64.RawURLEncoding.DecodeString(c)
	if err != nil {
		return nil, problem.Validation("invalid_cursor", "cursor is malformed")
	}
	var vals []any
	if err := json.Unmarshal(b, &vals); err != nil || len(vals) != n {
		return nil, problem.Validation("invalid_cursor", "cursor is malformed")
	}
	return vals, nil
}

// ClampLimit bounds page sizes.
func ClampLimit(n int) int {
	switch {
	case n <= 0:
		return 50
	case n > 200:
		return 200
	}
	return n
}

func parseFilterValue(fp FilterParam, v string) (any, error) {
	switch fp.Kind {
	case "uuid":
		if fp.Op == ports.OpIn {
			parts := strings.Split(v, ",")
			for i, p := range parts {
				n, err := ids.Normalize(strings.TrimSpace(p))
				if err != nil {
					return nil, err
				}
				parts[i] = n
			}
			return parts, nil
		}
		return ids.Normalize(v)
	case "bool":
		return strconv.ParseBool(v)
	case "int":
		return strconv.ParseInt(v, 10, 64)
	case "time":
		t, err := time.Parse(time.RFC3339Nano, v)
		if err != nil {
			return nil, err
		}
		return t.UTC(), nil
	case "enum":
		vals := strings.Split(v, ",")
		for _, x := range vals {
			ok := false
			for _, e := range fp.Enum {
				if e == x {
					ok = true
				}
			}
			if !ok {
				return nil, fmt.Errorf("must be one of %s", strings.Join(fp.Enum, ","))
			}
		}
		if fp.Op == ports.OpIn {
			return vals, nil
		}
		return vals[0], nil
	default:
		if len(v) > 200 {
			return nil, fmt.Errorf("too long")
		}
		return v, nil
	}
}

// List lists rows visible to the caller.
func (a *App) List(ctx context.Context, r *Resource, p ListParams) (Page, error) {
	var q ports.Query
	if r.Global || r.Table.TenantCol == "" {
		if !r.PublicRead {
			if err := a.Require(ctx, r.ReadPerm, domain.Global()); err != nil {
				return Page{}, err
			}
		} else if PrincipalFrom(ctx) == nil {
			return Page{}, problem.Unauthorized("authentication required")
		}
	} else {
		if p.TenantID != "" {
			n, err := ids.Normalize(p.TenantID)
			if err != nil {
				return Page{}, problem.Validation("invalid_tenant_id", "tenant_id must be a uuid")
			}
			p.TenantID = n
		}
		var err error
		if q, err = a.ScopeQuery(ctx, r.ReadPerm, p.TenantID); err != nil {
			return Page{}, err
		}
	}
	for k, v := range p.Query {
		fp, ok := r.Filters[k]
		if !ok || v == "" {
			continue
		}
		val, err := parseFilterValue(fp, v)
		if err != nil {
			return Page{}, problem.Validation("invalid_filter", "invalid value for "+k, problem.FieldError{Field: k, Message: err.Error()})
		}
		q.Filters = append(q.Filters, ports.Filter{Col: fp.Col, Op: fp.Op, Val: val})
	}
	if r.Scope != nil {
		r.Scope(ctx, &q)
	}
	oc := r.orderCol()
	q.OrderBy = []ports.Order{{Col: oc, Desc: true}}
	if r.Table.PK != "" && oc != r.Table.PK {
		q.OrderBy = append(q.OrderBy, ports.Order{Col: r.Table.PK, Desc: true})
	}
	limit := ClampLimit(p.Limit)
	q.Limit = limit + 1
	if p.Cursor != "" {
		vals, err := DecodeCursor(p.Cursor, len(q.OrderBy))
		if err != nil {
			return Page{}, err
		}
		q.After = vals
	}
	rows, err := a.Store.Find(ctx, r.Table, q)
	if err != nil {
		return Page{}, a.StoreErr(err, r.Name)
	}
	page := Page{Items: make([]ports.Row, 0, len(rows))}
	if len(rows) > limit {
		last := rows[limit-1]
		vals := make([]any, len(q.OrderBy))
		for i, o := range q.OrderBy {
			vals[i] = last[o.Col]
		}
		page.NextCursor = EncodeCursor(vals...)
		rows = rows[:limit]
	}
	for _, row := range rows {
		page.Items = append(page.Items, r.Public(row))
	}
	return page, nil
}

// load fetches one row within the caller's scope for perm.
func (a *App) load(ctx context.Context, r *Resource, perm, id string) (ports.Row, error) {
	nid, err := normalizeID(r, id)
	if err != nil {
		return nil, err
	}
	var q ports.Query
	if r.Global || r.Table.TenantCol == "" {
		q.AllTenants = true
	} else {
		if q, err = a.ScopeQuery(ctx, perm, ""); err != nil {
			return nil, err
		}
	}
	q.Filters = append(q.Filters, ports.Filter{Col: r.Table.PK, Op: ports.OpEq, Val: nid})
	q.Limit = 1
	if r.Scope != nil {
		r.Scope(ctx, &q)
	}
	rows, err := a.Store.Find(ctx, r.Table, q)
	if err != nil {
		return nil, a.StoreErr(err, r.Name)
	}
	if len(rows) == 0 {
		return nil, problem.NotFound(strings.TrimSuffix(r.Name, "s"))
	}
	return rows[0], nil
}

func normalizeID(r *Resource, id string) (any, error) {
	c, _ := r.Table.Col(r.Table.PK)
	switch c.Type {
	case ports.TUUID:
		n, err := ids.Normalize(id)
		if err != nil {
			return nil, problem.NotFound(strings.TrimSuffix(r.Name, "s"))
		}
		return n, nil
	case ports.TBigInt, ports.TInt:
		n, err := strconv.ParseInt(id, 10, 64)
		if err != nil {
			return nil, problem.NotFound(strings.TrimSuffix(r.Name, "s"))
		}
		return n, nil
	}
	return id, nil
}

// Get returns one row.
func (a *App) Get(ctx context.Context, r *Resource, id string) (ports.Row, error) {
	if (r.Global || r.Table.TenantCol == "") && !r.PublicRead {
		if err := a.Require(ctx, r.ReadPerm, domain.Global()); err != nil {
			return nil, err
		}
	}
	row, err := a.load(ctx, r, r.ReadPerm, id)
	if err != nil {
		return nil, err
	}
	return r.Public(row), nil
}

func targetOf(r *Resource, row ports.Row) domain.Target {
	t := domain.Target{}
	if r.Table.TenantCol != "" {
		t.TenantID = row.Str(r.Table.TenantCol)
	}
	if r.Table.SiteCol != "" {
		t.SiteID = row.Str(r.Table.SiteCol)
	}
	return t
}

// resolveTenant picks the tenant for a create: explicit body value, or the
// caller's only tenant for the permission.
func (a *App) resolveTenant(ctx context.Context, perm string, body ports.Row) (string, error) {
	if t := body.Str("tenant_id"); t != "" {
		n, err := ids.Normalize(t)
		if err != nil {
			return "", problem.Validation("invalid_tenant_id", "tenant_id must be a uuid")
		}
		return n, nil
	}
	p := PrincipalFrom(ctx)
	if p == nil {
		return "", problem.Unauthorized("authentication required")
	}
	if p.Method == domain.AuthAPIKey {
		return p.APIKeyTenant, nil
	}
	tids, all := p.TenantIDs(perm, a.Now())
	if !all && len(tids) == 0 {
		return "", problem.Forbidden("missing permission " + perm)
	}
	if all || len(tids) != 1 {
		return "", problem.Validation("tenant_required", "tenant_id is required", problem.FieldError{Field: "tenant_id", Message: "required"})
	}
	return tids[0], nil
}

func (a *App) checkParents(ctx context.Context, r *Resource, tenantID string, row ports.Row) error {
	for _, pr := range r.Parents {
		v := row[pr.Col]
		if v == nil {
			continue
		}
		var vals []string
		switch x := v.(type) {
		case string:
			vals = []string{x}
		case []string:
			vals = x
		case []any:
			for _, e := range x {
				vals = append(vals, fmt.Sprint(e))
			}
		}
		for _, id := range vals {
			if !ids.Valid(id) {
				return problem.Validation("invalid_reference", pr.Col+" must be a uuid", problem.FieldError{Field: pr.Col, Message: "invalid uuid"})
			}
			q := ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: pr.Table.PK, Op: ports.OpEq, Val: strings.ToLower(id)}}, Limit: 1}
			if pr.Table.TenantCol == "" {
				q = ports.Query{AllTenants: true, Filters: q.Filters, Limit: 1}
			}
			if pr.SiteMatch && row.Str("site_id") != "" && pr.Table.Has("site_id") {
				q.Filters = append(q.Filters, ports.Filter{Col: "site_id", Op: ports.OpEq, Val: row.Str("site_id")})
			}
			n, err := a.Store.Count(ctx, pr.Table, q)
			if err != nil {
				return a.StoreErr(err, pr.Col)
			}
			if n == 0 {
				return problem.Validation("invalid_reference", pr.Col+" does not exist in this tenant", problem.FieldError{Field: pr.Col, Message: "not found"})
			}
		}
	}
	return nil
}

// Create inserts a row after validation, authorization, parent checks and audit.
func (a *App) Create(ctx context.Context, r *Resource, raw []byte) (ports.Row, error) {
	if r.createV == nil {
		return nil, problem.Forbidden("create not supported")
	}
	body, err := r.createV.ValidateJSON(raw)
	if err != nil {
		return nil, err
	}
	return a.CreateRow(ctx, r, ports.Row(body))
}

// CreateRow is Create for already-validated input.
func (a *App) CreateRow(ctx context.Context, r *Resource, body ports.Row) (ports.Row, error) {
	tenantID := ""
	if !r.Global && r.Table.TenantCol != "" {
		var err error
		if tenantID, err = a.resolveTenant(ctx, r.WritePerm, body); err != nil {
			return nil, err
		}
		if r.Table.TenantCol == "tenant_id" {
			body["tenant_id"] = tenantID
		}
	}
	target := domain.Target{TenantID: tenantID}
	if r.Table.SiteCol != "" && r.Table.SiteCol != r.Table.PK {
		target.SiteID = body.Str(r.Table.SiteCol)
	}
	if err := a.Require(ctx, r.WritePerm, target); err != nil {
		return nil, err
	}
	if err := a.RequireWritable(ctx, tenantID, r.WritePerm); err != nil {
		return nil, err
	}
	var out ports.Row
	err := a.Store.Tx(ctx, func(ctx context.Context) error {
		if err := a.checkParents(ctx, r, tenantID, body); err != nil {
			return err
		}
		if r.Validate != nil {
			if err := r.Validate(ctx, a, OpCreate, tenantID, body, nil); err != nil {
				return err
			}
		}
		if r.Table.AutoID || r.Table.PK == "id" {
			if c, _ := r.Table.Col("id"); c.Type == ports.TUUID && body["id"] == nil {
				body["id"] = ids.NewV4()
			}
		}
		if a2, ok := ports.ActorFrom(ctx); ok {
			for _, c := range []string{"created_by", "updated_by"} {
				if r.Table.Has(c) && body[c] == nil {
					body[c] = a2.UserID
				}
			}
		}
		row, _, err := a.Store.Insert(ctx, r.Table, body, ports.InsertOpts{})
		if err != nil {
			return a.StoreErr(err, strings.TrimSuffix(r.Name, "s"))
		}
		out = row
		if r.After != nil {
			if err := r.After(ctx, a, OpCreate, row); err != nil {
				return err
			}
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: siteOf(r, row), Action: auditAction(r, "create"), ResourceType: r.Name,
			ResourceID: fmt.Sprint(row[r.Table.PK]), Details: map[string]any{"fields": keys(body)}})
	})
	if err != nil {
		return nil, err
	}
	if r.ConfigKind != "" && tenantID != "" {
		a.ConfigChanged(ctx, tenantID, siteOf(r, out), out.Str("camera_id"), r.ConfigKind, out.Str("id"), versionOf(out), "upsert")
	}
	return r.Public(out), nil
}

// Update applies a JSON merge patch. ifMatch (optional) is the expected version.
func (a *App) Update(ctx context.Context, r *Resource, id string, raw []byte, ifMatch string) (ports.Row, error) {
	if r.updateV == nil {
		return nil, problem.Forbidden("update not supported")
	}
	body, err := r.updateV.ValidateJSON(raw)
	if err != nil {
		return nil, err
	}
	return a.UpdateRow(ctx, r, id, ports.Row(body), ifMatch)
}

// UpdateRow is Update for validated input.
func (a *App) UpdateRow(ctx context.Context, r *Resource, id string, body ports.Row, ifMatch string) (ports.Row, error) {
	existing, err := a.load(ctx, r, r.ReadPerm, id)
	if err != nil {
		return nil, err
	}
	tenantID := ""
	if r.Table.TenantCol != "" {
		tenantID = existing.Str(r.Table.TenantCol)
	}
	target := targetOf(r, existing)
	if r.Global || r.Table.TenantCol == "" {
		target = domain.Global()
	}
	if err := a.Require(ctx, r.WritePerm, target); err != nil {
		return nil, err
	}
	if err := a.RequireWritable(ctx, tenantID, r.WritePerm); err != nil {
		return nil, err
	}
	delete(body, "tenant_id")
	var out ports.Row
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		merged := existing.Clone()
		for k, v := range body {
			merged[k] = v
		}
		if err := a.checkParents(ctx, r, tenantID, body); err != nil {
			return err
		}
		if r.Validate != nil {
			if err := r.Validate(ctx, a, OpUpdate, tenantID, body, existing); err != nil {
				return err
			}
		}
		if a2, ok := ports.ActorFrom(ctx); ok && r.Table.Has("updated_by") {
			body["updated_by"] = a2.UserID
		}
		q := ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: r.Table.PK, Op: ports.OpEq, Val: existing[r.Table.PK]}}}
		if tenantID != "" {
			q = ports.Query{TenantIDs: []string{tenantID}, Filters: q.Filters}
		}
		if ifMatch != "" {
			vc := "version"
			if !r.Table.Has(vc) && r.Table.Has("config_version") {
				vc = "config_version"
			}
			v, perr := strconv.ParseInt(strings.Trim(ifMatch, `"W/`), 10, 64)
			if perr != nil || !r.Table.Has(vc) {
				return &problem.Error{Kind: problem.KindPrecondition, Code: "precondition_failed", Detail: "If-Match must be the resource version"}
			}
			q.Filters = append(q.Filters, ports.Filter{Col: vc, Op: ports.OpEq, Val: v})
		}
		rows, err := a.Store.Update(ctx, r.Table, q, body)
		if err != nil {
			return a.StoreErr(err, strings.TrimSuffix(r.Name, "s"))
		}
		if len(rows) == 0 {
			return &problem.Error{Kind: problem.KindPrecondition, Code: "version_mismatch", Detail: "resource was modified by someone else; reload and retry"}
		}
		out = rows[0]
		if r.After != nil {
			if err := r.After(ctx, a, OpUpdate, out); err != nil {
				return err
			}
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: siteOf(r, out), Action: auditAction(r, "update"), ResourceType: r.Name,
			ResourceID: fmt.Sprint(out[r.Table.PK]), Details: map[string]any{"changed": keys(body)}})
	})
	if err != nil {
		return nil, err
	}
	if r.ConfigKind != "" && tenantID != "" {
		a.ConfigChanged(ctx, tenantID, siteOf(r, out), out.Str("camera_id"), r.ConfigKind, out.Str("id"), versionOf(out), "upsert")
	}
	return r.Public(out), nil
}

// Remove deletes (soft or hard) a row.
func (a *App) Remove(ctx context.Context, r *Resource, id string) error {
	if r.Delete == DeleteNone {
		return problem.Forbidden("delete not supported")
	}
	existing, err := a.load(ctx, r, r.ReadPerm, id)
	if err != nil {
		return err
	}
	tenantID := ""
	if r.Table.TenantCol != "" {
		tenantID = existing.Str(r.Table.TenantCol)
	}
	target := targetOf(r, existing)
	if r.Global || r.Table.TenantCol == "" {
		target = domain.Global()
	}
	if err := a.Require(ctx, r.WritePerm, target); err != nil {
		return err
	}
	if err := a.RequireWritable(ctx, tenantID, r.WritePerm); err != nil {
		return err
	}
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		if r.Validate != nil {
			if err := r.Validate(ctx, a, OpDelete, tenantID, ports.Row{}, existing); err != nil {
				return err
			}
		}
		q := ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: r.Table.PK, Op: ports.OpEq, Val: existing[r.Table.PK]}}}
		if tenantID != "" {
			q = ports.Query{TenantIDs: []string{tenantID}, Filters: q.Filters}
		}
		if _, err := a.Store.Delete(ctx, r.Table, q, r.Delete == DeleteSoft); err != nil {
			return a.StoreErr(err, strings.TrimSuffix(r.Name, "s"))
		}
		if r.After != nil {
			if err := r.After(ctx, a, OpDelete, existing); err != nil {
				return err
			}
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: siteOf(r, existing), Action: auditAction(r, "delete"), ResourceType: r.Name,
			ResourceID: fmt.Sprint(existing[r.Table.PK])})
	})
	if err != nil {
		return err
	}
	if r.ConfigKind != "" && tenantID != "" {
		a.ConfigChanged(ctx, tenantID, siteOf(r, existing), existing.Str("camera_id"), r.ConfigKind, existing.Str("id"), versionOf(existing), "delete")
	}
	return nil
}

func siteOf(r *Resource, row ports.Row) string {
	if r.Table == tables.Sites {
		return row.Str("id")
	}
	if r.Table.SiteCol != "" {
		return row.Str(r.Table.SiteCol)
	}
	return ""
}

func versionOf(row ports.Row) int64 {
	if v := row.Int("version"); v > 0 {
		return v
	}
	return row.Int("config_version")
}

func auditAction(r *Resource, verb string) string {
	return strings.ReplaceAll(r.Name, "-", "_") + "." + verb
}

func keys(m ports.Row) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		if k == "password" || k == "credentials" {
			out = append(out, k+"(redacted)")
			continue
		}
		out = append(out, k)
	}
	return out
}
