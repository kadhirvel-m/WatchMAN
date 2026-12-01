package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strings"
	"time"

	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/schema"
	"github.com/watchman/gateway/internal/tables"
)

// EvidenceSchema validates POST /evidence-packs.
var EvidenceSchema = schema.Obj(schema.S{"tenant_id": schema.UUID(), "site_id": schema.UUID(), "title": schema.StrMin(3, 300), "case_ref": schema.Str(100),
	"reason": schema.StrMin(3, 1000), "clip_ids": schema.Arr(schema.UUID(), 200), "event_ids": schema.Arr(schema.UUID(), 500), "legal_hold": schema.Bool()}, "title", "reason")

var evidenceV = schema.MustCompile(EvidenceSchema)

func eventDigest(ev ports.Row) string {
	canon := map[string]any{}
	for _, k := range []string{"id", "tenant_id", "site_id", "camera_id", "rule_id", "severity", "started_at", "ended_at", "detected_at", "confidence",
		"verification_status", "zone_ids", "objects", "attributes", "snapshot_key"} {
		v := ev[k]
		if t, ok := v.(time.Time); ok {
			v = t.UTC().Format(time.RFC3339Nano)
		}
		canon[k] = v
	}
	b, _ := json.Marshal(canon)
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}

// CreateEvidencePack builds and seals an evidence pack: every clip's sha256
// (recorded at creation, P08) and a digest of every event go into a manifest
// signed with HMAC-SHA256; sealed packs are immutable in the database.
func (a *App) CreateEvidencePack(ctx context.Context, raw []byte) (ports.Row, error) {
	if len(a.Cfg.EvidenceKey) < 32 {
		return nil, problem.Unavailable("evidence signing key not configured", nil)
	}
	body, err := evidenceV.ValidateJSON(raw)
	if err != nil {
		return nil, err
	}
	clipIDs, eventIDs := lowerAll(toStrings(body["clip_ids"])), lowerAll(toStrings(body["event_ids"]))
	if len(clipIDs)+len(eventIDs) == 0 {
		return nil, problem.Validation("evidence.empty", "select at least one clip or event")
	}
	tenantID, err := a.resolveTenant(ctx, domain.PermEvidenceCreate, body)
	if err != nil {
		return nil, err
	}
	siteID, _ := body["site_id"].(string)
	siteID = strings.ToLower(siteID)
	if err := a.Require(ctx, domain.PermEvidenceCreate, domain.Target{TenantID: tenantID, SiteID: siteID}); err != nil {
		return nil, err
	}
	p := PrincipalFrom(ctx)
	tq := []string{tenantID}
	var items []domain.EvidenceItem
	if len(clipIDs) > 0 {
		clips, err := a.Store.Find(ctx, tables.Clips, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "id", Op: ports.OpIn, Val: clipIDs}}})
		if err != nil {
			return nil, a.StoreErr(err, "clips")
		}
		if len(clips) != len(clipIDs) {
			return nil, problem.Validation("evidence.clip_not_found", "one or more clips do not exist in this tenant")
		}
		for _, c := range clips {
			if s := c.Str("status"); (s != "ok" && s != "partial") || c.Str("sha256") == "" {
				return nil, problem.Conflict("evidence.clip_not_ready", "clip "+c.Str("id")+" is not ready")
			}
			if !p.Can(domain.PermClipsRead, domain.Target{TenantID: tenantID, SiteID: c.Str("site_id")}, a.Now()) {
				return nil, problem.Forbidden("no access to clip " + c.Str("id"))
			}
			items = append(items, domain.EvidenceItem{Kind: "clip", RefID: c.Str("id"), StorageKey: c.Str("storage_key"), SHA256: c.Str("sha256"),
				SizeBytes: c.Int("size_bytes"), CameraID: c.Str("camera_id"), CapturedAt: *c.Time("from_ts")})
		}
	}
	if len(eventIDs) > 0 {
		evs, err := a.Store.Find(ctx, tables.Events, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "id", Op: ports.OpIn, Val: eventIDs}}})
		if err != nil {
			return nil, a.StoreErr(err, "events")
		}
		if len(evs) != len(eventIDs) {
			return nil, problem.Validation("evidence.event_not_found", "one or more events do not exist in this tenant")
		}
		for _, e := range evs {
			if !p.Can(domain.PermEventsRead, domain.Target{TenantID: tenantID, SiteID: e.Str("site_id")}, a.Now()) {
				return nil, problem.Forbidden("no access to event " + e.Str("id"))
			}
			items = append(items, domain.EvidenceItem{Kind: "event", RefID: e.Str("id"), SHA256: eventDigest(e), CameraID: e.Str("camera_id"), CapturedAt: *e.Time("started_at")})
		}
	}
	packID := ids.NewV4()
	createdBy := p.UserID
	if createdBy == "" {
		createdBy = "api_key:" + p.APIKeyID
	}
	m, err := domain.SignManifest(domain.EvidenceManifest{PackID: packID, TenantID: tenantID, SiteID: siteID, Title: body["title"].(string),
		Reason: body["reason"].(string), CreatedBy: createdBy, CreatedAt: a.Now(), Items: items}, a.Cfg.EvidenceKeyID, a.Cfg.EvidenceKey)
	if err != nil {
		return nil, problem.Validation("evidence.sign", err.Error())
	}
	mb, _ := json.Marshal(m)
	var manifest map[string]any
	_ = json.Unmarshal(mb, &manifest)
	legalHold, _ := body["legal_hold"].(bool)
	row := ports.Row{"id": packID, "tenant_id": tenantID, "title": m.Title, "clip_ids": nonNilStrings(clipIDs), "event_ids": nonNilStrings(eventIDs),
		"manifest": manifest, "manifest_sha256": m.ManifestHash, "signature": "hmac-sha256:" + m.Signature, "signing_key_id": m.KeyID,
		"status": "sealed", "sealed_at": a.Now(), "legal_hold": legalHold}
	if siteID != "" {
		row["site_id"] = siteID
	}
	if cr, ok := body["case_ref"].(string); ok {
		row["case_ref"] = cr
	}
	if p.UserID != "" {
		row["created_by"] = p.UserID
	}
	var saved ports.Row
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		var err error
		if saved, _, err = a.Store.Insert(ctx, tables.EvidencePacks, row, ports.InsertOpts{}); err != nil {
			return a.StoreErr(err, "evidence pack")
		}
		if legalHold && len(clipIDs) > 0 {
			if _, err := a.Store.Update(ctx, tables.Clips, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "id", Op: ports.OpIn, Val: clipIDs}}}, ports.Row{"legal_hold": true}); err != nil {
				return err
			}
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: siteID, Action: "evidence.seal", ResourceType: "evidence_packs", ResourceID: packID,
			Details: map[string]any{"manifest_sha256": m.ManifestHash, "items": len(items), "case_ref": row["case_ref"]}})
	})
	return saved, err
}

