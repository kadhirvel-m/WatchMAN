package app

// Contract v1.2 NATS consumers that persist vision-worker output: appearance
// descriptors (BL-15), hourly heatmaps (BL-19), image quality (BL-20); plus
// the shutter auto-arm hint (BL-07) and a schema-validating dispatcher used by
// cmd/gateway for every new subject.

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/watchman/gateway/internal/contracts"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
)

// RuleShutterState is the vision-worker shutter rule whose auto_arm hint arms the site.
const RuleShutterState = "jewellery.security.shutter_state"

// ValidatedMap validates raw against the named contract schema, checks the
// subject tenant and decodes it (schema failures are permanent: DLQ).
func ValidatedMap(schemaName, subjectTenant string, raw []byte) (map[string]any, error) {
	if err := contracts.Validate(schemaName, raw); err != nil {
		return nil, Permanent(err)
	}
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		return nil, Permanent(err)
	}
	if t, _ := m["tenant_id"].(string); subjectTenant != "" && !strings.EqualFold(t, subjectTenant) {
		return nil, Permanent(fmt.Errorf("subject tenant %s does not match payload tenant", subjectTenant))
	}
	return m, nil
}

// cameraOf loads a camera of the tenant at the site (nil when unknown).
func (a *App) cameraOf(ctx context.Context, tenantID, siteID, cameraID string) (ports.Row, error) {
	rows, err := a.Store.Find(ctx, tables.Cameras, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: strings.ToLower(cameraID)},
		{Col: "site_id", Op: ports.OpEq, Val: strings.ToLower(siteID)}}, Limit: 1})
	if err != nil {
		return nil, a.StoreErr(err, "camera")
	}
	if len(rows) == 0 {
		return nil, nil
	}
	return rows[0], nil
}

var vehicleClasses = map[string]bool{"car": true, "truck": true, "bus": true, "motorcycle": true, "van": true, "tempo": true, "auto_rickshaw": true}

// HandleAppearance persists wm.event.appearance.<tenant> (only while the
// tenant's appearance_search flag is on; otherwise the record is dropped).
func (a *App) HandleAppearance(ctx context.Context, subjectTenant string, raw []byte) error {
	m, err := ValidatedMap("event.appearance", subjectTenant, raw)
	if err != nil {
		return err
	}
	ctx = WithPrincipal(ctx, SystemPrincipal())
	tenantID := strings.ToLower(cfgStr(m, "tenant_id", ""))
	if !a.featureOn(ctx, "appearance_search", tenantID) {
		return nil
	}
	cam, err := a.cameraOf(ctx, tenantID, cfgStr(m, "site_id", ""), cfgStr(m, "camera_id", ""))
	if err != nil || cam == nil {
		return err
	}
	rpc, ok := a.Store.(ports.RPC)
	if !ok {
		return nil // memory store: no pgvector
	}
	vec := toAnySlice(m["embedding"])
	parts := make([]string, 0, len(vec))
	for _, v := range vec {
		parts = append(parts, strconv.FormatFloat(toF(v), 'g', 7, 32))
	}
	kind := "person"
	if vehicleClasses[cfgStr(m, "object_class", "")] {
		kind = "vehicle"
	}
	attrs := map[string]any{"object_class": cfgStr(m, "object_class", "")}
	if am, ok := m["attributes"].(map[string]any); ok {
		for k, v := range am {
			attrs[k] = v
		}
	}
	var thumb any
	if k := cfgStr(m, "thumbnail_key", ""); strings.HasPrefix(k, tenantID+"/") {
		thumb = k
	}
	id := strings.ToLower(cfgStr(m, "appearance_id", ""))
	if !ids.Valid(id) {
		id = ids.NewV4()
	}
	ab, _ := json.Marshal(attrs)
	_, err = rpc.CallJSON(ctx, "wm.insert_appearance", id, tenantID, cam.Str("site_id"), cam.Str("id"), kind, firstN(cfgStr(m, "track_ref", ""), 128),
		cfgStr(m, "last_seen_at", ""), string(ab), thumb, firstN(cfgStr(m, "embedding_model", ""), 64), "["+strings.Join(parts, ",")+"]", cfgStr(m, "first_seen_at", ""),
		max(cfgInt(m, "samples", 1), 1))
	if err != nil {
		return a.StoreErr(err, "appearance")
	}
	return nil
}

