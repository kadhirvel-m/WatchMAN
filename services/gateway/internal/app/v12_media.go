package app

// UI v2 live video + recorded playback and BL-35 live share links. The gateway
// authorises the caller, asks the owning stream-gateway shard for a session
// (internal bearer, X-WM-Tenant-Id), records it in media_sessions (audit) and
// rewrites the shard-relative media URL to the gateway's public /media proxy.
// The media token itself is minted by stream-gateway: HMAC over tenant +
// camera + expiry, short-lived and renewable; the DVR address never leaves the
// backend.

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

const (
	liveDefaultSeconds = 300
	playbackMax        = 2 * time.Hour
	recordingsMax      = 7 * 24 * time.Hour
)

// mediaURL maps a shard media URL (/v1/media/{camera}/{token}/...) to the public proxy.
func (a *App) mediaURL(u string) string {
	i := strings.Index(u, "/v1/media/")
	if i < 0 {
		return ""
	}
	return a.publicURL("/media/" + u[i+len("/v1/media/"):])
}

func (a *App) mediaURLAny(v any) any {
	s, _ := v.(string)
	if s == "" {
		return nil
	}
	if m := a.mediaURL(s); m != "" {
		return m
	}
	return nil
}

func (a *App) needStreams() error {
	if a.Streams == nil {
		return problem.Unavailable("stream-gateway media API is not configured", nil)
	}
	return nil
}

// CreateLiveSession starts a browser live view (POST /cameras/{id}/live-sessions; camera:live_view, audited).
func (a *App) CreateLiveSession(ctx context.Context, r Req) (map[string]any, error) {
	cam, err := a.cameraFor(ctx, r.ID, domain.PermLiveView)
	if err != nil {
		return nil, err
	}
	if err := a.needStreams(); err != nil {
		return nil, err
	}
	mode := orDefault(r.Str("mode"), "auto")
	quality := orDefault(r.Str("quality"), "sub")
	maxS := r.Int("max_seconds", liveDefaultSeconds)
	return a.openLive(ctx, cam, mode, quality, maxS, userID(ctx), "live_view", "", "")
}

func (a *App) openLive(ctx context.Context, cam ports.Row, mode, quality string, maxS int64, viewer, purpose, shareID, ipMasked string) (map[string]any, error) {
	body := map[string]any{"mode": mode, "quality": quality, "max_seconds": maxS, "purpose": purpose}
	if viewer != "" {
		body["viewer_ref"] = viewer
	}
	v, err := a.Streams.CreateLiveSession(ctx, cam.Str("tenant_id"), cam.Str("id"), body)
	if err != nil {
		return nil, a.upstreamErr("stream_gateway_live", err, "the camera is not streaming right now (offline, disabled, or the configuration change is still being applied)")
	}
	a.Metrics.Upstream.WithLabelValues("stream_gateway_live", "ok").Inc()
	sid, _ := v["session_id"].(string)
	if !ids.Valid(sid) {
		sid = ids.NewV4()
	}
	gotMode, _ := v["mode"].(string)
	if gotMode == "" {
		gotMode = "hls"
	}
	if mode == "webrtc" && gotMode == "hls" {
		gotMode = "hls" // WHEP is served as low-latency HLS by stream-gateway
	}
	expires := a.Now().Add(time.Duration(maxS) * time.Second).UTC()
	if s, _ := v["session_expires_at"].(string); s != "" {
		if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
			expires = t.UTC()
		}
	}
	fb, _ := v["fallback"].(map[string]any)
	fallback := map[string]any{"snapshot_url": a.mediaURLAny(v["snapshot_url"]), "refresh_seconds": int64(2), "reason": nil}
	if fb != nil {
		if u := a.mediaURLAny(fb["snapshot_url"]); u != nil {
			fallback["snapshot_url"] = u
		}
		if n := toF(fb["refresh_seconds"]); n > 0 {
			fallback["refresh_seconds"] = int64(n)
		}
		if rs, _ := fb["reason"].(string); rs != "" {
			switch rs {
			case "browser_unsupported", "bandwidth", "camera_offline", "max_viewers":
				fallback["reason"] = rs
			default:
				fallback["reason"] = "camera_offline"
			}
		}
	}
	q := orDefault(strOf(v["quality"]), quality)
	if q != "main" {
		q = "sub"
	}
	row := ports.Row{"id": sid, "tenant_id": cam.Str("tenant_id"), "site_id": cam.Str("site_id"), "camera_id": cam.Str("id"), "kind": "live",
		"mode": dbMode(gotMode), "quality": q, "upstream_session_id": sid, "expires_at": expires}
	if purpose == "share_link" {
		row["kind"] = "share"
		row["live_share_id"] = shareID
		row["viewer_ip_masked"] = ipMasked
	} else if ids.Valid(viewer) {
		row["user_id"] = viewer
	}
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		if _, _, err := a.Store.Insert(ctx, tables.MediaSessions, row, ports.InsertOpts{OnConflict: []string{"id"}, DoNothing: true}); err != nil {
			return a.StoreErr(err, "media session")
		}
		return a.Audit(ctx, AuditEntry{TenantID: cam.Str("tenant_id"), SiteID: cam.Str("site_id"), Action: "camera.live_view", ResourceType: "cameras", ResourceID: cam.Str("id"),
			Details: map[string]any{"session_id": sid, "mode": gotMode, "quality": q, "purpose": purpose, "live_share_id": shareID}})
	})
	if err != nil {
		return nil, err
	}
	ttl := int64(toF(v["ttl_seconds"]))
	if ttl <= 0 {
		ttl = 60
	}
	tokExp := a.Now().Add(time.Duration(ttl) * time.Second).UTC()
	if s, _ := v["expires_at"].(string); s != "" {
		if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
			tokExp = t.UTC()
		}
	}
	url := a.mediaURLAny(v["url"])
	if url == nil {
		url = fallback["snapshot_url"]
		gotMode = "snapshot"
	}
	started := a.Now().UTC()
	if s, _ := v["started_at"].(string); s != "" {
		if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
			started = t.UTC()
		}
	}
	if gotMode != "webrtc" && gotMode != "hls" && gotMode != "mjpeg" && gotMode != "snapshot" {
		gotMode = "hls"
	}
	return map[string]any{"session_id": sid, "camera_id": cam.Str("id"), "mode": gotMode, "quality": q, "url": orDefault(strOf(url), ""),
		"ice_servers": []any{}, "expires_at": tokExp, "ttl_seconds": ttl, "max_seconds": maxS, "started_at": started,
		"viewers": int64(toF(v["viewers"])), "fallback": fallback}, nil
}

