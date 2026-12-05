package app

// Contract v1.2 self-service, organisation and super-admin operations:
// signed-in sessions, profile update, customer status page, /me banners,
// face enrolment, plan change with GST proration, payment links, integration
// tests (SSRF-guarded), DLQ inspection, stream fleet, WhatsApp template
// health, the model registry and dealer inventory.

import (
	"bytes"
	"container/list"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
)

// ---------------------------------------------------------------------------
// sessions

// sessionTouch remembers when each session was last upserted so a request
// writes user_sessions at most every 5 minutes. It is bounded (LRU, at most
// sessionTouchMax entries) and entries expire after sessionTouchTTL, so the
// map cannot grow with the number of distinct sessions seen.
var sessionTouch = newTouchCache(sessionTouchMax, sessionTouchTTL)

const (
	sessionTouchMax      = 50_000
	sessionTouchTTL      = 10 * time.Minute
	sessionTouchInterval = 5 * time.Minute
)

type touchEntry struct {
	key string
	at  time.Time
}

// touchCache is a mutex-guarded LRU with a TTL.
type touchCache struct {
	mu    sync.Mutex
	max   int
	ttl   time.Duration
	ll    *list.List
	items map[string]*list.Element
}

func newTouchCache(maxEntries int, ttl time.Duration) *touchCache {
	return &touchCache{max: maxEntries, ttl: ttl, ll: list.New(), items: map[string]*list.Element{}}
}

// Load returns the last touch time when present and not expired.
func (c *touchCache) Load(key string, now time.Time) (time.Time, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	e, ok := c.items[key]
	if !ok {
		return time.Time{}, false
	}
	t := e.Value.(*touchEntry).at
	if now.Sub(t) > c.ttl {
		c.ll.Remove(e)
		delete(c.items, key)
		return time.Time{}, false
	}
	c.ll.MoveToFront(e)
	return t, true
}

// Store records a touch, evicting the least recently used entries over max.
func (c *touchCache) Store(key string, at time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if e, ok := c.items[key]; ok {
		e.Value.(*touchEntry).at = at
		c.ll.MoveToFront(e)
		return
	}
	c.items[key] = c.ll.PushFront(&touchEntry{key: key, at: at})
	for c.ll.Len() > c.max {
		last := c.ll.Back()
		c.ll.Remove(last)
		delete(c.items, last.Value.(*touchEntry).key)
	}
}

// Delete forgets a key.
func (c *touchCache) Delete(key string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if e, ok := c.items[key]; ok {
		c.ll.Remove(e)
		delete(c.items, key)
	}
}

// Len is the number of entries held.
func (c *touchCache) Len() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.ll.Len()
}

// TouchSession records the caller's session (user_sessions) at most every 5
// minutes per session. Failures are logged, never fatal for the request.
func (a *App) TouchSession(ctx context.Context, p *domain.Principal, ua, ip string) {
	if p == nil || p.SessionID == "" || !ids.Valid(p.UserID) || len(p.SessionID) > 200 {
		return
	}
	now := a.Now()
	if last, ok := sessionTouch.Load(p.SessionID, now); ok && now.Sub(last) < sessionTouchInterval {
		return
	}
	sessionTouch.Store(p.SessionID, now)
	aal := "aal1"
	if p.MFAVerified {
		aal = "aal2"
	}
	if len(ua) > 400 {
		ua = ua[:400]
	}
	row := ports.Row{"session_id": p.SessionID, "user_id": p.UserID, "aal": aal, "user_agent": ua, "device": deviceOf(ua), "ip_masked": MaskIP(ip),
		"last_seen_at": now, "expires_at": now.Add(30 * 24 * time.Hour)}
	if !p.IssuedAt.IsZero() {
		row["created_at"] = p.IssuedAt
	}
	sys := WithPrincipal(ctx, SystemPrincipal())
	if _, _, err := a.Store.Insert(sys, tables.UserSessions, row, ports.InsertOpts{OnConflict: []string{"session_id"}, Update: []string{"aal", "user_agent", "device", "ip_masked", "last_seen_at", "expires_at"}}); err != nil {
		a.Log.Warn("session touch failed", "err", err)
		sessionTouch.Delete(p.SessionID)
	}
}

func deviceOf(ua string) string {
	l := strings.ToLower(ua)
	switch {
	case strings.Contains(l, "watchman-mobile") || strings.Contains(l, "okhttp") || strings.Contains(l, "expo"):
		return "WatchMAN app"
	case strings.Contains(l, "android"):
		return "Android browser"
	case strings.Contains(l, "iphone") || strings.Contains(l, "ipad"):
		return "iOS browser"
	case strings.Contains(l, "windows"):
		return "Windows browser"
	case strings.Contains(l, "mac os"):
		return "Mac browser"
	case strings.Contains(l, "linux"):
		return "Linux browser"
	}
	return "Unknown device"
}

// ListMySessions is GET /me/sessions.
func (a *App) ListMySessions(ctx context.Context) (map[string]any, error) {
	p := PrincipalFrom(ctx)
	if p == nil || !ids.Valid(p.UserID) {
		return nil, problem.Unauthorized("a user session is required")
	}
	rows, err := a.Store.Find(ctx, tables.UserSessions, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "user_id", Op: ports.OpEq, Val: p.UserID},
		{Col: "revoked_at", Op: ports.OpIsNull}, {Col: "expires_at", Op: ports.OpGt, Val: a.Now()}}, OrderBy: []ports.Order{{Col: "last_seen_at", Desc: true}}, Limit: 50})
	if err != nil {
		return nil, a.StoreErr(err, "sessions")
	}
	items := []map[string]any{}
	for _, r := range rows {
		items = append(items, map[string]any{"id": r.Str("session_id"), "current": r.Str("session_id") == p.SessionID, "device": r["device"], "user_agent": r["user_agent"],
			"ip_masked": r["ip_masked"], "city": nil, "aal": orDefault(r.Str("aal"), "aal1"), "created_at": r["created_at"], "last_seen_at": r["last_seen_at"]})
	}
	return map[string]any{"items": items}, nil
}

