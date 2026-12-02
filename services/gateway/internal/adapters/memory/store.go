// Package memory is an in-process implementation of ports.Store used by unit
// tests and by `WM_STORE=memory` local development. It implements the same
// tenant-scope guarantees as the Postgres adapter.
package memory

import (
	"context"
	"fmt"
	"reflect"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/ports"
)

type txKey struct{}

// Store is a goroutine-safe in-memory store.
type Store struct {
	mu      sync.RWMutex
	txMu    sync.Mutex
	tables  map[string][]ports.Row
	uniques map[string][][]string
	Now     func() time.Time
	// FailNext makes the next operation fail (fault injection in tests).
	FailNext error
	secrets  map[string]string
}

// New returns an empty store.
func New() *Store {
	return &Store{tables: map[string][]ports.Row{}, uniques: map[string][][]string{}, secrets: map[string]string{},
		Now: func() time.Time { return time.Now().UTC() }}
}

// AddUnique registers a unique key (emulates a DB unique index; rows with
// deleted_at set or nil key parts are ignored like a partial index).
func (s *Store) AddUnique(table string, cols ...string) {
	s.mu.Lock()
	s.uniques[table] = append(s.uniques[table], cols)
	s.mu.Unlock()
}

// Rows returns a copy of all rows of a table (tests).
func (s *Store) Rows(table string) []ports.Row {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]ports.Row, 0, len(s.tables[table]))
	for _, r := range s.tables[table] {
		out = append(out, r.Clone())
	}
	return out
}

// Secret returns a stored secret (tests).
func (s *Store) Secret(id string) string { s.mu.RLock(); defer s.mu.RUnlock(); return s.secrets[id] }

func (s *Store) fault() error {
	if s.FailNext != nil {
		err := s.FailNext
		s.FailNext = nil
		return err
	}
	return nil
}

func checkScope(t *ports.Table, q ports.Query) error {
	if t.TenantCol != "" && !q.AllTenants && q.TenantIDs == nil {
		return ports.ErrTenantScope
	}
	return nil
}

func (s *Store) match(t *ports.Table, r ports.Row, q ports.Query) bool {
	if t.SoftDelete && !q.IncludeDeleted && r["deleted_at"] != nil {
		return false
	}
	if t.TenantCol != "" && !q.AllTenants {
		if !containsStr(q.TenantIDs, asString(r[t.TenantCol])) {
			return false
		}
	}
	if q.SiteIDs != nil && t.SiteCol != "" {
		sv := r[t.SiteCol]
		if sv == nil {
			if !q.SiteNullOK {
				return false
			}
		} else if !containsStr(q.SiteIDs, asString(sv)) {
			return false
		}
	}
	for _, f := range q.Filters {
		if !evalFilter(r[f.Col], f) {
			return false
		}
	}
	return true
}

func containsStr(xs []string, v string) bool {
	for _, x := range xs {
		if x == v {
			return true
		}
	}
	return false
}

func asString(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	if v == nil {
		return ""
	}
	return fmt.Sprint(v)
}

func toFloat(v any) (float64, bool) {
	switch x := v.(type) {
	case int:
		return float64(x), true
	case int32:
		return float64(x), true
	case int64:
		return float64(x), true
	case float64:
		return x, true
	case float32:
		return float64(x), true
	}
	return 0, false
}

// compare returns -1/0/1; ok=false when incomparable.
func compare(a, b any) (int, bool) {
	if a == nil || b == nil {
		if a == nil && b == nil {
			return 0, true
		}
		if a == nil {
			return -1, true
		}
		return 1, true
	}
	if fa, ok := toFloat(a); ok {
		if fb, ok := toFloat(b); ok {
			switch {
			case fa < fb:
				return -1, true
			case fa > fb:
				return 1, true
			}
			return 0, true
		}
	}
	if ta, ok := a.(time.Time); ok {
		var tb time.Time
		switch x := b.(type) {
		case time.Time:
			tb = x
		case string:
			p, err := time.Parse(time.RFC3339Nano, x)
			if err != nil {
				return 0, false
			}
			tb = p
		default:
			return 0, false
		}
		return ta.Compare(tb), true
	}
	if sa, ok := a.(string); ok {
		if sb, ok := b.(string); ok {
			return strings.Compare(sa, sb), true
		}
	}
	if ba, ok := a.(bool); ok {
		if bb, ok := b.(bool); ok {
			if ba == bb {
				return 0, true
			}
			if !ba {
				return -1, true
			}
			return 1, true
		}
	}
	return 0, false
}

