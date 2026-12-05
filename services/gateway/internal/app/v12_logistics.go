package app

// Contract v1.2 logistics + retail-integration operations: shipment proof
// (BL-24) with expiring client links, packing-station clips (BL-25),
// weighbridge reconciliation (BL-31), gate photo sets (BL-23), ERP billing
// exceptions (BL-16), appearance search (BL-15) and tenant SSO (BL-46).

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

// ---------------------------------------------------------------------------
// BL-24 shipments

func (a *App) shipmentView(ctx context.Context, s ports.Row, withShares bool) (map[string]any, error) {
	shares := []map[string]any{}
	if withShares {
		rows, err := a.Store.Find(ctx, tables.ShipmentShares, ports.Query{TenantIDs: []string{s.Str("tenant_id")}, Filters: []ports.Filter{{Col: "shipment_id", Op: ports.OpEq, Val: s.Str("id")}},
			OrderBy: []ports.Order{{Col: "created_at", Desc: true}}, Limit: 50})
		if err != nil {
			return nil, a.StoreErr(err, "shipment shares")
		}
		for _, sh := range rows {
			shares = append(shares, map[string]any{"link_id": sh.Str("id"), "contact_name": sh.Str("contact_name"), "created_at": sh["created_at"], "expires_at": sh["expires_at"],
				"opened_at": sh["opened_at"], "opens": sh.Int("opens")})
		}
	}
	return map[string]any{"id": s.Str("id"), "tenant_id": s.Str("tenant_id"), "site_id": s.Str("site_id"), "lr_number": s["lr_number"], "client_name": s["client_name"],
		"dock": s.Str("dock"), "direction": s.Str("direction"), "vehicle_plate": s["vehicle_plate"], "started_at": s["started_at"], "ended_at": s["ended_at"],
		"matched_by": orDefault(s.Str("matched_by"), "none"), "proof_status": orDefault(s.Str("proof_status"), "pending"), "summary_clip_id": s["summary_clip_id"],
		"stills": int64(len(s.Strings("still_keys"))), "case_count": s["case_count"], "auto_send": s.Bool("auto_send"), "shares": shares}, nil
}

// ListShipments is GET /shipments.
func (a *App) ListShipments(ctx context.Context, r Req) (map[string]any, error) {
	tenantID, sites, err := a.tenantScope(ctx, r.Tenant, domain.PermVehiclesRead)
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
	f := append(rangeFilters("started_at", from, to), optFilters(r, "proof_status", "direction", "site_id")...)
	if c := strings.TrimSpace(r.Q["client"]); c != "" {
		f = append(f, ports.Filter{Col: "client_name", Op: ports.OpILike, Val: "%" + escapeLike(c) + "%"})
	}
	rows, next, err := a.page(ctx, tables.Shipments, tq(tables.Shipments, tenantID, sites, f...), "started_at", r, 25, 100, "shipments")
	if err != nil {
		return nil, err
	}
	items := []map[string]any{}
	for _, s := range rows {
		v, err := a.shipmentView(ctx, s, true)
		if err != nil {
			return nil, err
		}
		items = append(items, v)
	}
	return pageResult(items, next), nil
}