// VerifyEvidencePack recomputes the manifest hash and signature.
func (a *App) VerifyEvidencePack(ctx context.Context, reg *Registry, id string) (map[string]any, error) {
	pack, err := a.Get(ctx, reg.Get("evidence-packs"), id)
	if err != nil {
		return nil, err
	}
	b, _ := json.Marshal(pack["manifest"])
	var m domain.EvidenceManifest
	if err := json.Unmarshal(b, &m); err != nil {
		return map[string]any{"valid": false, "reason": "manifest unreadable"}, nil
	}
	valid := domain.VerifyManifest(m, a.Cfg.EvidenceKey) && m.ManifestHash == pack.Str("manifest_sha256") &&
		"hmac-sha256:"+m.Signature == pack.Str("signature")
	// clip hashes must still match the immutable clip rows
	mismatches := []string{}
	for _, it := range m.Items {
		if it.Kind != "clip" {
			continue
		}
		rows, err := a.Store.Find(ctx, tables.Clips, ports.Query{TenantIDs: []string{pack.Str("tenant_id")}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: it.RefID}}, Limit: 1})
		if err != nil {
			return nil, a.StoreErr(err, "clip")
		}
		if len(rows) == 0 || rows[0].Str("sha256") != it.SHA256 {
			mismatches = append(mismatches, it.RefID)
		}
	}
	_ = a.Audit(ctx, AuditEntry{TenantID: pack.Str("tenant_id"), Action: "evidence.verify", ResourceType: "evidence_packs", ResourceID: pack.Str("id"), Details: map[string]any{"valid": valid && len(mismatches) == 0}})
	return map[string]any{"valid": valid && len(mismatches) == 0, "signature_valid": valid, "clip_hash_mismatches": mismatches,
		"manifest_sha256": m.ManifestHash, "key_id": m.KeyID, "algorithm": m.Algorithm}, nil
}

func lowerAll(xs []string) []string {
	out := make([]string, len(xs))
	for i, x := range xs {
		out[i] = strings.ToLower(x)
	}
	return out
}
