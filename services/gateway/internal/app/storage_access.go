package app

import (
	"context"
	"strings"
	"time"

	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
)

// StorageURLTTL is the lifetime of signed URLs for stored objects (snapshots,
// documents, exports). Short on purpose: the web panel asks again when needed.
const StorageURLTTL = 5 * time.Minute

// storageTarget is the permission and scope an object key requires.
type storageTarget struct {
	Perm     string
	TenantID string
	SiteID   string
	// OwnerUserID: objects under <tenant>/<user_id>/... (exports, avatars) are
	// also readable by that user as long as they belong to the tenant.
	OwnerUserID string
	// ConversationID: assistant media is readable by the conversation's user.
	ConversationID string
}

// storagePolicy mirrors the storage.objects RLS policies (migrations 0014,
// 0017, 0019, 0021) so the gateway, which signs with the service role, never
// hands out a URL that the caller could not read directly. Keys must start
// with the owning tenant id (security audit 2026-12: tenant-prefix checks).
func storagePolicy(bucket, key string) (storageTarget, error) {
	if err := validStorageKey(key); err != nil {
		return storageTarget{}, err
	}
	seg := strings.Split(key, "/")
	tenant, err := ids.Normalize(seg[0])
	if err != nil {
		return storageTarget{}, problem.Validation("storage_key", "storage key must start with the owning tenant id")
	}
	t := storageTarget{TenantID: tenant}
	uuidAt := func(i int) string {
		if i < len(seg) {
			if n, err := ids.Normalize(seg[i]); err == nil {
				return n
			}
		}
		return ""
	}
	segAt := func(i int) string {
		if i < len(seg) {
			return seg[i]
		}
		return ""
	}
	switch bucket {
	case "clips":
		t.Perm, t.SiteID = domain.PermClipsRead, uuidAt(1)
	case "snapshots":
		t.Perm, t.SiteID = domain.PermEventsRead, uuidAt(1)
	case "evidence":
		if segAt(1) == "consents" {
			t.Perm = domain.PermConsentRead
		} else {
			t.Perm, t.SiteID = domain.PermEvidenceRead, uuidAt(1)
		}
	case "exports":
		switch segAt(1) {
		case "reports":
			t.Perm = domain.PermReportsRead
		case "data_requests":
			t.Perm = domain.PermDataRequestsRead
		case "invoices":
			t.Perm = domain.PermBillingRead
		default:
			u := uuidAt(1)
			if u == "" {
				return storageTarget{}, problem.Forbidden("no access to this export")
			}
			t.Perm, t.OwnerUserID = domain.PermSystemAdmin, u
		}
	case "surveys":
		t.Perm, t.SiteID = domain.PermSurveyRead, uuidAt(1)
	case "imports":
		t.Perm = domain.PermIntegrationsRead
	case "assistant":
		if segAt(1) != "assistant" {
			return storageTarget{}, problem.Forbidden("no access to this object")
		}
		t.Perm, t.ConversationID = domain.PermConversationRead, uuidAt(2)
	case "avatars":
		t.Perm, t.OwnerUserID = domain.PermSystemAdmin, uuidAt(1)
	default:
		return storageTarget{}, problem.Validation("bucket", "unknown bucket")
	}
	return t, nil
}

func validStorageKey(key string) error {
	if key == "" || len(key) > 512 || strings.HasPrefix(key, "/") || strings.HasSuffix(key, "/") || strings.Contains(key, "..") ||
		strings.Contains(key, "//") || strings.ContainsAny(key, "\\\x00\r\n\t?#%") {
		return problem.Validation("storage_key", "invalid storage key")
	}
	return nil
}

