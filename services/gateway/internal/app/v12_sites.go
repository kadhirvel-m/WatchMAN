package app

// Contract v1.2 site operations: evidence escrow (BL-01), recorder health
// (BL-02), shutter checklists (BL-07), bandwidth budget (BL-21), patrol
// (BL-22), placement (BL-36), edge boxes (BL-40), access events (BL-41),
// robbery mode v2 (BL-10), arm state, and the stream-gateway / vision-worker
// consumers that feed them.

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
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

const (
	escrowPaisePerGBMonth = 200 // ₹2 per GB-month object-locked storage
	escrowKeyframeBytes   = 60_000
)

func (a *App) siteCameras(ctx context.Context, site ports.Row) ([]ports.Row, error) {
	rows, err := a.Store.Find(ctx, tables.Cameras, ports.Query{TenantIDs: []string{site.Str("tenant_id")}, Filters: []ports.Filter{{Col: "site_id", Op: ports.OpEq, Val: site.Str("id")}}, Limit: 1000})
	if err != nil {
		return nil, a.StoreErr(err, "cameras")
	}
	return rows, nil
}

// ---------------------------------------------------------------------------
// BL-01 escrow

func escrowView(siteID string, cfg map[string]any, cams []ports.Row, row ports.Row) ports.Row {
	ids := strsOrEmpty(cfg["camera_ids"])
	n := len(ids)
	if n == 0 && cfgBool(cfg, "enabled", false) {
		n = len(cams)
	}
	interval := cfgInt(cfg, "keyframe_interval_s", 10)
	if interval <= 0 {
		interval = 10
	}
	buffer := cfgInt(cfg, "buffer_hours", 12)
	monthBytes := int64(0)
	if cfgBool(cfg, "enabled", false) {
		monthBytes = int64(n) * buffer * 3600 / interval * 30 * escrowKeyframeBytes
	}
	view := map[string]any{"site_id": siteID, "enabled": cfgBool(cfg, "enabled", false), "buffer_hours": buffer, "keyframe_interval_s": interval, "camera_ids": ids,
		"pre_seconds": cfgInt(cfg, "pre_seconds", 30), "post_seconds": cfgInt(cfg, "post_seconds", 60), "estimated_month_bytes": monthBytes,
		"estimated_month_cost_paise": int64(math.Ceil(float64(monthBytes) / 1e9 * escrowPaisePerGBMonth))}
	return withVersion(view, row)
}

// GetEscrowConfig is GET /sites/{id}/escrow-config.
func (a *App) GetEscrowConfig(ctx context.Context, r Req) (ports.Row, error) {
	site, err := a.siteFor(ctx, r.ID, domain.PermSitesRead)
	if err != nil {
		return nil, err
	}
	cfg, row, err := a.siteConfig(ctx, site.Str("tenant_id"), site.Str("id"), "escrow")
	if err != nil {
		return nil, err
	}
	cams, err := a.siteCameras(ctx, site)
	if err != nil {
		return nil, err
	}
	return escrowView(site.Str("id"), cfg, cams, row), nil
}

// PutEscrowConfig is PUT /sites/{id}/escrow-config: stores the document and
// mirrors cameras.escrow (read by vision-worker / stream-gateway).
func (a *App) PutEscrowConfig(ctx context.Context, r Req) (ports.Row, error) {
	site, err := a.siteFor(ctx, r.ID, domain.PermSitesWrite)
	if err != nil {
		return nil, err
	}
	tenantID := site.Str("tenant_id")
	if err := a.RequireWritable(ctx, tenantID, domain.PermSitesWrite); err != nil {
		return nil, err
	}
	cams, err := a.siteCameras(ctx, site)
	if err != nil {
		return nil, err
	}
	known := map[string]bool{}
	for _, c := range cams {
		known[c.Str("id")] = true
	}
	camIDs := []string{}
	for _, id := range r.Strs("camera_ids") {
		id = strings.ToLower(id)
		if !known[id] {
			return nil, problem.Validation("camera_ids", "camera "+id+" is not a camera of this site")
		}
		camIDs = append(camIDs, id)
	}
	cfg := map[string]any{"enabled": r.Bool("enabled", false), "buffer_hours": r.Int("buffer_hours", 12), "keyframe_interval_s": r.Int("keyframe_interval_s", 10),
		"camera_ids": camIDs, "pre_seconds": int64(30), "post_seconds": int64(60)}
	row, err := a.putSiteConfig(ctx, site, "escrow", cfg, r.IfMatch)
	if err != nil {
		return nil, err
	}
	sel := map[string]bool{}
	for _, id := range camIDs {
		sel[id] = true
	}
	for _, c := range cams {
		on := cfg["enabled"].(bool) && (len(camIDs) == 0 || sel[c.Str("id")])
		esc := map[string]any{"enabled": on, "interval_s": cfg["keyframe_interval_s"]}
		if _, err := a.Store.Update(ctx, tables.Cameras, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: c.Str("id")}}}, ports.Row{"escrow": esc}); err != nil {
			return nil, a.StoreErr(err, "camera")
		}
		a.ConfigChanged(ctx, tenantID, site.Str("id"), c.Str("id"), "camera", c.Str("id"), c.Int("config_version"), "update")
	}
	return escrowView(site.Str("id"), cfg, cams, row), nil
}

// EscrowStatus is GET /escrow (one row per site in scope).
func (a *App) EscrowStatus(ctx context.Context, r Req) (map[string]any, error) {
	tenantID, sites, err := a.tenantScope(ctx, r.Tenant, domain.PermClipsRead)
	if err != nil {
		return nil, err
	}
	q := tq(tables.Sites, tenantID, nil)
	if sites != nil {
		q.Filters = append(q.Filters, ports.Filter{Col: "id", Op: ports.OpIn, Val: sites})
	}
	if s := r.Q["site_id"]; s != "" {
		if _, err := uuidParam("site_id", s); err != nil {
			return nil, err
		}
		q.Filters = append(q.Filters, ports.Filter{Col: "id", Op: ports.OpEq, Val: strings.ToLower(s)})
	}
	q.Limit = 500
	siteRows, err := a.Store.Find(ctx, tables.Sites, q)
	if err != nil {
		return nil, a.StoreErr(err, "sites")
	}
	now := a.Now()
	monthStart := time.Date(now.In(IST).Year(), now.In(IST).Month(), 1, 0, 0, 0, 0, IST).UTC()
	items := []map[string]any{}
	for _, s := range siteRows {
		cfg, _, err := a.siteConfig(ctx, tenantID, s.Str("id"), "escrow")
		if err != nil {
			return nil, err
		}
		cams, err := a.siteCameras(ctx, s)
		if err != nil {
			return nil, err
		}
		objs, err := a.Store.Find(ctx, tables.EscrowObjects, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "site_id", Op: ports.OpEq, Val: s.Str("id")},
			{Col: "created_at", Op: ports.OpGte, Val: monthStart}}, Limit: analyticsMaxRows})
		if err != nil {
			return nil, a.StoreErr(err, "escrow objects")
		}
		var n24, bytesMonth int64
		var last *time.Time
		for _, o := range objs {
			bytesMonth += o.Int("bytes")
			if c := o.Time("created_at"); c != nil && now.Sub(*c) <= 24*time.Hour {
				n24++
			}
			if o.Str("kind") == "keyframe" {
				if t := o.Time("started_at"); t != nil && (last == nil || t.After(*last)) {
					last = t
				}
			}
		}
		recs, err := a.Store.Find(ctx, tables.Recorders, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "site_id", Op: ports.OpEq, Val: s.Str("id")}}, Limit: 50})
		if err != nil {
			return nil, a.StoreErr(err, "recorders")
		}
		recOnline := len(recs) == 0
		for _, rc := range recs {
			if rc.Str("status") == "online" {
				recOnline = true
			}
		}
		v := escrowView(s.Str("id"), cfg, cams, nil)
		status := "ok"
		switch {
		case !v.Bool("enabled"):
			status = "disabled"
		case !recOnline:
			status = "recorder_offline"
		case s.Bool("armed") && (last == nil || now.Sub(*last) > 10*time.Minute):
			status = "degraded"
		}
		item := map[string]any{"site_id": s.Str("id"), "site_name": s.Str("name"), "status": status, "armed": s.Bool("armed"), "buffer_hours": v["buffer_hours"],
			"cameras_escrowed": int64(len(v["camera_ids"].([]string))), "cameras_total": int64(len(cams)), "last_keyframe_at": nil, "objects_24h": n24,
			"bytes_month": bytesMonth, "cost_month_paise": int64(math.Ceil(float64(bytesMonth) / 1e9 * escrowPaisePerGBMonth)), "recorder_online": recOnline}
		if v.Bool("enabled") && len(v["camera_ids"].([]string)) == 0 {
			item["cameras_escrowed"] = int64(len(cams))
		}
		if last != nil {
			item["last_keyframe_at"] = *last
		}
		items = append(items, item)
	}
	return map[string]any{"items": items}, nil
}

