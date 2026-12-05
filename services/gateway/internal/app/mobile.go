package app

// Gateway endpoints required by the mobile app (apps/mobile/src/api): live
// camera snapshot, site health, technician jobs, survey photos, speed test,
// connector enrollment, voice assistant and panic status.

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base32"
	"encoding/hex"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/logx"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
)

// Limits for mobile uploads.
const (
	MaxSurveyPhotoBytes = 5 << 20 // snapshots bucket file_size_limit
	MaxVoiceNoteBytes   = 5 << 20
	MaxVoiceNoteSeconds = 120
	MaxSpeedTestBytes   = 10 << 20
	SnapshotURLTTL      = 2 * time.Minute
	EnrollmentCodeTTL   = 30 * time.Minute
)

// cameraFor loads a camera visible to the caller with perm.
func (a *App) cameraFor(ctx context.Context, cameraID, perm string) (ports.Row, error) {
	n, err := ids.Normalize(cameraID)
	if err != nil {
		return nil, problem.NotFound("camera")
	}
	q, err := a.ScopeQuery(ctx, domain.PermCamerasRead, "")
	if err != nil {
		return nil, err
	}
	q.Filters, q.Limit = []ports.Filter{{Col: "id", Op: ports.OpEq, Val: n}}, 1
	rows, err := a.Store.Find(ctx, tables.Cameras, q)
	if err != nil {
		return nil, a.StoreErr(err, "camera")
	}
	if len(rows) == 0 {
		return nil, problem.NotFound("camera")
	}
	if err := a.Require(ctx, perm, domain.Target{TenantID: rows[0].Str("tenant_id"), SiteID: rows[0].Str("site_id")}); err != nil {
		return nil, err
	}
	return rows[0], nil
}

// CameraSnapshot grabs a live frame from the owning stream-gateway shard,
// stores it in the snapshots bucket and returns a short-lived signed URL
// (GET /cameras/{id}/snapshot; camera:live_view, audited).
func (a *App) CameraSnapshot(ctx context.Context, cameraID, quality string) (map[string]any, error) {
	if quality == "" {
		quality = "sub"
	}
	if quality != "sub" && quality != "main" {
		return nil, problem.Validation("quality", "quality must be sub or main")
	}
	cam, err := a.cameraFor(ctx, cameraID, domain.PermLiveView)
	if err != nil {
		return nil, err
	}
	if a.Snapshots == nil || a.Uploader == nil || a.Signer == nil {
		return nil, problem.Unavailable("live snapshots are not configured", nil)
	}
	data, captured, err := a.Snapshots.Snapshot(ctx, cam.Str("tenant_id"), cam.Str("id"), quality)
	if err != nil {
		return nil, problem.Unavailable("camera snapshot unavailable", err)
	}
	if !bytes.HasPrefix(data, []byte{0xFF, 0xD8}) {
		return nil, problem.Unavailable("camera returned an invalid image", nil)
	}
	if captured.IsZero() {
		captured = a.Now()
	}
	ist := captured.UTC()
	key := fmt.Sprintf("%s/%s/%s/%04d/%02d/%02d/live-%d.jpg", cam.Str("tenant_id"), cam.Str("site_id"), cam.Str("id"), ist.Year(), ist.Month(), ist.Day(), ist.UnixMilli())
	if err := a.Uploader.Upload(ctx, "snapshots", key, "image/jpeg", data); err != nil {
		return nil, problem.Unavailable("snapshot storage unavailable", err)
	}
	url, err := a.Signer.SignedURL(ctx, "snapshots", key, SnapshotURLTTL)
	if err != nil {
		return nil, problem.Unavailable("snapshot storage unavailable", err)
	}
	_ = a.Audit(ctx, AuditEntry{TenantID: cam.Str("tenant_id"), SiteID: cam.Str("site_id"), Action: "camera.snapshot", ResourceType: "cameras", ResourceID: cam.Str("id"),
		Details: map[string]any{"quality": quality}})
	return map[string]any{"url": url, "camera_id": cam.Str("id"), "storage_key": key, "captured_at": captured.UTC(), "expires_at": a.Now().Add(SnapshotURLTTL)}, nil
}

