package memory

import (
	"context"
	"errors"
	"testing"

	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
)

func TestTenantScopeEnforced(t *testing.T) {
	s := New()
	ctx := context.Background()
	if _, err := s.Find(ctx, tables.Sites, ports.Query{}); !errors.Is(err, ports.ErrTenantScope) {
		t.Fatal("unscoped query on tenant table must fail")
	}
	if _, err := s.Update(ctx, tables.Sites, ports.Query{}, ports.Row{"name": "x"}); !errors.Is(err, ports.ErrTenantScope) {
		t.Fatal("unscoped update must fail")
	}
	if _, err := s.Find(ctx, tables.RuleDefinitions, ports.Query{}); err != nil {
		t.Fatal("global tables need no tenant scope")
	}
}

func TestInsertConflictsDefaultsAndTx(t *testing.T) {
	s := New()
	ctx := context.Background()
	s.AddUnique("public.sites", "tenant_id", "code")
	r, _, err := s.Insert(ctx, tables.Sites, ports.Row{"tenant_id": "t1", "code": "A", "name": "A"}, ports.InsertOpts{})
	if err != nil {
		t.Fatal(err)
	}
	if r.Str("timezone") != "Asia/Kolkata" || r.Str("status") != "onboarding" || r.Int("config_version") != 1 {
		t.Fatalf("defaults not applied: %v", r)
	}
	if _, _, err := s.Insert(ctx, tables.Sites, ports.Row{"tenant_id": "t1", "code": "A", "name": "B"}, ports.InsertOpts{}); !errors.Is(err, ports.ErrConflict) {
		t.Fatal("unique violation expected")
	}
	if _, ok, err := s.Insert(ctx, tables.Sites, ports.Row{"tenant_id": "t1", "code": "A", "name": "B"}, ports.InsertOpts{DoNothing: true}); err != nil || ok {
		t.Fatal("do nothing must skip")
	}
	err = s.Tx(ctx, func(ctx context.Context) error {
		_, _, _ = s.Insert(ctx, tables.Sites, ports.Row{"tenant_id": "t1", "code": "B", "name": "B"}, ports.InsertOpts{})
		return errors.New("boom")
	})
	if err == nil || len(s.Rows("public.sites")) != 1 {
		t.Fatal("tx must roll back")
	}
	if _, err := s.Update(ctx, tables.AuditLogs, ports.Query{AllTenants: true}, ports.Row{"action": "x"}); err == nil {
		t.Fatal("audit logs are append-only")
	}
}