// ListEscrowObjects is GET /escrow/objects.
func (a *App) ListEscrowObjects(ctx context.Context, r Req) (map[string]any, error) {
	tenantID, sites, err := a.tenantScope(ctx, r.Tenant, domain.PermClipsRead)
	if err != nil {
		return nil, err
	}
	from, to, err := a.parseRange(r.Q["from"], r.Q["to"], 30*24*time.Hour, 366*24*time.Hour)
	if err != nil {
		return nil, err
	}
	for _, k := range []string{"camera_id", "alert_id", "incident_id", "site_id"} {
		if _, err := uuidParam(k, r.Q[k]); err != nil {
			return nil, err
		}
	}
	q := tq(tables.EscrowObjects, tenantID, sites, append(rangeFilters("created_at", from, to), optFilters(r, "camera_id", "alert_id", "incident_id", "kind", "site_id")...)...)
	rows, next, err := a.page(ctx, tables.EscrowObjects, q, "created_at", r, 50, 200, "escrow objects")
	if err != nil {
		return nil, err
	}
	items := []map[string]any{}
	for _, o := range rows {
		trig := o.Str("trigger")
		switch trig {
		case "emergency", "override", "schedule":
			trig = "armed_buffer"
		case "hint":
			trig = "critical_alert"
		}
		items = append(items, map[string]any{"id": o.Str("id"), "tenant_id": tenantID, "site_id": o.Str("site_id"), "camera_id": o.Str("camera_id"), "kind": o.Str("kind"),
			"trigger": trig, "alert_id": o["alert_id"], "incident_id": o["incident_id"], "started_at": o["started_at"], "ended_at": o["ended_at"], "bytes": o.Int("bytes"),
			"sha256": o.Str("sha256"), "object_lock_until": o["object_lock_until"], "url": a.signKey(ctx, tenantID, o.Str("bucket"), o.Str("storage_key")), "created_at": o["created_at"]})
	}
	return pageResult(items, next), nil
}

// HandleEscrowManifest consumes wm.event.escrow.<tenant> (stream-gateway):
// inserts each object idempotently on object_id.
func (a *App) HandleEscrowManifest(ctx context.Context, subjectTenant string, raw []byte) error {
	var m struct {
		TenantID string `json:"tenant_id"`
		Objects  []struct {
			ObjectID   string     `json:"object_id"`
			Kind       string     `json:"kind"`
			SiteID     string     `json:"site_id"`
			CameraID   string     `json:"camera_id"`
			Bucket     string     `json:"bucket"`
			Key        string     `json:"key"`
			SHA256     string     `json:"sha256"`
			Bytes      int64      `json:"bytes"`
			CapturedAt time.Time  `json:"captured_at"`
			UploadedAt *time.Time `json:"uploaded_at"`
			Trigger    string     `json:"trigger"`
			HintKind   *string    `json:"hint_kind"`
		} `json:"objects"`
	}
	if err := json.Unmarshal(raw, &m); err != nil || !strings.EqualFold(m.TenantID, subjectTenant) {
		return fmt.Errorf("%w: escrow manifest tenant mismatch or invalid JSON", ErrPermanent)
	}
	tenantID := strings.ToLower(subjectTenant)
	ctx = WithPrincipal(ctx, SystemPrincipal())
	retention := a.tenantRetentionDays(ctx, tenantID)
	for _, o := range m.Objects {
		if !ids.Valid(o.ObjectID) || !strings.HasPrefix(o.Key, tenantID+"/") || len(o.SHA256) != 64 {
			continue // A03: object keys must live under the tenant prefix
		}
		trig := o.Trigger
		if trig == "" {
			trig = "armed_buffer"
		}
		row := ports.Row{"id": strings.ToLower(o.ObjectID), "tenant_id": tenantID, "site_id": strings.ToLower(o.SiteID), "camera_id": strings.ToLower(o.CameraID), "kind": orDefault(o.Kind, "keyframe"),
			"trigger": trig, "started_at": o.CapturedAt, "bytes": o.Bytes, "sha256": o.SHA256, "bucket": orDefault(o.Bucket, "evidence"), "storage_key": o.Key,
			"object_lock_until": o.CapturedAt.Add(time.Duration(retention) * 24 * time.Hour), "uploaded_at": o.UploadedAt}
		if o.HintKind != nil {
			row["hint_kind"] = *o.HintKind
		}
		if _, _, err := a.Store.Insert(ctx, tables.EscrowObjects, row, ports.InsertOpts{OnConflict: []string{"id"}, DoNothing: true}); err != nil {
			if err == ports.ErrConstraint {
				continue // unknown camera/site of the tenant: drop, never DLQ forever
			}
			return a.StoreErr(err, "escrow object")
		}
	}
	return nil
}

// HandleEscrowKeyframe bridges vision-worker wm.cmd.escrow.keyframe.<t>.<cam>
// onto stream-gateway POST /v1/cameras/{id}/escrow/hints of the owning shard.
func (a *App) HandleEscrowKeyframe(ctx context.Context, subject string, raw []byte) error {
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		return fmt.Errorf("%w: invalid escrow keyframe command", ErrPermanent)
	}
	toks := strings.Split(subject, ".")
	if len(toks) < 6 {
		return fmt.Errorf("%w: escrow keyframe subject", ErrPermanent)
	}
	tenantID, camID := toks[len(toks)-2], toks[len(toks)-1]
	if !strings.EqualFold(strOf(m["tenant_id"]), tenantID) || !strings.EqualFold(strOf(m["camera_id"]), camID) {
		return fmt.Errorf("%w: escrow keyframe tenant/camera mismatch", ErrPermanent)
	}
	if a.Streams == nil {
		return nil
	}
	kind := "vision_" + orDefault(strOf(m["reason"]), "armed_interval")
	body := map[string]any{"kind": kind, "ttl_secs": 60, "clip": strOf(m["reason"]) == "critical_event"}
	if ev := strOf(m["event_id"]); ids.Valid(ev) {
		body["event_id"] = ev
	}
	if _, err := a.Streams.EscrowHint(ctx, strings.ToLower(tenantID), strings.ToLower(camID), body); err != nil {
		if err == ports.ErrUpstreamNotFound {
			return nil
		}
		a.Metrics.Upstream.WithLabelValues("escrow_hint", "error").Inc()
		return err
	}
	return nil
}

// ---------------------------------------------------------------------------
// BL-02 recorder health

var recorderIssueMap = map[string]string{"hdd_error": "hdd_error", "hdd_missing": "hdd_error", "hdd_unformatted": "hdd_error", "clock_drift": "clock_drift",
	"recording_stopped": "recording_stopped", "recording_gap": "recording_stopped"}

var recorderFix = map[string][2]string{
	"hdd_error":         {"Check the DVR hard disk: reseat the cable or replace the disk, then format it from the DVR menu.", "DVR ஹார்ட் டிஸ்கை சரிபார்க்கவும்: கேபிளை மீண்டும் இணைக்கவும் அல்லது டிஸ்கை மாற்றி DVR மெனுவில் format செய்யவும்."},
	"hdd_full":          {"The disk is full and overwrite is off: enable overwrite in the DVR storage settings.", "டிஸ்க் நிரம்பியுள்ளது: DVR storage அமைப்பில் overwrite-ஐ இயக்கவும்."},
	"clock_drift":       {"The DVR clock is wrong: enable NTP (time.google.com) in the DVR time settings.", "DVR நேரம் தவறாக உள்ளது: நேர அமைப்பில் NTP (time.google.com) இயக்கவும்."},
	"recording_stopped": {"Recording stopped on this channel: check the record schedule and that the camera is connected.", "இந்த சேனலில் பதிவு நின்றுவிட்டது: பதிவு அட்டவணையையும் கேமரா இணைப்பையும் சரிபார்க்கவும்."},
}

