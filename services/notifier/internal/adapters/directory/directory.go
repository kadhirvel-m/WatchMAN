// Package directory reads recipient opt-out state and notification policies
// (quiet hours, digest, hourly cap) from Postgres with a short cache.
package directory

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/watchman/notifier/internal/ports"
)

// Postgres implements ports.Directory.
type Postgres struct {
	Pool *pgxpool.Pool
	TTL  time.Duration
	mu   sync.Mutex
	c    map[string]cached
}

type cached struct {
	p   ports.NotifyPolicy
	exp time.Time
}

// Open connects to the database.
func Open(ctx context.Context, dsn string) (*Postgres, error) {
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return nil, err
	}
	cfg.MaxConns = 5
	cfg.ConnConfig.RuntimeParams["application_name"] = "watchman-notifier"
	cfg.ConnConfig.RuntimeParams["statement_timeout"] = "5000"
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, err
	}
	return &Postgres{Pool: pool, TTL: time.Minute, c: map[string]cached{}}, nil
}

const policySQL = `
select coalesce(pr.timezone, 'Asia/Kolkata'), pr.whatsapp_opted_out_at is not null, pr.phone_invalid_at is not null,
       np.quiet_hours, np.quiet_min_severity_passthrough::text, np.digest_enabled, to_char(np.digest_time_local, 'HH24:MI'), np.max_alerts_per_hour,
       np.min_push_severity::text
  from public.profiles pr
  left join lateral (
    select n.* from public.notification_policies n
     where n.tenant_id = $1 and n.deleted_at is null
       and (n.user_id = pr.id or n.user_id is null)
       and (n.site_id is null or n.site_id = $2::uuid)
     order by (n.user_id is not null) desc, (n.site_id is not null) desc
     limit 1) np on true
 where pr.id = $3`

// Policy implements ports.Directory.
func (d *Postgres) Policy(ctx context.Context, tenantID, siteID, userID string) (ports.NotifyPolicy, error) {
	k := tenantID + "|" + siteID + "|" + userID
	d.mu.Lock()
	if c, ok := d.c[k]; ok && time.Now().Before(c.exp) {
		d.mu.Unlock()
		return c.p, nil
	}
	d.mu.Unlock()
	var p ports.NotifyPolicy
	var quiet []byte
	var pass, digestAt *string
	var digest *bool
	var maxPerHour *int32
	var minPush *string
	var site any
	if siteID != "" {
		site = siteID
	}
	err := d.Pool.QueryRow(ctx, policySQL, tenantID, site, userID).Scan(&p.Timezone, &p.OptedOut, &p.PhoneInvalid, &quiet, &pass, &digest, &digestAt, &maxPerHour, &minPush)
	if err != nil {
		return p, fmt.Errorf("directory: %w", err)
	}
	if len(quiet) > 0 {
		_ = json.Unmarshal(quiet, &p.QuietHours)
	}
	if pass != nil {
		p.PassthroughSev = *pass
	}
	if digest != nil {
		p.DigestEnabled = *digest
	}
	if digestAt != nil {
		p.DigestTimeLocal = *digestAt
	}
	if maxPerHour != nil {
		p.MaxAlertsPerHour = int(*maxPerHour)
	}
	if minPush != nil && *minPush != "info" {
		p.MinPushSeverity = *minPush
	}
	if p.PushTargets, err = d.pushTargets(ctx, tenantID, userID); err != nil {
		return p, fmt.Errorf("directory: %w", err)
	}
	d.mu.Lock()
	d.c[k] = cached{p, time.Now().Add(d.TTL)}
	d.mu.Unlock()
	return p, nil
}

// pushSQL resolves a recipient's active devices (contract v1.1 R3/R6).
const pushSQL = `
select id::text, platform, token, keys from public.push_subscriptions
 where tenant_id = $1 and user_id = $2 and revoked_at is null
 order by last_seen_at desc
 limit 10`

func (d *Postgres) pushTargets(ctx context.Context, tenantID, userID string) ([]ports.PushTarget, error) {
	rows, err := d.Pool.Query(ctx, pushSQL, tenantID, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ports.PushTarget
	for rows.Next() {
		var t ports.PushTarget
		var keys []byte
		if err := rows.Scan(&t.ID, &t.Platform, &t.Token, &keys); err != nil {
			return nil, err
		}
		if len(keys) > 2 {
			_ = json.Unmarshal(keys, &t.Keys)
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

// RevokePush implements ports.PushRevoker (provider reported the token unregistered).
func (d *Postgres) RevokePush(ctx context.Context, id, reason string) error {
	_, err := d.Pool.Exec(ctx, "update public.push_subscriptions set revoked_at = now() where id = $1 and revoked_at is null", id)
	d.mu.Lock()
	d.c = map[string]cached{} // drop cached targets
	d.mu.Unlock()
	return err
}

// Invalidate drops cached policies (config.changed kind=notify_policy).
func (d *Postgres) Invalidate() {
	d.mu.Lock()
	d.c = map[string]cached{}
	d.mu.Unlock()
}

// Ping checks the database.
func (d *Postgres) Ping(ctx context.Context) error { return d.Pool.Ping(ctx) }

// Close closes the pool.
func (d *Postgres) Close() { d.Pool.Close() }

// Static is a directory used when no database is configured (dev).
type Static struct{ P ports.NotifyPolicy }

// Policy implements ports.Directory.
func (s Static) Policy(context.Context, string, string, string) (ports.NotifyPolicy, error) {
	return s.P, nil
}