func equal(a, b any) bool {
	if c, ok := compare(a, b); ok {
		return c == 0
	}
	return reflect.DeepEqual(a, b)
}

func evalFilter(v any, f ports.Filter) bool {
	switch f.Op {
	case ports.OpEq:
		return v != nil && equal(v, f.Val)
	case ports.OpNeq:
		return v == nil || !equal(v, f.Val)
	case ports.OpIn:
		rv := reflect.ValueOf(f.Val)
		if rv.Kind() != reflect.Slice {
			return false
		}
		for i := 0; i < rv.Len(); i++ {
			if equal(v, rv.Index(i).Interface()) {
				return true
			}
		}
		return false
	case ports.OpGt, ports.OpGte, ports.OpLt, ports.OpLte:
		if v == nil {
			return false
		}
		c, ok := compare(v, f.Val)
		if !ok {
			return false
		}
		switch f.Op {
		case ports.OpGt:
			return c > 0
		case ports.OpGte:
			return c >= 0
		case ports.OpLt:
			return c < 0
		default:
			return c <= 0
		}
	case ports.OpIsNull:
		return v == nil
	case ports.OpNotNull:
		return v != nil
	case ports.OpContains:
		switch arr := v.(type) {
		case []string:
			return containsStr(arr, asString(f.Val))
		case []any:
			for _, x := range arr {
				if equal(x, f.Val) {
					return true
				}
			}
		}
		return false
	case ports.OpILike:
		return strings.Contains(strings.ToLower(asString(v)), strings.ToLower(asString(f.Val)))
	}
	return false
}

func sortRows(rows []ports.Row, order []ports.Order) {
	sort.SliceStable(rows, func(i, j int) bool {
		for _, o := range order {
			c, _ := compare(rows[i][o.Col], rows[j][o.Col])
			if c == 0 {
				continue
			}
			if o.Desc {
				return c > 0
			}
			return c < 0
		}
		return false
	})
}

func afterCursor(r ports.Row, order []ports.Order, after []any) bool {
	for i, o := range order {
		if i >= len(after) {
			return true
		}
		c, _ := compare(r[o.Col], after[i])
		if c == 0 {
			continue
		}
		if o.Desc {
			return c < 0
		}
		return c > 0
	}
	return false
}

// Find implements ports.Store.
func (s *Store) Find(_ context.Context, t *ports.Table, q ports.Query) ([]ports.Row, error) {
	if err := s.fault(); err != nil {
		return nil, err
	}
	if err := checkScope(t, q); err != nil {
		return nil, err
	}
	s.mu.RLock()
	var out []ports.Row
	for _, r := range s.tables[t.Name] {
		if s.match(t, r, q) {
			out = append(out, r.Clone())
		}
	}
	s.mu.RUnlock()
	sortRows(out, q.OrderBy)
	if q.After != nil {
		filtered := out[:0]
		for _, r := range out {
			if afterCursor(r, q.OrderBy, q.After) {
				filtered = append(filtered, r)
			}
		}
		out = filtered
	}
	if q.Limit > 0 && len(out) > q.Limit {
		out = out[:q.Limit]
	}
	return out, nil
}

// Count implements ports.Store.
func (s *Store) Count(ctx context.Context, t *ports.Table, q ports.Query) (int64, error) {
	q.Limit = 0
	rows, err := s.Find(ctx, t, q)
	return int64(len(rows)), err
}