// RecorderHealthView is GET /recorders/{id}/health.
func (a *App) RecorderHealthView(ctx context.Context, r Req) (map[string]any, error) {
	rec, err := a.rowFor(ctx, tables.Recorders, r.ID, domain.PermCamerasRead, "recorder")
	if err != nil {
		return nil, err
	}
	tenantID := rec.Str("tenant_id")
	rows, err := a.Store.Find(ctx, tables.RecorderHealth, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "recorder_id", Op: ports.OpEq, Val: rec.Str("id")}}, Limit: 1})
	if err != nil {
		return nil, a.StoreErr(err, "recorder health")
	}
	var rep map[string]any
	var polled any
	if len(rows) == 1 {
		rep, polled = rows[0].Map("report"), rows[0]["polled_at"]
	} else if a.Streams != nil {
		if live, err := a.Streams.RecorderHealth(ctx, tenantID, rec.Str("id")); err == nil {
			rep, polled = live, live["polled_at"]
		}
	}
	brand := "unknown"
	switch v := strings.ToLower(rec.Str("vendor")); {
	case strings.Contains(v, "hik"):
		brand = "hikvision"
	case strings.Contains(v, "dahua") || strings.Contains(v, "cp plus") || strings.Contains(v, "cpplus"):
		brand = "dahua"
	case strings.Contains(v, "xm") || strings.Contains(v, "xmeye"):
		brand = "xm"
	case strings.Contains(v, "onvif") || v == "generic":
		brand = "onvif"
	}
	out := map[string]any{"recorder_id": rec.Str("id"), "status": "unknown", "brand_family": brand, "checked_at": polled, "clock_drift_s": nil,
		"hdds": []map[string]any{}, "channels": []map[string]any{}, "issues": []map[string]any{}}
	if rep == nil {
		return out, nil
	}
	switch strOf(rep["status"]) {
	case "ok":
		out["status"] = "ok"
	case "degraded":
		out["status"] = "warning"
	case "error", "unreachable", "auth_stopped", "locked":
		out["status"] = "critical"
	}
	if clk, ok := rep["clock"].(map[string]any); ok && clk["offset_ms"] != nil {
		out["clock_drift_s"] = round1(toF(clk["offset_ms"]) / 1000)
	}
	hdds := []map[string]any{}
	for i, d := range toAnySlice(rep["disks"]) {
		m, _ := d.(map[string]any)
		st := strOf(m["status"])
		if st == "maintenance" {
			st = "ok"
		}
		if st != "ok" && st != "error" && st != "unformatted" && st != "missing" {
			st = "error"
		}
		hdds = append(hdds, map[string]any{"slot": i + 1, "status": st, "capacity_gb": round1(toF(m["capacity_bytes"]) / 1e9), "free_gb": round1(toF(m["free_bytes"]) / 1e9)})
	}
	chans := []map[string]any{}
	for _, c := range toAnySlice(rep["channels"]) {
		m, _ := c.(map[string]any)
		gaps := []any{}
		for _, g := range toAnySlice(m["gaps_24h"]) {
			if gm, ok := g.(map[string]any); ok && gm["start"] != nil && gm["end"] != nil {
				gaps = append(gaps, map[string]any{"start": gm["start"], "end": gm["end"]})
			}
		}
		var cov any
		if m["coverage_24h_ratio"] != nil {
			cov = round1(toF(m["coverage_24h_ratio"]) * 100)
		}
		var cam any
		if s := strOf(m["camera_id"]); ids.Valid(s) {
			cam = s
		}
		rec, _ := m["recording"].(bool)
		chans = append(chans, map[string]any{"channel": int64(toF(m["channel"])), "camera_id": cam, "recording": rec, "coverage_pct_24h": cov, "gaps": gaps})
	}
	issues := []map[string]any{}
	since := orDefault(strOf(rep["at"]), strOf(polled))
	for _, is := range toAnySlice(rep["issues"]) {
		m, _ := is.(map[string]any)
		code, ok := recorderIssueMap[strOf(m["code"])]
		if !ok {
			continue
		}
		fix := recorderFix[code]
		issues = append(issues, map[string]any{"code": code, "severity": orDefault(strOf(m["severity"]), "medium"), "since": since, "fix": i18n(fix[0], fix[1]), "ticket_id": nil})
	}
	if st, ok := rep["storage"].(map[string]any); ok && st["free_ratio"] != nil && toF(st["free_ratio"]) < 0.02 {
		fix := recorderFix["hdd_full"]
		issues = append(issues, map[string]any{"code": "hdd_error", "severity": "medium", "since": since, "fix": i18n(fix[0], fix[1]), "ticket_id": nil})
	}
	out["hdds"], out["channels"], out["issues"] = hdds, chans, issues
	return out, nil
}

// HandleRecorderHealth consumes wm.health.recorder.<tenant>: upserts the
// latest report and persists recorders.clock_offset_ms (DVR minus UTC).
func (a *App) HandleRecorderHealth(ctx context.Context, subjectTenant string, raw []byte) error {
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil || !strings.EqualFold(strOf(m["tenant_id"]), subjectTenant) || !ids.Valid(strOf(m["recorder_id"])) {
		return fmt.Errorf("%w: recorder health tenant mismatch or invalid", ErrPermanent)
	}
	tenantID, recID := strings.ToLower(subjectTenant), strings.ToLower(strOf(m["recorder_id"]))
	ctx = WithPrincipal(ctx, SystemPrincipal())
	recs, err := a.Store.Find(ctx, tables.Recorders, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: recID}}, Limit: 1})
	if err != nil {
		return a.StoreErr(err, "recorder")
	}
	if len(recs) == 0 {
		return nil // recorder deleted or of another tenant: ignore
	}
	polled := a.Now()
	if t, err := time.Parse(time.RFC3339Nano, orDefault(strOf(m["polled_at"]), strOf(m["at"]))); err == nil {
		polled = t
	}
	row := ports.Row{"recorder_id": recID, "tenant_id": tenantID, "site_id": recs[0].Str("site_id"), "status": orDefault(strOf(m["status"]), "error"), "report": m, "polled_at": polled}
	if _, _, err := a.Store.Insert(ctx, tables.RecorderHealth, row, ports.InsertOpts{OnConflict: []string{"recorder_id"}, Update: []string{"status", "report", "polled_at"}}); err != nil {
		return a.StoreErr(err, "recorder health")
	}
	if clk, ok := m["clock"].(map[string]any); ok && clk["offset_ms"] != nil {
		if _, err := a.Store.Update(ctx, tables.Recorders, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: recID}}},
			ports.Row{"clock_offset_ms": int64(toF(clk["offset_ms"]))}); err != nil {
			return a.StoreErr(err, "recorder")
		}
	}
	// v1.2.1: raise / auto-resolve recorder alerts (BL-02) through the normal policy.
	var pubs []func(context.Context) error
	if err := a.Store.Tx(ctx, func(ctx context.Context) error {
		if err := a.Store.Lock(ctx, "recorder-health:"+recID); err != nil {
			return err
		}
		var err error
		pubs, err = a.recorderHealthAlerts(ctx, tenantID, recs[0].Str("site_id"), m)
		return err
	}); err != nil {
		return err
	}
	for _, p := range pubs {
		if err := p(ctx); err != nil {
			return err
		}
	}
	return nil
}

// ---------------------------------------------------------------------------
// BL-07 checklists