// HandleHeatmap persists wm.event.heatmap.<tenant> into camera_heatmaps (one
// row per camera-hour; a full bucket replaces an earlier partial one).
func (a *App) HandleHeatmap(ctx context.Context, subjectTenant string, raw []byte) error {
	m, err := ValidatedMap("event.heatmap", subjectTenant, raw)
	if err != nil {
		return err
	}
	ctx = WithPrincipal(ctx, SystemPrincipal())
	tenantID := strings.ToLower(cfgStr(m, "tenant_id", ""))
	cam, err := a.cameraOf(ctx, tenantID, cfgStr(m, "site_id", ""), cfgStr(m, "camera_id", ""))
	if err != nil || cam == nil {
		return err
	}
	start, err1 := time.Parse(time.RFC3339, cfgStr(m, "hour_start", ""))
	end, err2 := time.Parse(time.RFC3339, cfgStr(m, "hour_end", ""))
	if err1 != nil || err2 != nil || !end.After(start) {
		return Permanent(fmt.Errorf("heatmap window"))
	}
	payload := map[string]any{}
	for k, v := range m {
		if k != "schema_version" && k != "tenant_id" && k != "site_id" && k != "camera_id" {
			payload[k] = v
		}
	}
	return a.Store.Tx(ctx, func(ctx context.Context) error {
		q := ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "camera_id", Op: ports.OpEq, Val: cam.Str("id")}, {Col: "window_start", Op: ports.OpEq, Val: start.UTC()}}, Limit: 1, ForUpdate: true}
		cur, err := a.Store.Find(ctx, tables.CameraHeatmaps, q)
		if err != nil {
			return a.StoreErr(err, "heatmap")
		}
		if len(cur) == 1 {
			old, _ := cur[0]["payload"].(map[string]any)
			if partial, _ := m["partial"].(bool); partial && old != nil && old["partial"] == false {
				return nil // never replace a full bucket with a late partial one
			}
			_, err := a.Store.Update(ctx, tables.CameraHeatmaps, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: cur[0].Str("id")}}},
				ports.Row{"payload": payload, "window_end": end.UTC()})
			return a.StoreErrOrNil(err, "heatmap")
		}
		_, _, err = a.Store.Insert(ctx, tables.CameraHeatmaps, ports.Row{"id": ids.NewV4(), "tenant_id": tenantID, "site_id": cam.Str("site_id"), "camera_id": cam.Str("id"),
			"window_start": start.UTC(), "window_end": end.UTC(), "payload": payload}, ports.InsertOpts{DoNothing: true})
		return a.StoreErrOrNil(err, "heatmap")
	})
}

func qualityStatus(status string, overall float64) string {
	switch {
	case status == "ok" && overall >= 0.7:
		return "good"
	case overall < 0.4:
		return "poor"
	default:
		return "fair"
	}
}