// RevokeMySession is DELETE /me/sessions/{id}: revokes one of the caller's sessions.
func (a *App) RevokeMySession(ctx context.Context, sessionID string) error {
	p := PrincipalFrom(ctx)
	if p == nil || !ids.Valid(p.UserID) {
		return problem.Unauthorized("a user session is required")
	}
	rows, err := a.Store.Find(ctx, tables.UserSessions, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "session_id", Op: ports.OpEq, Val: sessionID},
		{Col: "user_id", Op: ports.OpEq, Val: p.UserID}}, Limit: 1})
	if err != nil {
		return a.StoreErr(err, "session")
	}
	if len(rows) == 0 {
		return problem.NotFound("session")
	}
	if rows[0]["revoked_at"] != nil {
		return nil
	}
	return a.Store.Tx(ctx, func(ctx context.Context) error {
		if _, err := a.Store.Update(ctx, tables.UserSessions, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "session_id", Op: ports.OpEq, Val: sessionID}}},
			ports.Row{"revoked_at": a.Now(), "revoked_by": p.UserID}); err != nil {
			return a.StoreErr(err, "session")
		}
		sessionTouch.Delete(sessionID)
		return a.RevokeToken(ctx, sessionID, a.Now().Add(7*24*time.Hour), "session_revoked")
	})
}

// UpdateMe is PATCH /me (own profile only).
func (a *App) UpdateMe(ctx context.Context, r Req) (map[string]any, error) {
	p := PrincipalFrom(ctx)
	if p == nil || !ids.Valid(p.UserID) {
		return nil, problem.Unauthorized("a user session is required")
	}
	set := ports.Row{}
	if r.Has("display_name") {
		set["full_name"] = r.Str("display_name")
	}
	if r.Has("locale") {
		set["locale"] = r.Str("locale")
	}
	if r.Has("timezone") {
		tz := r.Str("timezone")
		if _, err := time.LoadLocation(tz); err != nil || tz == "" {
			return nil, problem.Validation("timezone", "timezone must be an IANA zone such as Asia/Kolkata")
		}
		set["timezone"] = tz
	}
	if r.Has("whatsapp_opted_out") {
		if r.Bool("whatsapp_opted_out", false) {
			set["whatsapp_opted_out_at"] = a.Now()
		} else {
			set["whatsapp_opted_out_at"] = nil
		}
	}
	if len(set) > 0 {
		err := a.Store.Tx(ctx, func(ctx context.Context) error {
			rows, err := a.Store.Update(ctx, tables.Profiles, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: p.UserID}}}, set)
			if err != nil {
				return a.StoreErr(err, "profile")
			}
			if len(rows) == 0 {
				return problem.NotFound("profile")
			}
			return a.Audit(ctx, AuditEntry{Action: "profile.update", ResourceType: "profiles", ResourceID: p.UserID, Details: map[string]any{"fields": keys(set)}})
		})
		if err != nil {
			return nil, err
		}
	}
	return a.Me(ctx)
}

// ---------------------------------------------------------------------------
// customer status page + /me banners

var statusComponents = []struct{ key, en, ta string }{
	{"gateway", "Web & mobile app", "இணையம் & மொபைல் செயலி"},
	{"stream-gateway", "Live video & recordings", "நேரலை வீடியோ & பதிவுகள்"},
	{"vision-worker", "Video analytics", "வீடியோ பகுப்பாய்வு"},
	{"notifier", "WhatsApp & push alerts", "WhatsApp & அறிவிப்புகள்"},
	{"ai-brain", "AI assistant & verification", "AI உதவியாளர் & சரிபார்ப்பு"},
}

var statusRank = map[string]int{"operational": 0, "maintenance": 1, "degraded": 2, "partial_outage": 3, "major_outage": 4}

// PlatformStatus is GET /status (any signed-in user).
func (a *App) PlatformStatus(ctx context.Context) (map[string]any, error) {
	p := PrincipalFrom(ctx)
	if p == nil {
		return nil, problem.Unauthorized("authentication required")
	}
	now := a.Now()
	sys := WithPrincipal(ctx, SystemPrincipal())
	health := a.Health.Snapshot(now)
	incRows, err := a.Store.Find(sys, tables.StatusIncidents, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "started_at", Op: ports.OpGte, Val: now.Add(-14 * 24 * time.Hour)}},
		OrderBy: []ports.Order{{Col: "started_at", Desc: true}}, Limit: 20})
	if err != nil {
		return nil, a.StoreErr(err, "status incidents")
	}
	impacted := map[string]string{}
	incidents := []map[string]any{}
	for _, r := range incRows {
		upd := []any{}
		for _, u := range toAnySlice(r["updates"]) {
			if m, ok := u.(map[string]any); ok && m["at"] != nil && m["body"] != nil {
				upd = append(upd, map[string]any{"at": m["at"], "body": m["body"]})
			}
		}
		incidents = append(incidents, map[string]any{"id": r.Str("id"), "title": r["title"], "status": r.Str("status"), "impact": r.Str("impact"),
			"started_at": r["started_at"], "resolved_at": r["resolved_at"], "updates": upd})
		if r["resolved_at"] == nil {
			for _, c := range r.Strings("components") {
				if statusRank[r.Str("impact")] > statusRank[impacted[c]] {
					impacted[c] = r.Str("impact")
				}
			}
		}
	}
	overall := "operational"
	comps := []map[string]any{}
	for _, c := range statusComponents {
		st := "operational"
		if h, ok := health[c.key]; ok {
			switch fmt.Sprint(h["status"]) {
			case "down":
				st = "major_outage"
			case "degraded":
				st = "degraded"
			}
		}
		if imp := impacted[c.key]; statusRank[imp] > statusRank[st] {
			st = imp
		}
		if statusRank[st] > statusRank[overall] {
			overall = st
		}
		comps = append(comps, map[string]any{"key": c.key, "name": i18n(c.en, c.ta), "status": st})
	}
	maint, err := a.maintenanceFor(ctx, p, now, now.Add(14*24*time.Hour))
	if err != nil {
		return nil, err
	}
	for _, m := range maint {
		if m["active"] == true && overall == "operational" {
			overall = "maintenance"
		}
		delete(m, "active")
	}
	return map[string]any{"status": overall, "updated_at": now, "components": comps, "incidents": incidents, "maintenance": maint}, nil
}

