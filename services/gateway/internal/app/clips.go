package app

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/watchman/gateway/internal/contracts"
	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/schema"
	"github.com/watchman/gateway/internal/tables"
)

// MaxClipSeconds is the contract limit per clip request.
const MaxClipSeconds = 120

func (a *App) linkMAC(payload string) string {
	m := hmac.New(sha256.New, append([]byte("clip-link:"), a.Cfg.EvidenceKey...))
	m.Write([]byte(payload))
	return base64.RawURLEncoding.EncodeToString(m.Sum(nil)[:20])
}

// ClipLink returns an expiring, HMAC-signed public link for a clip (used in
// WhatsApp alerts before the clip is ready; resolves to a short-lived
// storage URL once it is).
func (a *App) ClipLink(tenantID, clipID, alertID string, ttl time.Duration) string {
	exp := a.Now().Add(ttl).Unix()
	payload := fmt.Sprintf("%s.%s.%s.%d", tenantID, clipID, alertID, exp)
	tok := base64.RawURLEncoding.EncodeToString([]byte(payload)) + "." + a.linkMAC(payload)
	return strings.TrimSuffix(a.Cfg.PublicBaseURL, "/") + "/c/" + tok
}

// ClipLinkStatus is returned while a linked clip is not ready.
type ClipLinkStatus struct {
	Status string `json:"status"`
	URL    string `json:"-"`
}

// ResolveClipLink verifies a public clip token and returns a signed URL.
func (a *App) ResolveClipLink(ctx context.Context, token string) (ClipLinkStatus, error) {
	enc, mac, ok := strings.Cut(token, ".")
	if !ok || len(token) > 600 {
		return ClipLinkStatus{}, problem.NotFound("clip")
	}
	raw, err := base64.RawURLEncoding.DecodeString(enc)
	if err != nil {
		return ClipLinkStatus{}, problem.NotFound("clip")
	}
	payload := string(raw)
	if !hmac.Equal([]byte(a.linkMAC(payload)), []byte(mac)) {
		return ClipLinkStatus{}, problem.NotFound("clip")
	}
	parts := strings.Split(payload, ".")
	if len(parts) != 4 {
		return ClipLinkStatus{}, problem.NotFound("clip")
	}
	exp, _ := strconv.ParseInt(parts[3], 10, 64)
	if a.Now().Unix() > exp {
		return ClipLinkStatus{}, &problem.Error{Kind: problem.KindNotFound, Code: "link_expired", Detail: "this link has expired"}
	}
	ctx = WithPrincipal(ctx, SystemPrincipal())
	rows, err := a.Store.Find(ctx, tables.Clips, ports.Query{TenantIDs: []string{parts[0]}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: parts[1]}}, Limit: 1})
	if err != nil {
		return ClipLinkStatus{}, a.StoreErr(err, "clip")
	}
	if len(rows) == 0 {
		return ClipLinkStatus{}, problem.NotFound("clip")
	}
	c := rows[0]
	switch c.Str("status") {
	case "ok", "partial":
		u, err := a.Signer.SignedURL(ctx, "clips", c.Str("storage_key"), 10*time.Minute)
		if err != nil {
			return ClipLinkStatus{}, problem.Unavailable("storage unavailable", err)
		}
		_ = a.Audit(ctx, AuditEntry{TenantID: parts[0], SiteID: c.Str("site_id"), Action: "clip.link_opened", ResourceType: "clips", ResourceID: parts[1], Details: map[string]any{"alert_id": parts[2]}})
		return ClipLinkStatus{Status: c.Str("status"), URL: u}, nil
	case "requested":
		return ClipLinkStatus{Status: "processing"}, nil
	}
	return ClipLinkStatus{Status: c.Str("status")}, nil
}