// HandleQuality persists wm.health.quality.<tenant> into camera_quality. The
// worker reports every ~5 min; the gateway keeps one row per camera-hour
// (the latest report of the hour wins) so the table stays a usable history.
func (a *App) HandleQuality(ctx context.Context, subjectTenant string, raw []byte) error {
	m, err := ValidatedMap("health.quality", subjectTenant, raw)
	if err != nil {
		return err
	}
	ctx = WithPrincipal(ctx, SystemPrincipal())
	tenantID := strings.ToLower(cfgStr(m, "tenant_id", ""))
	cam, err := a.cameraOf(ctx, tenantID, cfgStr(m, "site_id", ""), cfgStr(m, "camera_id", ""))
	if err != nil || cam == nil {
		return err
	}
	at, err := time.Parse(time.RFC3339, cfgStr(m, "at", ""))
	if err != nil {
		return Permanent(err)
	}
	overall := toF(m["overall"])
	scores, _ := m["scores"].(map[string]any)
	if scores == nil {
		scores = map[string]any{}
	}
	metrics, _ := m["metrics"].(map[string]any)
	score := func(k string) any {
		if v, ok := scores[k]; ok {
			return toF(v)
		}
		return nil
	}
	issues := []string{}
	for _, x := range toAnySlice(m["issues"]) {
		switch v := x.(type) {
		case string:
			issues = append(issues, v)
		case map[string]any:
			issues = append(issues, cfgStr(v, "code", cfgStr(v, "kind", "issue")))
		}
	}
	cells := []int64{}
	for _, c := range toAnySlice(m["obstructed_cells"]) {
		cells = append(cells, int64(toF(c)))
	}
	row := ports.Row{"score": overall * 100, "overall": overall, "scores": scores, "profile": cfgStr(m, "profile", "day"), "obstructed_cells": cells,
		"status": qualityStatus(cfgStr(m, "status", "ok"), overall), "issues": issues, "blobs": int64(len(cells)), "checked_at": at.UTC()}
	if v := score("sharpness"); v != nil {
		row["sharpness"] = v
	}
	if v := score("exposure"); v != nil {
		row["exposure"] = v
	}
	if v := score("noise"); v != nil {
		row["noise"] = v
	}
	if ir, ok := metrics["ir_ok"].(bool); ok {
		row["ir_ok"] = ir
	}
	hour := at.UTC().Truncate(time.Hour)
	var pubs []func(context.Context) error
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		if err := a.persistQuality(ctx, tenantID, cam, row, hour, at); err != nil {
			return err
		}
		var err error
		pubs, err = a.qualityAlerts(ctx, tenantID, cam.Str("site_id"), cam.Str("id"), row.Str("status"), issues, at)
		return err
	})
	if err != nil {
		return err
	}
	for _, p := range pubs {
		if err := p(ctx); err != nil {
			return err
		}
	}
	return nil
}

// persistQuality keeps one camera_quality row per camera-hour (latest wins).
func (a *App) persistQuality(ctx context.Context, tenantID string, cam, row ports.Row, hour, at time.Time) error {
	{
		cur, err := a.Store.Find(ctx, tables.CameraQuality, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "camera_id", Op: ports.OpEq, Val: cam.Str("id")},
			{Col: "checked_at", Op: ports.OpGte, Val: hour}}, OrderBy: []ports.Order{{Col: "checked_at", Desc: true}}, Limit: 1, ForUpdate: true})
		if err != nil {
			return a.StoreErr(err, "camera quality")
		}
		if len(cur) == 1 {
			if t := cur[0].Time("checked_at"); t != nil && t.After(at) {
				return nil // out-of-order report
			}
			_, err := a.Store.Update(ctx, tables.CameraQuality, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: cur[0].Str("id")}}}, row)
			return a.StoreErrOrNil(err, "camera quality")
		}
		row["id"], row["tenant_id"], row["site_id"], row["camera_id"] = ids.NewV4(), tenantID, cam.Str("site_id"), cam.Str("id")
		_, _, err = a.Store.Insert(ctx, tables.CameraQuality, row, ports.InsertOpts{DoNothing: true})
		return a.StoreErrOrNil(err, "camera quality")
	}
}

// shutterAutoArm turns a closed-shutter event with attributes.auto_arm=true
// into an arm override for the site (vision-worker.md §4.1), unless the
// site's checklist settings turned auto-arm off or the site is already armed.
func (a *App) shutterAutoArm(ctx context.Context, tenantID, siteID string, attrs map[string]any) {
	if auto, _ := attrs["auto_arm"].(bool); !auto {
		return
	}
	if st := cfgStr(attrs, "state", ""); st != "closed" {
		return
	}
	ctx = WithPrincipal(ctx, SystemPrincipal())
	cfg, _, err := a.siteConfig(ctx, tenantID, siteID, "checklists")
	if err != nil || !cfgBool(cfg, "auto_arm", true) {
		return
	}
	rows, err := a.Store.Find(ctx, tables.Sites, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: siteID}}, Limit: 1})
	if err != nil || len(rows) == 0 || rows[0].Bool("armed") {
		return
	}
	armed := true
	if _, _, err := a.SetSiteArm(ctx, rows[0], &armed, "auto", nil, "shutter closed (auto-arm)", "system"); err != nil {
		a.Log.Warn("shutter auto-arm failed", "site_id", siteID, "err", err)
	}
}