// principalTenants lists the tenants the principal belongs to.
func principalTenants(p *domain.Principal) []string {
	set := map[string]bool{}
	for _, g := range p.Grants {
		switch {
		case g.TenantID != "":
			set[g.TenantID] = true
		case g.SiteID != "" && p.SiteTenant[g.SiteID] != "":
			set[p.SiteTenant[g.SiteID]] = true
		case g.DealerID != "":
			for _, t := range p.DealerTenants[g.DealerID] {
				set[t] = true
			}
		}
	}
	if p.APIKeyTenant != "" {
		set[p.APIKeyTenant] = true
	}
	return sortedKeys(set)
}

// maintenanceFor lists maintenance windows of the caller's tenants overlapping [from, to).
func (a *App) maintenanceFor(ctx context.Context, p *domain.Principal, from, to time.Time) ([]map[string]any, error) {
	tenants := principalTenants(p)
	out := []map[string]any{}
	if len(tenants) == 0 {
		return out, nil
	}
	rows, err := a.Store.Find(ctx, tables.MaintenanceWindows, ports.Query{TenantIDs: tenants, Filters: []ports.Filter{{Col: "cancelled_at", Op: ports.OpIsNull},
		{Col: "ends_at", Op: ports.OpGt, Val: from}, {Col: "starts_at", Op: ports.OpLt, Val: to}}, OrderBy: []ports.Order{{Col: "starts_at"}}, Limit: 50})
	if err != nil {
		return nil, a.StoreErr(err, "maintenance windows")
	}
	now := a.Now()
	for _, r := range rows {
		scope := "tenant"
		if r.Str("site_id") != "" {
			scope = "site"
		}
		st, en := r.Time("starts_at"), r.Time("ends_at")
		out = append(out, map[string]any{"id": r.Str("id"), "tenant_id": r.Str("tenant_id"), "site_id": r["site_id"], "camera_id": r["camera_id"], "starts_at": r["starts_at"],
			"ends_at": r["ends_at"], "reason": r.Str("reason"), "scope": scope, "active": st != nil && en != nil && !now.Before(*st) && now.Before(*en)})
	}
	return out, nil
}

// BillingState maps a tenant status to the banner state of /me.
func BillingState(status string) string {
	switch status {
	case "grace", "read_only", "paused":
		return status
	case "cancelled":
		return "paused"
	}
	return "active"
}

// meBanners adds billing state, active maintenance windows and active
// emergencies of the caller's tenants to the /me document (contract v1.2).
func (a *App) meBanners(ctx context.Context, p *domain.Principal, out map[string]any, tenants []map[string]any) error {
	now := a.Now()
	tids := principalTenants(p)
	billing := map[string]ports.Row{}
	if len(tids) > 0 {
		rows, err := a.Store.Find(ctx, tables.Tenants, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpIn, Val: tids}}, Limit: len(tids)})
		if err != nil {
			return a.StoreErr(err, "tenants")
		}
		for _, r := range rows {
			billing[r.Str("id")] = r
		}
	}
	for _, t := range tenants {
		r := billing[fmt.Sprint(t["id"])]
		if r == nil {
			continue
		}
		t["billing_state"] = BillingState(r.Str("status"))
		t["grace_until"], t["read_only_since"], t["paused_since"] = r["grace_until"], r["read_only_since"], r["paused_since"]
	}
	maint, err := a.maintenanceFor(ctx, p, now, now.Add(time.Second))
	if err != nil {
		return err
	}
	for _, m := range maint {
		delete(m, "active")
	}
	out["active_maintenance"] = maint
	ems := []map[string]any{}
	if len(tids) > 0 {
		rows, err := a.Store.Find(ctx, tables.EmergencyStates, ports.Query{TenantIDs: tids, Filters: []ports.Filter{{Col: "ended_at", Op: ports.OpIsNull},
			{Col: "expires_at", Op: ports.OpGt, Val: now}}, OrderBy: []ports.Order{{Col: "started_at", Desc: true}}, Limit: 50})
		if err != nil {
			return a.StoreErr(err, "emergencies")
		}
		for _, r := range rows {
			ems = append(ems, map[string]any{"id": r.Str("id"), "tenant_id": r["tenant_id"], "site_id": r["site_id"], "camera_id": r["camera_id"], "scope": r.Str("scope"),
				"action": r.Str("action"), "started_at": r["started_at"], "expires_at": r["expires_at"], "is_drill": r.Bool("is_drill")})
		}
	}
	out["active_emergencies"] = ems
	worst := "active"
	rank := map[string]int{"active": 0, "grace": 1, "read_only": 2, "paused": 3}
	for _, r := range billing {
		if s := BillingState(r.Str("status")); rank[s] > rank[worst] {
			worst = s
		}
	}
	out["billing_state"] = worst
	return nil
}

// ---------------------------------------------------------------------------
// organisation

// FaceRejectionReasons is the single list of photo rejection reasons
// (contracts/schemas/face.enrol.result.json $defs.rejection_reason; checked by
// TestFaceReasonsMatchContract). The upload pre-check gives too_large,
// unsupported_type and low_quality; vision-worker gives the others.
var FaceRejectionReasons = []string{"no_face", "multiple_faces", "face_too_small", "low_confidence", "blurry", "low_quality", "too_large", "unsupported_type", "photo_missing"}

// FaceEnrolJobErrors are the job-level failure reasons (face.enrol.result.json properties.error).
var FaceEnrolJobErrors = []string{"consent_inactive", "no_usable_face", "face_models_unavailable", "encryption_key_unavailable", "photo_download_failed"}

// legacyFaceReasons maps reasons stored by vision-worker before contract v1.2.2.
var legacyFaceReasons = map[string]string{"photo_too_large": "too_large", "not_an_image": "unsupported_type", "invalid_key": "photo_missing"}

// normalizeFaceReason passes a contract reason through and maps anything else
// (legacy or unknown) to the closest contract value, never inventing one.
func normalizeFaceReason(r string) string {
	if slices.Contains(FaceRejectionReasons, r) {
		return r
	}
	if v, ok := legacyFaceReasons[r]; ok {
		return v
	}
	return "low_quality"
}

// faceKeyIndex turns a stored photo key ("<tenant>/face-enrolment/<job>/3.jpg"
// or "3.jpg") back into its upload index (-1 when it is not one of ours).
func faceKeyIndex(key string) int {
	base := key[strings.LastIndex(key, "/")+1:]
	stem, _, _ := strings.Cut(base, ".")
	n, err := strconv.Atoi(stem)
	if err != nil || n < 0 || n > 4 {
		return -1
	}
	return n
}