var cameraIssueText = map[string][2]string{
	"offline":     {"Camera offline", "கேமரா இணைப்பில் இல்லை"},
	"unreachable": {"Recorder unreachable", "ரெக்கார்டரை அணுக முடியவில்லை"},
	"auth_failed": {"Recorder password rejected", "ரெக்கார்டர் கடவுச்சொல் நிராகரிக்கப்பட்டது"},
	"tampered":    {"Camera view blocked or moved", "கேமரா மறைக்கப்பட்டது அல்லது நகர்த்தப்பட்டது"},
	"degraded":    {"Poor video quality", "வீடியோ தரம் குறைவு"},
	"unknown":     {"No status reported yet", "இன்னும் நிலை தெரியவில்லை"},
}

// SiteHealth summarises camera connectivity for one site (GET /sites/{id}/health).
func (a *App) SiteHealth(ctx context.Context, siteID string) (map[string]any, error) {
	n, err := ids.Normalize(siteID)
	if err != nil {
		return nil, problem.NotFound("site")
	}
	q, err := a.ScopeQuery(ctx, domain.PermCamerasRead, "")
	if err != nil {
		return nil, err
	}
	sq := q
	sq.Filters, sq.Limit = []ports.Filter{{Col: "id", Op: ports.OpEq, Val: n}}, 1
	sites, err := a.Store.Find(ctx, tables.Sites, sq)
	if err != nil {
		return nil, a.StoreErr(err, "site")
	}
	if len(sites) == 0 {
		return nil, problem.NotFound("site")
	}
	site := sites[0]
	tq := []string{site.Str("tenant_id")}
	cams, err := a.Store.Find(ctx, tables.Cameras, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "site_id", Op: ports.OpEq, Val: n}}, Limit: 512})
	if err != nil {
		return nil, a.StoreErr(err, "cameras")
	}
	health, err := a.Store.Find(ctx, tables.CameraHealth, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "site_id", Op: ports.OpEq, Val: n}}, Limit: 512})
	if err != nil {
		return nil, a.StoreErr(err, "camera health")
	}
	hb := map[string]ports.Row{}
	var last *time.Time
	for _, h := range health {
		hb[h.Str("camera_id")] = h
		if t := h.Time("reported_at"); t != nil && (last == nil || t.After(*last)) {
			last = t
		}
	}
	online := 0
	issues := []map[string]any{}
	for _, c := range cams {
		st := c.Str("status")
		since := c.Time("updated_at")
		if h, ok := hb[c.Str("id")]; ok {
			st = h.Str("status")
			since = h.Time("reported_at")
		}
		if st == "online" {
			online++
			continue
		}
		if st == "" {
			st = "unknown"
		}
		txt, ok := cameraIssueText[st]
		if !ok {
			txt = cameraIssueText["unknown"]
		}
		if since == nil {
			now := a.Now()
			since = &now
		}
		issues = append(issues, map[string]any{"code": "camera_" + st, "message": map[string]any{"en": txt[0] + ": " + c.Str("name"), "ta": txt[1] + ": " + c.Str("name")},
			"camera_id": c.Str("id"), "since": since.UTC()})
	}
	sort.Slice(issues, func(i, j int) bool { return issues[i]["camera_id"].(string) < issues[j]["camera_id"].(string) })
	status := "healthy"
	switch {
	case len(cams) > 0 && online == 0:
		status = "offline"
	case online < len(cams):
		status = "degraded"
	}
	var up any
	if site["upload_mbps_tested"] != nil {
		up = site.Float("upload_mbps_tested")
	}
	var lastAt any
	if last != nil {
		lastAt = last.UTC()
	}
	return map[string]any{"site_id": n, "tenant_id": site.Str("tenant_id"), "name": site.Str("name"), "status": status, "cameras_total": len(cams), "cameras_online": online,
		"last_heartbeat_at": lastAt, "upload_mbps": up, "issues": issues}, nil
}

// ---------------------------------------------------------------------------
// technician jobs (site_surveys assigned to the technician)

func jobStatus(r ports.Row) string {
	switch r.Str("status") {
	case "submitted":
		return "submitted"
	case "approved":
		return "completed"
	case "rejected":
		return "in_progress"
	}
	if cl := r.Map("checklist"); len(cl) > 0 && cl["started_at"] != nil {
		return "in_progress"
	}
	if cl := r.Map("checklist"); cl["cancelled"] == true {
		return "cancelled"
	}
	return "assigned"
}

func formatAddress(v any) string {
	m, ok := v.(map[string]any)
	if !ok {
		if s, ok := v.(string); ok {
			return s
		}
		return ""
	}
	var parts []string
	for _, k := range []string{"line1", "line2", "area", "city", "district", "state", "pincode"} {
		if s, ok := m[k].(string); ok && strings.TrimSpace(s) != "" {
			parts = append(parts, strings.TrimSpace(s))
		}
	}
	return strings.Join(parts, ", ")
}