func dbMode(m string) string {
	switch m {
	case "webrtc", "hls", "mjpeg", "snapshot", "mp4":
		return m
	}
	return "hls"
}

func strOf(v any) string { s, _ := v.(string); return s }

// EndLiveSession closes a live session early (DELETE /cameras/{id}/live-sessions/{session_id}).
func (a *App) EndLiveSession(ctx context.Context, r Req) error {
	cam, err := a.cameraFor(ctx, r.ID, domain.PermLiveView)
	if err != nil {
		return err
	}
	sid, err := ids.Normalize(r.SubID)
	if err != nil {
		return problem.NotFound("live session")
	}
	rows, err := a.Store.Find(ctx, tables.MediaSessions, ports.Query{TenantIDs: []string{cam.Str("tenant_id")}, Filters: []ports.Filter{
		{Col: "id", Op: ports.OpEq, Val: sid}, {Col: "camera_id", Op: ports.OpEq, Val: cam.Str("id")}}, Limit: 1})
	if err != nil {
		return a.StoreErr(err, "live session")
	}
	if len(rows) == 0 {
		return problem.NotFound("live session")
	}
	s := rows[0]
	if p := PrincipalFrom(ctx); s.Str("user_id") != "" && s.Str("user_id") != p.UserID && !a.can(ctx, domain.PermCamerasWrite, cam.Str("tenant_id")) {
		return problem.NotFound("live session")
	}
	if a.Streams != nil {
		if err := a.Streams.CloseLiveSession(ctx, cam.Str("tenant_id"), cam.Str("id"), orDefault(s.Str("upstream_session_id"), sid)); err != nil && !isUpstreamNotFound(err) {
			a.Metrics.Upstream.WithLabelValues("stream_gateway_live_close", "error").Inc()
			a.Log.WarnContext(ctx, "live session close failed upstream", "camera_id", cam.Str("id"), "err", err)
		}
	}
	if s["ended_at"] != nil {
		return nil
	}
	return a.Store.Tx(ctx, func(ctx context.Context) error {
		if _, err := a.Store.Update(ctx, tables.MediaSessions, ports.Query{TenantIDs: []string{cam.Str("tenant_id")}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: sid}}},
			ports.Row{"ended_at": a.Now()}); err != nil {
			return a.StoreErr(err, "live session")
		}
		return a.Audit(ctx, AuditEntry{TenantID: cam.Str("tenant_id"), SiteID: cam.Str("site_id"), Action: "camera.live_view_ended", ResourceType: "cameras", ResourceID: cam.Str("id"),
			Details: map[string]any{"session_id": sid}})
	})
}