// FaceEnrolmentJob is GET /staff/{id}/face-templates/jobs/{job_id}: the job
// outcome with the worker's per-photo reasons (by upload index).
func (a *App) FaceEnrolmentJob(ctx context.Context, r Req) (map[string]any, error) {
	staff, err := a.rowFor(ctx, tables.Staff, r.SubID, domain.PermStaffRead, "staff")
	if err != nil {
		return nil, err
	}
	jobID, err := uuidParam("job_id", r.ID)
	if err != nil {
		return nil, err
	}
	tenantID := staff.Str("tenant_id")
	jobs, err := a.Store.Find(ctx, tables.FaceEnrolmentJobs, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: jobID},
		{Col: "staff_id", Op: ports.OpEq, Val: staff.Str("id")}}, Limit: 1})
	if err != nil {
		return nil, a.StoreErr(err, "face enrolment")
	}
	if len(jobs) == 0 {
		return nil, problem.NotFound("face enrolment job")
	}
	j := jobs[0]
	rejected := []map[string]any{}
	seen := map[int]bool{}
	for _, it := range toAnySlice(j["rejected"]) {
		m, _ := it.(map[string]any)
		if m == nil {
			continue
		}
		idx := -1
		switch v := m["index"].(type) {
		case float64:
			idx = int(v)
		case int64:
			idx = int(v)
		case int:
			idx = v
		}
		if k, ok := m["key"].(string); ok && idx < 0 {
			idx = faceKeyIndex(k)
		}
		reason, _ := m["reason"].(string)
		if idx < 0 || idx > 4 || seen[idx] {
			continue
		}
		seen[idx] = true
		rejected = append(rejected, map[string]any{"index": idx, "reason": normalizeFaceReason(reason)})
	}
	sort.Slice(rejected, func(x, y int) bool { return rejected[x]["index"].(int) < rejected[y]["index"].(int) })
	var jobErr any
	if e := j.Str("error"); e != "" {
		if slices.Contains(FaceEnrolJobErrors, e) {
			jobErr = e
		} else {
			jobErr = "no_usable_face"
		}
	}
	return map[string]any{"staff_id": staff.Str("id"), "job_id": j.Str("id"), "status": j.Str("status"), "accepted": j.Int("accepted"),
		"templates": int64(len(j.Strings("template_ids"))), "rejected": rejected, "error": jobErr, "created_at": j["created_at"], "finished_at": j["finished_at"]}, nil
}

// FacePhoto is one uploaded enrolment photo.
type FacePhoto struct {
	ContentType string
	Data        []byte
}

// EnrolFaceTemplates is POST /staff/{id}/face-templates (consent required).
func (a *App) EnrolFaceTemplates(ctx context.Context, r Req, photos []FacePhoto) (map[string]any, error) {
	staff, err := a.rowFor(ctx, tables.Staff, r.ID, domain.PermFaceTemplateWrite, "staff")
	if err != nil {
		return nil, err
	}
	tenantID := staff.Str("tenant_id")
	if err := a.RequireWritable(ctx, tenantID, domain.PermFaceTemplateWrite); err != nil {
		return nil, err
	}
	if len(photos) == 0 || len(photos) > 5 {
		return nil, problem.Validation("photos", "upload 1 to 5 photos")
	}
	consents, err := a.Store.Find(ctx, tables.StaffConsents, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "staff_id", Op: ports.OpEq, Val: staff.Str("id")},
		{Col: "purpose", Op: ports.OpEq, Val: "face_attendance"}, {Col: "status", Op: ports.OpEq, Val: "granted"}, {Col: "withdrawn_at", Op: ports.OpIsNull}}, Limit: 1})
	if err != nil {
		return nil, a.StoreErr(err, "consent")
	}
	if len(consents) == 0 {
		return nil, problem.Conflict("consent_required", "this staff member has no active face_attendance consent")
	}
	if a.Uploader == nil {
		return nil, problem.Unavailable("storage is not configured", nil)
	}
	jobID := ids.NewV4()
	rejected := []map[string]any{}
	var keysUp []string
	for i, ph := range photos {
		switch {
		case len(ph.Data) > 5<<20:
			rejected = append(rejected, map[string]any{"index": i, "reason": "too_large"})
			continue
		case !bytes.HasPrefix(ph.Data, []byte{0xFF, 0xD8, 0xFF}) && !bytes.HasPrefix(ph.Data, []byte("\x89PNG")):
			rejected = append(rejected, map[string]any{"index": i, "reason": "unsupported_type"})
			continue
		case len(ph.Data) < 2048:
			rejected = append(rejected, map[string]any{"index": i, "reason": "low_quality"})
			continue
		}
		ext, ct := ".jpg", "image/jpeg"
		if bytes.HasPrefix(ph.Data, []byte("\x89PNG")) {
			ext, ct = ".png", "image/png"
		}
		key := fmt.Sprintf("%s/face-enrolment/%s/%d%s", tenantID, jobID, i, ext)
		if err := a.Uploader.Upload(ctx, "imports", key, ct, ph.Data); err != nil {
			return nil, problem.Unavailable("storage unavailable", err)
		}
		keysUp = append(keysUp, key)
	}
	status := "queued"
	if len(keysUp) == 0 {
		status = "failed"
	}
	row := ports.Row{"id": jobID, "tenant_id": tenantID, "site_id": staff["site_id"], "staff_id": staff.Str("id"), "consent_id": consents[0].Str("id"), "status": status,
		"accepted": int64(len(keysUp)), "rejected": toAnyMaps(rejected), "photo_keys": keysUp}
	optUser(row, "created_by", ctx)
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		if _, _, err := a.Store.Insert(ctx, tables.FaceEnrolmentJobs, row, ports.InsertOpts{}); err != nil {
			return a.StoreErr(err, "face enrolment")
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: staff.Str("site_id"), Action: "face_template.enrol", ResourceType: "staff", ResourceID: staff.Str("id"),
			Details: map[string]any{"job_id": jobID, "accepted": len(keysUp), "rejected": len(rejected)}})
	})
	if err != nil {
		return nil, err
	}
	if status == "queued" {
		_ = a.Publish(ctx, "wm.cmd.face.enrol."+tenantID, "face-enrol:"+jobID, map[string]any{"schema_version": 1, "job_id": jobID, "tenant_id": tenantID,
			"staff_id": staff.Str("id"), "consent_id": consents[0].Str("id"), "bucket": "imports", "photo_keys": keysUp, "at": a.Now().UTC()})
	}
	return map[string]any{"staff_id": staff.Str("id"), "job_id": jobID, "status": status, "accepted": len(keysUp), "rejected": rejected}, nil
}

