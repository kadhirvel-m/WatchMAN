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

// R3/R6: push targets come from push_subscriptions; unregistered tokens are revoked.
func TestPushTargetsFromSubscriptions(t *testing.T) {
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
	tok := "ExponentPushToken[dir-test-" + user[:8] + "]"
	if _, err := d.Pool.Exec(ctx, "insert into public.push_subscriptions (tenant_id, user_id, platform, token) values ($1,$2,'expo',$3)", tenant, user, tok); err != nil {
		t.Fatal(err)
	}
	defer d.Pool.Exec(ctx, "delete from public.push_subscriptions where token=$1", tok) //nolint:errcheck
	p, err := d.Policy(ctx, tenant, "", user)
	if err != nil {
		t.Fatal(err)
	}
	var id string
	for _, pt := range p.PushTargets {
		if pt.Token == tok && pt.Platform == "expo" {
			id = pt.ID
		}
	}
	if id == "" {
		t.Fatalf("push target not resolved: %+v", p.PushTargets)
	}
	if err := d.RevokePush(ctx, id, "DeviceNotRegistered"); err != nil {
		t.Fatal(err)
	}
	p, _ = d.Policy(ctx, tenant, "", user)
	for _, pt := range p.PushTargets {
		if pt.ID == id {
			t.Fatal("revoked target still resolved")
		}
	}
}