func normalize(t *ports.Table, r ports.Row) {
	for k, v := range r {
		c, ok := t.Col(k)
		if !ok {
			continue
		}
		switch c.Type {
		case ports.TInt, ports.TBigInt:
			if f, ok := toFloat(v); ok {
				r[k] = int64(f)
			}
		case ports.TFloat:
			if f, ok := toFloat(v); ok {
				r[k] = f
			}
		case ports.TTime:
			if s, ok := v.(string); ok {
				if p, err := time.Parse(time.RFC3339Nano, s); err == nil {
					r[k] = p.UTC()
				}
			}
			if tm, ok := v.(time.Time); ok {
				r[k] = tm.UTC()
			}
			if tm, ok := v.(*time.Time); ok {
				if tm == nil {
					r[k] = nil
				} else {
					r[k] = tm.UTC()
				}
			}
		case ports.TUUIDArr, ports.TTextArr, ports.TEnumArr:
			if a, ok := v.([]any); ok {
				ss := make([]string, 0, len(a))
				for _, x := range a {
					ss = append(ss, asString(x))
				}
				r[k] = ss
			}
		}
	}
}

func (s *Store) violatesUnique(t *ports.Table, r ports.Row, skip ports.Row) (string, bool) {
	keys := append([][]string{{t.PK}}, s.uniques[t.Name]...)
	for _, key := range keys {
		if key[0] == "" {
			continue
		}
	rows:
		for _, ex := range s.tables[t.Name] {
			if skip != nil && ex[t.PK] == skip[t.PK] {
				continue
			}
			if t.SoftDelete && ex["deleted_at"] != nil && len(key) > 1 {
				continue
			}
			for _, c := range key {
				if r[c] == nil || !equal(ex[c], r[c]) {
					continue rows
				}
			}
			return strings.Join(key, ","), true
		}
	}
	return "", false
}

// Insert implements ports.Store.
func (s *Store) Insert(_ context.Context, t *ports.Table, in ports.Row, o ports.InsertOpts) (ports.Row, bool, error) {
	if err := s.fault(); err != nil {
		return nil, false, err
	}
	r := in.Clone()
	for k := range r {
		if !t.Has(k) {
			return nil, false, fmt.Errorf("memory: unknown column %s.%s", t.Name, k)
		}
	}
	now := s.Now()
	if t.PK != "" && r[t.PK] == nil {
		if c, _ := t.Col(t.PK); c.Type == ports.TUUID {
			r[t.PK] = ids.NewV4()
		} else if c.Type == ports.TBigInt {
			s.mu.RLock()
			r[t.PK] = int64(len(s.tables[t.Name]) + 1)
			s.mu.RUnlock()
		}
	}
	for _, c := range []string{"created_at", "updated_at"} {
		if t.Has(c) && r[c] == nil {
			r[c] = now
		}
	}
	if t.Has("version") && r["version"] == nil {
		r["version"] = int64(1)
	}
	if t.Has("config_version") && r["config_version"] == nil {
		r["config_version"] = int64(1)
	}
	for _, c := range t.Cols {
		if _, ok := r[c.Name]; !ok {
			switch d := c.Default.(type) {
			case nil:
				r[c.Name] = nil
			case string:
				if d == "now()" {
					r[c.Name] = now
				} else {
					r[c.Name] = d
				}
			case map[string]any:
				r[c.Name] = map[string]any{}
			case []any:
				r[c.Name] = []any{}
			case []string:
				r[c.Name] = append([]string{}, d...)
			default:
				r[c.Name] = d
			}
		}
	}
	normalize(t, r)
	s.mu.Lock()
	defer s.mu.Unlock()
	if key, dup := s.violatesUnique(t, r, nil); dup {
		if o.DoNothing {
			return nil, false, nil
		}
		if len(o.Update) > 0 {
			for i, ex := range s.tables[t.Name] {
				match := true
				for _, c := range o.OnConflict {
					if !equal(ex[c], r[c]) {
						match = false
					}
				}
				if match {
					for _, c := range o.Update {
						ex[c] = r[c]
					}
					if t.Has("updated_at") {
						ex["updated_at"] = now
					}
					s.tables[t.Name][i] = ex
					return ex.Clone(), true, nil
				}
			}
		}
		return nil, false, &ports.ConstraintError{Constraint: t.Name + "(" + key + ")", Kind: ports.ErrConflict}
	}
	s.tables[t.Name] = append(s.tables[t.Name], r)
	return r.Clone(), true, nil
}