func toAnyMaps(m []map[string]any) []any {
	out := make([]any, 0, len(m))
	for _, x := range m {
		out = append(out, x)
	}
	return out
}

// ChangePlan is POST /subscriptions/{id}/plan-change (dry_run previews).
func (a *App) ChangePlan(ctx context.Context, r Req) (map[string]any, error) {
	sub, err := a.rowFor(ctx, tables.Subscriptions, r.ID, domain.PermTenantsWrite, "subscription")
	if err != nil {
		return nil, err
	}
	tenantID := sub.Str("tenant_id")
	sys := WithPrincipal(ctx, SystemPrincipal())
	planID, err := uuidParam("plan_id", r.Str("plan_id"))
	if err != nil {
		return nil, err
	}
	load := func(id string) (ports.Row, error) {
		rows, err := a.Store.Find(sys, tables.Plans, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: id}}, Limit: 1})
		if err != nil {
			return nil, a.StoreErr(err, "plan")
		}
		if len(rows) == 0 {
			return nil, problem.NotFound("plan")
		}
		return rows[0], nil
	}
	cur, err := load(sub.Str("plan_id"))
	if err != nil {
		return nil, err
	}
	next, err := load(planID)
	if err != nil {
		return nil, err
	}
	if !next.Bool("active") || next.Bool("is_custom") {
		return nil, problem.Validation("plan_id", "this plan cannot be selected")
	}
	if next.Str("id") == cur.Str("id") {
		return nil, problem.Conflict("same_plan", "the subscription is already on this plan")
	}
	effective := orDefault(r.Str("effective"), "next_cycle")
	now := a.Now().UTC()
	qty := sub.Int("quantity")
	if qty <= 0 {
		qty = 1
	}
	monthly := func(p ports.Row) int64 { return p.Int("price_paise") * qty }
	newMonthly := monthly(next)
	var proration int64
	effAt := now
	if pe := sub.Time("current_period_end"); pe != nil {
		effAt = *pe
		if effective == "now" {
			effAt = now
			if ps := sub.Time("current_period_start"); ps != nil && pe.After(*ps) && pe.After(now) {
				remaining := pe.Sub(now).Seconds() / pe.Sub(*ps).Seconds()
				proration = int64(float64(newMonthly-monthly(cur)) * remaining)
			}
		}
	} else if effective == "now" {
		proration = newMonthly - monthly(cur)
	}
	gstBps := next.Int("gst_rate_bps")
	if gstBps == 0 {
		gstBps = 1800
	}
	var gst int64
	if proration > 0 {
		gst = proration * gstBps / 10000
	}
	// downgrades below current usage need WatchMAN approval
	requiresApproval := false
	if max := next.Int("max_cameras"); max > 0 {
		n, err := a.Store.Count(ctx, tables.Cameras, ports.Query{TenantIDs: []string{tenantID}})
		if err != nil {
			return nil, a.StoreErr(err, "cameras")
		}
		requiresApproval = n > max*qty
	}
	out := map[string]any{"subscription_id": sub.Str("id"), "current_plan_id": cur.Str("id"), "plan_id": next.Str("id"), "effective": effective, "effective_at": effAt,
		"proration_paise": proration, "new_monthly_paise": newMonthly, "gst_paise": gst, "status": "preview", "requires_approval": requiresApproval, "ticket_id": nil}
	if r.Bool("dry_run", false) {
		return out, nil
	}
	if err := a.RequireWritable(ctx, tenantID, domain.PermTenantsWrite); err != nil {
		return nil, err
	}
	reqID := ids.NewV4()
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		if requiresApproval {
			t := ports.Row{"id": ids.NewV4(), "tenant_id": tenantID, "subject": "Plan change needs approval", "category": "billing", "channel": "web",
				"description": fmt.Sprintf("Plan change %s → %s exceeds the new plan's camera limit.", cur.Str("code"), next.Str("code"))}
			optUser(t, "opened_by", ctx)
			saved, _, err := a.Store.Insert(ctx, tables.SupportTickets, t, ports.InsertOpts{})
			if err != nil {
				return a.StoreErr(err, "support ticket")
			}
			out["ticket_id"] = saved.Str("id")
		}
		status := "requested"
		row := ports.Row{"id": reqID, "tenant_id": tenantID, "subscription_id": sub.Str("id"), "current_plan_id": cur.Str("id"), "plan_id": next.Str("id"), "effective": effective,
			"effective_at": effAt, "proration_paise": proration, "new_monthly_paise": newMonthly, "gst_paise": gst, "status": status, "requires_approval": requiresApproval, "ticket_id": out["ticket_id"]}
		optUser(row, "requested_by", ctx)
		if _, _, err := a.Store.Insert(ctx, tables.PlanChangeRequests, row, ports.InsertOpts{}); err != nil {
			return a.StoreErr(err, "plan change")
		}
		out["status"] = status
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, Action: "subscription.plan_change_requested", ResourceType: "subscriptions", ResourceID: sub.Str("id"),
			Details: map[string]any{"request_id": reqID, "from": cur.Str("code"), "to": next.Str("code"), "effective": effective, "proration_paise": proration, "requires_approval": requiresApproval}})
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// CreatePaymentLink is POST /invoices/{id}/payment-link (allowed while read-only).
func (a *App) CreatePaymentLink(ctx context.Context, r Req) (map[string]any, error) {
	inv, err := a.rowFor(ctx, tables.Invoices, r.ID, domain.PermBillingRead, "invoice")
	if err != nil {
		return nil, err
	}
	switch inv.Str("status") {
	case "issued", "overdue", "partially_paid":
	default:
		return nil, problem.Conflict("invoice_not_payable", "only issued, unpaid invoices can be paid online")
	}
	due := inv.Int("total_paise") - inv.Int("amount_paid_paise")
	if due <= 0 {
		return nil, problem.Conflict("invoice_paid", "this invoice is already paid")
	}
	tenantID := inv.Str("tenant_id")
	now := a.Now().UTC()
	existing, err := a.Store.Find(ctx, tables.PaymentLinks, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "invoice_id", Op: ports.OpEq, Val: inv.Str("id")},
		{Col: "status", Op: ports.OpEq, Val: "created"}, {Col: "amount_paise", Op: ports.OpEq, Val: due}, {Col: "expires_at", Op: ports.OpGt, Val: now.Add(time.Hour)}}, Limit: 1})
	if err != nil {
		return nil, a.StoreErr(err, "payment link")
	}
	view := func(l ports.Row) map[string]any {
		return map[string]any{"invoice_id": inv.Str("id"), "provider": "razorpay", "link_id": l.Str("link_id"), "url": l.Str("url"), "amount_paise": l.Int("amount_paise"), "expires_at": l["expires_at"]}
	}
	if len(existing) == 1 {
		return view(existing[0]), nil
	}
	if a.Payments == nil {
		return nil, problem.Unavailable("online payments are not configured", nil)
	}
	exp := now.Add(7 * 24 * time.Hour)
	linkID, u, err := a.Payments.CreatePaymentLink(ctx, inv.Str("id"), tenantID, due, "WatchMAN invoice "+inv.Str("number"), exp)
	if err != nil {
		return nil, a.upstreamErr("razorpay", err, "the payment provider rejected the request")
	}
	row := ports.Row{"id": ids.NewV4(), "tenant_id": tenantID, "invoice_id": inv.Str("id"), "provider": "razorpay", "link_id": linkID, "url": u, "amount_paise": due, "status": "created", "expires_at": exp}
	optUser(row, "created_by", ctx)
	var saved ports.Row
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		var err error
		if saved, _, err = a.Store.Insert(ctx, tables.PaymentLinks, row, ports.InsertOpts{}); err != nil {
			return a.StoreErr(err, "payment link")
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, Action: "invoice.payment_link", ResourceType: "invoices", ResourceID: inv.Str("id"), Details: map[string]any{"link_id": linkID, "amount_paise": due}})
	})
	if err != nil {
		return nil, err
	}
	return view(saved), nil
}

