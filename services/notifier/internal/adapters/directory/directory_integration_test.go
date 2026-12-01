package directory

import (
	"context"
	"os"
	"testing"
)

// Runs against a migrated database when WM_TEST_DATABASE_URL is set.
func TestPolicyQueryAgainstSchema(t *testing.T) {
	dsn := os.Getenv("WM_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("WM_TEST_DATABASE_URL not set")
	}
	ctx := context.Background()
	d, err := Open(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	var user, tenant string
	if err := d.Pool.QueryRow(ctx, "select m.user_id::text, m.tenant_id::text from public.memberships m where m.tenant_id is not null limit 1").Scan(&user, &tenant); err != nil {
		t.Skip("no membership rows to test with")
	}
	if _, err := d.Policy(ctx, tenant, "", user); err != nil {
		t.Fatalf("policy SQL must match the schema: %v", err)
	}
}