func (a *App) jobView(ctx context.Context, r ports.Row) (map[string]any, error) {
	site, _, err := a.siteAndCamera(ctx, r.Str("tenant_id"), r.Str("site_id"), "")
	if err != nil {
		return nil, a.StoreErr(err, "site")
	}
	tenants, err := a.Store.Find(ctx, tables.Tenants, ports.Query{TenantIDs: []string{r.Str("tenant_id")}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: r.Str("tenant_id")}}, Limit: 1})
	if err != nil {
		return nil, a.StoreErr(err, "tenant")
	}
	cl := r.Map("checklist")
	kind := "survey"
	if k, ok := cl["kind"].(string); ok && (k == "install" || k == "maintenance") {
		kind = k
	}
	out := map[string]any{"job_id": r.Str("id"), "kind": kind, "status": jobStatus(r), "site_id": r.Str("site_id"), "tenant_id": r.Str("tenant_id"),
		"site_name": "", "tenant_name": "", "vertical": "jewellery", "scheduled_for": cl["scheduled_for"], "created_at": r["created_at"], "updated_at": r["updated_at"]}
	if n := r.Str("notes"); n != "" {
		out["notes"] = n
	}
	if site != nil {
		out["site_name"] = site.Str("name")
		if ad := formatAddress(site["address"]); ad != "" {
			out["address"] = ad
		}
		if ad, ok := site["address"].(map[string]any); ok {
			if c, ok := ad["contact_name"].(string); ok && c != "" {
				out["contact_name"] = c
			}
			if ph, ok := ad["contact_phone"].(string); ok && len(ph) >= 4 {
				out["contact_phone_last4"] = ph[len(ph)-4:]
			}
		}
	}
	if len(tenants) == 1 {
		out["tenant_name"] = tenants[0].Str("name")
		if tenants[0].Str("vertical") == "logistics" {
			out["vertical"] = "logistics"
		}
	}
	return out, nil
}

// TechnicianJobs lists the caller's assigned field jobs (GET /technician/jobs).
func (a *App) TechnicianJobs(ctx context.Context) (map[string]any, error) {
	p := PrincipalFrom(ctx)
	if p == nil || p.UserID == "" {
		return nil, problem.Forbidden("technician jobs need a user session")
	}
	q, err := a.ScopeQuery(ctx, domain.PermSurveyRead, "")
	if err != nil {
		return nil, err
	}
	q.Filters = []ports.Filter{{Col: "technician_id", Op: ports.OpEq, Val: p.UserID}}
	q.OrderBy, q.Limit = []ports.Order{{Col: "created_at", Desc: true}}, 200
	rows, err := a.Store.Find(ctx, tables.SiteSurveys, q)
	if err != nil {
		return nil, a.StoreErr(err, "jobs")
	}
	items := make([]map[string]any, 0, len(rows))
	for _, r := range rows {
		if r.Str("status") == "approved" && r.Time("updated_at") != nil && a.Now().Sub(*r.Time("updated_at")) > 30*24*time.Hour {
			continue // completed jobs drop off after 30 days
		}
		v, err := a.jobView(ctx, r)
		if err != nil {
			return nil, err
		}
		items = append(items, v)
	}
	return map[string]any{"items": items}, nil
}

func (a *App) jobRow(ctx context.Context, id string) (ports.Row, error) {
	n, err := ids.Normalize(id)
	if err != nil {
		return nil, problem.NotFound("job")
	}
	q, err := a.ScopeQuery(ctx, domain.PermSurveyRead, "")
	if err != nil {
		return nil, err
	}
	q.Filters, q.Limit = []ports.Filter{{Col: "id", Op: ports.OpEq, Val: n}}, 1
	rows, err := a.Store.Find(ctx, tables.SiteSurveys, q)
	if err != nil {
		return nil, a.StoreErr(err, "job")
	}
	p := PrincipalFrom(ctx)
	if len(rows) == 0 || (rows[0].Str("technician_id") != p.UserID && !p.Can(domain.PermSurveyWrite, domain.Target{TenantID: rows[0].Str("tenant_id")}, a.Now())) {
		return nil, problem.NotFound("job")
	}
	return rows[0], nil
}

// TechnicianJob returns one job (GET /technician/jobs/{id}).
func (a *App) TechnicianJob(ctx context.Context, id string) (map[string]any, error) {
	r, err := a.jobRow(ctx, id)
	if err != nil {
		return nil, err
	}
	return a.jobView(ctx, r)
}