func checklistView(siteID string, cfg map[string]any, row ports.Row) ports.Row {
	items := []any{}
	for _, it := range cfgList(cfg, "closing_items") {
		if m, ok := it.(map[string]any); ok {
			items = append(items, map[string]any{"key": m["key"], "label": m["label"], "camera_id": m["camera_id"], "enabled": cfgBool(m, "enabled", true)})
		}
	}
	return withVersion(map[string]any{"site_id": siteID, "auto_arm": cfgBool(cfg, "auto_arm", false), "auto_arm_after_hours": cfgNum(cfg, "auto_arm_after_hours"),
		"shutter_camera_ids": strsOrEmpty(cfg["shutter_camera_ids"]), "shutter_open_grace_min": cfgInt(cfg, "shutter_open_grace_min", 15),
		"opening_report": cfgBool(cfg, "opening_report", true), "closing_items": items}, row)
}

// GetSiteChecklists is GET /sites/{id}/checklists.
func (a *App) GetSiteChecklists(ctx context.Context, r Req) (ports.Row, error) {
	site, err := a.siteFor(ctx, r.ID, domain.PermSitesRead)
	if err != nil {
		return nil, err
	}
	cfg, row, err := a.siteConfig(ctx, site.Str("tenant_id"), site.Str("id"), "checklists")
	if err != nil {
		return nil, err
	}
	return checklistView(site.Str("id"), cfg, row), nil
}

// PutSiteChecklists is PUT /sites/{id}/checklists (If-Match → 412).
func (a *App) PutSiteChecklists(ctx context.Context, r Req) (ports.Row, error) {
	site, err := a.siteFor(ctx, r.ID, domain.PermSitesWrite)
	if err != nil {
		return nil, err
	}
	if err := a.RequireWritable(ctx, site.Str("tenant_id"), domain.PermSitesWrite); err != nil {
		return nil, err
	}
	cur, _, err := a.siteConfig(ctx, site.Str("tenant_id"), site.Str("id"), "checklists")
	if err != nil {
		return nil, err
	}
	cams, err := a.siteCameras(ctx, site)
	if err != nil {
		return nil, err
	}
	known := map[string]bool{}
	for _, c := range cams {
		known[c.Str("id")] = true
	}
	for _, id := range r.Strs("shutter_camera_ids") {
		if !known[strings.ToLower(id)] {
			return nil, problem.Validation("shutter_camera_ids", "camera "+id+" is not a camera of this site")
		}
	}
	for k, v := range r.Body {
		cur[k] = v
	}
	row, err := a.putSiteConfig(ctx, site, "checklists", cur, r.IfMatch)
	if err != nil {
		return nil, err
	}
	return checklistView(site.Str("id"), cur, row), nil
}

// ListChecklistRuns is GET /checklist-runs.
func (a *App) ListChecklistRuns(ctx context.Context, r Req) (map[string]any, error) {
	return a.listSiteRows(ctx, r, domain.PermEventsRead, tables.ChecklistRuns, "started_at", optFilters(r, "kind"), func(c ports.Row) map[string]any {
		items := []any{}
		for _, it := range toAnySlice(c["items"]) {
			if m, ok := it.(map[string]any); ok {
				res := strOf(m["result"])
				if res != "pass" && res != "fail" {
					res = "unknown"
				}
				items = append(items, map[string]any{"key": m["key"], "label": m["label"], "result": res, "snapshot_url": a.signKey(ctx, c.Str("tenant_id"), "snapshots", strOf(m["snapshot_key"])), "note": m["note"]})
			}
		}
		return map[string]any{"id": c.Str("id"), "tenant_id": c.Str("tenant_id"), "site_id": c.Str("site_id"), "kind": c.Str("kind"), "status": c.Str("status"),
			"shutter_state": orDefault(c.Str("shutter_state"), "unknown"), "started_at": c["started_at"], "completed_at": c["completed_at"], "by_name": c["by_name"], "items": items}
	})
}

// listSiteRows lists a site-scoped table in a time range with an optional site filter (≤ 500 newest).
func (a *App) listSiteRows(ctx context.Context, r Req, perm string, t *ports.Table, timeCol string, extra []ports.Filter, view func(ports.Row) map[string]any) (map[string]any, error) {
	tenantID, sites, err := a.tenantScope(ctx, r.Tenant, perm)
	if err != nil {
		return nil, err
	}
	from, to, err := a.parseRange(r.Q["from"], r.Q["to"], 30*24*time.Hour, 366*24*time.Hour)
	if err != nil {
		return nil, err
	}
	f := append(rangeFilters(timeCol, from, to), extra...)
	if s := r.Q["site_id"]; s != "" {
		if _, err := uuidParam("site_id", s); err != nil {
			return nil, err
		}
		f = append(f, ports.Filter{Col: "site_id", Op: ports.OpEq, Val: strings.ToLower(s)})
	}
	q := tq(t, tenantID, sites, f...)
	q.OrderBy, q.Limit = []ports.Order{{Col: timeCol, Desc: true}}, 500
	rows, err := a.Store.Find(ctx, t, q)
	if err != nil {
		return nil, a.StoreErr(err, t.Name)
	}
	items := []map[string]any{}
	for _, row := range rows {
		items = append(items, view(row))
	}
	return map[string]any{"items": items}, nil
}

// ---------------------------------------------------------------------------
// BL-21 bandwidth

func (a *App) bandwidthView(ctx context.Context, site ports.Row, cfg map[string]any, row ports.Row) (ports.Row, error) {
	tenantID, siteID := site.Str("tenant_id"), site.Str("id")
	now := a.Now().In(IST)
	monthStart := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, IST)
	rows, err := a.Store.Find(ctx, tables.BandwidthUsage, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "site_id", Op: ports.OpEq, Val: siteID},
		{Col: "day", Op: ports.OpGte, Val: monthStart.AddDate(0, 0, -31).Format("2006-01-02")}}, Limit: 2000})
	if err != nil {
		return nil, a.StoreErr(err, "bandwidth usage")
	}
	byDay := map[string]float64{}
	var monthGB, kbps float64
	var lastAt *time.Time
	for _, u := range rows {
		gb := float64(u.Int("bytes")) / 1e9
		byDay[u.Str("day")] += gb
		if u.Str("day") >= monthStart.Format("2006-01-02") {
			monthGB += gb
		}
		if t := u.Time("reported_at"); t != nil && (lastAt == nil || t.After(*lastAt)) {
			lastAt = t
		}
		if u.Str("day") == now.Format("2006-01-02") {
			kbps += u.Float("uplink_kbps")
		}
	}
	elapsed := now.Sub(monthStart).Hours() / 24
	daysInMonth := float64(monthStart.AddDate(0, 1, -1).Day())
	projected := monthGB
	if elapsed > 0.5 {
		projected = monthGB / elapsed * daysInMonth
	}
	daily := []map[string]any{}
	for d := 29; d >= 0; d-- {
		day := now.AddDate(0, 0, -d).Format("2006-01-02")
		daily = append(daily, map[string]any{"date": day, "gb": math.Round(byDay[day]*1000) / 1000})
	}
	var nowKbps any
	if lastAt != nil && a.Now().Sub(*lastAt) < 15*time.Minute {
		nowKbps = round1(kbps)
	}
	mode := cfgStr(cfg, "mode", "normal")
	if mode == "auto" {
		mode = "normal"
	}
	view := map[string]any{"site_id": siteID, "mode": mode, "uplink_kbps_now": nowKbps, "uplink_mbps_capacity": site["upload_mbps_tested"],
		"month_used_gb": math.Round(monthGB*100) / 100, "month_projected_gb": math.Round(projected*100) / 100, "month_cap_gb": cfgNum(cfg, "month_cap_gb"),
		"cap_alert_pct": cfgInt(cfg, "cap_alert_pct", 80), "auto_step_down": cfgBool(cfg, "auto_step_down", true),
		"last_speed_test": map[string]any{"at": nil, "down_mbps": nil, "up_mbps": site["upload_mbps_tested"], "recommended_mode": nil}, "daily": daily}
	if up := site.Float("upload_mbps_tested"); up > 0 {
		rec := "normal"
		if up < 2 {
			rec = "event_only"
		} else if up < 5 {
			rec = "saver"
		}
		view["last_speed_test"].(map[string]any)["recommended_mode"] = rec
	}
	return withVersion(view, row), nil
}