// ClipURL returns a signed URL for an authorised user (audited, sensitive).
func (a *App) ClipURL(ctx context.Context, reg *Registry, clipID string) (map[string]any, error) {
	c, err := a.Get(ctx, reg.Get("clips"), clipID)
	if err != nil {
		return nil, err
	}
	if s := c.Str("status"); s != "ok" && s != "partial" {
		return nil, problem.Conflict("clip.not_ready", "clip is "+s)
	}
	u, err := a.Signer.SignedURL(ctx, "clips", c.Str("storage_key"), a.Cfg.ClipURLTTL)
	if err != nil {
		return nil, problem.Unavailable("storage unavailable", err)
	}
	if err := a.Audit(ctx, AuditEntry{TenantID: c.Str("tenant_id"), SiteID: c.Str("site_id"), Action: "clip.viewed", ResourceType: "clips", ResourceID: clipID}); err != nil {
		return nil, err
	}
	return map[string]any{"url": u, "expires_at": a.Now().Add(a.Cfg.ClipURLTTL).Format(time.RFC3339), "sha256": c["sha256"]}, nil
}

// ClipRequestSchema validates POST /clips.
var ClipRequestSchema = schema.Obj(schema.S{"camera_id": schema.UUID(), "from": schema.Time(), "to": schema.Time(),
	"quality": schema.Enum("main", "sub"), "event_id": schema.UUID()}, "camera_id", "from", "to")

var clipRequestV = schema.MustCompile(ClipRequestSchema)

// RequestClip records a clip request and publishes wm.cmd.clip.request.
func (a *App) RequestClip(ctx context.Context, raw []byte) (ports.Row, error) {
	body, err := clipRequestV.ValidateJSON(raw)
	if err != nil {
		return nil, err
	}
	from, _ := time.Parse(time.RFC3339Nano, body["from"].(string))
	to, _ := time.Parse(time.RFC3339Nano, body["to"].(string))
	if !to.After(from) || to.Sub(from) > MaxClipSeconds*time.Second {
		return nil, problem.Validation("clip.window", fmt.Sprintf("clip window must be 1..%d seconds", MaxClipSeconds), problem.FieldError{Field: "to", Message: "invalid window"})
	}
	if to.After(a.Now().Add(5 * time.Second)) {
		return nil, problem.Validation("clip.future", "clip window is in the future", problem.FieldError{Field: "to", Message: "in the future"})
	}
	q, err := a.ScopeQuery(ctx, domain.PermClipsRequest, "")
	if err != nil {
		return nil, err
	}
	q.Filters = []ports.Filter{{Col: "id", Op: ports.OpEq, Val: strings.ToLower(body["camera_id"].(string))}}
	q.Limit = 1
	cams, err := a.Store.Find(ctx, tables.Cameras, q)
	if err != nil {
		return nil, a.StoreErr(err, "camera")
	}
	if len(cams) == 0 {
		return nil, problem.NotFound("camera")
	}
	cam := cams[0]
	if err := a.Require(ctx, domain.PermClipsRequest, domain.Target{TenantID: cam.Str("tenant_id"), SiteID: cam.Str("site_id")}); err != nil {
		return nil, err
	}
	quality := "main"
	if s, ok := body["quality"].(string); ok {
		quality = s
	}
	reqID := ids.NewV4()
	p := PrincipalFrom(ctx)
	row := ports.Row{"id": reqID, "tenant_id": cam.Str("tenant_id"), "site_id": cam.Str("site_id"), "camera_id": cam.Str("id"),
		"from_ts": from.UTC(), "to_ts": to.UTC(), "quality": quality, "reason": "manual", "status": "requested"}
	if p != nil && p.UserID != "" {
		row["requested_by"] = p.UserID
	}
	var saved ports.Row
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		var err error
		if saved, _, err = a.Store.Insert(ctx, tables.Clips, row, ports.InsertOpts{}); err != nil {
			return a.StoreErr(err, "clip")
		}
		return a.Audit(ctx, AuditEntry{TenantID: cam.Str("tenant_id"), SiteID: cam.Str("site_id"), Action: "clip.requested", ResourceType: "clips", ResourceID: reqID,
			Details: map[string]any{"camera_id": cam.Str("id"), "from": from, "to": to}})
	})
	if err != nil {
		return nil, err
	}
	requestedBy := "gateway"
	if p != nil && p.UserID != "" {
		requestedBy = p.UserID
	}
	if err := a.PublishClipRequest(ctx, reqID, cam.Str("tenant_id"), cam.Str("site_id"), cam.Str("id"), from, to, quality, "manual", "", requestedBy); err != nil {
		return nil, err
	}
	return saved, nil
}