// sniffImage returns the MIME type for JPEG/PNG/WebP content, else "".
func sniffImage(b []byte) string {
	switch ct := http.DetectContentType(b); ct {
	case "image/jpeg", "image/png", "image/webp":
		return ct
	}
	return ""
}

// SurveyBucket is the private storage bucket for site survey photos.
const SurveyBucket = "surveys"

// UploadSurveyPhoto stores a site survey photo (POST /site-surveys/photos,
// multipart) in the surveys bucket under
// <tenant>/<site>/<survey_id>/<uuid>.<jpg|png|webp> and records the key on the
// survey. survey_id is optional: without it the caller's (else the site's)
// latest open survey is used.
func (a *App) UploadSurveyPhoto(ctx context.Context, siteID, surveyID string, data []byte) (map[string]any, error) {
	n, err := ids.Normalize(siteID)
	if err != nil {
		return nil, problem.Validation("site_id", "site_id must be a UUID")
	}
	if surveyID != "" {
		if surveyID, err = ids.Normalize(surveyID); err != nil {
			return nil, problem.Validation("survey_id", "survey_id must be a UUID")
		}
	}
	q, err := a.ScopeQuery(ctx, domain.PermSurveyWrite, "")
	if err != nil {
		return nil, err
	}
	q.Filters, q.Limit = []ports.Filter{{Col: "id", Op: ports.OpEq, Val: n}}, 1
	sites, err := a.Store.Find(ctx, tables.Sites, q)
	if err != nil {
		return nil, a.StoreErr(err, "site")
	}
	if len(sites) == 0 {
		return nil, problem.NotFound("site")
	}
	tenantID := sites[0].Str("tenant_id")
	if err := a.Require(ctx, domain.PermSurveyWrite, domain.Target{TenantID: tenantID, SiteID: n}); err != nil {
		return nil, err
	}
	if len(data) == 0 || len(data) > MaxSurveyPhotoBytes {
		return nil, &problem.Error{Kind: problem.KindTooLarge, Code: "photo_too_large", Detail: fmt.Sprintf("photo must be 1..%d bytes", MaxSurveyPhotoBytes)}
	}
	ct := sniffImage(data)
	if ct == "" {
		return nil, problem.Validation("photo.type", "photo must be a JPEG, PNG or WebP image")
	}
	if a.Uploader == nil {
		return nil, problem.Unavailable("storage is not configured", nil)
	}
	survey, err := a.surveyFor(ctx, tenantID, n, surveyID)
	if err != nil {
		return nil, err
	}
	sum := sha256.Sum256(data)
	ext := map[string]string{"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}[ct]
	key := fmt.Sprintf("%s/%s/%s/%s.%s", tenantID, n, survey.Str("id"), ids.NewV4(), ext)
	if err := a.Uploader.Upload(ctx, SurveyBucket, key, ct, data); err != nil {
		return nil, problem.Unavailable("storage unavailable", err)
	}
	keys := append(survey.Strings("photo_keys"), key)
	if _, err := a.Store.Update(ctx, tables.SiteSurveys, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: survey.Str("id")}}},
		ports.Row{"photo_keys": keys}); err != nil {
		a.Log.WarnContext(ctx, "survey photo key not recorded", "survey_id", survey.Str("id"), "err", err)
	}
	_ = a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: n, Action: "survey.photo_uploaded", ResourceType: "site_surveys", ResourceID: survey.Str("id"),
		Details: map[string]any{"bucket": SurveyBucket, "storage_key": key, "bytes": len(data)}})
	return map[string]any{"storage_key": key, "bucket": SurveyBucket, "survey_id": survey.Str("id"), "sha256": hex.EncodeToString(sum[:]), "size_bytes": len(data), "content_type": ct}, nil
}

