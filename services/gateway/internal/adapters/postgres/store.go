// Package postgres implements ports.Store on pgx v5 with a generic,
// identifier-whitelisted SQL builder. Tenant scope is enforced in every
// statement (defence in depth on top of Supabase RLS, P05).
package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"hash/fnv"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/watchman/gateway/internal/ports"
)

type txKey struct{}

// Options configures the store.
type Options struct {
	// KEK is the per-session key-encryption key for the pgcrypto secret backend
	// (set via `set_config('wm.kek', ..., true)`); empty when Supabase Vault is used.
	KEK string
	// StatementTimeout bounds each statement (server side).
	StatementTimeout time.Duration
}

// Store is the Postgres adapter.
type Store struct {
	pool *pgxpool.Pool
	opt  Options
}

// Open connects a pool and verifies connectivity.
func Open(ctx context.Context, dsn string, maxConns int32, opt Options) (*Store, error) {
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return nil, fmt.Errorf("parse database url: %w", err)
	}
	if maxConns > 0 {
		cfg.MaxConns = maxConns
	}
	cfg.MaxConnIdleTime = 5 * time.Minute
	cfg.HealthCheckPeriod = 30 * time.Second
	if opt.StatementTimeout > 0 {
		cfg.ConnConfig.RuntimeParams["statement_timeout"] = strconv.FormatInt(opt.StatementTimeout.Milliseconds(), 10)
	}
	cfg.ConnConfig.RuntimeParams["application_name"] = "watchman-gateway"
	cfg.ConnConfig.RuntimeParams["timezone"] = "UTC"
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, fmt.Errorf("create pool: %w", err)
	}
	pctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if err := pool.Ping(pctx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("ping database: %w", err)
	}
	return &Store{pool: pool, opt: opt}, nil
}

// Close closes the pool.
func (s *Store) Close() { s.pool.Close() }

// Pool exposes the pool for integration tests.
func (s *Store) Pool() *pgxpool.Pool { return s.pool }

type querier interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

func (s *Store) q(ctx context.Context) querier {
	if tx, ok := ctx.Value(txKey{}).(pgx.Tx); ok {
		return tx
	}
	return s.pool
}

// ---------------------------------------------------------------------------
// SQL building

func ident(name string) string {
	// identifiers come from code-defined Table specs only; quote defensively.
	parts := strings.Split(name, ".")
	for i, p := range parts {
		parts[i] = `"` + strings.ReplaceAll(p, `"`, `""`) + `"`
	}
	return strings.Join(parts, ".")
}

func selectExpr(c ports.Col) string {
	id := ident(c.Name)
	switch c.Type {
	case ports.TUUID, ports.TEnum, ports.TDate, ports.TClock, ports.TInet:
		return id + "::text"
	case ports.TUUIDArr, ports.TEnumArr:
		return id + "::text[]"
	case ports.TInt, ports.TBigInt:
		return id + "::int8"
	case ports.TFloat:
		return id + "::float8"
	}
	return id
}

func selectList(t *ports.Table) string {
	parts := make([]string, len(t.Cols))
	for i, c := range t.Cols {
		parts[i] = selectExpr(c) + " as " + ident(c.Name)
	}
	return strings.Join(parts, ", ")
}

func castFor(c ports.Col) string {
	switch c.Type {
	case ports.TUUID:
		return "::uuid"
	case ports.TEnum:
		return "::text::" + c.PGType
	case ports.TEnumArr:
		return "::text[]::" + c.PGType + "[]"
	case ports.TUUIDArr:
		return "::uuid[]"
	case ports.TTextArr:
		return "::text[]"
	case ports.TJSON:
		return "::jsonb"
	case ports.TInt, ports.TBigInt:
		return "::int8"
	case ports.TFloat:
		return "::float8"
	case ports.TTime:
		return "::timestamptz"
	case ports.TDate:
		return "::date"
	case ports.TClock:
		return "::time"
	case ports.TInet:
		return "::inet"
	case ports.TBool:
		return "::bool"
	case ports.TBytes:
		return "::bytea"
	}
	return "::text"
}