// authorizeStorage checks the caller may read bucket/key.
func (a *App) authorizeStorage(ctx context.Context, bucket, key string) (storageTarget, error) {
	t, err := storagePolicy(bucket, key)
	if err != nil {
		return t, err
	}
	p := PrincipalFrom(ctx)
	if p == nil {
		return t, problem.Unauthorized("authentication required")
	}
	now := a.Now()
	target := domain.Target{TenantID: t.TenantID, SiteID: t.SiteID}
	if p.Can(t.Perm, target, now) {
		return t, nil
	}
	// own objects: the user's export / avatar folder inside a tenant they belong to
	if t.OwnerUserID != "" && t.OwnerUserID == p.UserID && p.Can(domain.PermTenantsRead, domain.Target{TenantID: t.TenantID}, now) {
		return t, nil
	}
	if t.ConversationID != "" && p.UserID != "" {
		rows, err := a.Store.Find(ctx, tables.Conversations, ports.Query{TenantIDs: []string{t.TenantID},
			Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: t.ConversationID}, {Col: "user_id", Op: ports.OpEq, Val: p.UserID}}, Limit: 1})
		if err != nil {
			return t, a.StoreErr(err, "conversation")
		}
		if len(rows) == 1 {
			return t, nil
		}
	}
	a.Metrics.AuthFailures.WithLabelValues("storage_scope").Inc()
	return t, problem.Forbidden("no access to this object")
}

// signObject signs an authorised object and audits the access.
func (a *App) signObject(ctx context.Context, bucket, key, siteID, action, resourceType, resourceID string, extra map[string]any) (map[string]any, error) {
	if a.Signer == nil {
		return nil, problem.Unavailable("storage is not configured", nil)
	}
	t, err := storagePolicy(bucket, key)
	if err != nil {
		return nil, err
	}
	u, err := a.Signer.SignedURL(ctx, bucket, key, StorageURLTTL)
	if err != nil {
		return nil, problem.Unavailable("storage unavailable", err)
	}
	details := map[string]any{"bucket": bucket, "storage_key": key}
	for k, v := range extra {
		details[k] = v
	}
	if siteID == "" {
		siteID = t.SiteID
	}
	if err := a.Audit(ctx, AuditEntry{TenantID: t.TenantID, SiteID: siteID, Action: action, ResourceType: resourceType, ResourceID: resourceID, Details: details}); err != nil {
		return nil, err
	}
	out := map[string]any{"url": u, "bucket": bucket, "storage_key": key, "expires_at": a.Now().Add(StorageURLTTL).UTC(), "ttl_seconds": int(StorageURLTTL.Seconds())}
	for k, v := range extra {
		out[k] = v
	}
	return out, nil
}

// SignedStorageURL returns a short-lived signed URL for any stored object the
// caller may read (GET /storage/signed-url?bucket=&key=). Bucket policy and the
// tenant prefix are enforced before signing; every grant is audited.
func (a *App) SignedStorageURL(ctx context.Context, bucket, key string) (map[string]any, error) {
	if bucket == "" || key == "" {
		return nil, problem.Validation("bucket", "bucket and key are required")
	}
	t, err := a.authorizeStorage(ctx, bucket, key)
	if err != nil {
		return nil, err
	}
	return a.signObject(ctx, bucket, key, t.SiteID, "storage.signed_url", "storage_objects", "", nil)
}

// AlertSnapshotURL signs the alert's snapshot (GET /alerts/{id}/snapshot-url).
func (a *App) AlertSnapshotURL(ctx context.Context, reg *Registry, alertID string) (map[string]any, error) {
	al, err := a.Get(ctx, reg.Get("alerts"), alertID)
	if err != nil {
		return nil, err
	}
	key := al.Str("snapshot_key")
	if key == "" && al.Str("event_id") != "" {
		evs, err := a.Store.Find(ctx, tables.Events, ports.Query{TenantIDs: []string{al.Str("tenant_id")}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: al.Str("event_id")}}, Limit: 1})
		if err != nil {
			return nil, a.StoreErr(err, "event")
		}
		if len(evs) == 1 {
			key = evs[0].Str("snapshot_key")
		}
	}
	if key == "" {
		return nil, problem.NotFound("snapshot")
	}
	t, err := storagePolicy("snapshots", key)
	if err != nil || t.TenantID != al.Str("tenant_id") {
		a.Metrics.AuthFailures.WithLabelValues("storage_scope").Inc()
		a.Log.WarnContext(ctx, "alert snapshot key outside tenant prefix", "tenant_id", al.Str("tenant_id"), "alert_id", al.Str("id"))
		return nil, problem.NotFound("snapshot")
	}
	if err := a.Require(ctx, domain.PermEventsRead, domain.Target{TenantID: t.TenantID, SiteID: al.Str("site_id")}); err != nil {
		return nil, err
	}
	return a.signObject(ctx, "snapshots", key, al.Str("site_id"), "alert.snapshot_viewed", "alerts", al.Str("id"), nil)
}