// Update implements ports.Store.
func (s *Store) Update(_ context.Context, t *ports.Table, q ports.Query, set ports.Row) ([]ports.Row, error) {
	if err := s.fault(); err != nil {
		return nil, err
	}
	if t.AppendOnly {
		return nil, fmt.Errorf("memory: %s is append-only", t.Name)
	}
	if err := checkScope(t, q); err != nil {
		return nil, err
	}
	set = set.Clone()
	normalize(t, set)
	for k := range set {
		if !t.Has(k) {
			return nil, fmt.Errorf("memory: unknown column %s.%s", t.Name, k)
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []ports.Row
	for i, r := range s.tables[t.Name] {
		if !s.match(t, r, q) {
			continue
		}
		nr := r.Clone()
		for k, v := range set {
			nr[k] = v
		}
		if t.Has("updated_at") && set["updated_at"] == nil {
			nr["updated_at"] = s.Now()
		}
		if t.Has("version") {
			if _, explicit := set["version"]; !explicit {
				nr["version"] = r.Int("version") + 1
			}
		}
		if key, dup := s.violatesUnique(t, nr, r); dup {
			return nil, &ports.ConstraintError{Constraint: t.Name + "(" + key + ")", Kind: ports.ErrConflict}
		}
		s.tables[t.Name][i] = nr
		out = append(out, nr.Clone())
	}
	return out, nil
}

// Delete implements ports.Store.
func (s *Store) Delete(ctx context.Context, t *ports.Table, q ports.Query, soft bool) (int64, error) {
	if t.AppendOnly {
		return 0, fmt.Errorf("memory: %s is append-only", t.Name)
	}
	if soft && t.SoftDelete {
		rows, err := s.Update(ctx, t, q, ports.Row{"deleted_at": s.Now()})
		return int64(len(rows)), err
	}
	if err := s.fault(); err != nil {
		return 0, err
	}
	if err := checkScope(t, q); err != nil {
		return 0, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	kept := s.tables[t.Name][:0]
	var n int64
	for _, r := range s.tables[t.Name] {
		if s.match(t, r, q) {
			n++
			continue
		}
		kept = append(kept, r)
	}
	s.tables[t.Name] = kept
	return n, nil
}

// Tx implements ports.Store with snapshot rollback.
func (s *Store) Tx(ctx context.Context, fn func(ctx context.Context) error) error {
	if ctx.Value(txKey{}) != nil {
		return fn(ctx)
	}
	s.txMu.Lock()
	defer s.txMu.Unlock()
	s.mu.RLock()
	snap := make(map[string][]ports.Row, len(s.tables))
	for k, rows := range s.tables {
		cp := make([]ports.Row, len(rows))
		for i, r := range rows {
			cp[i] = r.Clone()
		}
		snap[k] = cp
	}
	s.mu.RUnlock()
	if err := fn(context.WithValue(ctx, txKey{}, true)); err != nil {
		s.mu.Lock()
		s.tables = snap
		s.mu.Unlock()
		return err
	}
	return nil
}

// Lock is a no-op: memory transactions are already serialised.
func (s *Store) Lock(context.Context, string) error { return nil }

// Ping implements ports.Store.
func (s *Store) Ping(context.Context) error { return s.fault() }

// PutSecret implements ports.SecretStore.
func (s *Store) PutSecret(_ context.Context, id, _ string, secret string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if id == "" {
		id = ids.NewV4()
	}
	s.secrets[id] = secret
	return id, nil
}

// DeleteSecret implements ports.SecretStore.
func (s *Store) DeleteSecret(_ context.Context, id string) error {
	s.mu.Lock()
	delete(s.secrets, id)
	s.mu.Unlock()
	return nil
}

// GetSecret implements ports.SecretReader.
func (s *Store) GetSecret(_ context.Context, id string) (string, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	v, ok := s.secrets[id]
	if !ok {
		return "", ports.ErrNotFound
	}
	return v, nil
}

// Find1 returns the row of table t with primary key id (tests), or nil.
func (s *Store) Find1(t *ports.Table, id string) ports.Row {
	for _, r := range s.Rows(t.Name) {
		if r.Str(t.PK) == id {
			return r
		}
	}
	return nil
}