// cmpExpr returns the column expression used in comparisons and the param cast.
func cmpExpr(c ports.Col) (string, string) {
	switch c.Type {
	case ports.TEnum:
		return ident(c.Name) + "::text", "::text"
	case ports.TEnumArr:
		return ident(c.Name) + "::text[]", "::text[]"
	}
	return ident(c.Name), castFor(c)
}

func elemCast(c ports.Col) string {
	switch c.Type {
	case ports.TUUIDArr, ports.TUUID:
		return "::uuid"
	case ports.TInt, ports.TBigInt:
		return "::int8"
	case ports.TTime:
		return "::timestamptz"
	}
	return "::text"
}

type builder struct {
	args []any
}

func (b *builder) add(v any) string {
	b.args = append(b.args, v)
	return "$" + strconv.Itoa(len(b.args))
}

func paramValue(c ports.Col, v any) (any, error) {
	if v == nil {
		return nil, nil
	}
	switch c.Type {
	case ports.TJSON:
		if raw, ok := v.(json.RawMessage); ok {
			return string(raw), nil
		}
		b, err := json.Marshal(v)
		if err != nil {
			return nil, fmt.Errorf("column %s: %w", c.Name, err)
		}
		return string(b), nil
	case ports.TTime:
		switch x := v.(type) {
		case *time.Time:
			if x == nil {
				return nil, nil
			}
			return x.UTC(), nil
		case time.Time:
			return x.UTC(), nil
		}
	case ports.TUUIDArr, ports.TTextArr, ports.TEnumArr:
		switch x := v.(type) {
		case []any:
			out := make([]string, 0, len(x))
			for _, e := range x {
				out = append(out, fmt.Sprint(e))
			}
			return out, nil
		}
	case ports.TFloat:
		switch x := v.(type) {
		case int:
			return float64(x), nil
		case int64:
			return float64(x), nil
		}
	case ports.TInt, ports.TBigInt:
		switch x := v.(type) {
		case float64:
			return int64(x), nil
		case int:
			return int64(x), nil
		}
	}
	return v, nil
}

func (b *builder) where(t *ports.Table, q ports.Query) (string, error) {
	var conds []string
	if t.TenantCol != "" && !q.AllTenants {
		if q.TenantIDs == nil {
			return "", ports.ErrTenantScope
		}
		conds = append(conds, ident(t.TenantCol)+" = any("+b.add(q.TenantIDs)+"::uuid[])")
	}
	if q.SiteIDs != nil && t.SiteCol != "" {
		c := ident(t.SiteCol) + " = any(" + b.add(q.SiteIDs) + "::uuid[])"
		if q.SiteNullOK {
			c = "(" + c + " or " + ident(t.SiteCol) + " is null)"
		}
		conds = append(conds, c)
	}
	if t.SoftDelete && !q.IncludeDeleted {
		conds = append(conds, `"deleted_at" is null`)
	}
	for _, f := range q.Filters {
		c, ok := t.Col(f.Col)
		if !ok {
			return "", fmt.Errorf("postgres: unknown column %s.%s", t.Name, f.Col)
		}
		col, cast := cmpExpr(c)
		switch f.Op {
		case ports.OpEq, ports.OpNeq, ports.OpGt, ports.OpGte, ports.OpLt, ports.OpLte:
			v, err := paramValue(c, f.Val)
			if err != nil {
				return "", err
			}
			op := map[ports.Op]string{ports.OpEq: "=", ports.OpNeq: "is distinct from", ports.OpGt: ">", ports.OpGte: ">=", ports.OpLt: "<", ports.OpLte: "<="}[f.Op]
			conds = append(conds, col+" "+op+" "+b.add(v)+cast)
		case ports.OpIn:
			arrCast := cast + "[]"
			if c.Type == ports.TJSON {
				return "", fmt.Errorf("postgres: IN on jsonb")
			}
			conds = append(conds, col+" = any("+b.add(f.Val)+arrCast+")")
		case ports.OpIsNull:
			conds = append(conds, ident(c.Name)+" is null")
		case ports.OpNotNull:
			conds = append(conds, ident(c.Name)+" is not null")
		case ports.OpContains:
			conds = append(conds, b.add(fmt.Sprint(f.Val))+elemCast(c)+" = any("+col+")")
		case ports.OpILike:
			s := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(fmt.Sprint(f.Val))
			conds = append(conds, ident(c.Name)+"::text ilike "+b.add("%"+s+"%"))
		default:
			return "", fmt.Errorf("postgres: unsupported op %s", f.Op)
		}
	}
	if q.After != nil {
		if len(q.After) != len(q.OrderBy) {
			return "", fmt.Errorf("postgres: cursor arity mismatch")
		}
		var ors []string
		for i := range q.OrderBy {
			var ands []string
			for j := 0; j <= i; j++ {
				o := q.OrderBy[j]
				c, ok := t.Col(o.Col)
				if !ok {
					return "", fmt.Errorf("postgres: unknown order column %s", o.Col)
				}
				col, cast := cmpExpr(c)
				v, err := paramValue(c, q.After[j])
				if err != nil {
					return "", err
				}
				op := "="
				if j == i {
					op = ">"
					if o.Desc {
						op = "<"
					}
				}
				ands = append(ands, col+" "+op+" "+b.add(v)+cast)
			}
			ors = append(ors, "("+strings.Join(ands, " and ")+")")
		}
		conds = append(conds, "("+strings.Join(ors, " or ")+")")
	}
	if len(conds) == 0 {
		return "", nil
	}
	return " where " + strings.Join(conds, " and "), nil
}