// TestIntegration is POST /integrations/{id}/test: a signed test delivery to
// an outbound webhook URL (host checked by netguard and dialled by IP, so DNS
// rebinding cannot reach private networks) or a configuration probe.
func (a *App) TestIntegration(ctx context.Context, r Req) (map[string]any, error) {
	integ, err := a.loadIntegration(ctx, r.ID, domain.PermIntegrationsWrite)
	if err != nil {
		return nil, err
	}
	reqID := ids.NewV4()
	now := a.Now().UTC()
	out := map[string]any{"integration_id": integ.Str("id"), "ok": false, "status_code": nil, "latency_ms": nil, "error": nil, "request_id": reqID, "tested_at": now}
	raw, _ := integ.Map("config")["url"].(string)
	if raw == "" {
		raw, _ = integ.Map("config")["webhook_url"].(string)
	}
	if raw == "" {
		// inbound connectors (CSV, signed webhook in): report configuration health.
		out["ok"] = integ.Str("status") != "error" && integ.Str("status") != "disabled"
		if !out["ok"].(bool) {
			out["error"] = orDefault(integ.Str("last_error"), "integration is "+integ.Str("status"))
		}
	} else {
		code, lat, terr := a.sendTestDelivery(ctx, integ, raw, reqID)
		if code > 0 {
			out["status_code"] = code
		}
		out["latency_ms"] = lat
		if terr != "" {
			out["error"] = terr
		} else {
			out["ok"] = code >= 200 && code < 300
			if !out["ok"].(bool) {
				out["error"] = fmt.Sprintf("endpoint answered HTTP %d", code)
			}
		}
	}
	err = a.Audit(ctx, AuditEntry{TenantID: integ.Str("tenant_id"), SiteID: integ.Str("site_id"), Action: "integration.test", ResourceType: "integrations", ResourceID: integ.Str("id"),
		Details: map[string]any{"request_id": reqID, "ok": out["ok"], "status_code": out["status_code"]}})
	if err != nil {
		return nil, err
	}
	return out, nil
}

func (a *App) sendTestDelivery(ctx context.Context, integ ports.Row, raw, reqID string) (int, int64, string) {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil {
		return 0, 0, "the webhook URL must be an https:// URL without credentials"
	}
	host, port := u.Hostname(), u.Port()
	if port == "" {
		port = "443"
	}
	addr, err := a.netGuard().Resolve(ctx, host)
	if err != nil {
		return 0, 0, "the webhook host is not allowed: " + err.Error()
	}
	body, _ := json.Marshal(map[string]any{"schema_version": 1, "type": "watchman.test", "request_id": reqID, "integration_id": integ.Str("id"), "tenant_id": integ.Str("tenant_id"), "at": a.Now().UTC()})
	m := hmac.New(sha256.New, a.tokenKey("integration-test:"+integ.Str("id")))
	m.Write(body)
	dialAddr := net.JoinHostPort(netip.Addr.String(addr), port)
	tr := &http.Transport{Proxy: nil, DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{Timeout: 5 * time.Second}).DialContext(ctx, network, dialAddr)
	}, TLSHandshakeTimeout: 5 * time.Second, ResponseHeaderTimeout: 8 * time.Second}
	defer tr.CloseIdleConnections()
	cl := &http.Client{Transport: tr, Timeout: 10 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, u.String(), bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "WatchMAN-Webhook/1.2")
	req.Header.Set("X-WM-Test", "true")
	req.Header.Set("X-WM-Request-Id", reqID)
	req.Header.Set("X-WM-Signature", "sha256="+hex.EncodeToString(m.Sum(nil)))
	start := time.Now()
	resp, err := cl.Do(req)
	lat := time.Since(start).Milliseconds()
	if err != nil {
		return 0, lat, "delivery failed: could not connect"
	}
	_ = resp.Body.Close()
	return resp.StatusCode, lat, ""
}

// ---------------------------------------------------------------------------
// super-admin