// SiteBandwidth is GET /sites/{id}/bandwidth.
func (a *App) SiteBandwidth(ctx context.Context, r Req) (ports.Row, error) {
	site, err := a.siteFor(ctx, r.ID, domain.PermSitesRead)
	if err != nil {
		return nil, err
	}
	cfg, row, err := a.siteConfig(ctx, site.Str("tenant_id"), site.Str("id"), "bandwidth")
	if err != nil {
		return nil, err
	}
	return a.bandwidthView(ctx, site, cfg, row)
}

// PutSiteBandwidthMode is PUT /sites/{id}/bandwidth-mode: stores the budget
// (source of truth) and pushes it to every stream-gateway shard.
func (a *App) PutSiteBandwidthMode(ctx context.Context, r Req) (ports.Row, error) {
	site, err := a.siteFor(ctx, r.ID, domain.PermSitesWrite)
	if err != nil {
		return nil, err
	}
	if err := a.RequireWritable(ctx, site.Str("tenant_id"), domain.PermSitesWrite); err != nil {
		return nil, err
	}
	cur, _, err := a.siteConfig(ctx, site.Str("tenant_id"), site.Str("id"), "bandwidth")
	if err != nil {
		return nil, err
	}
	for k, v := range r.Body {
		cur[k] = v
	}
	row, err := a.putSiteConfig(ctx, site, "bandwidth", cur, r.IfMatch)
	if err != nil {
		return nil, err
	}
	a.pushBandwidthBudget(ctx, site, cur)
	return a.bandwidthView(ctx, site, cur, row)
}

func (a *App) pushBandwidthBudget(ctx context.Context, site ports.Row, cfg map[string]any) {
	if a.Streams == nil {
		return
	}
	body := a.bandwidthBody(ctx, site, cfg)
	if body == nil {
		return
	}
	if _, err := a.Streams.SetBandwidthBudget(ctx, site.Str("tenant_id"), site.Str("id"), body); err != nil {
		a.Metrics.Upstream.WithLabelValues("bandwidth_budget", "error").Inc()
		a.Log.Warn("bandwidth budget push failed", "site_id", site.Str("id"), "err", err)
	}
}

// bandwidthBody is the stream-gateway PUT /v1/sites/{id}/bandwidth-budget body (nil: no cameras).
func (a *App) bandwidthBody(ctx context.Context, site ports.Row, cfg map[string]any) map[string]any {
	cams, err := a.siteCameras(ctx, site)
	if err != nil || len(cams) == 0 {
		return nil
	}
	body := map[string]any{"tenant_id": site.Str("tenant_id"), "mode": cfgStr(cfg, "mode", "normal"), "total_cameras": len(cams)}
	if c := cfgNum(cfg, "month_cap_gb"); c != nil {
		body["monthly_mb"] = int64(toF(c) * 1000)
	}
	if cfgBool(cfg, "auto_step_down", true) && cfgStr(cfg, "mode", "normal") == "normal" && body["monthly_mb"] != nil {
		body["mode"] = "auto"
	}
	return body
}

// HandleBandwidthHealth consumes wm.health.bandwidth.<tenant> (per site and shard).
func (a *App) HandleBandwidthHealth(ctx context.Context, subjectTenant string, raw []byte) error {
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil || !strings.EqualFold(strOf(m["tenant_id"]), subjectTenant) || !ids.Valid(strOf(m["site_id"])) {
		return fmt.Errorf("%w: bandwidth health tenant mismatch or invalid", ErrPermanent)
	}
	day := strOf(m["day"])
	if len(day) != 10 {
		day = a.Now().In(IST).Format("2006-01-02")
	}
	row := ports.Row{"tenant_id": strings.ToLower(subjectTenant), "site_id": strings.ToLower(strOf(m["site_id"])), "day": day, "shard": int64(toF(m["shard"])),
		"bytes": int64(toF(m["day_bytes"])), "uplink_kbps": toF(m["uplink_kbps"]), "level": int64(toF(m["level"])), "level_reason": m["level_reason"], "reported_at": a.Now()}
	_, _, err := a.Store.Insert(WithPrincipal(ctx, SystemPrincipal()), tables.BandwidthUsage, row, ports.InsertOpts{OnConflict: []string{"tenant_id", "site_id", "day", "shard"},
		Update: []string{"bytes", "uplink_kbps", "level", "level_reason", "reported_at"}})
	if err == ports.ErrConstraint {
		return nil
	}
	return a.StoreErrOrNil(err, "bandwidth usage")
}

// StoreErrOrNil maps a store error (nil stays nil).
func (a *App) StoreErrOrNil(err error, what string) error {
	if err == nil {
		return nil
	}
	return a.StoreErr(err, what)
}

// ---------------------------------------------------------------------------
// arm state (stream-gateway source of truth = sites.armed*)

func (a *App) armBody(site ports.Row, actor string) map[string]any {
	body := map[string]any{"tenant_id": site.Str("tenant_id"), "armed": site["armed"], "reason": orDefault(site.Str("armed_reason"), "gateway"), "actor": orDefault(actor, "gateway")}
	if u := site.Time("armed_until"); u != nil {
		body["until"] = u.UTC()
	} else {
		body["until"] = nil
	}
	return body
}

// SetSiteArm changes a site's arm override (nil = follow schedule), publishes
// cmd.emergency arm/disarm for vision-worker and pushes the state to every
// stream-gateway shard. Caller authorises.
func (a *App) SetSiteArm(ctx context.Context, site ports.Row, armed *bool, mode string, until *time.Time, reason, source string) (ports.Row, bool, error) {
	tenantID, siteID := site.Str("tenant_id"), site.Str("id")
	set := ports.Row{"armed_mode": nil, "armed_until": nil, "armed_reason": nilIfEmpty(firstN(reason, 200))}
	if armed != nil {
		set["armed"], set["armed_at"] = *armed, a.Now()
		if mode != "" {
			set["armed_mode"] = mode
		}
	} else {
		set["armed"] = nil
	}
	if until != nil {
		set["armed_until"] = until.UTC()
	}
	set["armed_source"] = nil
	if armed != nil {
		set["armed_source"] = armSource(source)
	}
	optUser(set, "armed_by", ctx)
	cur := site["armed"]
	noop := (armed == nil && cur == nil) || (armed != nil && cur != nil && site.Bool("armed") == *armed && until == nil && site["armed_until"] == nil)
	if noop {
		return site, true, nil
	}
	var out ports.Row
	err := a.Store.Tx(ctx, func(ctx context.Context) error {
		rows, err := a.Store.Update(ctx, tables.Sites, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: siteID}}}, set)
		if err != nil {
			return a.StoreErr(err, "site")
		}
		if len(rows) == 0 {
			return problem.NotFound("site")
		}
		out = rows[0]
		action := "site.disarm"
		if armed != nil && *armed {
			action = "site.arm"
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: siteID, Action: action, ResourceType: "sites", ResourceID: siteID,
			Details: map[string]any{"mode": mode, "until": until, "reason": reason, "source": source}})
	})
	if err != nil {
		return nil, false, err
	}
	act := "disarm"
	if armed != nil && *armed {
		act = "arm"
	}
	emID := ids.NewV4()
	cmd := map[string]any{"schema_version": 1, "emergency_id": emID, "action": act, "scope": map[string]any{"type": "site", "tenant_id": tenantID, "site_id": siteID},
		"tenant_id": tenantID, "reason": firstN(orDefault(reason, "site "+act+" ("+source+")"), 1000), "actor_id": orDefault(userID(ctx), "system:"+source),
		"source": cmdSource(source), "at": a.Now().UTC(), "until": nil}
	if until != nil {
		cmd["until"] = until.UTC()
	}
	_ = a.Publish(ctx, "wm.cmd.emergency."+tenantID, "arm:"+emID, cmd)
	a.pushArmState(ctx, out, userID(ctx))
	return out, false, nil
}

// armSource maps an action source onto sites.armed_source.
func armSource(s string) string {
	switch s {
	case "web", "mobile", "whatsapp", "api", "system", "auto", "assistant", "schedule":
		return s
	case "chat":
		return "assistant"
	}
	return "system"
}