// surveyFor resolves the survey a photo belongs to (same tenant and site).
func (a *App) surveyFor(ctx context.Context, tenantID, siteID, surveyID string) (ports.Row, error) {
	q := ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "site_id", Op: ports.OpEq, Val: siteID}},
		OrderBy: []ports.Order{{Col: "created_at", Desc: true}}, Limit: 50}
	if surveyID != "" {
		q.Filters = append(q.Filters, ports.Filter{Col: "id", Op: ports.OpEq, Val: surveyID})
	}
	rows, err := a.Store.Find(ctx, tables.SiteSurveys, q)
	if err != nil {
		return nil, a.StoreErr(err, "site survey")
	}
	if surveyID != "" {
		if len(rows) == 0 {
			return nil, problem.NotFound("site survey")
		}
		return rows[0], nil
	}
	var open ports.Row
	me := ""
	if p := PrincipalFrom(ctx); p != nil {
		me = p.UserID
	}
	for _, r := range rows {
		if r.Str("status") == "completed" || r["completed_at"] != nil {
			continue
		}
		if me != "" && r.Str("technician_id") == me {
			return r, nil
		}
		if open == nil {
			open = r
		}
	}
	if open == nil {
		return nil, problem.Validation("survey_id", "survey_id is required: the site has no open survey", problem.FieldError{Field: "survey_id", Message: "required"})
	}
	return open, nil
}

// RequireFieldTech checks the caller can do field work in some tenant.
func (a *App) RequireFieldTech(ctx context.Context) error {
	p := PrincipalFrom(ctx)
	if p == nil {
		return problem.Unauthorized("authentication required")
	}
	if ids, all := p.TenantIDs(domain.PermSurveyWrite, a.Now()); !all && len(ids) == 0 {
		return problem.Forbidden("missing permission " + domain.PermSurveyWrite)
	}
	return nil
}

// ---------------------------------------------------------------------------
// connector enrollment (single-use WireGuard enrollment code)

var codeEnc = base32.NewEncoding("ABCDEFGHJKLMNPQRSTUVWXYZ23456789").WithPadding(base32.NoPadding)

func enrollmentHash(code string) string {
	c := strings.ToUpper(strings.ReplaceAll(strings.TrimSpace(code), "-", ""))
	h := sha256.Sum256([]byte("wm-enroll-v1:" + c))
	return hex.EncodeToString(h[:])
}

// ConnectorEnrollment issues a single-use, expiring enrollment code for the
// job's site connector (GET /technician/jobs/{id}/connector; connector:write,
// audited). Only the code's hash is stored; a new call supersedes older codes.
func (a *App) ConnectorEnrollment(ctx context.Context, jobID, endpointHost string) (map[string]any, error) {
	job, err := a.jobRow(ctx, jobID)
	if err != nil {
		return nil, err
	}
	tenantID, siteID := job.Str("tenant_id"), job.Str("site_id")
	if err := a.Require(ctx, domain.PermConnectorWrite, domain.Target{TenantID: tenantID, SiteID: siteID}); err != nil {
		return nil, err
	}
	status := "pending"
	conns, err := a.Store.Find(ctx, tables.SiteConnectors, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "site_id", Op: ports.OpEq, Val: siteID},
		{Col: "revoked_at", Op: ports.OpIsNull}}, OrderBy: []ports.Order{{Col: "created_at", Desc: true}}, Limit: 1})
	if err != nil {
		return nil, a.StoreErr(err, "connector")
	}
	if len(conns) == 1 {
		status = map[string]string{"provisioned": "enrolled", "online": "online", "offline": "offline"}[conns[0].Str("status")]
		if status == "" {
			status = "enrolled"
		}
	}
	raw := make([]byte, 10)
	if _, err := rand.Read(raw); err != nil {
		return nil, problem.Internal(err)
	}
	c := codeEnc.EncodeToString(raw) // 16 chars, unambiguous alphabet
	code := c[:4] + "-" + c[4:8] + "-" + c[8:12] + "-" + c[12:16]
	exp := a.Now().Add(EnrollmentCodeTTL)
	p := PrincipalFrom(ctx)
	sys := WithPrincipal(ctx, SystemPrincipal())
	err = a.Store.Tx(sys, func(ctx context.Context) error {
		// supersede earlier unused codes for this site
		if _, err := a.Store.Update(ctx, tables.IdempotencyKeys, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "method", Op: ports.OpEq, Val: "WGENROLL"},
			{Col: "path", Op: ports.OpEq, Val: "/connectors/enroll/" + siteID}, {Col: "expires_at", Op: ports.OpGt, Val: a.Now()}}}, ports.Row{"expires_at": a.Now()}); err != nil {
			return a.StoreErr(err, "enrollment")
		}
		row := ports.Row{"key": "wgenroll:" + enrollmentHash(code), "method": "WGENROLL", "path": "/connectors/enroll/" + siteID, "tenant_id": tenantID,
			"request_hash": enrollmentHash(code), "response_body": map[string]any{"site_id": siteID, "job_id": job.Str("id"), "issued_by": p.UserID}, "expires_at": exp}
		if _, _, err := a.Store.Insert(ctx, tables.IdempotencyKeys, row, ports.InsertOpts{}); err != nil {
			return a.StoreErr(err, "enrollment")
		}
		return a.Audit(WithPrincipal(ctx, p), AuditEntry{TenantID: tenantID, SiteID: siteID, Action: "connector.enrollment_issued", ResourceType: "site_connectors",
			Details: map[string]any{"job_id": job.Str("id"), "expires_at": exp}})
	})
	if err != nil {
		return nil, err
	}
	return map[string]any{"job_id": job.Str("id"), "site_id": siteID, "enrollment_code": code, "enrollment_expires_at": exp, "endpoint_host": endpointHost,
		"device_model_hint": "WatchMAN Connector (WireGuard)", "status": status}, nil
}

