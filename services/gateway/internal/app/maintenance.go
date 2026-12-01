package app

import (
	"context"
	"time"

	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
)

// RunDBMaintenance creates future partitions and applies retention (the
// migrations schedule these with pg_cron when available; otherwise the
// gateway runs them). Retention never deletes legal-hold or sealed evidence.
func (a *App) RunDBMaintenance(ctx context.Context, retention bool) error {
	rpc, ok := a.Store.(ports.RPC)
	if !ok {
		return nil
	}
	if _, err := rpc.CallJSON(ctx, "wm.maintain_partitions"); err != nil {
		return err
	}
	if retention {
		res, err := rpc.CallJSON(ctx, "wm.apply_retention")
		if err != nil {
			return err
		}
		a.Log.InfoContext(ctx, "retention applied", "result", res)
	}
	return nil
}

// ProcessPurgeQueue deletes storage objects queued by retention/erasure.
func (a *App) ProcessPurgeQueue(ctx context.Context, del ports.ObjectDeleter, batch int) (int, error) {
	ctx = WithPrincipal(ctx, SystemPrincipal())
	rows, err := a.Store.Find(ctx, tables.StoragePurgeQueue, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "done_at", Op: ports.OpIsNull}, {Col: "attempts", Op: ports.OpLt, Val: int64(10)}},
		OrderBy: []ports.Order{{Col: "id"}}, Limit: batch})
	if err != nil {
		return 0, err
	}
	byBucket := map[string][]ports.Row{}
	for _, r := range rows {
		byBucket[r.Str("bucket")] = append(byBucket[r.Str("bucket")], r)
	}
	done := 0
	for bucket, rs := range byBucket {
		keys := make([]string, len(rs))
		for i, r := range rs {
			keys[i] = r.Str("object_key")
		}
		derr := del.DeleteObjects(ctx, bucket, keys)
		for _, r := range rs {
			set := ports.Row{"attempts": r.Int("attempts") + 1}
			if derr != nil {
				set["last_error"] = derr.Error()
			} else {
				set["done_at"] = a.Now()
				done++
			}
			if _, err := a.Store.Update(ctx, tables.StoragePurgeQueue, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: r["id"]}}}, set); err != nil {
				return done, err
			}
		}
	}
	return done, nil
}

// MaintenanceInterval is how often partition maintenance runs.
const MaintenanceInterval = 6 * time.Hour