// cmdSource maps an action source onto the cmd.emergency source enum.
func cmdSource(s string) string {
	switch s {
	case "web", "mobile", "whatsapp", "api", "system":
		return s
	}
	return "system"
}

func (a *App) pushArmState(ctx context.Context, site ports.Row, actor string) {
	if a.Streams == nil {
		return
	}
	if _, err := a.Streams.SetArmState(ctx, site.Str("tenant_id"), site.Str("id"), a.armBody(site, actor)); err != nil && err != ports.ErrUpstreamNotFound {
		a.Metrics.Upstream.WithLabelValues("arm_state", "error").Inc()
		a.Log.Warn("arm state push failed", "site_id", logx.Safe(site.Str("id")), "err", logx.SafeErr(err))
	}
}

// ResyncStreamState re-sends arm overrides and bandwidth budgets to every
// shard (shard state is in memory and lost on restart; stream-gateway.md §6).
// It also expires arm overrides whose until has passed.
func (a *App) ResyncStreamState(ctx context.Context) error {
	if a.Streams == nil {
		return nil
	}
	sys := WithPrincipal(ctx, SystemPrincipal())
	sites, err := a.Store.Find(sys, tables.Sites, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "armed", Op: ports.OpNotNull}}, Limit: 5000})
	if err != nil {
		return a.StoreErr(err, "sites")
	}
	for _, s := range sites {
		if u := s.Time("armed_until"); u != nil && !a.Now().Before(*u) {
			if _, _, err := a.SetSiteArm(sys, s, nil, "", nil, "override expired", "system"); err != nil {
				a.Log.Warn("arm expiry failed", "site_id", s.Str("id"), "err", err)
			}
			continue
		}
		a.pushArmState(sys, s, "gateway-resync")
	}
	cfgs, err := a.Store.Find(sys, tables.SiteConfigs, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "kind", Op: ports.OpEq, Val: "bandwidth"}}, Limit: 5000})
	if err != nil {
		return a.StoreErr(err, "site configs")
	}
	for _, c := range cfgs {
		rows, err := a.Store.Find(sys, tables.Sites, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: c.Str("site_id")}}, Limit: 1})
		if err == nil && len(rows) == 1 {
			a.pushBandwidthBudget(sys, rows[0], c.Map("config"))
		}
	}
	return nil
}

// ---------------------------------------------------------------------------
// BL-22 patrol

func patrolView(siteID string, cfg map[string]any, row ports.Row) ports.Row {
	cps := []any{}
	for _, c := range cfgList(cfg, "checkpoints") {
		if m, ok := c.(map[string]any); ok {
			cps = append(cps, map[string]any{"zone_id": m["zone_id"], "name": m["name"]})
		}
	}
	var gz any
	if s := cfgStr(cfg, "guard_zone_id", ""); s != "" {
		gz = s
	}
	return withVersion(map[string]any{"site_id": siteID, "enabled": cfgBool(cfg, "enabled", false), "round_interval_min": cfgInt(cfg, "round_interval_min", 60), "checkpoints": cps,
		"guard_zone_id": gz, "post_empty_min": cfgInt(cfg, "post_empty_min", 15), "sleeping_min": cfgInt(cfg, "sleeping_min", 20)}, row)
}

// GetPatrolConfig is GET /sites/{id}/patrol-config.
func (a *App) GetPatrolConfig(ctx context.Context, r Req) (ports.Row, error) {
	site, err := a.siteFor(ctx, r.ID, domain.PermSitesRead)
	if err != nil {
		return nil, err
	}
	cfg, row, err := a.siteConfig(ctx, site.Str("tenant_id"), site.Str("id"), "patrol")
	if err != nil {
		return nil, err
	}
	return patrolView(site.Str("id"), cfg, row), nil
}

// PutPatrolConfig is PUT /sites/{id}/patrol-config (zones must belong to the site).
func (a *App) PutPatrolConfig(ctx context.Context, r Req) (ports.Row, error) {
	site, err := a.siteFor(ctx, r.ID, domain.PermSitesWrite)
	if err != nil {
		return nil, err
	}
	if err := a.RequireWritable(ctx, site.Str("tenant_id"), domain.PermSitesWrite); err != nil {
		return nil, err
	}
	zids := []string{}
	for _, c := range toAnySlice(r.Body["checkpoints"]) {
		if m, ok := c.(map[string]any); ok {
			zids = append(zids, strings.ToLower(strOf(m["zone_id"])))
		}
	}
	if g := r.Str("guard_zone_id"); g != "" {
		zids = append(zids, strings.ToLower(g))
	}
	if len(zids) > 0 {
		n, err := a.Store.Count(ctx, tables.Zones, ports.Query{TenantIDs: []string{site.Str("tenant_id")}, Filters: []ports.Filter{{Col: "site_id", Op: ports.OpEq, Val: site.Str("id")},
			{Col: "id", Op: ports.OpIn, Val: zids}}})
		if err != nil {
			return nil, a.StoreErr(err, "zones")
		}
		if int(n) != len(boolSet(zids)) {
			return nil, problem.Validation("checkpoints", "every checkpoint and the guard zone must be zones of this site")
		}
	}
	cfg := map[string]any{}
	for k, v := range r.Body {
		cfg[k] = v
	}
	row, err := a.putSiteConfig(ctx, site, "patrol", cfg, r.IfMatch)
	if err != nil {
		return nil, err
	}
	return patrolView(site.Str("id"), cfg, row), nil
}

// ListPatrolRounds is GET /patrol/rounds.
func (a *App) ListPatrolRounds(ctx context.Context, r Req) (map[string]any, error) {
	return a.listSiteRows(ctx, r, domain.PermEventsRead, tables.PatrolRounds, "armed_from", nil, func(p ports.Row) map[string]any {
		cps := []any{}
		for _, c := range toAnySlice(p["checkpoints"]) {
			if m, ok := c.(map[string]any); ok {
				cps = append(cps, map[string]any{"zone_id": m["zone_id"], "name": orDefault(strOf(m["name"]), "checkpoint"), "expected": int64(toF(m["expected"])), "visited": int64(toF(m["visited"])),
					"missed_windows": orEmptyList(m["missed_windows"])})
			}
		}
		return map[string]any{"id": p.Str("id"), "tenant_id": p.Str("tenant_id"), "site_id": p.Str("site_id"), "night": p.Str("night"), "armed_from": p["armed_from"], "armed_to": p["armed_to"],
			"compliance_pct": p["compliance_pct"], "checkpoints": cps, "guard_post_empty_minutes": p.Int("guard_post_empty_minutes"), "sleeping_alerts": p.Int("sleeping_alerts"),
			"alert_ids": strsOrEmpty(p["alert_ids"])}
	})
}

func orEmptyList(v any) []any {
	if l, ok := v.([]any); ok {
		return l
	}
	return []any{}
}

// ---------------------------------------------------------------------------
// BL-36 placement, BL-40 edge boxes, BL-41 access events

func placementView(p ports.Row, camName string, scorer string) map[string]any {
	reasons := orEmptyList(p["reasons"])
	metrics := map[string]any{}
	for k, v := range p.Map("metrics") {
		if f, ok := v.(float64); ok {
			metrics[k] = f
		}
	}
	return map[string]any{"camera_id": p.Str("camera_id"), "camera_name": camName, "pack": p.Str("pack"), "result": p.Str("result"), "reasons": reasons, "metrics": metrics,
		"override": p.Bool("override"), "scored_at": p["scored_at"], "scored_by": nilIfEmpty(scorer)}
}