// ListDLQ is GET /admin/dlq (redacted samples).
func (a *App) ListDLQ(ctx context.Context) (map[string]any, error) {
	if err := a.Require(ctx, domain.PermSystemAdmin, domain.Global()); err != nil {
		return nil, err
	}
	insp, ok := a.DLQ.(ports.DLQInspector)
	if !ok || insp == nil {
		return map[string]any{"at": a.Now(), "total": 0, "subjects": []any{}}, nil
	}
	subs, total, err := insp.InspectDLQ(ctx, 3)
	if err != nil {
		return nil, problem.Unavailable("NATS unavailable", err)
	}
	out := []map[string]any{}
	for _, s := range subs {
		samples := []map[string]any{}
		for _, m := range s.Samples {
			var tenant any
			if ids.Valid(m.TenantID) {
				tenant = m.TenantID
			}
			samples = append(samples, map[string]any{"seq": m.Seq, "received_at": m.ReceivedAt, "attempts": m.Attempts, "error": nilIfEmpty(m.Error), "tenant_id": tenant, "preview": m.Preview})
		}
		out = append(out, map[string]any{"subject": s.Subject, "origin": s.Origin, "count": s.Count, "oldest_at": s.OldestAt, "newest_at": s.NewestAt, "last_error": nilIfEmpty(s.LastError), "samples": samples})
	}
	return map[string]any{"at": a.Now(), "total": total, "subjects": out}, nil
}

// StreamFleet is GET /admin/stream-fleet.
func (a *App) StreamFleet(ctx context.Context) (map[string]any, error) {
	if err := a.Require(ctx, domain.PermSystemAdmin, domain.Global()); err != nil {
		return nil, err
	}
	sys := WithPrincipal(ctx, SystemPrincipal())
	totals := map[string]any{"cameras": int64(0), "online": int64(0), "degraded": int64(0), "offline": int64(0)}
	for _, st := range []string{"online", "degraded"} {
		n, err := a.Store.Count(sys, tables.Cameras, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "status", Op: ports.OpEq, Val: st}}})
		if err != nil {
			return nil, a.StoreErr(err, "cameras")
		}
		totals[st] = n
	}
	all, err := a.Store.Count(sys, tables.Cameras, ports.Query{AllTenants: true})
	if err != nil {
		return nil, a.StoreErr(err, "cameras")
	}
	totals["cameras"], totals["offline"] = all, all-totals["online"].(int64)-totals["degraded"].(int64)
	shards := []map[string]any{}
	if a.Streams != nil {
		fleet, err := a.Streams.Fleet(ctx)
		if err != nil {
			a.Metrics.Upstream.WithLabelValues("stream_fleet", "error").Inc()
		}
		shards = fleet
	}
	return map[string]any{"at": a.Now(), "shards": shards, "totals": totals}, nil
}

// WhatsAppTemplates is GET /admin/whatsapp/templates: catalogue templates
// with 24 h delivery health from alert_deliveries (Meta quality comes from
// the notifier's health report when present).
func (a *App) WhatsAppTemplates(ctx context.Context) (map[string]any, error) {
	if err := a.Require(ctx, domain.PermSystemAdmin, domain.Global()); err != nil {
		return nil, err
	}
	sys := WithPrincipal(ctx, SystemPrincipal())
	now := a.Now()
	rows, err := a.Store.Find(sys, tables.AlertDeliveries, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "at", Op: ports.OpGte, Val: now.Add(-24 * time.Hour)},
		{Col: "channel", Op: ports.OpEq, Val: "whatsapp"}}, Limit: analyticsMaxRows})
	if err != nil {
		return nil, a.StoreErr(err, "deliveries")
	}
	type acc struct{ sent, failed, delivered, read int64 }
	by := map[string]*acc{}
	for _, d := range rows {
		k := d.Str("template")
		if k == "" {
			k = "wm_alert_v1"
		}
		x := by[k]
		if x == nil {
			x = &acc{}
			by[k] = x
		}
		x.sent++
		switch d.Str("status") {
		case "failed":
			x.failed++
		case "delivered":
			x.delivered++
		case "read":
			x.delivered++
			x.read++
		}
	}
	names := map[string]bool{}
	for k := range by {
		names[k] = true
	}
	for _, k := range knownWhatsAppTemplates {
		names[k] = true
	}
	tpls := []map[string]any{}
	for _, n := range sortedKeys(names) {
		x := by[n]
		if x == nil {
			x = &acc{}
		}
		q := "unknown"
		if x.sent >= 20 {
			switch fr := float64(x.failed) / float64(x.sent); {
			case fr < 0.02:
				q = "high"
			case fr < 0.1:
				q = "medium"
			default:
				q = "low"
			}
		}
		tpls = append(tpls, map[string]any{"name": n, "language": "en,ta", "category": "utility", "status": "approved", "quality": q, "sent_24h": x.sent, "failed_24h": x.failed,
			"delivered_rate": ratio(x.delivered, x.sent), "read_rate": ratio(x.read, x.sent), "last_rejection_reason": nil, "updated_at": nil})
	}
	phones := []map[string]any{}
	if h, ok := a.Health.Snapshot(now)["notifier"]; ok {
		if list, ok := h["phone_numbers"].([]any); ok {
			for _, p := range list {
				if m, ok := p.(map[string]any); ok {
					id := fmt.Sprint(m["phone_number_id"])
					last4 := fmt.Sprint(m["display_last4"])
					if len(last4) > 4 {
						last4 = last4[len(last4)-4:]
					}
					qr := fmt.Sprint(m["quality_rating"])
					if qr != "GREEN" && qr != "YELLOW" && qr != "RED" {
						qr = "UNKNOWN"
					}
					phones = append(phones, map[string]any{"phone_number_id": id, "display_last4": last4, "quality_rating": qr, "messaging_limit": m["messaging_limit"]})
				}
			}
		}
	}
	return map[string]any{"at": now, "phone_numbers": phones, "templates": tpls}, nil
}

func modelView(r ports.Row) map[string]any {
	m := r.Map("metrics")
	if m == nil {
		m = map[string]any{}
	}
	return map[string]any{"id": r.Str("id"), "task": r.Str("task"), "name": r.Str("name"), "version": r.Str("version"), "stage": r.Str("stage"), "canary_percent": r.Int("canary_percent"),
		"tenant_ids": strsOrEmpty(r["tenant_ids"]), "pinned": r.Bool("pinned"), "created_at": r["created_at"], "promoted_at": r["promoted_at"],
		"metrics": map[string]any{"precision": m["precision"], "recall": m["recall"], "false_alarm_rate": m["false_alarm_rate"], "eval_set": m["eval_set"]}}
}