func isUpstreamNotFound(err error) bool { return err == ports.ErrUpstreamNotFound }

func (a *App) tenantRetentionDays(ctx context.Context, tenantID string) int64 {
	if v, _, err := a.retentionView(WithPrincipal(ctx, SystemPrincipal()), tenantID); err == nil {
		if d, ok := v["retention_days"].(int64); ok && d > 0 {
			return d
		}
	}
	return 30
}

// CameraRecordings lists recorded segments, gaps and event markers (GET /cameras/{id}/recordings; clip:read).
func (a *App) CameraRecordings(ctx context.Context, r Req) (map[string]any, error) {
	cam, err := a.cameraFor(ctx, r.ID, domain.PermClipsRead)
	if err != nil {
		return nil, err
	}
	from, to, err := a.parseRange(r.Q["from"], r.Q["to"], 24*time.Hour, recordingsMax)
	if err != nil {
		return nil, err
	}
	tenantID := cam.Str("tenant_id")
	out := map[string]any{"camera_id": cam.Str("id"), "from": from, "to": to, "retention_days": a.tenantRetentionDays(ctx, tenantID),
		"earliest_available_at": nil, "segments": []any{}, "gaps": []any{}, "events": []any{}}
	if a.Streams != nil {
		v, err := a.Streams.Recordings(ctx, tenantID, cam.Str("id"), from, to)
		if err != nil {
			return nil, a.upstreamErr("stream_gateway_recordings", err, "recordings are not available for this camera right now")
		}
		a.Metrics.Upstream.WithLabelValues("stream_gateway_recordings", "ok").Inc()
		segs := []any{}
		for _, s := range toAnySlice(v["segments"]) {
			m, _ := s.(map[string]any)
			if m == nil {
				continue
			}
			q := strOf(m["quality"])
			if q != "main" {
				q = "sub"
			}
			segs = append(segs, map[string]any{"start": m["start"], "end": m["end"], "quality": q})
		}
		out["segments"] = segs
		out["gaps"] = normGaps(v["gaps"])
		if e := strOf(v["earliest_available_at"]); e != "" {
			out["earliest_available_at"] = e
		}
	} else {
		// no media API: stored clips are the only recordings the gateway knows
		clips, err := a.Store.Find(ctx, tables.Clips, ports.Query{TenantIDs: []string{tenantID}, Filters: append([]ports.Filter{{Col: "camera_id", Op: ports.OpEq, Val: cam.Str("id")},
			{Col: "status", Op: ports.OpEq, Val: "ok"}}, rangeFilters("from_ts", from, to)...), OrderBy: []ports.Order{{Col: "from_ts"}}, Limit: 500})
		if err != nil {
			return nil, a.StoreErr(err, "clips")
		}
		segs := []any{}
		for _, c := range clips {
			segs = append(segs, map[string]any{"start": c["from_ts"], "end": c["to_ts"], "quality": "sub"})
		}
		out["segments"] = segs
	}
	evs, err := a.Store.Find(ctx, tables.Events, ports.Query{TenantIDs: []string{tenantID}, Filters: append([]ports.Filter{{Col: "camera_id", Op: ports.OpEq, Val: cam.Str("id")},
		{Col: "is_shadow", Op: ports.OpEq, Val: false}}, rangeFilters("started_at", from, to)...), OrderBy: []ports.Order{{Col: "started_at"}}, Limit: 500})
	if err != nil {
		return nil, a.StoreErr(err, "events")
	}
	alertByEvent := map[string]string{}
	if len(evs) > 0 {
		al, err := a.Store.Find(ctx, tables.Alerts, ports.Query{TenantIDs: []string{tenantID}, Filters: append([]ports.Filter{{Col: "camera_id", Op: ports.OpEq, Val: cam.Str("id")}},
			rangeFilters("created_at", from, to.Add(10*time.Minute))...), Limit: 1000})
		if err == nil {
			for _, x := range al {
				alertByEvent[x.Str("event_id")] = x.Str("id")
			}
		}
	}
	events := make([]any, 0, len(evs))
	for _, e := range evs {
		var aid any
		if id := alertByEvent[e.Str("id")]; id != "" {
			aid = id
		}
		events = append(events, map[string]any{"id": e.Str("id"), "at": e["started_at"], "severity": e.Str("severity"), "rule_id": e.Str("rule_id"), "alert_id": aid})
	}
	out["events"] = events
	return out, nil
}