// SitePlacementScores is GET /sites/{id}/placement-scores (latest per camera and pack).
func (a *App) SitePlacementScores(ctx context.Context, r Req) (map[string]any, error) {
	site, err := a.siteFor(ctx, r.ID, domain.PermSitesRead)
	if err != nil {
		return nil, err
	}
	rows, err := a.Store.Find(ctx, tables.PlacementScores, ports.Query{TenantIDs: []string{site.Str("tenant_id")}, Filters: []ports.Filter{{Col: "site_id", Op: ports.OpEq, Val: site.Str("id")}},
		OrderBy: []ports.Order{{Col: "scored_at", Desc: true}}, Limit: 2000})
	if err != nil {
		return nil, a.StoreErr(err, "placement scores")
	}
	cams, err := a.siteCameras(ctx, site)
	if err != nil {
		return nil, err
	}
	names := map[string]string{}
	for _, c := range cams {
		names[c.Str("id")] = c.Str("name")
	}
	scorers := a.profileNames(ctx, rows, "scored_by")
	seen := map[string]bool{}
	items := []map[string]any{}
	for _, p := range rows {
		k := p.Str("camera_id") + "|" + p.Str("pack")
		if seen[k] {
			continue
		}
		seen[k] = true
		items = append(items, placementView(p, names[p.Str("camera_id")], scorers[p.Str("scored_by")]))
	}
	return map[string]any{"items": items}, nil
}

// placementPacks are the minimum pixel-density / view checks per rule pack.
var placementPacks = map[string]struct{ minPxPerM, minFPS float64 }{
	"jewellery.security": {125, 8}, "jewellery.operations": {60, 5}, "logistics.gate": {200, 10}, "logistics.dock": {60, 5}, "platform.health": {20, 1},
}

// ScoreCameraPlacement is POST /placement-scores (installer tool; dealer or
// platform survey:write). Scores from the camera's stream health and resolution.
func (a *App) ScoreCameraPlacement(ctx context.Context, r Req) (map[string]any, error) {
	p := PrincipalFrom(ctx)
	if p == nil {
		return nil, problem.Unauthorized("authentication required")
	}
	camID, err := uuidParam("camera_id", r.Str("camera_id"))
	if err != nil {
		return nil, err
	}
	sys := WithPrincipal(ctx, SystemPrincipal())
	cams, err := a.Store.Find(sys, tables.Cameras, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: camID}}, Limit: 1})
	if err != nil {
		return nil, a.StoreErr(err, "camera")
	}
	if len(cams) == 0 || (!p.Can(domain.PermSurveyWrite, domain.Target{TenantID: cams[0].Str("tenant_id"), SiteID: cams[0].Str("site_id")}, a.Now()) && !p.Can(domain.PermSurveyWrite, domain.Global(), a.Now())) {
		return nil, problem.NotFound("camera")
	}
	cam := cams[0]
	pack := r.Str("pack")
	req, ok := placementPacks[pack]
	if !ok {
		req = placementPacks["jewellery.operations"]
	}
	hs, err := a.Store.Find(sys, tables.CameraHealth, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "camera_id", Op: ports.OpEq, Val: camID}}, Limit: 1})
	if err != nil {
		return nil, a.StoreErr(err, "camera health")
	}
	w, h := 0.0, 0.0
	_, _ = fmt.Sscanf(cam.Str("resolution"), "%fx%f", &w, &h)
	metrics := map[string]any{"width_px": w, "height_px": h}
	// assume a 4 m wide field of view at the target distance when unknown
	pxPerM := w / 4
	metrics["px_per_m"] = pxPerM
	reasons := []any{}
	result := "pass"
	if len(hs) == 1 {
		metrics["fps_in"] = hs[0].Float("fps_in")
		if hs[0].Float("fps_in") < req.minFPS {
			result = "warn"
			reasons = append(reasons, i18n(fmt.Sprintf("Frame rate %.0f fps is below the %.0f fps this pack needs.", hs[0].Float("fps_in"), req.minFPS),
				fmt.Sprintf("ஃப்ரேம் விகிதம் %.0f fps; இந்த தொகுப்புக்கு %.0f fps தேவை.", hs[0].Float("fps_in"), req.minFPS)))
		}
	} else {
		result = "warn"
		reasons = append(reasons, i18n("No live stream health yet: open the live view and score again.", "நேரலை நிலை இன்னும் இல்லை: நேரலையைத் திறந்து மீண்டும் மதிப்பிடவும்."))
	}
	if w == 0 {
		result = "warn"
		reasons = append(reasons, i18n("Resolution unknown.", "தெளிவுத்திறன் தெரியவில்லை."))
	} else if pxPerM < req.minPxPerM {
		result = "fail"
		reasons = append(reasons, i18n(fmt.Sprintf("Only %.0f px/m at the target: move the camera closer or use a narrower lens (need %.0f).", pxPerM, req.minPxPerM),
			fmt.Sprintf("இலக்கில் %.0f px/m மட்டுமே: கேமராவை அருகில் வைக்கவும் அல்லது குறுகிய லென்ஸ் பயன்படுத்தவும் (தேவை %.0f).", pxPerM, req.minPxPerM)))
	}
	override := r.Str("override_reason") != ""
	if override && result == "fail" {
		result = "warn"
	}
	row := ports.Row{"id": ids.NewV4(), "tenant_id": cam.Str("tenant_id"), "site_id": cam.Str("site_id"), "camera_id": camID, "pack": pack, "result": result, "reasons": reasons,
		"metrics": metrics, "override": override, "override_reason": nilIfEmpty(r.Str("override_reason")), "scored_at": a.Now()}
	optUser(row, "scored_by", ctx)
	var saved ports.Row
	err = a.Store.Tx(sys, func(ctx context.Context) error {
		var err error
		if saved, _, err = a.Store.Insert(ctx, tables.PlacementScores, row, ports.InsertOpts{}); err != nil {
			return a.StoreErr(err, "placement score")
		}
		return a.Audit(ctx, AuditEntry{TenantID: cam.Str("tenant_id"), SiteID: cam.Str("site_id"), Action: "camera.placement_scored", ResourceType: "cameras", ResourceID: camID,
			Details: map[string]any{"pack": pack, "result": result, "override": override, "by": userID(ctx)}})
	})
	if err != nil {
		return nil, err
	}
	return placementView(saved, cam.Str("name"), ""), nil
}

// ListEdgeBoxes is GET /edge-boxes.
func (a *App) ListEdgeBoxes(ctx context.Context, r Req) (map[string]any, error) {
	tenantID, sites, err := a.tenantScope(ctx, r.Tenant, domain.PermSitesRead)
	if err != nil {
		return nil, err
	}
	f := optFilters(r, "site_id")
	if _, err := uuidParam("site_id", r.Q["site_id"]); err != nil {
		return nil, err
	}
	q := tq(tables.EdgeBoxes, tenantID, sites, f...)
	q.Limit = 500
	rows, err := a.Store.Find(ctx, tables.EdgeBoxes, q)
	if err != nil {
		return nil, a.StoreErr(err, "edge boxes")
	}
	sort.Slice(rows, func(i, j int) bool { return rows[i].Str("serial") < rows[j].Str("serial") })
	items := []map[string]any{}
	for _, b := range rows {
		st := b.Str("status")
		if t := b.Time("last_seen_at"); st == "online" && (t == nil || a.Now().Sub(*t) > 5*time.Minute) {
			st = "offline"
		}
		items = append(items, map[string]any{"id": b.Str("id"), "tenant_id": tenantID, "site_id": b.Str("site_id"), "serial": b.Str("serial"), "model": b.Str("model"), "status": st,
			"version": b["version"], "last_seen_at": b["last_seen_at"], "queue_events": b.Int("queue_events"), "queue_bytes": b.Int("queue_bytes"), "sms_fallback": b.Bool("sms_fallback"),
			"gpu_util_pct": b["gpu_util_pct"]})
	}
	return map[string]any{"items": items}, nil
}

// ListAccessEvents is GET /access-events (keyset paginated).
func (a *App) ListAccessEvents(ctx context.Context, r Req) (map[string]any, error) {
	tenantID, sites, err := a.tenantScope(ctx, r.Tenant, domain.PermEventsRead)
	if err != nil {
		return nil, err
	}
	from, to, err := a.parseRange(r.Q["from"], r.Q["to"], 7*24*time.Hour, 93*24*time.Hour)
	if err != nil {
		return nil, err
	}
	if _, err := uuidParam("site_id", r.Q["site_id"]); err != nil {
		return nil, err
	}
	q := tq(tables.AccessEvents, tenantID, sites, append(rangeFilters("at", from, to), optFilters(r, "source", "kind", "site_id")...)...)
	rows, next, err := a.page(ctx, tables.AccessEvents, q, "at", r, 50, 200, "access events")
	if err != nil {
		return nil, err
	}
	items := []map[string]any{}
	for _, e := range rows {
		items = append(items, map[string]any{"id": e.Str("id"), "tenant_id": tenantID, "site_id": e.Str("site_id"), "source": e.Str("source"), "vendor": e.Str("vendor"), "kind": e.Str("kind"),
			"door": e["door"], "person_ref": e["person_ref"], "at": e["at"], "camera_id": e["camera_id"], "clip_id": e["clip_id"], "alert_id": e["alert_id"]})
	}
	return pageResult(items, next), nil
}