// knownWhatsAppTemplates are the Meta templates of notifier.md §5 (v1 + v2).
var knownWhatsAppTemplates = []string{"wm_alert_v1", "wm_alert_text_v1", "wm_notice_v1", "wm_alert_v2", "wm_alert_text_v2", "wm_alert_video_v1", "wm_clip_v1",
	"wm_clip_link_v1", "wm_incident_update_v1", "wm_report_v1", "wm_duty_check_v1", "wm_duty_missed_v1", "wm_closing_check_v1", "wm_confirm_v1"}

// ListModels is GET /admin/models.
func (a *App) ListModels(ctx context.Context) (map[string]any, error) {
	if err := a.Require(ctx, domain.PermSystemAdmin, domain.Global()); err != nil {
		return nil, err
	}
	rows, err := a.Store.Find(ctx, tables.ModelVersions, ports.Query{AllTenants: true, OrderBy: []ports.Order{{Col: "task"}, {Col: "created_at", Desc: true}}, Limit: 500})
	if err != nil {
		return nil, a.StoreErr(err, "models")
	}
	items := []map[string]any{}
	for _, r := range rows {
		items = append(items, modelView(r))
	}
	return map[string]any{"items": items}, nil
}

// RolloutModel is POST /admin/models/{id}/rollout (audited; config.changed kind "models").
func (a *App) RolloutModel(ctx context.Context, r Req) (map[string]any, error) {
	if err := a.Require(ctx, domain.PermSystemAdmin, domain.Global()); err != nil {
		return nil, err
	}
	var out ports.Row
	err := a.Store.Tx(ctx, func(ctx context.Context) error {
		rows, err := a.Store.Find(ctx, tables.ModelVersions, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: r.ID}}, Limit: 1, ForUpdate: true})
		if err != nil {
			return a.StoreErr(err, "model")
		}
		if len(rows) == 0 {
			return problem.NotFound("model")
		}
		cur := rows[0]
		stage := r.Str("stage")
		set := ports.Row{"previous_stage": cur.Str("stage")}
		switch stage {
		case "rollback":
			prev := cur.Str("previous_stage")
			if prev == "" || prev == cur.Str("stage") {
				return problem.Conflict("no_previous_stage", "this model has no earlier stage to roll back to")
			}
			set["stage"], set["canary_percent"] = prev, int64(0)
		case "canary":
			pct := r.Int("canary_percent", 0)
			tids := r.Strs("tenant_ids")
			if pct <= 0 && len(tids) == 0 {
				return problem.Validation("canary_percent", "a canary needs canary_percent > 0 or tenant_ids")
			}
			set["stage"], set["canary_percent"], set["tenant_ids"] = "canary", pct, strsOrEmpty(tids)
		case "ga":
			set["stage"], set["canary_percent"], set["promoted_at"] = "ga", int64(100), a.Now()
			if _, err := a.Store.Update(ctx, tables.ModelVersions, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "task", Op: ports.OpEq, Val: cur.Str("task")},
				{Col: "stage", Op: ports.OpEq, Val: "ga"}, {Col: "id", Op: ports.OpNeq, Val: cur.Str("id")}}}, ports.Row{"stage": "retired", "previous_stage": "ga"}); err != nil {
				return a.StoreErr(err, "model")
			}
		default:
			set["stage"], set["canary_percent"] = stage, int64(0)
		}
		upd, err := a.Store.Update(ctx, tables.ModelVersions, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: cur.Str("id")}}}, set)
		if err != nil {
			return a.StoreErr(err, "model")
		}
		out = upd[0]
		return a.Audit(ctx, AuditEntry{Action: "model.rollout", ResourceType: "model_versions", ResourceID: cur.Str("id"),
			Details: map[string]any{"from": cur.Str("stage"), "to": out.Str("stage"), "canary_percent": out.Int("canary_percent"), "reason": r.Str("reason")}})
	})
	if err != nil {
		return nil, err
	}
	_ = a.Publish(ctx, "wm.cmd.config.changed.global", "", map[string]any{"schema_version": 1, "tenant_id": PlatformTenantID, "scope": "platform", "kind": "models",
		"entity_id": out.Str("id"), "version": a.Now().Unix(), "op": "upsert", "at": a.Now().UTC()})
	return modelView(out), nil
}

// ListInventory is GET /inventory (dealer stock; dealer:read at dealer scope or survey:read).
func (a *App) ListInventory(ctx context.Context, r Req) (map[string]any, error) {
	p := PrincipalFrom(ctx)
	if p == nil {
		return nil, problem.Unauthorized("authentication required")
	}
	now := a.Now()
	q := ports.Query{AllTenants: true, OrderBy: []ports.Order{{Col: "updated_at", Desc: true}}, Limit: 500}
	global := p.Can(domain.PermDealersRead, domain.Global(), now) || p.Can(domain.PermSurveyRead, domain.Global(), now)
	if !global {
		var dealers []string
		for _, perm := range []string{domain.PermDealersRead, domain.PermSurveyRead} {
			ids, all := p.DealerIDs(perm, now)
			if all {
				global = true
			}
			dealers = append(dealers, ids...)
		}
		if !global {
			if len(dealers) == 0 {
				return nil, problem.Forbidden("missing permission dealer:read")
			}
			q.Filters = append(q.Filters, ports.Filter{Col: "dealer_id", Op: ports.OpIn, Val: dealers})
		}
	}
	if d := r.Q["dealer_id"]; d != "" {
		if !ids.Valid(d) {
			return nil, problem.Validation("dealer_id", "dealer_id must be a UUID")
		}
		q.Filters = append(q.Filters, ports.Filter{Col: "dealer_id", Op: ports.OpEq, Val: d})
	}
	q.Filters = append(q.Filters, optFilters(r, "status", "kind")...)
	rows, err := a.Store.Find(WithPrincipal(ctx, SystemPrincipal()), tables.InventoryItems, q)
	if err != nil {
		return nil, a.StoreErr(err, "inventory")
	}
	items := []map[string]any{}
	for _, it := range rows {
		items = append(items, map[string]any{"id": it.Str("id"), "sku": it.Str("sku"), "name": it.Str("name"), "kind": it.Str("kind"), "serial": it["serial"], "status": it.Str("status"),
			"dealer_id": it["dealer_id"], "technician_id": it["technician_id"], "site_id": it["site_id"], "tenant_id": it["tenant_id"], "updated_at": it["updated_at"]})
	}
	return map[string]any{"items": items}, nil
}