func normGaps(v any) []any {
	out := []any{}
	for _, g := range toAnySlice(v) {
		m, _ := g.(map[string]any)
		if m == nil {
			continue
		}
		reason := strOf(m["reason"])
		switch reason {
		case "offline", "no_recording", "retention", "unknown":
		default:
			reason = "unknown"
		}
		out = append(out, map[string]any{"start": m["start"], "end": m["end"], "reason": reason})
	}
	return out
}

// CreatePlayback returns a signed playback URL for a recorded range (POST /cameras/{id}/playback; clip:read, ≤ 2 h, audited).
func (a *App) CreatePlayback(ctx context.Context, r Req) (map[string]any, error) {
	cam, err := a.cameraFor(ctx, r.ID, domain.PermClipsRead)
	if err != nil {
		return nil, err
	}
	from, to, err := a.parseRange(r.Str("from"), r.Str("to"), time.Hour, playbackMax)
	if err != nil {
		return nil, err
	}
	if from.After(a.Now()) {
		return nil, problem.Validation("from", "from must be in the past")
	}
	if err := a.needStreams(); err != nil {
		return nil, err
	}
	format := orDefault(r.Str("format"), "hls")
	quality := orDefault(r.Str("quality"), "sub")
	body := map[string]any{"from": from.Format(time.RFC3339), "to": to.Format(time.RFC3339), "format": format, "quality": quality}
	if u := userID(ctx); u != "" {
		body["viewer_ref"] = u
	}
	v, err := a.Streams.CreatePlayback(ctx, cam.Str("tenant_id"), cam.Str("id"), body)
	if err != nil {
		return nil, a.upstreamErr("stream_gateway_playback", err, "no recording is available for this range")
	}
	a.Metrics.Upstream.WithLabelValues("stream_gateway_playback", "ok").Inc()
	pid := strOf(v["playback_id"])
	if !ids.Valid(pid) {
		pid = ids.NewV4()
	}
	ttl := int64(toF(v["ttl_seconds"]))
	if ttl <= 0 {
		ttl = 300
	}
	exp := a.Now().Add(time.Duration(ttl) * time.Second).UTC()
	url := a.mediaURL(strOf(v["url"]))
	if url == "" {
		return nil, problem.Unavailable("stream-gateway returned no playback URL", nil)
	}
	row := ports.Row{"id": pid, "tenant_id": cam.Str("tenant_id"), "site_id": cam.Str("site_id"), "camera_id": cam.Str("id"), "kind": "playback",
		"mode": map[string]string{"mp4": "mp4"}[format], "quality": quality, "upstream_session_id": pid, "from_ts": from, "to_ts": to, "expires_at": exp}
	if row["mode"] == "" {
		row["mode"] = "hls"
	}
	optUser(row, "user_id", ctx)
	cov := toF(v["coverage_ratio"])
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		if _, _, err := a.Store.Insert(ctx, tables.MediaSessions, row, ports.InsertOpts{OnConflict: []string{"id"}, DoNothing: true}); err != nil {
			return a.StoreErr(err, "playback")
		}
		return a.Audit(ctx, AuditEntry{TenantID: cam.Str("tenant_id"), SiteID: cam.Str("site_id"), Action: "clip.playback", ResourceType: "cameras", ResourceID: cam.Str("id"),
			Details: map[string]any{"playback_id": pid, "from": from, "to": to, "format": format, "coverage_ratio": cov}})
	})
	if err != nil {
		return nil, err
	}
	return map[string]any{"playback_id": pid, "camera_id": cam.Str("id"), "from": from, "to": to, "format": format, "url": url, "expires_at": exp,
		"ttl_seconds": ttl, "coverage_ratio": cov, "gaps": normGaps(v["gaps"])}, nil
}

// ---------------------------------------------------------------------------
// BL-35 live share links

func shareStatus(r ports.Row, now time.Time) string {
	switch {
	case r["revoked_at"] != nil:
		return "revoked"
	case r.Time("expires_at") != nil && !now.Before(*r.Time("expires_at")):
		return "expired"
	}
	return "active"
}