// ---------------------------------------------------------------------------
// BL-10 robbery mode v2

func emergencyCfgView(tenantID string, cfg map[string]any, row ports.Row) ports.Row {
	pins := []any{}
	for _, p := range cfgList(cfg, "panic_inputs") {
		if m, ok := p.(map[string]any); ok {
			pins = append(pins, map[string]any{"id": m["id"], "kind": m["kind"], "recorder_id": m["recorder_id"], "input": m["input"], "site_id": m["site_id"], "label": m["label"], "last_tested_at": m["last_tested_at"]})
		}
	}
	pc := map[string]any{"station": nil, "phone": nil, "verified": false}
	if m, ok := cfg["police_contact"].(map[string]any); ok {
		pc["station"], pc["phone"], pc["verified"] = m["station"], m["phone"], cfgBool(m, "verified", false)
	}
	return withVersion(map[string]any{"tenant_id": tenantID, "silent_mode": cfgBool(cfg, "silent_mode", false), "live_link_minutes": cfgInt(cfg, "live_link_minutes", 30),
		"panic_inputs": pins, "police_contact": pc}, row)
}

// GetEmergencyConfig is GET /emergency/config.
func (a *App) GetEmergencyConfig(ctx context.Context, r Req) (ports.Row, error) {
	tenantID, err := a.ActiveTenant(ctx, r.Tenant, domain.PermEmergencyRead)
	if err != nil {
		return nil, err
	}
	cfg, row, err := a.tenantConfig(ctx, tenantID, "emergency")
	if err != nil {
		return nil, err
	}
	return emergencyCfgView(tenantID, cfg, row), nil
}

// PutEmergencyConfig is PUT /emergency/config (panic inputs must reference own sites/recorders).
func (a *App) PutEmergencyConfig(ctx context.Context, r Req) (ports.Row, error) {
	tenantID, err := a.ActiveTenant(ctx, r.Tenant, domain.PermEmergencyTrigger)
	if err != nil {
		return nil, err
	}
	cur, _, err := a.tenantConfig(ctx, tenantID, "emergency")
	if err != nil {
		return nil, err
	}
	pins := []any{}
	for i, p := range toAnySlice(r.Body["panic_inputs"]) {
		m, _ := p.(map[string]any)
		site := strings.ToLower(strOf(m["site_id"]))
		if n, err := a.Store.Count(ctx, tables.Sites, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: site}}}); err != nil || n == 0 {
			return nil, problem.Validation("panic_inputs", fmt.Sprintf("panic_inputs[%d].site_id is not a site of this tenant", i))
		}
		if rec := strOf(m["recorder_id"]); rec != "" {
			if n, err := a.Store.Count(ctx, tables.Recorders, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: strings.ToLower(rec)}}}); err != nil || n == 0 {
				return nil, problem.Validation("panic_inputs", fmt.Sprintf("panic_inputs[%d].recorder_id is not a recorder of this tenant", i))
			}
		}
		if strOf(m["id"]) == "" {
			m["id"] = ids.NewV4()
		}
		pins = append(pins, m)
	}
	for k, v := range r.Body {
		cur[k] = v
	}
	if r.Has("panic_inputs") {
		cur["panic_inputs"] = pins
	}
	if pc, ok := r.Body["police_contact"].(map[string]any); ok {
		pc["verified"] = false // re-verified by WatchMAN support after a change
		cur["police_contact"] = pc
	}
	row, err := a.putTenantConfig(ctx, tenantID, "emergency", cur, nil, r.IfMatch)
	if err != nil {
		return nil, err
	}
	return emergencyCfgView(tenantID, cur, row), nil
}

func drillView(d ports.Row) map[string]any {
	steps := []any{}
	for _, s := range toAnySlice(d["steps"]) {
		if m, ok := s.(map[string]any); ok {
			steps = append(steps, map[string]any{"key": m["key"], "ok": m["ok"], "latency_s": m["latency_s"], "note": m["note"]})
		}
	}
	return map[string]any{"id": d.Str("id"), "tenant_id": d.Str("tenant_id"), "site_id": d.Str("site_id"), "status": d.Str("status"), "scheduled_at": d["scheduled_at"],
		"completed_at": d["completed_at"], "steps": steps, "next_due_at": d["next_due_at"], "alert_id": nilIfEmpty(d.Str("alert_id"))}
}

// ListEmergencyDrills is GET /emergency/drills.
func (a *App) ListEmergencyDrills(ctx context.Context, r Req) (map[string]any, error) {
	tenantID, sites, err := a.tenantScope(ctx, r.Tenant, domain.PermEmergencyRead)
	if err != nil {
		return nil, err
	}
	if _, err := uuidParam("site_id", r.Q["site_id"]); err != nil {
		return nil, err
	}
	q := tq(tables.EmergencyDrills, tenantID, sites, optFilters(r, "site_id")...)
	q.OrderBy, q.Limit = []ports.Order{{Col: "scheduled_at", Desc: true}}, 200
	rows, err := a.Store.Find(ctx, tables.EmergencyDrills, q)
	if err != nil {
		return nil, a.StoreErr(err, "drills")
	}
	items := []map[string]any{}
	for _, d := range rows {
		items = append(items, drillView(d))
	}
	return map[string]any{"items": items}, nil
}

// CreateEmergencyDrill is POST /emergency/drills: schedules a drill; a drill
// due now starts a panic emergency flagged is_drill (contacts not alarmed).
func (a *App) CreateEmergencyDrill(ctx context.Context, r Req) (map[string]any, error) {
	site, err := a.siteFor(ctx, r.Str("site_id"), domain.PermEmergencyTrigger)
	if err != nil {
		return nil, err
	}
	tenantID := site.Str("tenant_id")
	if r.Tenant != "" && !strings.EqualFold(r.Tenant, tenantID) {
		return nil, problem.NotFound("site")
	}
	at := a.Now().UTC()
	if s := r.Str("scheduled_at"); s != "" {
		t, err := time.Parse(time.RFC3339, s)
		if err != nil {
			return nil, problem.Validation("scheduled_at", "scheduled_at must be RFC 3339")
		}
		if t.Before(at.Add(-time.Minute)) {
			return nil, problem.Validation("scheduled_at", "scheduled_at must not be in the past")
		}
		at = t.UTC()
	}
	startNow := at.Sub(a.Now()) <= time.Minute
	row := ports.Row{"id": ids.NewV4(), "tenant_id": tenantID, "site_id": site.Str("id"), "status": "scheduled", "scheduled_at": at, "steps": []any{},
		"next_due_at": at.AddDate(0, 1, 0)}
	optUser(row, "created_by", ctx)
	var saved ports.Row
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		var err error
		if saved, _, err = a.Store.Insert(ctx, tables.EmergencyDrills, row, ports.InsertOpts{}); err != nil {
			return a.StoreErr(err, "drill")
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: site.Str("id"), Action: "emergency.drill_scheduled", ResourceType: "emergency_drills", ResourceID: saved.Str("id"),
			Details: map[string]any{"scheduled_at": at, "start_now": startNow}})
	})
	if err != nil {
		return nil, err
	}
	// A drill is never published as a real cmd.emergency panic. It exercises
	// the notifier end to end as an alert.raise of platform.emergency.drill
	// with flags.drill (messages marked DRILL, support desk not paged).
	if startNow {
		if started, err := a.startDrill(ctx, saved); err == nil {
			saved = started
		} else {
			return nil, err
		}
	}
	return drillView(saved), nil
}