func orderBy(t *ports.Table, q ports.Query) (string, error) {
	if len(q.OrderBy) == 0 {
		return "", nil
	}
	parts := make([]string, 0, len(q.OrderBy))
	for _, o := range q.OrderBy {
		if !t.Has(o.Col) {
			return "", fmt.Errorf("postgres: unknown order column %s", o.Col)
		}
		d := " asc"
		if o.Desc {
			d = " desc"
		}
		parts = append(parts, ident(o.Col)+d+" nulls last")
	}
	return " order by " + strings.Join(parts, ", "), nil
}

func scanRows(rows pgx.Rows) ([]ports.Row, error) {
	defer rows.Close()
	fds := rows.FieldDescriptions()
	var out []ports.Row
	for rows.Next() {
		vals, err := rows.Values()
		if err != nil {
			return nil, err
		}
		r := make(ports.Row, len(vals))
		for i, v := range vals {
			switch x := v.(type) {
			case []any:
				// text[] arrays decode as []any of strings
				ss := make([]string, 0, len(x))
				allStr := true
				for _, e := range x {
					s, ok := e.(string)
					if !ok {
						allStr = false
						break
					}
					ss = append(ss, s)
				}
				if allStr && isArrayOID(fds[i].DataTypeOID) {
					r[fds[i].Name] = ss
				} else {
					r[fds[i].Name] = x
				}
			case time.Time:
				r[fds[i].Name] = x.UTC()
			case int32:
				r[fds[i].Name] = int64(x)
			default:
				r[fds[i].Name] = v
			}
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func isArrayOID(oid uint32) bool { return oid == 1009 || oid == 2951 || oid == 1015 }

// ---------------------------------------------------------------------------
// Store implementation

func mapErr(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, ports.ErrTenantScope) {
		return err
	}
	var pg *pgconn.PgError
	if errors.As(err, &pg) {
		switch {
		case pg.Code == "23505":
			return &ports.ConstraintError{Constraint: pg.ConstraintName, Detail: pg.Message, Kind: ports.ErrConflict}
		case pg.Code == "40001" || pg.Code == "40P01":
			return &ports.ConstraintError{Constraint: "serialization", Detail: pg.Message, Kind: ports.ErrConflict}
		case strings.HasPrefix(pg.Code, "23"), pg.Code == "22P02", pg.Code == "22023", pg.Code == "P0001", pg.Code == "22007", pg.Code == "22008", pg.Code == "22003", pg.Code == "42501":
			return &ports.ConstraintError{Constraint: pg.ConstraintName, Detail: pg.Message, Kind: ports.ErrConstraint}
		case strings.HasPrefix(pg.Code, "08"), strings.HasPrefix(pg.Code, "57"), strings.HasPrefix(pg.Code, "53"):
			return fmt.Errorf("%w: %v", ports.ErrUnavailable, err)
		}
		return err
	}
	if errors.Is(err, context.DeadlineExceeded) || strings.Contains(err.Error(), "connect") {
		return fmt.Errorf("%w: %v", ports.ErrUnavailable, err)
	}
	return err
}

// Find implements ports.Store.
func (s *Store) Find(ctx context.Context, t *ports.Table, q ports.Query) ([]ports.Row, error) {
	b := &builder{}
	w, err := b.where(t, q)
	if err != nil {
		return nil, err
	}
	ob, err := orderBy(t, q)
	if err != nil {
		return nil, err
	}
	sql := "select " + selectList(t) + " from " + ident(t.Name) + w + ob
	if q.Limit > 0 {
		sql += " limit " + strconv.Itoa(q.Limit)
	}
	if q.ForUpdate {
		sql += " for update"
	}
	rows, err := s.q(ctx).Query(ctx, sql, b.args...)
	if err != nil {
		return nil, mapErr(err)
	}
	out, err := scanRows(rows)
	return out, mapErr(err)
}

// Count implements ports.Store.
func (s *Store) Count(ctx context.Context, t *ports.Table, q ports.Query) (int64, error) {
	b := &builder{}
	q.After, q.OrderBy = nil, nil
	w, err := b.where(t, q)
	if err != nil {
		return 0, err
	}
	var n int64
	err = s.q(ctx).QueryRow(ctx, "select count(*) from "+ident(t.Name)+w, b.args...).Scan(&n)
	return n, mapErr(err)
}

// Insert implements ports.Store.
func (s *Store) Insert(ctx context.Context, t *ports.Table, r ports.Row, o ports.InsertOpts) (ports.Row, bool, error) {
	b := &builder{}
	var cols, vals []string
	for _, c := range t.Cols {
		v, ok := r[c.Name]
		if !ok {
			continue
		}
		pv, err := paramValue(c, v)
		if err != nil {
			return nil, false, err
		}
		cols = append(cols, ident(c.Name))
		vals = append(vals, b.add(pv)+castFor(c))
	}
	for k := range r {
		if !t.Has(k) {
			return nil, false, fmt.Errorf("postgres: unknown column %s.%s", t.Name, k)
		}
	}
	sql := "insert into " + ident(t.Name) + " (" + strings.Join(cols, ", ") + ") values (" + strings.Join(vals, ", ") + ")"
	if len(cols) == 0 {
		sql = "insert into " + ident(t.Name) + " default values"
	}
	if o.DoNothing || len(o.Update) > 0 {
		target := ""
		if len(o.OnConflict) > 0 {
			qs := make([]string, len(o.OnConflict))
			for i, c := range o.OnConflict {
				qs[i] = ident(c)
			}
			target = " (" + strings.Join(qs, ", ") + ")"
		}
		if o.DoNothing {
			sql += " on conflict" + target + " do nothing"
		} else {
			sets := make([]string, len(o.Update))
			for i, c := range o.Update {
				sets[i] = ident(c) + " = excluded." + ident(c)
			}
			sql += " on conflict" + target + " do update set " + strings.Join(sets, ", ")
		}
	}
	sql += " returning " + selectList(t)
	var out []ports.Row
	err := s.withActorTx(ctx, func(ctx context.Context) error {
		rows, err := s.q(ctx).Query(ctx, sql, b.args...)
		if err != nil {
			return err
		}
		out, err = scanRows(rows)
		return err
	})
	if err != nil {
		return nil, false, mapErr(err)
	}
	if len(out) == 0 {
		return nil, false, nil
	}
	return out[0], true, nil
}

// Update implements ports.Store.
func (s *Store) Update(ctx context.Context, t *ports.Table, q ports.Query, set ports.Row) ([]ports.Row, error) {
	if t.AppendOnly {
		return nil, fmt.Errorf("postgres: %s is append-only", t.Name)
	}
	if len(set) == 0 {
		return s.Find(ctx, t, q)
	}
	b := &builder{}
	var sets []string
	for _, c := range t.Cols {
		v, ok := set[c.Name]
		if !ok {
			continue
		}
		pv, err := paramValue(c, v)
		if err != nil {
			return nil, err
		}
		sets = append(sets, ident(c.Name)+" = "+b.add(pv)+castFor(c))
	}
	for k := range set {
		if !t.Has(k) {
			return nil, fmt.Errorf("postgres: unknown column %s.%s", t.Name, k)
		}
	}
	if t.Has("updated_at") {
		if _, ok := set["updated_at"]; !ok {
			sets = append(sets, `"updated_at" = now()`)
		}
	}
	q.OrderBy, q.After, q.Limit = nil, nil, 0
	w, err := b.where(t, q)
	if err != nil {
		return nil, err
	}
	sql := "update " + ident(t.Name) + " set " + strings.Join(sets, ", ") + w + " returning " + selectList(t)
	var out []ports.Row
	err = s.withActorTx(ctx, func(ctx context.Context) error {
		rows, err := s.q(ctx).Query(ctx, sql, b.args...)
		if err != nil {
			return err
		}
		out, err = scanRows(rows)
		return err
	})
	return out, mapErr(err)
}

// Delete implements ports.Store.
func (s *Store) Delete(ctx context.Context, t *ports.Table, q ports.Query, soft bool) (int64, error) {
	if t.AppendOnly {
		return 0, fmt.Errorf("postgres: %s is append-only", t.Name)
	}
	if soft && t.SoftDelete {
		rows, err := s.Update(ctx, t, q, ports.Row{"deleted_at": time.Now().UTC()})
		return int64(len(rows)), err
	}
	b := &builder{}
	q.OrderBy, q.After, q.Limit = nil, nil, 0
	w, err := b.where(t, q)
	if err != nil {
		return 0, err
	}
	var n int64
	err = s.withActorTx(ctx, func(ctx context.Context) error {
		tag, err := s.q(ctx).Exec(ctx, "delete from "+ident(t.Name)+w, b.args...)
		n = tag.RowsAffected()
		return err
	})
	return n, mapErr(err)
}

// setSession applies per-transaction settings: actor claims so that
// auth.uid() inside triggers (config_versions.changed_by, audit) is the real
// user, and the pgcrypto KEK for the secret backend.
func (s *Store) setSession(ctx context.Context, tx pgx.Tx) error {
	if a, ok := ports.ActorFrom(ctx); ok && a.UserID != "" {
		claims, _ := json.Marshal(map[string]string{"sub": a.UserID, "role": "service_role"})
		if _, err := tx.Exec(ctx, "select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', $2, true)", string(claims), a.UserID); err != nil {
			return err
		}
	}
	if s.opt.KEK != "" {
		if _, err := tx.Exec(ctx, "select set_config('wm.kek', $1, true)", s.opt.KEK); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) withActorTx(ctx context.Context, fn func(ctx context.Context) error) error {
	if _, ok := ctx.Value(txKey{}).(pgx.Tx); ok {
		return fn(ctx)
	}
	if _, ok := ports.ActorFrom(ctx); !ok {
		return fn(ctx)
	}
	return s.Tx(ctx, fn)
}

// Tx implements ports.Store.
func (s *Store) Tx(ctx context.Context, fn func(ctx context.Context) error) (err error) {
	if _, ok := ctx.Value(txKey{}).(pgx.Tx); ok {
		return fn(ctx)
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return mapErr(err)
	}
	defer func() {
		if p := recover(); p != nil {
			_ = tx.Rollback(context.WithoutCancel(ctx))
			panic(p)
		}
		if err != nil {
			_ = tx.Rollback(context.WithoutCancel(ctx))
		}
	}()
	if err = s.setSession(ctx, tx); err != nil {
		return mapErr(err)
	}
	if err = fn(context.WithValue(ctx, txKey{}, tx)); err != nil {
		return err
	}
	return mapErr(tx.Commit(ctx))
}

// Lock implements ports.Store (pg_advisory_xact_lock; must run inside Tx).
func (s *Store) Lock(ctx context.Context, key string) error {
	tx, ok := ctx.Value(txKey{}).(pgx.Tx)
	if !ok {
		return errors.New("postgres: Lock outside transaction")
	}
	h := fnv.New64a()
	_, _ = h.Write([]byte(key))
	_, err := tx.Exec(ctx, "select pg_advisory_xact_lock($1)", int64(h.Sum64()))
	return mapErr(err)
}

// Ping implements ports.Store.
func (s *Store) Ping(ctx context.Context) error { return mapErr(s.pool.Ping(ctx)) }

// PutSecret stores a secret through wm.secret_put (Vault or pgcrypto backend).
func (s *Store) PutSecret(ctx context.Context, id, name, secret string) (string, error) {
	var out string
	err := s.Tx(ctx, func(ctx context.Context) error {
		var idArg any
		if id != "" {
			idArg = id
		}
		return s.q(ctx).QueryRow(ctx, "select wm.secret_put($1, $2, $3::uuid)::text", secret, name, idArg).Scan(&out)
	})
	return out, mapErr(err)
}

// DeleteSecret removes a secret.
func (s *Store) DeleteSecret(ctx context.Context, id string) error {
	return s.Tx(ctx, func(ctx context.Context) error {
		_, err := s.q(ctx).Exec(ctx, "select wm.secret_delete($1::uuid)", id)
		return mapErr(err)
	})
}

// DBTriggers reports that database triggers maintain derived rows (config_versions, camera_status_changes, alert status from acks, invoice totals).
func (s *Store) DBTriggers() bool { return true }

// GetSecret reads a secret via wm.secret_get (service role only).
func (s *Store) GetSecret(ctx context.Context, id string) (string, error) {
	var out *string
	err := s.Tx(ctx, func(ctx context.Context) error {
		return s.q(ctx).QueryRow(ctx, "select wm.secret_get($1::uuid)", id).Scan(&out)
	})
	if err != nil {
		return "", mapErr(err)
	}
	if out == nil {
		return "", ports.ErrNotFound
	}
	return *out, nil
}

var rpcAllowed = map[string]string{
	"wm.execute_erasure":     "select wm.execute_erasure($1::uuid)",
	"wm.apply_retention":     "select coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) from wm.apply_retention() r",
	"wm.maintain_partitions": "select wm.maintain_partitions()",
	// BL-15: similarity search seeded by one of the tenant's own descriptors
	// (args: tenant, seed id, kind, site|null, cameras, from, to, limit).
	// BL-15: persist one vision-worker appearance descriptor (pgvector column
	// is not mapped by the generic store). Idempotent on id.
	"wm.insert_appearance": `with ins as (insert into public.appearance_embeddings (id, tenant_id, site_id, camera_id, kind, track_id, at, attributes, snapshot_key,
		embedding_model, embedding, first_seen_at, samples) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::text, $6::text, $7::timestamptz, $8::jsonb, $9::text,
		coalesce(nullif($10::text, ''), 'hsv-hist-v1'), $11::text::extensions.vector, nullif($12::text, '')::timestamptz, $13::int) on conflict do nothing returning id)
		select coalesce((select to_jsonb(id) from ins), 'null'::jsonb)`,
	"wm.search_appearance_seed": `select coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) from wm.search_appearance($1::uuid,
		(select e.embedding from public.appearance_embeddings e where e.id = $2::uuid and e.tenant_id = $1::uuid), $3::text, $4::uuid, $5::uuid[], $6::timestamptz, $7::timestamptz, $8::int) r`,
}

// CallJSON invokes an allow-listed database function returning jsonb.
func (s *Store) CallJSON(ctx context.Context, fn string, args ...any) (any, error) {
	sql, ok := rpcAllowed[fn]
	if !ok {
		return nil, fmt.Errorf("postgres: rpc %s not allowed", fn)
	}
	var out any
	err := s.Tx(ctx, func(ctx context.Context) error {
		return s.q(ctx).QueryRow(ctx, sql, args...).Scan(&out)
	})
	return out, mapErr(err)
}