// RedeemEnrollment is called by the connector device (POST /connectors/enroll,
// public, rate limited): it burns the code and registers the device key.
func (a *App) RedeemEnrollment(ctx context.Context, code, publicKey, serial string) (map[string]any, error) {
	sys := WithPrincipal(ctx, SystemPrincipal())
	key := "wgenroll:" + enrollmentHash(code)
	var out map[string]any
	err := a.Store.Tx(sys, func(ctx context.Context) error {
		rows, err := a.Store.Find(ctx, tables.IdempotencyKeys, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "key", Op: ports.OpEq, Val: key},
			{Col: "method", Op: ports.OpEq, Val: "WGENROLL"}, {Col: "expires_at", Op: ports.OpGt, Val: a.Now()}}, Limit: 1, ForUpdate: true})
		if err != nil {
			return a.StoreErr(err, "enrollment")
		}
		if len(rows) == 0 {
			return problem.Unauthorized("invalid or expired enrollment code")
		}
		rec := rows[0]
		// single use: expire immediately
		if _, err := a.Store.Update(ctx, tables.IdempotencyKeys, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: rec["id"]}}}, ports.Row{"expires_at": a.Now()}); err != nil {
			return a.StoreErr(err, "enrollment")
		}
		body := rec.Map("response_body")
		siteID, _ := body["site_id"].(string)
		tenantID := rec.Str("tenant_id")
		row := ports.Row{"tenant_id": tenantID, "site_id": siteID, "kind": "wireguard", "public_key": publicKey, "status": "provisioned", "installed_at": a.Now()}
		if serial != "" {
			row["serial"] = serial
		}
		if u, ok := body["issued_by"].(string); ok && ids.Valid(u) {
			row["installed_by"] = u
		}
		saved, _, err := a.Store.Insert(ctx, tables.SiteConnectors, row, ports.InsertOpts{})
		if err != nil {
			return a.StoreErr(err, "connector")
		}
		out = map[string]any{"connector_id": saved.Str("id"), "site_id": siteID, "tenant_id": tenantID, "status": "provisioned"}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: siteID, Action: "connector.enrolled", ResourceType: "site_connectors", ResourceID: saved.Str("id"),
			Details: map[string]any{"serial": serial}})
	})
	if err != nil {
		return nil, err
	}
	a.ConfigChanged(ctx, out["tenant_id"].(string), out["site_id"].(string), "", "camera", out["connector_id"].(string), 0, "upsert")
	return out, nil
}

// ---------------------------------------------------------------------------
// voice assistant

// VoiceNote is a multipart voice question.
type VoiceNote struct {
	Audio          []byte
	Mime           string
	DurationS      float64
	Locale         string
	ConversationID string
	TenantHint     string
}

var voiceMimes = map[string]string{"audio/mp4": "m4a", "audio/m4a": "m4a", "audio/x-m4a": "m4a", "audio/aac": "aac", "audio/mpeg": "mp3", "audio/ogg": "ogg",
	"audio/webm": "webm", "audio/wav": "wav", "audio/x-wav": "wav", "audio/3gpp": "3gp"}