func escapeLike(s string) string {
	return strings.NewReplacer(`\`, `\\`, "%", `\%`, "_", `\_`).Replace(s)
}

// GetShipment is GET /shipments/{id}.
func (a *App) GetShipment(ctx context.Context, r Req) (map[string]any, error) {
	s, err := a.rowFor(ctx, tables.Shipments, r.ID, domain.PermVehiclesRead, "shipment")
	if err != nil {
		return nil, err
	}
	return a.shipmentView(ctx, s, true)
}

// ShareShipmentProof is POST /shipments/{id}/share: an expiring signed client link.
func (a *App) ShareShipmentProof(ctx context.Context, r Req) (map[string]any, error) {
	s, err := a.rowFor(ctx, tables.Shipments, r.ID, domain.PermClipsExport, "shipment")
	if err != nil {
		return nil, err
	}
	tenantID := s.Str("tenant_id")
	if err := a.RequireWritable(ctx, tenantID, domain.PermClipsExport); err != nil {
		return nil, err
	}
	id := ids.NewV4()
	exp := a.Now().Add(time.Duration(r.Int("expires_hours", 72)) * time.Hour).UTC()
	tok := a.signToken("proof", tenantID, id, exp)
	channel := orDefault(r.Str("channel"), "link")
	if channel == "whatsapp" && r.Str("phone") == "" {
		return nil, problem.Validation("phone", "a WhatsApp share needs the contact's phone")
	}
	row := ports.Row{"id": id, "tenant_id": tenantID, "site_id": s.Str("site_id"), "shipment_id": s.Str("id"), "contact_name": r.Str("contact_name"),
		"phone_e164": nilIfEmpty(r.Str("phone")), "email": nilIfEmpty(strings.ToLower(r.Str("email"))), "channel": channel, "token_hash": tokenHash(tok), "expires_at": exp, "opens": int64(0)}
	optUser(row, "created_by", ctx)
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		if _, _, err := a.Store.Insert(ctx, tables.ShipmentShares, row, ports.InsertOpts{}); err != nil {
			return a.StoreErr(err, "shipment share")
		}
		if s.Str("proof_status") == "ready" {
			if _, err := a.Store.Update(ctx, tables.Shipments, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: s.Str("id")}}},
				ports.Row{"proof_status": "sent"}); err != nil {
				return a.StoreErr(err, "shipment")
			}
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: s.Str("site_id"), Action: "shipment.share", ResourceType: "shipments", ResourceID: s.Str("id"),
			Details: map[string]any{"link_id": id, "contact": r.Str("contact_name"), "phone": maskPhone(r.Str("phone")), "expires_at": exp}})
	})
	if err != nil {
		return nil, err
	}
	url := a.publicURL("/p/" + tok)
	out := map[string]any{"shipment_id": s.Str("id"), "link_id": id, "url": url, "channel": channel, "expires_at": exp, "whatsapp": nil}
	if channel == "whatsapp" {
		out["whatsapp"] = a.sendProofWhatsApp(ctx, s, row, url, orDefault(r.Str("locale"), "en"), exp)
	}
	return out, nil
}

// sendProofWhatsApp sends the shipment_proof template through the notifier
// after the link exists; the outcome is stored on the share (wa_status) and
// returned. Failure never loses the link: the caller can still copy it.
func (a *App) sendProofWhatsApp(ctx context.Context, s, share ports.Row, url, locale string, exp time.Time) map[string]any {
	tenantID := s.Str("tenant_id")
	res := map[string]any{"status": "unavailable", "message_id": nil, "error": nil}
	if a.Shares == nil {
		res["error"] = "WhatsApp sending is not configured"
	} else {
		siteName := ""
		if site, err := a.Store.Find(ctx, tables.Sites, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: s.Str("site_id")}}, Limit: 1}); err == nil && len(site) == 1 {
			siteName = site[0].Str("name")
		}
		ref := orDefault(s.Str("lr_number"), s.Str("dock"))
		mid, err := a.Shares.SendShipmentProof(ctx, ports.ShipmentProofMessage{TenantID: tenantID, ShareID: share.Str("id"), Phone: share.Str("phone_e164"),
			ContactName: share.Str("contact_name"), Locale: locale, Reference: ref, SiteName: siteName, URL: url, ExpiresAt: exp})
		if err != nil {
			res["status"], res["error"] = "failed", firstN(err.Error(), 300)
		} else {
			res["status"], res["message_id"] = "sent", mid
		}
	}
	set := ports.Row{"wa_status": res["status"], "wa_message_id": res["message_id"], "wa_error": res["error"]}
	if _, err := a.Store.Update(WithPrincipal(ctx, SystemPrincipal()), tables.ShipmentShares, ports.Query{TenantIDs: []string{tenantID},
		Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: share.Str("id")}}}, set); err != nil {
		a.Log.WarnContext(ctx, "shipment share status not stored", "share_id", share.Str("id"), "err", err)
	}
	_ = a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: s.Str("site_id"), Action: "shipment.share_whatsapp", ResourceType: "shipment_shares", ResourceID: share.Str("id"),
		Details: map[string]any{"status": res["status"], "phone": maskPhone(share.Str("phone_e164"))}})
	return res
}

// PublicShipmentProof is GET /public/proof/{token} (no login; opens logged).
func (a *App) PublicShipmentProof(ctx context.Context, token, ip string) (map[string]any, error) {
	ctx = WithPrincipal(ctx, SystemPrincipal())
	tenantID, shareID, _, err := a.verifyToken("proof", token)
	if err != nil {
		return nil, problem.NotFound("proof link")
	}
	rows, err := a.Store.Find(ctx, tables.ShipmentShares, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{
		{Col: "id", Op: ports.OpEq, Val: shareID}, {Col: "token_hash", Op: ports.OpEq, Val: tokenHash(token)}, {Col: "revoked_at", Op: ports.OpIsNull}}, Limit: 1})
	if err != nil {
		return nil, a.StoreErr(err, "proof link")
	}
	if len(rows) == 0 {
		return nil, problem.NotFound("proof link")
	}
	sh := rows[0]
	if e := sh.Time("expires_at"); e == nil || !a.Now().Before(*e) {
		return nil, problem.NotFound("proof link")
	}
	ss, err := a.Store.Find(ctx, tables.Shipments, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: sh.Str("shipment_id")}}, Limit: 1})
	if err != nil || len(ss) == 0 {
		return nil, problem.NotFound("proof link")
	}
	s := ss[0]
	set := ports.Row{"opens": sh.Int("opens") + 1}
	if sh["opened_at"] == nil {
		set["opened_at"] = a.Now()
	}
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		if _, err := a.Store.Update(ctx, tables.ShipmentShares, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: sh.Str("id")}}}, set); err != nil {
			return a.StoreErr(err, "proof link")
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: s.Str("site_id"), Action: "shipment.proof_opened", ResourceType: "shipment_shares", ResourceID: sh.Str("id"),
			Details: map[string]any{"ip": MaskIP(ip)}})
	})
	if err != nil {
		return nil, err
	}
	var clip any
	if id := s.Str("summary_clip_id"); id != "" {
		cs, err := a.Store.Find(ctx, tables.Clips, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: id}}, Limit: 1})
		if err == nil && len(cs) == 1 {
			clip = a.signKey(ctx, tenantID, "clips", cs[0].Str("storage_key"))
		}
	}
	stills := []string{}
	for _, k := range s.Strings("still_keys") {
		if u, ok := a.signKey(ctx, tenantID, "snapshots", k).(string); ok {
			stills = append(stills, u)
		}
	}
	var seal, sealedAt, sharedBy any
	if id := s.Str("erp_record_id"); id != "" {
		if er := a.findOne(ctx, tables.ErpRecords, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: id}}}); er != nil {
			seal = nilIfEmpty(er.Str("seal_number"))
		}
	}
	if s.Str("direction") == "load" {
		sealedAt = s["ended_at"]
	}
	if by := sh.Str("created_by"); by != "" {
		if p := a.findOne(ctx, tables.Profiles, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: by}}}); p != nil && p.Str("full_name") != "" {
			sharedBy = maskName(p.Str("full_name"))
		}
	}
	return map[string]any{"shipment_id": s.Str("id"), "lr_number": s["lr_number"], "client_name": s["client_name"], "direction": s.Str("direction"), "started_at": s["started_at"],
		"ended_at": s["ended_at"], "clip_url": clip, "stills": stills, "expires_at": sh["expires_at"], "seal_number": seal, "sealed_at": sealedAt, "shared_by_masked": sharedBy,
		"custody": a.custodyTrail(ctx, tenantID, s.Str("id"), sh.Str("id"))}, nil
}

// ---------------------------------------------------------------------------
// BL-25 packing stations

// ListPackingClips is GET /packing-clips.
func (a *App) ListPackingClips(ctx context.Context, r Req) (map[string]any, error) {
	tenantID, sites, err := a.tenantScope(ctx, r.Tenant, domain.PermClipsRead)
	if err != nil {
		return nil, err
	}
	from, to, err := a.parseRange(r.Q["from"], r.Q["to"], 30*24*time.Hour, 366*24*time.Hour)
	if err != nil {
		return nil, err
	}
	if _, err := uuidParam("site_id", r.Q["site_id"]); err != nil {
		return nil, err
	}
	f := append(rangeFilters("scanned_at", from, to), optFilters(r, "order_id", "station_id", "site_id")...)
	rows, next, err := a.page(ctx, tables.PackingClips, tq(tables.PackingClips, tenantID, sites, f...), "scanned_at", r, 25, 100, "packing clips")
	if err != nil {
		return nil, err
	}
	items := []map[string]any{}
	for _, p := range rows {
		items = append(items, map[string]any{"id": p.Str("id"), "tenant_id": p.Str("tenant_id"), "order_id": p.Str("order_id"), "station_id": p.Str("station_id"),
			"station_name": p.Str("station_name"), "camera_id": p.Str("camera_id"), "scanned_at": p["scanned_at"], "clip_from": p["clip_from"], "clip_to": p["clip_to"],
			"clip_id": p["clip_id"], "status": orDefault(p.Str("status"), "pending"), "source": orDefault(p.Str("source"), "scanner")})
	}
	return pageResult(items, next), nil
}

func (a *App) packingView(ctx context.Context, cfg map[string]any, row ports.Row) ports.Row {
	stations := []map[string]any{}
	for _, s := range cfgList(cfg, "stations") {
		m, _ := s.(map[string]any)
		if m == nil {
			continue
		}
		stations = append(stations, map[string]any{"id": cfgStr(m, "id", ""), "name": cfgStr(m, "name", ""), "camera_id": cfgStr(m, "camera_id", ""), "site_id": cfgStr(m, "site_id", ""),
			"pre_s": cfgInt(m, "pre_s", 10), "post_s": cfgInt(m, "post_s", 60), "scanner_agent_status": "unknown"})
	}
	var upd any
	if row != nil {
		upd = row["updated_at"]
	}
	return withVersion(map[string]any{"stations": stations, "updated_at": upd}, row)
}

// GetPackingStations is GET /packing-stations.
func (a *App) GetPackingStations(ctx context.Context, r Req) (ports.Row, error) {
	tenantID, err := a.ActiveTenant(ctx, r.Tenant, domain.PermCamerasRead)
	if err != nil {
		return nil, err
	}
	cfg, row, err := a.tenantConfig(ctx, tenantID, "packing_stations")
	if err != nil {
		return nil, err
	}
	return a.packingView(ctx, cfg, row), nil
}

// PutPackingStations is PUT /packing-stations (cameras must belong to the tenant; If-Match → 412).
func (a *App) PutPackingStations(ctx context.Context, r Req) (ports.Row, error) {
	tenantID, err := a.ActiveTenant(ctx, r.Tenant, domain.PermCamerasWrite)
	if err != nil {
		return nil, err
	}
	if err := a.RequireWritable(ctx, tenantID, domain.PermCamerasWrite); err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	var out []any
	for _, s := range toAnySlice(r.Body["stations"]) {
		m, _ := s.(map[string]any)
		id := cfgStr(m, "id", "")
		if seen[id] {
			return nil, problem.Validation("stations", "duplicate station id "+id)
		}
		seen[id] = true
		cam, err := a.cameraFor(ctx, cfgStr(m, "camera_id", ""), domain.PermCamerasWrite)
		if err != nil || cam.Str("tenant_id") != tenantID || !strings.EqualFold(cam.Str("site_id"), cfgStr(m, "site_id", "")) {
			return nil, problem.Validation("stations", "station "+id+": the camera must be a camera of the given site")
		}
		out = append(out, map[string]any{"id": id, "name": cfgStr(m, "name", ""), "camera_id": cam.Str("id"), "site_id": cam.Str("site_id"),
			"pre_s": cfgInt(m, "pre_s", 10), "post_s": cfgInt(m, "post_s", 60)})
	}
	if out == nil {
		out = []any{}
	}
	cfg := map[string]any{"stations": out}
	row, err := a.putTenantConfig(ctx, tenantID, "packing_stations", cfg, nil, r.IfMatch)
	if err != nil {
		return nil, err
	}
	return a.packingView(ctx, cfg, row), nil
}

// ---------------------------------------------------------------------------
// BL-31 weighbridge, BL-23 gate photos

// ListWeighbridgeTickets is GET /weighbridge-tickets.
func (a *App) ListWeighbridgeTickets(ctx context.Context, r Req) (map[string]any, error) {
	tenantID, sites, err := a.tenantScope(ctx, r.Tenant, domain.PermVehiclesRead)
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
	f := append(rangeFilters("weighed_at", from, to), optFilters(r, "match", "site_id")...)
	rows, next, err := a.page(ctx, tables.WeighbridgeTickets, tq(tables.WeighbridgeTickets, tenantID, sites, f...), "weighed_at", r, 25, 100, "weighbridge tickets")
	if err != nil {
		return nil, err
	}
	items := []map[string]any{}
	for _, w := range rows {
		items = append(items, map[string]any{"id": w.Str("id"), "tenant_id": w.Str("tenant_id"), "site_id": w.Str("site_id"), "ticket_no": w.Str("ticket_no"), "plate": w.Str("plate"),
			"weighed_at": w["weighed_at"], "gross_kg": w["gross_kg"], "tare_kg": w["tare_kg"], "net_kg": w["net_kg"], "vehicle_seen_id": w["vehicle_seen_id"],
			"match": orDefault(w.Str("match"), "unmatched"), "alert_id": w["alert_id"], "source": orDefault(w.Str("source"), "csv")})
	}
	return pageResult(items, next), nil
}

var frameKinds = map[string]bool{"front": true, "rear": true, "side": true, "top": true, "seal": true}

// VehiclePhotoSet is GET /vehicles-seen/{id}/photos.
func (a *App) VehiclePhotoSet(ctx context.Context, r Req) (map[string]any, error) {
	v, err := a.rowFor(ctx, tables.VehiclesSeen, r.ID, domain.PermVehiclesRead, "vehicle visit")
	if err != nil {
		return nil, err
	}
	tenantID := v.Str("tenant_id")
	frames := []map[string]any{}
	var camIDs []string
	type fr struct {
		cam, at, key, kind string
		q                  any
	}
	var raw []fr
	for _, f := range toAnySlice(v["photo_frames"]) {
		m, _ := f.(map[string]any)
		if m == nil {
			continue
		}
		k := cfgStr(m, "kind", "front")
		if !frameKinds[k] {
			k = "front"
		}
		raw = append(raw, fr{cfgStr(m, "camera_id", ""), cfgStr(m, "at", ""), cfgStr(m, "key", cfgStr(m, "snapshot_key", "")), k, m["quality"]})
		camIDs = append(camIDs, cfgStr(m, "camera_id", ""))
	}
	if len(raw) == 0 { // older visits: entry / exit snapshots only
		if k := v.Str("entry_snapshot_key"); k != "" {
			raw = append(raw, fr{v.Str("entry_camera_id"), timeStr(v.Time("entry_at")), k, "front", nil})
			camIDs = append(camIDs, v.Str("entry_camera_id"))
		}
		if k := v.Str("exit_snapshot_key"); k != "" {
			raw = append(raw, fr{v.Str("exit_camera_id"), timeStr(v.Time("exit_at")), k, "rear", nil})
			camIDs = append(camIDs, v.Str("exit_camera_id"))
		}
	}
	names := map[string]string{}
	if valid := validIDs(camIDs); len(valid) > 0 {
		cs, err := a.Store.Find(ctx, tables.Cameras, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpIn, Val: valid}}, Limit: len(valid)})
		if err != nil {
			return nil, a.StoreErr(err, "cameras")
		}
		for _, c := range cs {
			names[c.Str("id")] = c.Str("name")
		}
	}
	for _, f := range raw {
		u, ok := a.signKey(ctx, tenantID, "snapshots", f.key).(string)
		if !ok || !ids.Valid(f.cam) || f.at == "" {
			continue
		}
		frames = append(frames, map[string]any{"camera_id": strings.ToLower(f.cam), "camera_name": orDefault(names[strings.ToLower(f.cam)], "Camera"), "at": f.at, "url": u, "kind": f.kind, "quality": f.q})
	}
	ocr, erp := v.Str("seal_ocr"), v.Str("seal_erp")
	match := "unknown"
	if ocr != "" && erp != "" {
		match = "mismatch"
		if strings.EqualFold(strings.ReplaceAll(ocr, " ", ""), strings.ReplaceAll(erp, " ", "")) {
			match = "match"
		}
	}
	return map[string]any{"vehicle_seen_id": v.Str("id"), "plate": v["plate"], "damage_notes": v["damage_notes"], "frames": frames,
		"seal": map[string]any{"ocr": nilIfEmpty(ocr), "erp": nilIfEmpty(erp), "match": match}}, nil
}

func validIDs(in []string) []string {
	var out []string
	for _, s := range in {
		if ids.Valid(s) {
			out = append(out, strings.ToLower(s))
		}
	}
	return out
}

func timeStr(t *time.Time) string {
	if t == nil {
		return ""
	}
	return t.UTC().Format(time.RFC3339)
}

// ---------------------------------------------------------------------------
// BL-16 billing exceptions

func billingExceptionView(e ports.Row) ports.Row {
	v := map[string]any{"id": e.Str("id"), "tenant_id": e.Str("tenant_id"), "site_id": e.Str("site_id"), "rule_key": e.Str("rule_key"), "erp_record_id": e["erp_record_id"],
		"bill_no": e.Str("bill_no"), "bill_at": e["bill_at"], "amount_paise": e.Int("amount_paise"), "discount_pct": e["discount_pct"], "staff_name": e["staff_name"],
		"counter": e["counter"], "camera_id": e["camera_id"], "clip_id": e["clip_id"], "clip_from": e["clip_from"], "clip_to": e["clip_to"], "clock_offset_s": e["clock_offset_s"],
		"status": orDefault(e.Str("status"), "new"), "reviewed_by": e["reviewed_by"], "reviewed_at": e["reviewed_at"], "note": e["note"], "created_at": e["created_at"]}
	return withVersion(v, e)
}

// ListBillingExceptions is GET /billing-exceptions.
func (a *App) ListBillingExceptions(ctx context.Context, r Req) (map[string]any, error) {
	tenantID, sites, err := a.tenantScope(ctx, r.Tenant, domain.PermReportsRead)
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
	f := append(rangeFilters("bill_at", from, to), optFilters(r, "status", "rule_key", "site_id")...)
	rows, next, err := a.page(ctx, tables.BillingExceptions, tq(tables.BillingExceptions, tenantID, sites, f...), "bill_at", r, 25, 100, "billing exceptions")
	if err != nil {
		return nil, err
	}
	items := []map[string]any{}
	for _, e := range rows {
		v := billingExceptionView(e)
		delete(v, "version")
		items = append(items, v)
	}
	return pageResult(items, next), nil
}

// GetBillingException is GET /billing-exceptions/{id} (ETag = version).
func (a *App) GetBillingException(ctx context.Context, r Req) (ports.Row, error) {
	e, err := a.rowFor(ctx, tables.BillingExceptions, r.ID, domain.PermReportsRead, "billing exception")
	if err != nil {
		return nil, err
	}
	return billingExceptionView(e), nil
}

// ReviewBillingException is PATCH /billing-exceptions/{id} (If-Match → 412).
func (a *App) ReviewBillingException(ctx context.Context, r Req) (ports.Row, error) {
	e, err := a.rowFor(ctx, tables.BillingExceptions, r.ID, domain.PermIncidentsWrite, "billing exception")
	if err != nil {
		return nil, err
	}
	want, check, err := ifMatchVersion(r.IfMatch)
	if err != nil {
		return nil, err
	}
	if check && e.Int("version") != want {
		return nil, errVersion
	}
	set := ports.Row{"status": r.Str("status"), "note": nilIfEmpty(r.Str("note")), "reviewed_at": a.Now(), "version": e.Int("version") + 1}
	optUser(set, "reviewed_by", ctx)
	var out ports.Row
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		rows, err := a.Store.Update(ctx, tables.BillingExceptions, ports.Query{TenantIDs: []string{e.Str("tenant_id")}, Filters: []ports.Filter{
			{Col: "id", Op: ports.OpEq, Val: e.Str("id")}, {Col: "version", Op: ports.OpEq, Val: e.Int("version")}}}, set)
		if err != nil {
			return a.StoreErr(err, "billing exception")
		}
		if len(rows) == 0 {
			return errVersion
		}
		out = rows[0]
		return a.Audit(ctx, AuditEntry{TenantID: e.Str("tenant_id"), SiteID: e.Str("site_id"), Action: "billing_exception.review", ResourceType: "billing_exceptions", ResourceID: e.Str("id"),
			Details: map[string]any{"status": r.Str("status"), "from": e.Str("status")}})
	})
	if err != nil {
		return nil, err
	}
	return billingExceptionView(out), nil
}

var defaultExceptionRules = []any{
	map[string]any{"key": "void", "kind": "void", "threshold": nil, "enabled": true},
	map[string]any{"key": "return", "kind": "return", "threshold": nil, "enabled": true},
	map[string]any{"key": "discount_over_20", "kind": "discount_over", "threshold": 20.0, "enabled": true},
	map[string]any{"key": "manual_price", "kind": "manual_price", "threshold": nil, "enabled": false},
}

func exceptionRulesView(cfg map[string]any, row ports.Row) ports.Row {
	rules := cfgList(cfg, "rules")
	if row == nil {
		rules = defaultExceptionRules
	}
	out := []map[string]any{}
	for _, x := range rules {
		m, _ := x.(map[string]any)
		if m == nil {
			continue
		}
		out = append(out, map[string]any{"key": cfgStr(m, "key", ""), "kind": cfgStr(m, "kind", "void"), "threshold": cfgNum(m, "threshold"), "enabled": cfgBool(m, "enabled", false)})
	}
	var upd any
	if row != nil {
		upd = row["updated_at"]
	}
	return withVersion(map[string]any{"rules": out, "digest_whatsapp": cfgBool(cfg, "digest_whatsapp", false), "updated_at": upd}, row)
}

// GetBillingExceptionRules is GET /billing-exception-rules.
func (a *App) GetBillingExceptionRules(ctx context.Context, r Req) (ports.Row, error) {
	tenantID, err := a.ActiveTenant(ctx, r.Tenant, domain.PermIntegrationsRead)
	if err != nil {
		return nil, err
	}
	cfg, row, err := a.tenantConfig(ctx, tenantID, "billing_exception_rules")
	if err != nil {
		return nil, err
	}
	return exceptionRulesView(cfg, row), nil
}

// PutBillingExceptionRules is PUT /billing-exception-rules (If-Match → 412).
func (a *App) PutBillingExceptionRules(ctx context.Context, r Req) (ports.Row, error) {
	tenantID, err := a.ActiveTenant(ctx, r.Tenant, domain.PermIntegrationsWrite)
	if err != nil {
		return nil, err
	}
	if err := a.RequireWritable(ctx, tenantID, domain.PermIntegrationsWrite); err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	rules := []any{}
	for _, x := range toAnySlice(r.Body["rules"]) {
		m, _ := x.(map[string]any)
		k := cfgStr(m, "key", "")
		if seen[k] {
			return nil, problem.Validation("rules", "duplicate rule key "+k)
		}
		seen[k] = true
		kind := cfgStr(m, "kind", "")
		th := cfgNum(m, "threshold")
		if (kind == "discount_over" || kind == "amount_over") && th == nil {
			return nil, problem.Validation("rules", "rule "+k+" needs a threshold")
		}
		if kind == "discount_over" {
			if f, _ := th.(float64); f > 100 {
				return nil, problem.Validation("rules", "rule "+k+": a discount threshold is a percentage (0–100)")
			}
		}
		rules = append(rules, map[string]any{"key": k, "kind": kind, "threshold": th, "enabled": cfgBool(m, "enabled", false)})
	}
	cfg := map[string]any{"rules": rules, "digest_whatsapp": r.Bool("digest_whatsapp", false)}
	row, err := a.putTenantConfig(ctx, tenantID, "billing_exception_rules", cfg, nil, r.IfMatch)
	if err != nil {
		return nil, err
	}
	return exceptionRulesView(cfg, row), nil
}

// ---------------------------------------------------------------------------
// BL-15 appearance search (opt-in; never face identity)

// AppearanceSearch is POST /search/appearance.
func (a *App) AppearanceSearch(ctx context.Context, r Req) (map[string]any, error) {
	tenantID, sites, err := a.tenantScope(ctx, r.Tenant, domain.PermEventsRead)
	if err != nil {
		return nil, err
	}
	if !a.featureOn(ctx, "appearance_search", tenantID) {
		return nil, problem.Conflict("appearance_search_disabled", "appearance search is off for this organisation")
	}
	started := a.Now()
	kind := r.Str("kind")
	from, to, err := a.parseRange(r.Str("from"), r.Str("to"), 24*time.Hour, 30*24*time.Hour)
	if err != nil {
		return nil, err
	}
	var siteID string
	if s := r.Str("site_id"); s != "" {
		site, err := a.siteFor(ctx, s, domain.PermEventsRead)
		if err != nil || site.Str("tenant_id") != tenantID {
			return nil, problem.Validation("site_id", "unknown site")
		}
		siteID = site.Str("id")
	}
	cams := []string{}
	for _, c := range r.Strs("camera_ids") {
		cam, err := a.cameraFor(ctx, c, domain.PermEventsRead)
		if err != nil || cam.Str("tenant_id") != tenantID {
			return nil, problem.Validation("camera_ids", "unknown camera "+c)
		}
		cams = append(cams, cam.Str("id"))
	}
	limit := int(r.Int("limit", 25))
	// seed: an explicit track / event / clip of the tenant
	seedF := []ports.Filter{{Col: "kind", Op: ports.OpEq, Val: kind}}
	switch {
	case r.Str("track_id") != "":
		seedF = append(seedF, ports.Filter{Col: "track_id", Op: ports.OpEq, Val: r.Str("track_id")})
	case r.Str("event_id") != "":
		seedF = append(seedF, ports.Filter{Col: "event_id", Op: ports.OpEq, Val: strings.ToLower(r.Str("event_id"))})
	case r.Str("clip_id") != "":
		clip, err := a.rowFor(ctx, tables.Clips, r.Str("clip_id"), domain.PermClipsRead, "clip")
		if err != nil {
			return nil, err
		}
		seedF = append(seedF, ports.Filter{Col: "camera_id", Op: ports.OpEq, Val: clip.Str("camera_id")})
		if t := clip.Time("started_at"); t != nil {
			seedF = append(seedF, ports.Filter{Col: "at", Op: ports.OpGte, Val: *t})
		}
	default:
		seedF = nil
	}
	results := []map[string]any{}
	if seedF != nil {
		seeds, err := a.Store.Find(ctx, tables.AppearanceEmbeddings, ports.Query{TenantIDs: []string{tenantID}, SiteIDs: sites, Filters: seedF, OrderBy: []ports.Order{{Col: "at"}}, Limit: 1})
		if err != nil {
			return nil, a.StoreErr(err, "appearance")
		}
		if len(seeds) == 0 {
			return nil, problem.NotFound("appearance track")
		}
		rpc, ok := a.Store.(ports.RPC)
		if !ok {
			return nil, problem.Unavailable("appearance search is not available", nil)
		}
		var site any
		if siteID != "" {
			site = siteID
		}
		out, err := rpc.CallJSON(WithPrincipal(ctx, SystemPrincipal()), "wm.search_appearance_seed", tenantID, seeds[0].Str("id"), kind, site, cams, from, to, limit+1)
		if err != nil {
			return nil, a.StoreErr(err, "appearance search")
		}
		allowed := boolSet(sites)
		for _, x := range toAnySlice(out) {
			m, _ := x.(map[string]any)
			if m == nil || cfgStr(m, "id", "") == seeds[0].Str("id") || (len(sites) > 0 && !allowed[cfgStr(m, "site_id", "")]) {
				continue
			}
			results = append(results, a.appearanceResult(ctx, tenantID, m))
		}
	} else {
		// attribute search: newest matching descriptors
		f := append(rangeFilters("at", from, to), ports.Filter{Col: "kind", Op: ports.OpEq, Val: kind})
		if siteID != "" {
			f = append(f, ports.Filter{Col: "site_id", Op: ports.OpEq, Val: siteID})
		}
		if len(cams) > 0 {
			f = append(f, ports.Filter{Col: "camera_id", Op: ports.OpIn, Val: cams})
		}
		attrs, _ := r.Body["attributes"].(map[string]any)
		if len(attrs) > 0 {
			f = append(f, ports.Filter{Col: "attributes", Op: ports.OpContains, Val: attrs})
		}
		rows, err := a.Store.Find(ctx, tables.AppearanceEmbeddings, ports.Query{TenantIDs: []string{tenantID}, SiteIDs: sites, Filters: f, OrderBy: []ports.Order{{Col: "at", Desc: true}}, Limit: limit})
		if err != nil {
			return nil, a.StoreErr(err, "appearance")
		}
		for _, e := range rows {
			results = append(results, a.appearanceResult(ctx, tenantID, map[string]any{"track_id": e.Str("track_id"), "camera_id": e.Str("camera_id"), "site_id": e.Str("site_id"),
				"event_id": e["event_id"], "at": e["at"], "score": 1.0, "snapshot_key": e.Str("snapshot_key"), "attributes": e["attributes"]}))
		}
	}
	if len(results) > limit {
		results = results[:limit]
	}
	qid := ids.NewV4()
	if err := a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: siteID, Action: "appearance.search", ResourceType: "appearance_embeddings", ResourceID: qid,
		Details: map[string]any{"kind": kind, "seeded": seedF != nil, "results": len(results)}}); err != nil {
		return nil, err
	}
	return map[string]any{"query_id": qid, "kind": kind, "took_ms": a.Now().Sub(started).Milliseconds(), "results": results}, nil
}

func (a *App) appearanceResult(ctx context.Context, tenantID string, m map[string]any) map[string]any {
	attrs := map[string]any{}
	if am, ok := m["attributes"].(map[string]any); ok {
		for k, v := range am {
			switch x := v.(type) {
			case string:
				attrs[k] = x
			case bool:
				if x {
					attrs[k] = "yes"
				} else {
					attrs[k] = "no"
				}
			}
		}
	}
	score := toF(m["score"])
	return map[string]any{"track_id": cfgStr(m, "track_id", ""), "camera_id": cfgStr(m, "camera_id", ""), "site_id": cfgStr(m, "site_id", ""), "event_id": m["event_id"],
		"at": m["at"], "score": score, "snapshot_url": a.signKey(ctx, tenantID, "snapshots", cfgStr(m, "snapshot_key", "")), "attributes": attrs}
}

// ---------------------------------------------------------------------------
// BL-46 tenant SSO (client secret write-only via the secret store)

func ssoView(tenantID string, cfg map[string]any, row ports.Row) ports.Row {
	var upd any
	if row != nil {
		upd = row["updated_at"]
	}
	proto := any(nil)
	if p := cfgStr(cfg, "protocol", ""); p != "" {
		proto = p
	}
	opt := func(k string) any {
		if v := cfgStr(cfg, k, ""); v != "" {
			return v
		}
		return nil
	}
	return withVersion(map[string]any{"tenant_id": tenantID, "enabled": cfgBool(cfg, "enabled", false), "protocol": proto, "issuer": opt("issuer"), "client_id": opt("client_id"),
		"metadata_url": opt("metadata_url"), "domains": strsOrEmpty(cfg["domains"]), "enforced": cfgBool(cfg, "enforced", false), "scim_enabled": cfgBool(cfg, "scim_enabled", false),
		"updated_at": upd}, row)
}

// GetSSOConfig is GET /sso/config.
func (a *App) GetSSOConfig(ctx context.Context, r Req) (ports.Row, error) {
	tenantID, err := a.ActiveTenant(ctx, r.Tenant, domain.PermRolesWrite)
	if err != nil {
		return nil, err
	}
	cfg, row, err := a.tenantConfig(ctx, tenantID, "sso")
	if err != nil {
		return nil, err
	}
	return ssoView(tenantID, cfg, row), nil
}

// PutSSOConfig is PUT /sso/config. URLs must be https; the client secret is
// stored in the secret store (never in the config row or the audit log).
func (a *App) PutSSOConfig(ctx context.Context, r Req) (ports.Row, error) {
	tenantID, err := a.ActiveTenant(ctx, r.Tenant, domain.PermRolesWrite)
	if err != nil {
		return nil, err
	}
	if err := a.RequireWritable(ctx, tenantID, domain.PermRolesWrite); err != nil {
		return nil, err
	}
	for _, k := range []string{"issuer", "metadata_url"} {
		if v := r.Str(k); v != "" && !strings.HasPrefix(strings.ToLower(v), "https://") {
			return nil, problem.Validation(k, k+" must be an https URL")
		}
	}
	domains := []string{}
	for _, d := range r.Strs("domains") {
		d = strings.ToLower(strings.TrimSpace(d))
		if !strings.Contains(d, ".") || strings.ContainsAny(d, " /@:") {
			return nil, problem.Validation("domains", "invalid email domain "+d)
		}
		domains = append(domains, d)
	}
	enabled := r.Bool("enabled", false)
	if enabled && (r.Str("protocol") == "" || len(domains) == 0) {
		return nil, problem.Validation("protocol", "enabling SSO needs a protocol and at least one email domain")
	}
	if r.Bool("enforced", false) && !enabled {
		return nil, problem.Validation("enforced", "SSO can only be enforced when enabled")
	}
	cfg := map[string]any{"enabled": enabled, "protocol": r.Str("protocol"), "issuer": r.Str("issuer"), "client_id": r.Str("client_id"), "metadata_url": r.Str("metadata_url"),
		"domains": domains, "enforced": r.Bool("enforced", false), "scim_enabled": r.Bool("scim_enabled", false)}
	_, cur, err := a.tenantConfig(ctx, tenantID, "sso")
	if err != nil {
		return nil, err
	}
	extra := ports.Row{}
	if sec := r.Str("client_secret"); sec != "" {
		if a.Secrets == nil {
			return nil, problem.Unavailable("secret store unavailable", nil)
		}
		sid := ""
		if cur != nil {
			sid = cur.Str("secret_id")
		}
		newID, err := a.Secrets.PutSecret(ctx, sid, "sso:"+tenantID, sec)
		if err != nil {
			return nil, problem.Unavailable("could not store the client secret", nil)
		}
		extra["secret_id"] = newID
	}
	row, err := a.putTenantConfig(ctx, tenantID, "sso", cfg, extra, r.IfMatch)
	if err != nil {
		return nil, err
	}
	return ssoView(tenantID, cfg, row), nil
}