func (a *App) shareView(r ports.Row, url any) map[string]any {
	return map[string]any{"id": r.Str("id"), "tenant_id": r.Str("tenant_id"), "camera_ids": strsOrEmpty(r["camera_ids"]), "label": r["label"], "created_by": r["created_by"],
		"created_at": r["created_at"], "expires_at": r["expires_at"], "revoked_at": r["revoked_at"], "views": r.Int("views"),
		"last_viewer_ip_masked": r["last_viewer_ip_masked"], "status": shareStatus(r, a.Now()), "url": url}
}

// ListLiveShares lists live share links of the tenant (camera:live_view).
func (a *App) ListLiveShares(ctx context.Context, r Req) (map[string]any, error) {
	tenantID, err := a.ActiveTenant(ctx, r.Tenant, domain.PermLiveView)
	if err != nil {
		return nil, err
	}
	rows, err := a.Store.Find(ctx, tables.LiveShares, ports.Query{TenantIDs: []string{tenantID}, OrderBy: []ports.Order{{Col: "created_at", Desc: true}}, Limit: 200})
	if err != nil {
		return nil, a.StoreErr(err, "live shares")
	}
	want := r.Q["status"]
	items := []map[string]any{}
	for _, x := range rows {
		v := a.shareView(x, nil)
		if want != "" && v["status"] != want {
			continue
		}
		items = append(items, v)
	}
	return map[string]any{"items": items}, nil
}

// CreateLiveShare creates a revocable, time-boxed live link (camera:live_view on every camera; audited).
func (a *App) CreateLiveShare(ctx context.Context, r Req) (map[string]any, error) {
	tenantID, err := a.ActiveTenant(ctx, r.Tenant, domain.PermLiveView)
	if err != nil {
		return nil, err
	}
	camIDs := r.Strs("camera_ids")
	if len(camIDs) == 0 {
		return nil, problem.Validation("camera_ids", "choose at least one camera")
	}
	seen := map[string]bool{}
	var clean []string
	for _, c := range camIDs {
		cam, err := a.cameraFor(ctx, c, domain.PermLiveView)
		if err != nil || cam.Str("tenant_id") != tenantID {
			return nil, problem.Validation("camera_ids", "every camera must belong to the selected tenant", problem.FieldError{Field: "camera_ids", Message: "unknown camera " + c})
		}
		if !seen[cam.Str("id")] {
			seen[cam.Str("id")] = true
			clean = append(clean, cam.Str("id"))
		}
	}
	mins := r.Int("expires_minutes", 30)
	id := ids.NewV4()
	exp := a.Now().Add(time.Duration(mins) * time.Minute).UTC()
	tok := a.signToken("live", tenantID, id, exp)
	row := ports.Row{"id": id, "tenant_id": tenantID, "camera_ids": clean, "token_hash": tokenHash(tok), "expires_at": exp, "created_at": a.Now().UTC()}
	if l := r.Str("label"); l != "" {
		row["label"] = l
	}
	if p := r.Str("recipient_phone"); p != "" {
		row["recipient_phone"] = p
	}
	optUser(row, "created_by", ctx)
	var saved ports.Row
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		var err error
		if saved, _, err = a.Store.Insert(ctx, tables.LiveShares, row, ports.InsertOpts{}); err != nil {
			return a.StoreErr(err, "live share")
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, Action: "live_share.create", ResourceType: "live_shares", ResourceID: id,
			Details: map[string]any{"camera_ids": clean, "expires_minutes": mins, "recipient": maskPhone(r.Str("recipient_phone"))}})
	})
	if err != nil {
		return nil, err
	}
	return a.shareView(saved, a.publicURL("/l/"+tok)), nil
}

// RevokeLiveShare revokes a share link and closes its open viewer sessions.
func (a *App) RevokeLiveShare(ctx context.Context, r Req) error {
	sh, err := a.rowFor(ctx, tables.LiveShares, r.ID, domain.PermLiveView, "live share")
	if err != nil {
		return err
	}
	if sh["revoked_at"] != nil {
		return nil
	}
	tenantID := sh.Str("tenant_id")
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		set := ports.Row{"revoked_at": a.Now()}
		optUser(set, "revoked_by", ctx)
		if _, err := a.Store.Update(ctx, tables.LiveShares, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: sh.Str("id")}}}, set); err != nil {
			return a.StoreErr(err, "live share")
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, Action: "live_share.revoke", ResourceType: "live_shares", ResourceID: sh.Str("id")})
	})
	if err != nil {
		return err
	}
	open, err := a.Store.Find(ctx, tables.MediaSessions, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{
		{Col: "live_share_id", Op: ports.OpEq, Val: sh.Str("id")}, {Col: "ended_at", Op: ports.OpIsNull}}, Limit: 100})
	if err == nil {
		for _, s := range open {
			if a.Streams != nil {
				_ = a.Streams.CloseLiveSession(ctx, tenantID, s.Str("camera_id"), s.Str("upstream_session_id"))
			}
			_, _ = a.Store.Update(ctx, tables.MediaSessions, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: s.Str("id")}}}, ports.Row{"ended_at": a.Now()})
		}
	}
	return nil
}