// ClipRequestSubject is wm.cmd.clip.request.<tenant_id>.<camera_id> (contract v1.1 R1: the camera
// id lets the owning stream-gateway shard filter its work-queue).
func ClipRequestSubject(tenantID, cameraID string) string {
	return "wm.cmd.clip.request." + tenantID + "." + cameraID
}

// PublishClipRequest sends wm.cmd.clip.request.<tenant>.<camera>.
func (a *App) PublishClipRequest(ctx context.Context, reqID, tenantID, siteID, cameraID string, from, to time.Time, quality, reason, eventID, requestedBy string) error {
	payload := map[string]any{"schema_version": 1, "request_id": reqID, "tenant_id": tenantID, "site_id": siteID, "camera_id": cameraID,
		"from": from.UTC().Format(time.RFC3339Nano), "to": to.UTC().Format(time.RFC3339Nano), "quality": quality, "reason": reason, "requested_by": requestedBy}
	if eventID != "" {
		payload["event_id"] = eventID
	}
	return a.Publish(ctx, ClipRequestSubject(tenantID, cameraID), reqID, payload)
}

// HandleClipReady persists wm.cmd.clip.ready (sha256 recorded once, P08).
func (a *App) HandleClipReady(ctx context.Context, subjectTenant string, raw []byte) error {
	if err := contracts.Validate("cmd.clip.ready", raw); err != nil {
		return Permanent(err)
	}
	var m contracts.ClipReady
	if err := json.Unmarshal(raw, &m); err != nil {
		return Permanent(err)
	}
	if subjectTenant != "" && subjectTenant != m.TenantID {
		return Permanent(fmt.Errorf("tenant mismatch"))
	}
	if m.StorageKey != nil && !strings.HasPrefix(*m.StorageKey, m.TenantID+"/") {
		return Permanent(fmt.Errorf("storage key outside tenant prefix"))
	}
	ctx = WithPrincipal(ctx, SystemPrincipal())
	set := ports.Row{"status": m.Status, "ready_at": a.Now()}
	if m.StorageKey != nil {
		set["storage_key"] = *m.StorageKey
	}
	if m.SHA256 != nil {
		set["sha256"] = *m.SHA256
	}
	if m.DurationS > 0 {
		set["duration_s"] = m.DurationS
	}
	if m.SizeBytes > 0 {
		set["size_bytes"] = m.SizeBytes
	}
	if m.Error != nil {
		set["error"] = *m.Error
	}
	if m.QualityServed == "main" || m.QualityServed == "sub" {
		set["quality"] = m.QualityServed // stream-gateway may serve sub when main is unavailable
	}
	if m.StorageBucket == "clips" || m.StorageBucket == "evidence" {
		set["storage_bucket"] = m.StorageBucket
	}
	q := ports.Query{TenantIDs: []string{m.TenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: m.RequestID}}}
	return a.Store.Tx(ctx, func(ctx context.Context) error {
		existing, err := a.Store.Find(ctx, tables.Clips, q)
		if err != nil {
			return err
		}
		if len(existing) == 0 {
			// clip requested by another service (vision-worker): create it.
			if m.StartedAt == nil && m.RequestedFrom != nil {
				m.StartedAt, m.EndedAt = m.RequestedFrom, m.RequestedTo
			}
			if m.StartedAt == nil || m.EndedAt == nil || m.SiteID == "" {
				return Permanent(fmt.Errorf("unknown clip %s without time window", m.RequestID))
			}
			row := set.Clone()
			row["id"], row["tenant_id"], row["site_id"], row["camera_id"] = m.RequestID, m.TenantID, m.SiteID, m.CameraID
			row["from_ts"], row["to_ts"], row["reason"] = m.StartedAt.UTC(), m.EndedAt.UTC(), "event"
			_, _, err := a.Store.Insert(ctx, tables.Clips, row, ports.InsertOpts{OnConflict: []string{"id"}, DoNothing: true})
			return err
		}
		if sha := existing[0].Str("sha256"); sha != "" {
			if m.SHA256 != nil && *m.SHA256 != sha {
				a.Log.ErrorContext(ctx, "clip sha256 mismatch on redelivery (P08)", "tenant_id", m.TenantID, "clip_id", m.RequestID)
				return Permanent(fmt.Errorf("clip sha256 is immutable"))
			}
			return nil // idempotent
		}
		_, err = a.Store.Update(ctx, tables.Clips, q, set)
		return err
	})
}
