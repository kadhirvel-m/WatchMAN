package postgres_test

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	"github.com/watchman/gateway/internal/adapters/postgres"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
)

// Integration tests run against a real Postgres with supabase/migrations
// applied when WM_TEST_DATABASE_URL is set (skipped otherwise).
func open(t *testing.T) *postgres.Store {
	dsn := os.Getenv("WM_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("WM_TEST_DATABASE_URL not set")
	}
	s, err := postgres.Open(context.Background(), dsn, 4, postgres.Options{KEK: os.Getenv("WM_TEST_DB_KEK"), StatementTimeout: 10 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	return s
}

// TestEveryTableSelectable validates generated table specs (names, columns,
// casts) against the real schema.
func TestEveryTableSelectable(t *testing.T) {
	s := open(t)
	ctx := context.Background()
	for name, tbl := range tables.All {
		if _, err := s.Find(ctx, tbl, ports.Query{AllTenants: true, Limit: 1}); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestCRUDScopeAndConstraints(t *testing.T) {
	s := open(t)
	ctx := context.Background()
	tA, tB := ids.NewV4(), ids.NewV4()
	for _, id := range []string{tA, tB} {
		if _, _, err := s.Insert(ctx, tables.Tenants, ports.Row{"id": id, "slug": "it-" + id[:8], "name": "IT " + id[:8], "vertical": "jewellery"}, ports.InsertOpts{}); err != nil {
			t.Fatal(err)
		}
	}
	site, _, err := s.Insert(ctx, tables.Sites, ports.Row{"tenant_id": tA, "code": "S1", "name": "Site", "address": map[string]any{"city": "Chennai"}}, ports.InsertOpts{})
	if err != nil {
		t.Fatal(err)
	}
	if site.Str("timezone") != "Asia/Kolkata" || site.Int("config_version") != 1 || site.Map("address")["city"] != "Chennai" {
		t.Fatalf("defaults/jsonb: %v", site)
	}
	if _, _, err := s.Insert(ctx, tables.Sites, ports.Row{"tenant_id": tA, "code": "S1", "name": "dup"}, ports.InsertOpts{}); !errors.Is(err, ports.ErrConflict) {
		t.Fatalf("unique violation must map to ErrConflict: %v", err)
	}
	if _, _, err := s.Insert(ctx, tables.Sites, ports.Row{"tenant_id": tA, "code": "bad code!", "name": "x"}, ports.InsertOpts{}); !errors.Is(err, ports.ErrConstraint) {
		t.Fatalf("check violation must map to ErrConstraint: %v", err)
	}
	rows, err := s.Find(ctx, tables.Sites, ports.Query{TenantIDs: []string{tB}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: site.Str("id")}}})
	if err != nil || len(rows) != 0 {
		t.Fatalf("P05: cross-tenant read returned %d rows (%v)", len(rows), err)
	}
	if _, err := s.Find(ctx, tables.Sites, ports.Query{}); !errors.Is(err, ports.ErrTenantScope) {
		t.Fatal("unscoped query must be refused")
	}
	upd, err := s.Update(ctx, tables.Sites, ports.Query{TenantIDs: []string{tA}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: site.Str("id")}}}, ports.Row{"name": "Renamed"})
	if err != nil || len(upd) != 1 || upd[0].Int("config_version") != 2 {
		t.Fatalf("update/bump: %v %v", upd, err)
	}
	cam, _, err := s.Insert(ctx, tables.Cameras, ports.Row{"tenant_id": tA, "site_id": site.Str("id"), "name": "C", "rtsp_url_sub": "rtsp://10.0.0.1/s", "kind": "entrance"}, ports.InsertOpts{})
	if err != nil {
		t.Fatal(err)
	}
	if cam.Str("status") != "unknown" || cam.Str("kind") != "entrance" {
		t.Fatalf("enum scan: %v", cam)
	}
	vers, err := s.Find(ctx, tables.ConfigVersions, ports.Query{TenantIDs: []string{tA}, Filters: []ports.Filter{{Col: "entity_id", Op: ports.OpEq, Val: cam.Str("id")}}})
	if err != nil || len(vers) == 0 {
		t.Fatalf("P13: config version trigger: %v %v", vers, err)
	}
	err = s.Tx(ctx, func(ctx context.Context) error {
		if err := s.Lock(ctx, "camera:"+cam.Str("id")); err != nil {
			return err
		}
		_, err := s.Count(ctx, tables.Alerts, ports.Query{TenantIDs: []string{tA}, Filters: []ports.Filter{{Col: "status", Op: ports.OpIn, Val: []string{"open", "escalated"}}}})
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	// keyset pagination over created_at, id
	q := ports.Query{TenantIDs: []string{tA}, OrderBy: []ports.Order{{Col: "created_at", Desc: true}, {Col: "id", Desc: true}}, Limit: 1}
	first, err := s.Find(ctx, tables.Cameras, q)
	if err != nil || len(first) != 1 {
		t.Fatal(err)
	}
	q.After = []any{first[0]["created_at"], first[0]["id"]}
	if _, err := s.Find(ctx, tables.Cameras, q); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Delete(ctx, tables.Tenants, ports.Query{TenantIDs: []string{tA, tB}}, true); err != nil {
		t.Fatal(err)
	}
}