// AssistantVoice stores a voice note in the assistant bucket and forwards it
// to ai-brain (multipart POST /assistant/query). Limits: 2 min, 5 MB.
func (a *App) AssistantVoice(ctx context.Context, v VoiceNote) (ports.AssistantResponse, error) {
	var out ports.AssistantResponse
	tenantID, err := a.ActiveTenant(ctx, v.TenantHint, PermAssistantUse)
	if err != nil {
		return out, err
	}
	p := PrincipalFrom(ctx)
	if p.UserID == "" {
		return out, problem.Forbidden("the assistant needs a user session")
	}
	if len(v.Audio) == 0 || len(v.Audio) > MaxVoiceNoteBytes {
		return out, &problem.Error{Kind: problem.KindTooLarge, Code: "voice_too_large", Detail: "voice note must be at most 5 MB"}
	}
	if v.DurationS <= 0 || v.DurationS > MaxVoiceNoteSeconds {
		return out, problem.Validation("audio_duration_s", "voice note must be 1..120 seconds")
	}
	mime := strings.ToLower(strings.TrimSpace(strings.Split(v.Mime, ";")[0]))
	ext, ok := voiceMimes[mime]
	if !ok {
		return out, problem.Validation("audio_mime", "unsupported audio type")
	}
	if v.Locale != "en" && v.Locale != "ta" {
		v.Locale = "ta"
	}
	if a.Uploader == nil || a.Assistant == nil {
		return out, problem.Unavailable("assistant is not configured", nil)
	}
	conv := "uploads"
	if v.ConversationID != "" {
		n, err := ids.Normalize(v.ConversationID)
		if err != nil {
			return out, problem.Validation("conversation_id", "conversation_id must be a UUID")
		}
		conv = n
	}
	key := fmt.Sprintf("%s/assistant/%s/%s.%s", tenantID, conv, ids.NewV7(), ext)
	if err := a.Uploader.Upload(ctx, "assistant", key, mime, v.Audio); err != nil {
		return out, problem.Unavailable("storage unavailable", err)
	}
	req := ports.AssistantRequest{TenantID: tenantID, UserID: p.UserID, Locale: v.Locale, ConversationID: strings.TrimPrefix(conv, "uploads"),
		AudioStorageKey: key, AudioMime: mime, AudioDurationS: v.DurationS}
	res, err := a.Assistant.AssistantQuery(ctx, req)
	if err != nil {
		var pe *problem.Error
		if asProblem(err, &pe) {
			return out, err
		}
		return out, problem.Unavailable("assistant unavailable", err)
	}
	logx.From(ctx).InfoContext(ctx, "assistant voice query", "tenant_id", logx.Safe(tenantID), "duration_s", v.DurationS, "bytes", len(v.Audio))
	return a.signParts(ctx, tenantID, res), nil
}

// assistantBuckets are the only buckets assistant answers may reference.
var assistantBuckets = map[string]bool{"clips": true, "snapshots": true, "assistant": true}

// signParts turns ai-brain storage_key parts into short-lived signed URLs for clients.
// ai-brain output is model-influenced, so every key is re-validated at this
// boundary (security audit SA-03): it must live in an assistant bucket under the
// caller's tenant prefix, otherwise the part is dropped instead of signed with
// the service role.
func (a *App) signParts(ctx context.Context, tenantID string, res ports.AssistantResponse) ports.AssistantResponse {
	if res.Parts == nil {
		res.Parts = []map[string]any{}
	}
	for _, part := range res.Parts {
		key, _ := part["storage_key"].(string)
		if key == "" || part["url"] != nil || a.Signer == nil {
			continue
		}
		bucket, _ := part["storage_bucket"].(string)
		if bucket == "" {
			bucket = map[string]string{"video": "clips", "image": "snapshots", "audio": "assistant"}[fmt.Sprint(part["type"])]
		}
		if !assistantBuckets[bucket] || !strings.HasPrefix(strings.ToLower(key), strings.ToLower(tenantID)+"/") || strings.Contains(key, "..") {
			logx.From(ctx).WarnContext(ctx, "assistant part references a foreign or invalid object; dropped", "tenant_id", logx.Safe(tenantID), "bucket", logx.Safe(bucket))
			a.Metrics.AuthFailures.WithLabelValues("assistant_part_scope").Inc()
		} else if u, err := a.Signer.SignedURL(ctx, bucket, key, 15*time.Minute); err == nil {
			part["url"] = u
		} else {
			logx.From(ctx).WarnContext(ctx, "assistant part could not be signed", "tenant_id", logx.Safe(tenantID), "bucket", logx.Safe(bucket), "error", logx.SafeErr(err))
		}
		delete(part, "storage_key")
		delete(part, "storage_bucket")
	}
	return res
}

// ---------------------------------------------------------------------------
// emergency view (panic callees + statuses)

var calleeStatus = map[string]string{"queued": "queued", "sent": "sent", "delivered": "delivered", "read": "delivered", "failed": "failed",
	"suppressed": "failed", "opted_out": "failed"}