// PublicLiveShareSession opens a live share link (POST /public/live-shares/{token}/session; no login,
// rate limited by IP; viewer IP logged masked; view-only, no download).
func (a *App) PublicLiveShareSession(ctx context.Context, token, ip string) (map[string]any, error) {
	ctx = WithPrincipal(ctx, SystemPrincipal())
	tenantID, shareID, _, err := a.verifyToken("live", token)
	if err != nil {
		return nil, problem.NotFound("live share")
	}
	rows, err := a.Store.Find(ctx, tables.LiveShares, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{
		{Col: "id", Op: ports.OpEq, Val: shareID}, {Col: "token_hash", Op: ports.OpEq, Val: tokenHash(token)}}, Limit: 1})
	if err != nil {
		return nil, a.StoreErr(err, "live share")
	}
	if len(rows) == 0 || shareStatus(rows[0], a.Now()) != "active" {
		return nil, problem.NotFound("live share")
	}
	sh := rows[0]
	if err := a.needStreams(); err != nil {
		return nil, err
	}
	remaining := int64(sh.Time("expires_at").Sub(a.Now()).Seconds())
	if remaining < 30 {
		remaining = 30
	}
	if remaining > 1800 {
		remaining = 1800
	}
	masked := MaskIP(ip)
	cams, err := a.Store.Find(ctx, tables.Cameras, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpIn, Val: strsOrEmpty(sh["camera_ids"])}}, Limit: 16})
	if err != nil {
		return nil, a.StoreErr(err, "cameras")
	}
	out := []map[string]any{}
	for _, c := range cams {
		v, err := a.openLive(ctx, c, "hls", "sub", remaining, "", "share_link", sh.Str("id"), masked)
		mode, url := "snapshot", ""
		if err == nil {
			url, _ = v["url"].(string)
			if m, _ := v["mode"].(string); m == "hls" || m == "webrtc" {
				mode = m
			} else if fb, _ := v["fallback"].(map[string]any); fb != nil {
				if s, _ := fb["snapshot_url"].(string); s != "" {
					url = s
				}
			}
		}
		if url == "" {
			continue
		}
		out = append(out, map[string]any{"camera_id": c.Str("id"), "name": c.Str("name"), "mode": mode, "url": url})
	}
	if len(out) == 0 {
		return nil, problem.Unavailable("the shared cameras are not streaming right now", nil)
	}
	if _, err := a.Store.Update(ctx, tables.LiveShares, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: sh.Str("id")}}},
		ports.Row{"views": sh.Int("views") + 1, "last_viewer_ip_masked": masked, "last_viewed_at": a.Now()}); err != nil {
		return nil, a.StoreErr(err, "live share")
	}
	_ = a.Audit(ctx, AuditEntry{TenantID: tenantID, Action: "live_share.viewed", ResourceType: "live_shares", ResourceID: sh.Str("id"), Details: map[string]any{"viewer_ip_masked": masked, "cameras": len(out)}})
	return map[string]any{"share_id": sh.Str("id"), "expires_at": sh["expires_at"], "cameras": out}, nil
}

// ValidMediaPath reports whether a proxied media sub-path is one stream-gateway serves.
func ValidMediaPath(rest string) bool {
	if rest == "" || len(rest) > 200 || strings.Contains(rest, "..") || strings.Contains(rest, "//") || strings.ContainsAny(rest, "\\?#%") {
		return false
	}
	switch rest {
	case "index.m3u8", "mjpeg", "snapshot.jpg", "vod.m3u8", "playback.mp4":
		return true
	}
	parts := strings.Split(rest, "/")
	ok := func(s string) bool {
		if s == "" || len(s) > 80 {
			return false
		}
		for _, c := range s {
			if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '.' || c == '_' || c == '-') {
				return false
			}
		}
		return true
	}
	switch {
	case len(parts) == 2 && (parts[0] == "live" || parts[0] == "pb"):
		return ok(parts[1])
	case len(parts) == 3 && parts[0] == "live":
		return ok(parts[1]) && ok(parts[2])
	}
	return false
}