// EmergencyView enriches an emergency_states row for clients: status, scope
// object, and for panic/lockdown the call chain (recipients + delivery state).
func (a *App) EmergencyView(ctx context.Context, r ports.Row) map[string]any {
	now := a.Now()
	status := "active"
	switch {
	case r["ended_at"] != nil:
		status = "ended"
	case r.Time("expires_at") != nil && !now.Before(*r.Time("expires_at")):
		status = "expired"
	}
	out := map[string]any{"id": r.Str("id"), "emergency_id": r.Str("id"), "action": r.Str("action"), "tenant_id": r["tenant_id"], "site_id": r["site_id"], "camera_id": r["camera_id"],
		"scope": map[string]any{"type": r.Str("scope"), "tenant_id": r["tenant_id"], "site_id": r["site_id"], "camera_id": r["camera_id"]}, "reason": r.Str("reason"), "source": r.Str("source"),
		"actor_id": r["actor_id"], "started_at": r["started_at"], "created_at": r["started_at"], "until": r["expires_at"], "expires_at": r["expires_at"],
		"ended_at": r["ended_at"], "status": status, "callees": []map[string]any{}, "clips_requested": 0}
	if a := r.Str("action"); a != "panic" && a != "lockdown" {
		return out
	}
	tenantID := r.Str("tenant_id")
	if tenantID == "" {
		return out
	}
	tq := []string{tenantID}
	alerts, err := a.Store.Find(ctx, tables.Alerts, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "dedupe_key", Op: ports.OpILike, Val: "emergency:" + r.Str("id") + ":"}}, Limit: 50})
	if err != nil || len(alerts) == 0 {
		return out
	}
	var alertIDs []string
	acked := false
	for _, al := range alerts {
		alertIDs = append(alertIDs, al.Str("id"))
		if al["acknowledged_at"] != nil {
			acked = true
		}
	}
	if status == "active" && r.Str("action") == "panic" {
		out["status"] = map[bool]string{true: "acknowledged", false: "calling"}[acked]
	} else if status == "ended" && r.Str("action") == "panic" {
		out["status"] = "cancelled"
	}
	recips, err := a.Store.Find(ctx, tables.AlertRecipients, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "alert_id", Op: ports.OpIn, Val: alertIDs}}, Limit: 500})
	if err != nil {
		return out
	}
	dels, _ := a.Store.Find(ctx, tables.AlertDeliveries, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "alert_id", Op: ports.OpIn, Val: alertIDs}},
		OrderBy: []ports.Order{{Col: "at"}}, Limit: 2000})
	latest := map[string]string{}
	for _, d := range dels {
		latest[d.Str("recipient_user_id")+"|"+d.Str("channel")] = d.Str("status")
	}
	var userIDs []string
	for _, rc := range recips {
		userIDs = append(userIDs, rc.Str("user_id"))
	}
	people := map[string]ports.Row{}
	if len(userIDs) > 0 {
		profs, _ := a.Store.Find(ctx, tables.Profiles, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpIn, Val: userIDs}}, Limit: 500})
		for _, pr := range profs {
			people[pr.Str("id")] = pr
		}
	}
	callees := []map[string]any{}
	seen := map[string]bool{}
	for _, rc := range recips {
		k := rc.Str("user_id") + "|" + rc.Str("channel")
		if seen[k] {
			continue
		}
		seen[k] = true
		st := "queued"
		if d, ok := latest[k]; ok {
			st = calleeStatus[d]
			if rc.Str("channel") == "voice" && d == "sent" {
				st = "calling"
			}
		}
		c := map[string]any{"user_id": rc.Str("user_id"), "name": "WatchMAN", "channel": rc.Str("channel"), "status": st, "escalation_level": rc.Int("escalation_level")}
		if pr, ok := people[rc.Str("user_id")]; ok {
			c["name"] = orDefault(pr.Str("full_name"), "Member")
		}
		if rc.Bool("is_watchman_support") {
			c["role"] = "watchman_support"
		}
		if ph := rc.Str("phone_e164"); len(ph) >= 4 {
			c["phone_last4"] = ph[len(ph)-4:]
		}
		callees = append(callees, c)
	}
	out["callees"] = callees
	if st := r.Time("started_at"); st != nil {
		n, err := a.Store.Count(ctx, tables.Clips, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "reason", Op: ports.OpEq, Val: "evidence"},
			{Col: "created_at", Op: ports.OpGte, Val: st.Add(-5 * time.Second)}, {Col: "created_at", Op: ports.OpLte, Val: st.Add(time.Minute)}}})
		if err == nil {
			out["clips_requested"] = n
		}
	}
	return out
}
