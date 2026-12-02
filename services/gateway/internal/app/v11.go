package app

// Contract v1.1 R7 gateway API additions for web/mobile: dashboard, platform
// overview, recorder test/discover, assistant proxy, aggregate notification
// settings, vertical reports, DLQ replay, support impersonation (read-only
// view-as) and push subscriptions.

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/logx"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/schema"
	"github.com/watchman/gateway/internal/tables"
)

// Permissions added by contract v1.1 (R6 identity mapping, migration 0018).
const (
	PermAssistantUse = "assistant:use"
	PermImpersonate  = "platform:impersonate"
)

// ---------------------------------------------------------------------------
// active tenant

// ActiveTenant resolves the tenant a tenant-scoped call operates on: the
// explicit value (X-WM-Tenant-Id header / tenant_id query), else the caller's
// only tenant. Platform staff and multi-tenant users must name one.
func (a *App) ActiveTenant(ctx context.Context, explicit, perm string) (string, error) {
	p := PrincipalFrom(ctx)
	if p == nil {
		return "", problem.Unauthorized("authentication required")
	}
	if explicit != "" {
		n, err := ids.Normalize(explicit)
		if err != nil {
			return "", problem.Validation("tenant_id", "X-WM-Tenant-Id / tenant_id must be a UUID")
		}
		if err := a.Require(ctx, perm, domain.Target{TenantID: n}); err != nil {
			return "", err
		}
		return n, nil
	}
	if p.APIKeyTenant != "" {
		return p.APIKeyTenant, nil
	}
	tids, all := p.TenantIDs(perm, a.Now())
	if len(tids) == 1 && !all {
		return tids[0], nil
	}
	if len(tids) == 0 && !all {
		return "", problem.Forbidden("missing permission " + perm)
	}
	return "", problem.Validation("tenant_required", "select a tenant with the X-WM-Tenant-Id header")
}

func (a *App) can(ctx context.Context, perm, tenantID string) bool {
	p := PrincipalFrom(ctx)
	return p != nil && p.Can(perm, domain.Target{TenantID: tenantID}, a.Now())
}

// siteScope returns the site restriction of the caller for perm in tenant (nil = all sites).
func (a *App) siteScope(ctx context.Context, perm, tenantID string) []string {
	return PrincipalFrom(ctx).SiteRestriction(perm, tenantID, a.Now())
}

// ---------------------------------------------------------------------------
// dashboard

// Dashboard aggregates the tenant home screen (GET /dashboard).
func (a *App) Dashboard(ctx context.Context, tenantHint string) (map[string]any, error) {
	tenantID, err := a.ActiveTenant(ctx, tenantHint, domain.PermAlertsRead)
	if err != nil {
		return nil, err
	}
	now := a.Now()
	tq := []string{tenantID}
	count := func(t *ports.Table, perm string, f ...ports.Filter) (int64, error) {
		q := ports.Query{TenantIDs: tq, SiteIDs: a.siteScope(ctx, perm, tenantID), SiteNullOK: true, Filters: f}
		if t.SiteCol == "" {
			q.SiteIDs = nil
		}
		return a.Store.Count(ctx, t, q)
	}
	out := map[string]any{"tenant_id": tenantID, "generated_at": now}
	if tr, err := a.Store.Find(ctx, tables.Tenants, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: tenantID}}, Limit: 1}); err == nil && len(tr) == 1 {
		out["tenant"] = map[string]any{"id": tenantID, "name": tr[0].Str("name"), "vertical": tr[0].Str("vertical"), "status": tr[0].Str("status")}
	} else if err != nil {
		return nil, a.StoreErr(err, "tenant")
	}
	bySev := map[string]int64{}
	var openTotal int64
	for _, s := range []string{"info", "low", "medium", "high", "critical"} {
		n, err := count(tables.Alerts, domain.PermAlertsRead, ports.Filter{Col: "severity", Op: ports.OpEq, Val: s}, ports.Filter{Col: "status", Op: ports.OpIn, Val: []string{"open", "escalated"}})
		if err != nil {
			return nil, a.StoreErr(err, "alerts")
		}
		bySev[s], openTotal = n, openTotal+n
	}
	alerts24, err := count(tables.Alerts, domain.PermAlertsRead, ports.Filter{Col: "created_at", Op: ports.OpGte, Val: now.Add(-24 * time.Hour)}, ports.Filter{Col: "status", Op: ports.OpNeq, Val: "suppressed"})
	if err != nil {
		return nil, a.StoreErr(err, "alerts")
	}
	out["alerts"] = map[string]any{"open_total": openTotal, "open_by_severity": bySev, "last_24h": alerts24}
	recentQ := ports.Query{TenantIDs: tq, SiteIDs: a.siteScope(ctx, domain.PermAlertsRead, tenantID), SiteNullOK: true,
		Filters: []ports.Filter{{Col: "status", Op: ports.OpNeq, Val: "suppressed"}}, OrderBy: []ports.Order{{Col: "created_at", Desc: true}}, Limit: 10}
	recent, err := a.Store.Find(ctx, tables.Alerts, recentQ)
	if err != nil {
		return nil, a.StoreErr(err, "alerts")
	}
	items := make([]map[string]any, 0, len(recent))
	for _, r := range recent {
		items = append(items, map[string]any{"id": r.Str("id"), "rule_id": r.Str("rule_id"), "severity": r.Str("severity"), "status": r.Str("status"),
			"title": r["title"], "site_id": r.Str("site_id"), "camera_id": r["camera_id"], "unverified": r.Bool("unverified"), "created_at": r["created_at"]})
	}
	out["recent_alerts"] = items
	if a.can(ctx, domain.PermCamerasRead, tenantID) {
		cams := map[string]int64{}
		var total int64
		for _, s := range []string{"unknown", "online", "degraded", "offline", "tampered", "auth_failed", "unreachable"} {
			n, err := count(tables.Cameras, domain.PermCamerasRead, ports.Filter{Col: "status", Op: ports.OpEq, Val: s})
			if err != nil {
				return nil, a.StoreErr(err, "cameras")
			}
			cams[s], total = n, total+n
		}
		out["cameras"] = map[string]any{"total": total, "by_status": cams}
	}
	if a.can(ctx, domain.PermSitesRead, tenantID) {
		n, err := a.Store.Count(ctx, tables.Sites, ports.Query{TenantIDs: tq})
		if err != nil {
			return nil, a.StoreErr(err, "sites")
		}
		out["sites"] = map[string]any{"total": n}
	}
	if a.can(ctx, domain.PermEventsRead, tenantID) {
		n, err := count(tables.Events, domain.PermEventsRead, ports.Filter{Col: "started_at", Op: ports.OpGte, Val: now.Add(-24 * time.Hour)})
		if err != nil {
			return nil, a.StoreErr(err, "events")
		}
		out["events_24h"] = n
	}
	if a.can(ctx, domain.PermVehiclesRead, tenantID) {
		n, err := count(tables.VehiclesSeen, domain.PermVehiclesRead, ports.Filter{Col: "status", Op: ports.OpEq, Val: "on_site"})
		if err != nil {
			return nil, a.StoreErr(err, "vehicles")
		}
		out["vehicles_on_site"] = n
	}
	em, err := a.activeEmergencies(ctx, tenantID)
	if err != nil {
		return nil, a.StoreErr(err, "emergency")
	}
	ems := make([]map[string]any, 0, len(em))
	for _, e := range em {
		ems = append(ems, map[string]any{"id": e.ID, "action": e.Action, "tenant_id": nilIfEmpty(e.TenantID), "site_id": nilIfEmpty(e.SiteID), "until": e.Until, "reason": e.Reason})
	}
	out["active_emergencies"] = ems
	return out, nil
}

// AdminOverview is the WatchMAN ops console summary (GET /admin/overview).
func (a *App) AdminOverview(ctx context.Context) (map[string]any, error) {
	out, err := a.SystemOverview(ctx)
	if err != nil {
		return nil, err
	}
	all := ports.Query{AllTenants: true}
	q := all
	q.Filters = []ports.Filter{{Col: "status", Op: ports.OpEq, Val: "open"}}
	if n, err := a.Store.Count(ctx, tables.SupportTickets, q); err == nil {
		out["open_support_tickets"] = n
	}
	q.Filters = []ports.Filter{{Col: "created_at", Op: ports.OpGte, Val: a.Now().Add(-24 * time.Hour)}, {Col: "status", Op: ports.OpNeq, Val: "suppressed"}}
	if n, err := a.Store.Count(ctx, tables.Alerts, q); err == nil {
		out["alerts_24h"] = n
	}
	q.Filters = []ports.Filter{{Col: "status", Op: ports.OpEq, Val: "on_site"}}
	if n, err := a.Store.Count(ctx, tables.VehiclesSeen, q); err == nil {
		out["vehicles_on_site"] = n
	}
	recent, err := a.Store.Find(ctx, tables.Tenants, ports.Query{AllTenants: true, OrderBy: []ports.Order{{Col: "created_at", Desc: true}}, Limit: 10})
	if err != nil {
		return nil, a.StoreErr(err, "tenants")
	}
	rt := make([]map[string]any, 0, len(recent))
	for _, r := range recent {
		rt = append(rt, map[string]any{"id": r.Str("id"), "name": r.Str("name"), "vertical": r.Str("vertical"), "status": r.Str("status"), "created_at": r["created_at"]})
	}
	out["recent_tenants"] = rt
	return out, nil
}

// ---------------------------------------------------------------------------
// assistant proxy

// AssistantQuerySchema validates POST /assistant/query.
var AssistantQuerySchema = schema.Obj(schema.S{"text": schema.StrMin(1, 2000), "locale": schema.Enum("en", "ta"),
	"conversation_id": schema.UUID(), "site_id": schema.UUID(), "tenant_id": schema.UUID()}, "text")

var assistantV = schema.MustCompile(AssistantQuerySchema)

// AssistantQuery proxies a web/mobile chat question to ai-brain with the
// caller's tenant and user (ai-brain enforces tenant scope again).
func (a *App) AssistantQuery(ctx context.Context, tenantHint string, raw []byte) (ports.AssistantResponse, error) {
	var out ports.AssistantResponse
	body, err := assistantV.ValidateJSON(raw)
	if err != nil {
		return out, err
	}
	if t, ok := body["tenant_id"].(string); ok && tenantHint == "" {
		tenantHint = t
	}
	tenantID, err := a.ActiveTenant(ctx, tenantHint, PermAssistantUse)
	if err != nil {
		return out, err
	}
	p := PrincipalFrom(ctx)
	if p.UserID == "" {
		return out, problem.Forbidden("the assistant needs a user session")
	}
	req := ports.AssistantRequest{TenantID: tenantID, UserID: p.UserID, Text: body["text"].(string), Locale: "ta"}
	if l, ok := body["locale"].(string); ok {
		req.Locale = l
	} else if prof, err := a.Store.Find(ctx, tables.Profiles, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: p.UserID}}, Limit: 1}); err == nil && len(prof) == 1 {
		req.Locale = orDefault(prof[0].Str("locale"), "ta")
	}
	if s, ok := body["site_id"].(string); ok {
		if err := a.Require(ctx, PermAssistantUse, domain.Target{TenantID: tenantID, SiteID: strings.ToLower(s)}); err != nil {
			return out, err
		}
		req.SiteID = strings.ToLower(s)
	}
	if c, ok := body["conversation_id"].(string); ok {
		req.ConversationID = strings.ToLower(c)
	}
	if a.Assistant == nil {
		return out, problem.Unavailable("assistant is not configured", nil)
	}
	res, err := a.Assistant.AssistantQuery(ctx, req)
	if err != nil {
		var pe *problem.Error
		if errors.As(err, &pe) {
			return out, err
		}
		return out, problem.Unavailable("assistant unavailable", err)
	}
	return a.signParts(ctx, res), nil
}

// ---------------------------------------------------------------------------
// recorder test / discover

// RecorderTestSchema validates POST /recorders/test (web and mobile shapes).
var RecorderTestSchema = schema.Obj(schema.S{"recorder_id": schema.UUID(), "tenant_id": schema.UUID(), "site_id": schema.UUID(),
	"host": schema.Pattern(`^[A-Za-z0-9.:-]{1,253}$`), "rtsp_port": schema.Int(1, 65535), "path": schema.Pattern(`^/[A-Za-z0-9/_.?=&%-]{0,255}$`),
	"vendor": schema.Enum("xmeye", "dahua", "hikvision", "cpplus", "prama", "uniview", "onvif", "generic"), "channel": schema.Int(1, 256),
	"username": schema.StrMin(1, 128), "password": schema.StrMin(1, 256),
	"credentials": schema.Obj(schema.S{"username": schema.StrMin(1, 128), "password": schema.StrMin(1, 256)}, "username", "password")})

// rtspPath returns the vendor's RTSP path for a channel (main or sub stream).
// Paths never embed credentials.
func rtspPath(vendor string, channel int, sub bool) string {
	if channel <= 0 {
		channel = 1
	}
	switch vendor {
	case "hikvision", "prama":
		return fmt.Sprintf("/Streaming/Channels/%d0%d", channel, map[bool]int{false: 1, true: 2}[sub])
	case "dahua", "cpplus":
		return fmt.Sprintf("/cam/realmonitor?channel=%d&subtype=%d", channel, map[bool]int{false: 0, true: 1}[sub])
	case "uniview":
		return fmt.Sprintf("/unicast/c%d/s%d/live", channel, map[bool]int{false: 0, true: 1}[sub])
	}
	return "/"
}

func probeErrorCode(r ports.ProbeResult) any {
	switch {
	case !r.Reachable && strings.Contains(r.Error, "timeout"):
		return "timeout"
	case !r.Reachable:
		return "unreachable"
	case r.RTSPStatus == 0:
		return "unsupported"
	case r.RTSPStatus == 401 || (r.AuthOK != nil && !*r.AuthOK && r.RTSPStatus == 401):
		return "auth_failed"
	case r.RTSPStatus == 453 || r.RTSPStatus == 503:
		return "max_connections"
	case r.AuthOK != nil && !*r.AuthOK:
		return "other"
	}
	return nil
}

// RecorderDiscoverSchema validates POST /recorders/discover.
var RecorderDiscoverSchema = schema.Obj(schema.S{"tenant_id": schema.UUID(), "site_id": schema.UUID(), "cidr": schema.Pattern(`^[0-9.]{7,15}/(2[4-9]|3[0-2])$`),
	"hosts": schema.Arr(schema.Pattern(`^[A-Za-z0-9.:-]{1,253}$`), 256), "ports": schema.Arr(schema.Int(1, 65535), 8)}, "site_id")

var (
	recorderTestV     = schema.MustCompile(RecorderTestSchema)
	recorderDiscoverV = schema.MustCompile(RecorderDiscoverSchema)
)

// probeAllowed blocks loopback, link-local (cloud metadata), unspecified and
// multicast targets (SSRF guard); DVRs live on private site networks reached
// through site connectors.
func probeAllowed(host string) error {
	ips, err := net.DefaultResolver.LookupIPAddr(context.Background(), host)
	if err != nil || len(ips) == 0 {
		if ip := net.ParseIP(host); ip != nil {
			ips = []net.IPAddr{{IP: ip}}
		} else {
			return problem.Validation("recorder.host", "host does not resolve")
		}
	}
	for _, ip := range ips {
		if ip.IP.IsLoopback() || ip.IP.IsLinkLocalUnicast() || ip.IP.IsLinkLocalMulticast() || ip.IP.IsUnspecified() || ip.IP.IsMulticast() {
			return problem.Validation("recorder.host", "host is not an allowed recorder address")
		}
	}
	return nil
}

// TestRecorder probes one DVR/NVR (stored recorder or ad-hoc host) for
// reachability, RTSP and credentials. Credentials are never logged or stored.
func (a *App) TestRecorder(ctx context.Context, raw []byte) (map[string]any, error) {
	body, err := recorderTestV.ValidateJSON(raw)
	if err != nil {
		return nil, err
	}
	str := func(k string) string { s, _ := body[k].(string); return s }
	host, port, user, pass := str("host"), 554, str("username"), str("password")
	if c, ok := body["credentials"].(map[string]any); ok {
		user, pass = c["username"].(string), c["password"].(string)
	}
	if v, ok := body["rtsp_port"].(float64); ok {
		port = int(v)
	}
	channel := 1
	if v, ok := body["channel"].(float64); ok {
		channel = int(v)
	}
	vendor := str("vendor")
	tenantID, siteID := strings.ToLower(str("tenant_id")), strings.ToLower(str("site_id"))
	if tenantID == "" && siteID != "" && str("recorder_id") == "" {
		q, err := a.ScopeQuery(ctx, domain.PermCamerasWrite, "")
		if err != nil {
			return nil, err
		}
		q.Filters, q.Limit, q.SiteIDs = []ports.Filter{{Col: "id", Op: ports.OpEq, Val: siteID}}, 1, nil
		sites, err := a.Store.Find(ctx, tables.Sites, q)
		if err != nil {
			return nil, a.StoreErr(err, "site")
		}
		if len(sites) == 0 {
			return nil, problem.NotFound("site")
		}
		tenantID = sites[0].Str("tenant_id")
	}
	if rid := str("recorder_id"); rid != "" {
		q, err := a.ScopeQuery(ctx, domain.PermCamerasWrite, tenantID)
		if err != nil {
			return nil, err
		}
		q.Filters, q.Limit = []ports.Filter{{Col: "id", Op: ports.OpEq, Val: strings.ToLower(rid)}}, 1
		rows, err := a.Store.Find(ctx, tables.Recorders, q)
		if err != nil {
			return nil, a.StoreErr(err, "recorder")
		}
		if len(rows) == 0 {
			return nil, problem.NotFound("recorder")
		}
		tenantID, siteID = rows[0].Str("tenant_id"), rows[0].Str("site_id")
		if host == "" {
			host, port = rows[0].Str("host"), int(rows[0].Int("rtsp_port"))
		}
		if vendor == "" {
			vendor = rows[0].Str("vendor")
		}
	} else {
		if host == "" || tenantID == "" {
			return nil, problem.Validation("recorder.target", "recorder_id, or site_id/tenant_id and host, are required")
		}
	}
	if err := a.Require(ctx, domain.PermCamerasWrite, domain.Target{TenantID: tenantID, SiteID: siteID}); err != nil {
		return nil, err
	}
	if err := probeAllowed(host); err != nil {
		return nil, err
	}
	if a.Prober == nil {
		return nil, problem.Unavailable("recorder probing is not configured", nil)
	}
	path := str("path")
	if path == "" {
		path = rtspPath(vendor, channel, false)
	}
	res := a.Prober.Probe(ctx, host, port, path, user, pass)
	var subOK any
	if res.AuthOK != nil && *res.AuthOK && str("path") == "" && rtspPath(vendor, channel, true) != path {
		sub := a.Prober.Probe(ctx, host, port, rtspPath(vendor, channel, true), user, pass)
		subOK = sub.AuthOK != nil && *sub.AuthOK
	}
	ok := res.Reachable && res.RTSPStatus > 0 && (res.AuthOK == nil || *res.AuthOK)
	if user != "" && res.AuthOK == nil {
		ok = false
	}
	msg := res.Error
	if ok {
		msg = "RTSP reachable"
		if res.AuthOK != nil {
			msg = "RTSP reachable, credentials accepted"
		}
	}
	_ = a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: siteID, Action: "recorder.test", ResourceType: "recorders", ResourceID: str("recorder_id"),
		Details: map[string]any{"host": host, "port": port, "reachable": res.Reachable, "rtsp_status": res.RTSPStatus, "ok": ok}})
	return map[string]any{"ok": ok, "latency_ms": res.LatencyMS, "channels_detected": nil, "substream_ok": subOK, "resolution": nil,
		"codec": nilIfEmpty(res.Codec), "error_code": probeErrorCode(res), "message": nilIfEmpty(msg),
		"tenant_id": tenantID, "site_id": nilIfEmpty(siteID), "result": res, "tested_at": a.Now()}, nil
}

// DiscoverRecorders scans a site subnet (≤ /24) or host list for RTSP
// endpoints (bounded concurrency and time).
func (a *App) DiscoverRecorders(ctx context.Context, raw []byte) (map[string]any, error) {
	body, err := recorderDiscoverV.ValidateJSON(raw)
	if err != nil {
		return nil, err
	}
	siteID := strings.ToLower(body["site_id"].(string))
	tenantID, _ := body["tenant_id"].(string)
	q, err := a.ScopeQuery(ctx, domain.PermCamerasWrite, strings.ToLower(tenantID))
	if err != nil {
		return nil, err
	}
	q.Filters, q.Limit = []ports.Filter{{Col: "id", Op: ports.OpEq, Val: siteID}}, 1
	q.SiteIDs = nil
	sites, err := a.Store.Find(ctx, tables.Sites, q)
	if err != nil {
		return nil, a.StoreErr(err, "site")
	}
	if len(sites) == 0 {
		return nil, problem.NotFound("site")
	}
	tenantID = sites[0].Str("tenant_id")
	if err := a.Require(ctx, domain.PermCamerasWrite, domain.Target{TenantID: tenantID, SiteID: siteID}); err != nil {
		return nil, err
	}
	var hosts []string
	if c, ok := body["cidr"].(string); ok {
		_, n, err := net.ParseCIDR(c)
		if err != nil || n.IP.To4() == nil {
			return nil, problem.Validation("recorder.cidr", "cidr must be an IPv4 network of /24 or smaller")
		}
		if !n.IP.IsPrivate() {
			return nil, problem.Validation("recorder.cidr", "only private site networks can be scanned")
		}
		base := binary.BigEndian.Uint32(n.IP.To4())
		ones, bits := n.Mask.Size()
		size := uint32(1) << uint(bits-ones)
		for i := uint32(1); i+1 < size || (size == 1 && i == 1); i++ {
			ip := make(net.IP, 4)
			binary.BigEndian.PutUint32(ip, base+i)
			hosts = append(hosts, ip.String())
			if size == 1 {
				break
			}
		}
	}
	for _, h := range toStrings(body["hosts"]) {
		hosts = append(hosts, h)
	}
	if len(hosts) == 0 {
		return nil, problem.Validation("recorder.targets", "cidr or hosts is required")
	}
	if len(hosts) > 256 {
		hosts = hosts[:256]
	}
	portsList := []int{554}
	if ps, ok := body["ports"].([]any); ok && len(ps) > 0 {
		portsList = portsList[:0]
		for _, p := range ps {
			portsList = append(portsList, int(toF(p)))
		}
	}
	if a.Prober == nil {
		return nil, problem.Unavailable("recorder probing is not configured", nil)
	}
	type job struct {
		host string
		port int
	}
	jobs := make(chan job)
	var mu sync.Mutex
	found := []ports.ProbeResult{}
	var wg sync.WaitGroup
	for w := 0; w < 32; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := range jobs {
				if probeAllowed(j.host) != nil {
					continue
				}
				r := a.Prober.Probe(ctx, j.host, j.port, "/", "", "")
				if r.Reachable {
					mu.Lock()
					found = append(found, r)
					mu.Unlock()
				}
			}
		}()
	}
	scanned := 0
	for _, h := range hosts {
		for _, p := range portsList {
			select {
			case jobs <- job{h, p}:
				scanned++
			case <-ctx.Done():
			}
		}
	}
	close(jobs)
	wg.Wait()
	sort.Slice(found, func(i, j int) bool {
		if found[i].Host == found[j].Host {
			return found[i].Port < found[j].Port
		}
		return found[i].Host < found[j].Host
	})
	_ = a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: siteID, Action: "recorder.discover", ResourceType: "sites", ResourceID: siteID,
		Details: map[string]any{"targets": len(hosts), "found": len(found)}})
	return map[string]any{"tenant_id": tenantID, "site_id": siteID, "scanned": scanned, "found": found, "completed_at": a.Now()}, nil
}

// ---------------------------------------------------------------------------
// notification settings (aggregate)

// NotificationSettingsSchema validates PUT /notification-settings.
var NotificationSettingsSchema = schema.Obj(schema.S{
	"scope":       schema.Enum("me", "tenant"),
	"tenant_id":   schema.UUID(),
	"locale":      schema.Enum("en", "ta"),
	"whatsapp":    schema.Bool(),
	"quiet_hours": schema.S{"oneOf": []any{schema.Arr(timeWindow, 14), quietSimple}}, "quiet_min_severity_passthrough": schema.Enum("high", "critical"),
	"push_enabled": schema.Bool(), "min_push_severity": schema.Enum("info", "low", "medium", "high", "critical"),
	"digest_enabled": schema.Bool(), "digest_time_local": schema.Pattern(clockRe), "daily_summary": schema.Bool(),
	"channels":            schema.S{"type": "array", "items": schema.Enum(channels...), "minItems": 1, "maxItems": 6, "uniqueItems": true},
	"max_alerts_per_hour": schema.Int(1, 1000),
})

// quietSimple is the mobile quiet-hours form (every day, one window).
var quietSimple = schema.Obj(schema.S{"enabled": schema.Bool(), "start": schema.Pattern(clockRe), "end": schema.Pattern(clockRe), "timezone": schema.Str(64)}, "enabled", "start", "end")

var notifSettingsV = schema.MustCompile(NotificationSettingsSchema)

// simpleQuiet converts stored quiet-hours windows to the mobile form.
func simpleQuiet(v any, tz string) map[string]any {
	out := map[string]any{"enabled": false, "start": "22:00", "end": "07:00", "timezone": orDefault(tz, "Asia/Kolkata")}
	if arr, ok := v.([]any); ok && len(arr) > 0 {
		if w, ok := arr[0].(map[string]any); ok {
			out["enabled"], out["start"], out["end"] = true, w["start"], w["end"]
		}
	}
	return out
}

var policyFields = []string{"quiet_hours", "quiet_min_severity_passthrough", "digest_enabled", "digest_time_local", "daily_summary", "channels", "max_alerts_per_hour", "locale"}

func policyView(r ports.Row) any {
	if r == nil {
		return nil
	}
	out := map[string]any{"id": r.Str("id"), "site_id": r["site_id"], "user_id": r["user_id"], "updated_at": r["updated_at"]}
	for _, f := range policyFields {
		out[f] = r[f]
	}
	return out
}

// NotificationSettings returns the caller's effective notification settings
// for a tenant: profile channel state, own + tenant default policies,
// escalation policies and registered push devices.
func (a *App) NotificationSettings(ctx context.Context, tenantHint string) (map[string]any, error) {
	tenantID, err := a.ActiveTenant(ctx, tenantHint, domain.PermAlertsRead)
	if err != nil {
		return nil, err
	}
	p := PrincipalFrom(ctx)
	tq := []string{tenantID}
	out := map[string]any{"tenant_id": tenantID, "can_edit_tenant": a.can(ctx, domain.PermNotifyPolicyWrite, tenantID)}
	user := map[string]any{"user_id": nilIfEmpty(p.UserID)}
	if p.UserID != "" {
		prof, err := a.Store.Find(ctx, tables.Profiles, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: p.UserID}}, Limit: 1})
		if err != nil {
			return nil, a.StoreErr(err, "profile")
		}
		if len(prof) == 1 {
			user["locale"] = orDefault(prof[0].Str("locale"), "ta")
			user["phone_masked"] = nilIfEmpty(logx.MaskPhone(prof[0].Str("phone_e164")))
			user["whatsapp_opted_out"] = prof[0]["whatsapp_opted_out_at"] != nil
			user["phone_invalid"] = prof[0]["phone_invalid_at"] != nil
		}
	}
	out["user"] = user
	pols, err := a.Store.Find(ctx, tables.NotificationPolicies, ports.Query{TenantIDs: tq, Limit: 500})
	if err != nil {
		return nil, a.StoreErr(err, "notification policies")
	}
	var mine, tenantDefault ports.Row
	for _, r := range pols {
		switch {
		case r["user_id"] == nil && r["site_id"] == nil:
			tenantDefault = r
		case r.Str("user_id") == p.UserID && p.UserID != "" && r["site_id"] == nil:
			mine = r
		}
	}
	out["my_policy"], out["tenant_policy"] = policyView(mine), policyView(tenantDefault)
	// Mobile/web flat preferences (effective: own policy, else tenant default).
	eff := mine
	if eff == nil {
		eff = tenantDefault
	}
	chans := []string{"whatsapp", "push"}
	var quiet any = []any{}
	minPush := "info"
	if eff != nil {
		chans, quiet = eff.Strings("channels"), eff["quiet_hours"]
		if v := eff.Str("min_push_severity"); v != "" {
			minPush = v
		}
	}
	out["push_enabled"] = containsStr(chans, "push")
	out["min_push_severity"] = minPush
	out["channels"] = nonNilStrings(chans)
	out["quiet_hours"] = simpleQuiet(quiet, "Asia/Kolkata")
	loc, _ := user["locale"].(string)
	out["locale"] = orDefault(loc, "ta")
	escalations := []map[string]any{}
	if a.can(ctx, domain.PermNotifyPolicyRead, tenantID) {
		esc, err := a.Store.Find(ctx, tables.EscalationPolicies, ports.Query{TenantIDs: tq, Limit: 100})
		if err != nil {
			return nil, a.StoreErr(err, "escalation policies")
		}
		for _, e := range esc {
			escalations = append(escalations, map[string]any{"id": e.Str("id"), "name": e.Str("name"), "site_id": e["site_id"], "is_default": e.Bool("is_default"),
				"min_severity": e.Str("min_severity"), "levels": e["levels"]})
		}
	}
	out["escalation_policies"] = escalations
	devices := []map[string]any{}
	if p.UserID != "" {
		subs, err := a.Store.Find(ctx, tables.PushSubscriptions, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "user_id", Op: ports.OpEq, Val: p.UserID}, {Col: "revoked_at", Op: ports.OpIsNull}}, Limit: 50})
		if err != nil {
			return nil, a.StoreErr(err, "push subscriptions")
		}
		for _, s := range subs {
			devices = append(devices, pushView(s))
		}
	}
	out["push_devices"] = devices
	return out, nil
}

// UpdateNotificationSettings applies PUT /notification-settings: scope "me"
// (default) edits the caller's own policy and profile channel state; scope
// "tenant" edits the tenant default policy (alert_policy:write).
func (a *App) UpdateNotificationSettings(ctx context.Context, tenantHint string, raw []byte) (map[string]any, error) {
	body, err := notifSettingsV.ValidateJSON(raw)
	if err != nil {
		return nil, err
	}
	if t, ok := body["tenant_id"].(string); ok && tenantHint == "" {
		tenantHint = t
	}
	tenantID, err := a.ActiveTenant(ctx, tenantHint, domain.PermAlertsRead)
	if err != nil {
		return nil, err
	}
	p := PrincipalFrom(ctx)
	scope, _ := body["scope"].(string)
	if scope == "" {
		scope = "me"
	}
	if scope == "tenant" {
		if err := a.Require(ctx, domain.PermNotifyPolicyWrite, domain.Target{TenantID: tenantID}); err != nil {
			return nil, err
		}
		if err := a.RequireWritable(ctx, tenantID, domain.PermNotifyPolicyWrite); err != nil {
			return nil, err
		}
	} else if p.UserID == "" {
		return nil, problem.Forbidden("personal settings need a user session")
	}
	set := ports.Row{}
	for _, f := range policyFields {
		if v, ok := body[f]; ok && !(f == "locale" && scope == "me") {
			set[f] = v
		}
	}
	if qm, ok := body["quiet_hours"].(map[string]any); ok {
		if qm["enabled"] == true {
			set["quiet_hours"] = []any{map[string]any{"days": []any{1, 2, 3, 4, 5, 6, 7}, "start": qm["start"], "end": qm["end"]}}
		} else {
			set["quiet_hours"] = []any{}
		}
	}
	if v, ok := body["min_push_severity"].(string); ok && tables.NotificationPolicies.Has("min_push_severity") {
		set["min_push_severity"] = v
	}
	_, hasPush := body["push_enabled"].(bool)
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		if hasPush && set["channels"] == nil {
			cur, err := a.NotificationSettings(ctx, tenantID)
			if err != nil {
				return err
			}
			chans := []string{}
			for _, c := range toStrings(cur["channels"]) {
				if c != "push" {
					chans = append(chans, c)
				}
			}
			if body["push_enabled"] == true {
				chans = append(chans, "push")
			}
			if len(chans) == 0 {
				chans = []string{"whatsapp"}
			}
			set["channels"] = chans
		}
		if scope == "me" {
			prof := ports.Row{}
			if l, ok := body["locale"].(string); ok {
				prof["locale"] = l
			}
			if w, ok := body["whatsapp"].(bool); ok {
				if w {
					prof["whatsapp_opted_out_at"], prof["whatsapp_opt_in_at"] = nil, a.Now()
				} else {
					prof["whatsapp_opted_out_at"] = a.Now()
				}
			}
			if len(prof) > 0 {
				if _, err := a.Store.Update(ctx, tables.Profiles, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: p.UserID}}}, prof); err != nil {
					return a.StoreErr(err, "profile")
				}
			}
		}
		if len(set) > 0 {
			f := []ports.Filter{{Col: "site_id", Op: ports.OpIsNull}}
			if scope == "me" {
				f = append(f, ports.Filter{Col: "user_id", Op: ports.OpEq, Val: p.UserID})
			} else {
				f = append(f, ports.Filter{Col: "user_id", Op: ports.OpIsNull})
			}
			q := ports.Query{TenantIDs: []string{tenantID}, Filters: f, Limit: 1}
			rows, err := a.Store.Find(ctx, tables.NotificationPolicies, q)
			if err != nil {
				return a.StoreErr(err, "notification policy")
			}
			if len(rows) == 1 {
				q.Filters = []ports.Filter{{Col: "id", Op: ports.OpEq, Val: rows[0].Str("id")}}
				if _, err := a.Store.Update(ctx, tables.NotificationPolicies, q, set); err != nil {
					return a.StoreErr(err, "notification policy")
				}
			} else {
				row := set.Clone()
				row["tenant_id"] = tenantID
				if scope == "me" {
					row["user_id"] = p.UserID
				}
				if _, _, err := a.Store.Insert(ctx, tables.NotificationPolicies, row, ports.InsertOpts{}); err != nil {
					return a.StoreErr(err, "notification policy")
				}
			}
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, Action: "notification_settings.update", ResourceType: "notification_policies",
			Details: map[string]any{"scope": scope, "fields": keysOf(body)}})
	})
	if err != nil {
		return nil, err
	}
	a.ConfigChanged(ctx, tenantID, "", "", "notify_policy", "", 0, "upsert")
	return a.NotificationSettings(ctx, tenantID)
}

func str(m map[string]any, k string) string { s, _ := m[k].(string); return s }

func keysOf(m map[string]any) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// ---------------------------------------------------------------------------
// push subscriptions

// PushSubscribeSchema validates POST /push/subscriptions.
var PushSubscribeSchema = schema.Obj(schema.S{"platform": schema.Enum("expo", "fcm", "apns", "webpush"), "token": schema.StrMin(8, 4096),
	"keys":         schema.Obj(schema.S{"p256dh": schema.StrMin(16, 256), "auth": schema.StrMin(8, 128)}, "p256dh", "auth"),
	"device_label": schema.Str(120), "app_version": schema.Str(40), "locale": schema.Enum("en", "ta"), "tenant_id": schema.UUID(),
	"device_id": schema.Str(80), "os": schema.Enum("ios", "android", "web")}, "platform", "token")

// PushUnsubscribeSchema validates DELETE /push/subscriptions.
var PushUnsubscribeSchema = schema.Obj(schema.S{"token": schema.StrMin(8, 4096), "platform": schema.Enum("expo", "fcm", "apns", "webpush"), "id": schema.UUID()})

var (
	pushSubV   = schema.MustCompile(PushSubscribeSchema)
	pushUnsubV = schema.MustCompile(PushUnsubscribeSchema)
)

func pushView(r ports.Row) map[string]any {
	tok := r.Str("token")
	if len(tok) > 12 {
		tok = tok[:6] + "…" + tok[len(tok)-4:]
	}
	return map[string]any{"id": r.Str("id"), "tenant_id": r.Str("tenant_id"), "platform": r.Str("platform"), "token_hint": tok, "device_label": r["device_label"],
		"app_version": r["app_version"], "locale": r.Str("locale"), "created_at": r["created_at"], "last_seen_at": r["last_seen_at"], "revoked_at": r["revoked_at"]}
}

// SubscribePush registers (or re-points) a device push target for the caller
// in a tenant. One active row per (platform, token); the notifier resolves
// push recipients from push_subscriptions (contract v1.1 R3).
func (a *App) SubscribePush(ctx context.Context, tenantHint string, raw []byte) (map[string]any, error) {
	body, err := pushSubV.ValidateJSON(raw)
	if err != nil {
		return nil, err
	}
	if t, ok := body["tenant_id"].(string); ok && tenantHint == "" {
		tenantHint = t
	}
	tenantID, err := a.ActiveTenant(ctx, tenantHint, domain.PermAlertsRead)
	if err != nil {
		return nil, err
	}
	p := PrincipalFrom(ctx)
	if p.UserID == "" {
		return nil, problem.Forbidden("push subscriptions need a user session")
	}
	platform, token := body["platform"].(string), body["token"].(string)
	keys, hasKeys := body["keys"].(map[string]any)
	switch {
	case platform == "webpush" && (!hasKeys || !strings.HasPrefix(token, "https://")):
		return nil, problem.Validation("push.webpush", "webpush needs an https endpoint as token and keys {p256dh, auth}")
	case platform != "webpush" && hasKeys:
		return nil, problem.Validation("push.keys", "keys are only valid for webpush")
	}
	if !hasKeys {
		keys = map[string]any{}
	}
	now := a.Now()
	row := ports.Row{"tenant_id": tenantID, "user_id": p.UserID, "platform": platform, "token": token, "keys": keys, "last_seen_at": now, "revoked_at": nil}
	for _, k := range []string{"device_label", "app_version", "locale"} {
		if v, ok := body[k].(string); ok {
			row[k] = v
		}
	}
	if _, ok := row["device_label"]; !ok {
		// mobile sends {os, device_id}; keep a short human label (no PII)
		lbl := strings.TrimSpace(fmt.Sprint(orDefault(str(body, "os"), ""), " ", str(body, "device_id")))
		if len(lbl) > 120 {
			lbl = lbl[:120]
		}
		if lbl != "" {
			row["device_label"] = lbl
		}
	}
	var saved ports.Row
	sys := WithPrincipal(ctx, SystemPrincipal())
	err = a.Store.Tx(sys, func(ctx context.Context) error {
		existing, err := a.Store.Find(ctx, tables.PushSubscriptions, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "platform", Op: ports.OpEq, Val: platform},
			{Col: "token", Op: ports.OpEq, Val: token}, {Col: "revoked_at", Op: ports.OpIsNull}}, Limit: 1, ForUpdate: true})
		if err != nil {
			return a.StoreErr(err, "push subscription")
		}
		if len(existing) == 1 {
			rows, err := a.Store.Update(ctx, tables.PushSubscriptions, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: existing[0].Str("id")}}}, row)
			if err != nil || len(rows) == 0 {
				return a.StoreErr(err, "push subscription")
			}
			saved = rows[0]
		} else {
			if saved, _, err = a.Store.Insert(ctx, tables.PushSubscriptions, row, ports.InsertOpts{}); err != nil {
				return a.StoreErr(err, "push subscription")
			}
		}
		return a.Audit(WithPrincipal(ctx, p), AuditEntry{TenantID: tenantID, Action: "push.subscribe", ResourceType: "push_subscriptions", ResourceID: saved.Str("id"),
			Details: map[string]any{"platform": platform}})
	})
	if err != nil {
		return nil, err
	}
	return pushView(saved), nil
}

// UnsubscribePush revokes the caller's push subscription(s) by token or id.
func (a *App) UnsubscribePush(ctx context.Context, raw []byte, tokenQuery string) (map[string]any, error) {
	body := map[string]any{}
	if len(raw) > 0 {
		var err error
		if body, err = pushUnsubV.ValidateJSON(raw); err != nil {
			return nil, err
		}
	}
	if tokenQuery != "" && body["token"] == nil {
		body["token"] = tokenQuery
	}
	p := PrincipalFrom(ctx)
	if p == nil || p.UserID == "" {
		return nil, problem.Forbidden("push subscriptions need a user session")
	}
	f := []ports.Filter{{Col: "user_id", Op: ports.OpEq, Val: p.UserID}, {Col: "revoked_at", Op: ports.OpIsNull}}
	switch {
	case body["id"] != nil:
		f = append(f, ports.Filter{Col: "id", Op: ports.OpEq, Val: strings.ToLower(body["id"].(string))})
	case body["token"] != nil:
		f = append(f, ports.Filter{Col: "token", Op: ports.OpEq, Val: body["token"]})
		if pl, ok := body["platform"].(string); ok {
			f = append(f, ports.Filter{Col: "platform", Op: ports.OpEq, Val: pl})
		}
	default:
		return nil, problem.Validation("push.target", "token or id is required")
	}
	sys := WithPrincipal(ctx, SystemPrincipal())
	rows, err := a.Store.Update(sys, tables.PushSubscriptions, ports.Query{AllTenants: true, Filters: f}, ports.Row{"revoked_at": a.Now()})
	if err != nil {
		return nil, a.StoreErr(err, "push subscription")
	}
	for _, r := range rows {
		_ = a.Audit(ctx, AuditEntry{TenantID: r.Str("tenant_id"), Action: "push.unsubscribe", ResourceType: "push_subscriptions", ResourceID: r.Str("id")})
	}
	return map[string]any{"revoked": len(rows)}, nil
}

// ---------------------------------------------------------------------------
// vertical reports

func (a *App) reportScope(ctx context.Context, tenantHint, siteID string, from, to time.Time) (string, []string, error) {
	tenantID, err := a.ActiveTenant(ctx, tenantHint, domain.PermReportsRead)
	if err != nil {
		return "", nil, err
	}
	if !to.After(from) || to.Sub(from) > 93*24*time.Hour {
		return "", nil, problem.Validation("report.window", "from/to must be a positive window of at most 93 days")
	}
	var sites []string
	if siteID != "" {
		n, err := ids.Normalize(siteID)
		if err != nil {
			return "", nil, problem.Validation("site_id", "site_id must be a UUID")
		}
		if err := a.Require(ctx, domain.PermReportsRead, domain.Target{TenantID: tenantID, SiteID: n}); err != nil {
			return "", nil, err
		}
		sites = []string{n}
	} else {
		sites = a.siteScope(ctx, domain.PermReportsRead, tenantID)
	}
	return tenantID, sites, nil
}

func countBy(rows []ports.Row, col string) map[string]int {
	out := map[string]int{}
	for _, r := range rows {
		out[r.Str(col)]++
	}
	return out
}

// JewelleryReport aggregates jewellery-vertical analytics for a window:
// detections by rule, alert outcomes, counter/vault/after-hours risk and footfall.
func (a *App) JewelleryReport(ctx context.Context, tenantHint, siteID string, from, to time.Time) (map[string]any, error) {
	return a.verticalReport(ctx, "jewellery", tenantHint, siteID, from, to)
}

// LogisticsReport aggregates gate (ANPR visits, dwell, detention, unknown
// vehicles) and safety analytics for a window.
func (a *App) LogisticsReport(ctx context.Context, tenantHint, siteID string, from, to time.Time) (map[string]any, error) {
	out, err := a.verticalReport(ctx, "logistics", tenantHint, siteID, from, to)
	if err != nil {
		return nil, err
	}
	tenantID, sites := out["tenant_id"].(string), toStrings(out["site_ids"])
	if !a.can(ctx, domain.PermVehiclesRead, tenantID) {
		return out, nil
	}
	visits, err := a.Store.Find(ctx, tables.VehiclesSeen, ports.Query{TenantIDs: []string{tenantID}, SiteIDs: sites, Filters: []ports.Filter{
		{Col: "created_at", Op: ports.OpGte, Val: from}, {Col: "created_at", Op: ports.OpLt, Val: to}}, Limit: 100000})
	if err != nil {
		return nil, a.StoreErr(err, "vehicles")
	}
	limit := a.Cfg.DetentionLimit
	var dwell []float64
	unknown, detained := 0, 0
	plates := map[string]bool{}
	for _, v := range visits {
		plates[v.Str("plate")] = true
		if e, ok := v["expected"].(bool); ok && !e {
			unknown++
		}
		en, ex := v.Time("entry_at"), v.Time("exit_at")
		if en != nil && ex != nil {
			d := ex.Sub(*en)
			dwell = append(dwell, d.Seconds())
			if d > limit {
				detained++
			}
		}
	}
	sort.Float64s(dwell)
	g := map[string]any{"visits": len(visits), "unique_plates": len(plates), "by_status": countBy(visits, "status"), "unknown_vehicles": unknown,
		"detention_exceeded": detained, "detention_limit_s": int64(limit.Seconds()), "dwell_p50_s": pct(dwell, 0.5), "dwell_p90_s": pct(dwell, 0.9)}
	out["gate"] = g
	return out, nil
}

func pct(sorted []float64, p float64) any {
	if len(sorted) == 0 {
		return nil
	}
	i := int(float64(len(sorted)-1) * p)
	return int64(sorted[i])
}

func (a *App) verticalReport(ctx context.Context, vertical, tenantHint, siteID string, from, to time.Time) (map[string]any, error) {
	tenantID, sites, err := a.reportScope(ctx, tenantHint, siteID, from, to)
	if err != nil {
		return nil, err
	}
	tq := []string{tenantID}
	window := func(col string) []ports.Filter {
		return []ports.Filter{{Col: col, Op: ports.OpGte, Val: from}, {Col: col, Op: ports.OpLt, Val: to}}
	}
	evs, err := a.Store.Find(ctx, tables.Events, ports.Query{TenantIDs: tq, SiteIDs: sites, Filters: append(window("started_at"),
		ports.Filter{Col: "pack", Op: ports.OpILike, Val: vertical + "."}), Limit: 100000})
	if err != nil {
		return nil, a.StoreErr(err, "events")
	}
	als, err := a.Store.Find(ctx, tables.Alerts, ports.Query{TenantIDs: tq, SiteIDs: sites, Filters: append(window("created_at"),
		ports.Filter{Col: "rule_id", Op: ports.OpILike, Val: vertical + "."}), Limit: 100000})
	if err != nil {
		return nil, a.StoreErr(err, "alerts")
	}
	byRule := countBy(evs, "rule_id")
	byVerification := countBy(evs, "verification_status")
	alertStatus := countBy(als, "status")
	falseAlarm, real, footfall := 0, 0, 0.0
	for _, al := range als {
		switch al.Str("status") {
		case "false_alarm":
			falseAlarm++
		}
	}
	for _, e := range evs {
		if e.Str("feedback") == "real_incident" {
			real++
		}
		if strings.HasSuffix(e.Str("rule_id"), ".footfall") {
			if n, ok := e.Map("attributes")["count"].(float64); ok {
				footfall += n
			} else {
				footfall++
			}
		}
	}
	ruleList := make([]map[string]any, 0, len(byRule))
	for r, n := range byRule {
		ruleList = append(ruleList, map[string]any{"rule_id": r, "events": n})
	}
	sort.Slice(ruleList, func(i, j int) bool {
		if ruleList[i]["events"].(int) == ruleList[j]["events"].(int) {
			return ruleList[i]["rule_id"].(string) < ruleList[j]["rule_id"].(string)
		}
		return ruleList[i]["events"].(int) > ruleList[j]["events"].(int)
	})
	raised := len(als) - alertStatus["suppressed"]
	var faRate any
	if raised > 0 {
		faRate = float64(falseAlarm) / float64(raised)
	}
	out := map[string]any{"tenant_id": tenantID, "vertical": vertical, "from": from.UTC(), "to": to.UTC(), "site_ids": nonNilStrings(sites),
		"events": map[string]any{"total": len(evs), "by_rule": ruleList, "by_verification": byVerification, "confirmed_incidents": real},
		"alerts": map[string]any{"raised": raised, "by_status": alertStatus, "false_alarm_rate": faRate}}
	if vertical == "jewellery" {
		out["footfall"] = int64(footfall)
	}
	return out, nil
}

// ClaimsReport lists insurance-claim material for a window: incidents with
// their evidence packs (sealed manifests) and clips with integrity hashes.
func (a *App) ClaimsReport(ctx context.Context, tenantHint, siteID string, from, to time.Time) (map[string]any, error) {
	tenantID, sites, err := a.reportScope(ctx, tenantHint, siteID, from, to)
	if err != nil {
		return nil, err
	}
	tq := []string{tenantID}
	window := func(col string) []ports.Filter {
		return []ports.Filter{{Col: col, Op: ports.OpGte, Val: from}, {Col: col, Op: ports.OpLt, Val: to}}
	}
	packs := []ports.Row{}
	if a.can(ctx, domain.PermEvidenceRead, tenantID) {
		if packs, err = a.Store.Find(ctx, tables.EvidencePacks, ports.Query{TenantIDs: tq, SiteIDs: sites, SiteNullOK: true, Filters: window("created_at"), Limit: 1000}); err != nil {
			return nil, a.StoreErr(err, "evidence packs")
		}
	}
	incidents := []ports.Row{}
	if a.can(ctx, domain.PermIncidentsRead, tenantID) {
		if incidents, err = a.Store.Find(ctx, tables.Incidents, ports.Query{TenantIDs: tq, SiteIDs: sites, SiteNullOK: true, Filters: window("created_at"), Limit: 1000}); err != nil {
			return nil, a.StoreErr(err, "incidents")
		}
	}
	real, err := a.Store.Count(ctx, tables.Alerts, ports.Query{TenantIDs: tq, SiteIDs: sites, Filters: append(window("created_at"), ports.Filter{Col: "status", Op: ports.OpIn, Val: []string{"acknowledged", "resolved"}})})
	if err != nil {
		return nil, a.StoreErr(err, "alerts")
	}
	pk := make([]map[string]any, 0, len(packs))
	for _, p := range packs {
		pk = append(pk, map[string]any{"id": p.Str("id"), "title": p["title"], "case_ref": p["case_ref"], "site_id": p["site_id"], "status": p["status"],
			"clip_ids": nonNilStrings(p.Strings("clip_ids")), "event_ids": nonNilStrings(p.Strings("event_ids")), "manifest_sha256": p["manifest_sha256"],
			"signature": p["signature"], "signing_key_id": p["signing_key_id"], "sealed_at": p["sealed_at"], "created_at": p["created_at"]})
	}
	inc := make([]map[string]any, 0, len(incidents))
	for _, i := range incidents {
		inc = append(inc, map[string]any{"id": i.Str("id"), "kind": i["kind"], "site_id": i["site_id"], "title": i["title"], "status": i["status"], "priority": i["priority"],
			"alert_ids": nonNilStrings(i.Strings("alert_ids")), "started_at": i["started_at"], "resolved_at": i["resolved_at"]})
	}
	return map[string]any{"tenant_id": tenantID, "from": from.UTC(), "to": to.UTC(), "site_ids": nonNilStrings(sites), "incidents": inc, "evidence_packs": pk,
		"acknowledged_alerts": real}, nil
}

// ---------------------------------------------------------------------------
// DLQ replay

// DLQReplaySchema validates POST /admin/dlq/replay.
var DLQReplaySchema = schema.Obj(schema.S{"origin_prefix": schema.Pattern(`^wm\.[a-z0-9_.>*-]{1,200}$`), "from_seq": schema.Int(0, 1<<53),
	"limit": schema.Int(1, 1000), "dry_run": schema.Bool()}, "origin_prefix")

var dlqReplayV = schema.MustCompile(DLQReplaySchema)

// ReplayDLQ re-publishes dead-lettered messages (platform:ops) to their
// original subject (consumers are idempotent on message id).
func (a *App) ReplayDLQ(ctx context.Context, raw []byte) (ports.DLQReplayResult, error) {
	var out ports.DLQReplayResult
	if err := a.Require(ctx, domain.PermSystemAdmin, domain.Global()); err != nil {
		return out, err
	}
	body, err := dlqReplayV.ValidateJSON(raw)
	if err != nil {
		return out, err
	}
	limit := 100
	if v, ok := body["limit"].(float64); ok {
		limit = int(v)
	}
	var from uint64
	if v, ok := body["from_seq"].(float64); ok {
		from = uint64(v)
	}
	dry, _ := body["dry_run"].(bool)
	prefix := body["origin_prefix"].(string)
	if a.DLQ == nil {
		return out, problem.Unavailable("message bus not configured", nil)
	}
	out, err = a.DLQ.ReplayDLQ(ctx, prefix, from, limit, dry)
	if err != nil {
		return out, problem.Unavailable("dlq replay failed", err)
	}
	if out.Subjects == nil {
		out.Subjects = []string{}
	}
	if out.Errors == nil {
		out.Errors = []string{}
	}
	_ = a.Audit(ctx, AuditEntry{Action: "dlq.replay", ResourceType: "dlq", Details: map[string]any{"origin_prefix": prefix, "replayed": out.Replayed,
		"scanned": out.Scanned, "dry_run": dry, "from_seq": from}})
	return out, nil
}

// ---------------------------------------------------------------------------
// support impersonation (read-only view-as)

// ImpersonationSchema validates POST /admin/impersonations.
var ImpersonationSchema = schema.Obj(schema.S{"user_id": schema.UUID(), "tenant_id": schema.UUID(), "reason": schema.StrMin(10, 500),
	"ticket_id": schema.UUID(), "duration_minutes": schema.Int(5, 120)}, "user_id", "tenant_id", "reason")

var impersonationV = schema.MustCompile(ImpersonationSchema)

// ViewAs is a verified impersonation grant (X-WM-View-As).
type ViewAs struct {
	ID       string `json:"id"`
	ActorID  string `json:"act"`
	TargetID string `json:"sub"`
	TenantID string `json:"tid"`
	Exp      int64  `json:"exp"`
}

func (a *App) viewAsKey() []byte {
	m := hmac.New(sha256.New, a.Cfg.APIKeyPepper)
	m.Write([]byte("wm-view-as-v1"))
	return m.Sum(nil)
}

func (a *App) signViewAs(v ViewAs) string {
	b, _ := json.Marshal(v)
	payload := base64.RawURLEncoding.EncodeToString(b)
	m := hmac.New(sha256.New, a.viewAsKey())
	m.Write([]byte(payload))
	return "wmva1." + payload + "." + base64.RawURLEncoding.EncodeToString(m.Sum(nil))
}

// StartImpersonation lets WatchMAN support view the product as a tenant user
// (platform:impersonate, MFA enforced at login). The returned token is sent as
// X-WM-View-As and only allows safe (GET) requests. Audited on both tenants.
func (a *App) StartImpersonation(ctx context.Context, raw []byte) (map[string]any, error) {
	if err := a.Require(ctx, PermImpersonate, domain.Global()); err != nil {
		return nil, err
	}
	body, err := impersonationV.ValidateJSON(raw)
	if err != nil {
		return nil, err
	}
	p := PrincipalFrom(ctx)
	if p.UserID == "" {
		return nil, problem.Forbidden("impersonation needs a staff user session")
	}
	target, tenantID := strings.ToLower(body["user_id"].(string)), strings.ToLower(body["tenant_id"].(string))
	if target == p.UserID {
		return nil, problem.Validation("impersonation.self", "cannot impersonate yourself")
	}
	tp, err := a.LoadPrincipal(ctx, target)
	if err != nil {
		return nil, problem.NotFound("user")
	}
	if tp.HasPlatformRole() {
		return nil, problem.Forbidden("platform staff accounts cannot be impersonated")
	}
	if ids, all := tp.TenantIDs(domain.PermAlertsRead, a.Now()); all || !containsStr(ids, tenantID) {
		return nil, problem.Validation("impersonation.tenant", "user is not a member of this tenant")
	}
	d := 30 * time.Minute
	if v, ok := body["duration_minutes"].(float64); ok {
		d = time.Duration(v) * time.Minute
	}
	v := ViewAs{ID: ids.NewV4(), ActorID: p.UserID, TargetID: target, TenantID: tenantID, Exp: a.Now().Add(d).Unix()}
	details := map[string]any{"target_user_id": target, "reason": body["reason"], "expires_at": time.Unix(v.Exp, 0).UTC(), "read_only": true}
	if t, ok := body["ticket_id"].(string); ok {
		details["ticket_id"] = t
	}
	if err := a.Audit(ctx, AuditEntry{TenantID: tenantID, Action: "support.impersonation.start", ResourceType: "profiles", ResourceID: target, Details: details}); err != nil {
		return nil, err
	}
	return map[string]any{"id": v.ID, "token": a.signViewAs(v), "header": "X-WM-View-As", "user_id": target, "tenant_id": tenantID,
		"expires_at": time.Unix(v.Exp, 0).UTC(), "read_only": true}, nil
}

func containsStr(xs []string, s string) bool {
	for _, x := range xs {
		if x == s {
			return true
		}
	}
	return false
}

// EndImpersonation revokes an impersonation (by id) before it expires.
func (a *App) EndImpersonation(ctx context.Context, id string) error {
	if err := a.Require(ctx, PermImpersonate, domain.Global()); err != nil {
		return err
	}
	n, err := ids.Normalize(id)
	if err != nil {
		return problem.NotFound("impersonation")
	}
	if err := a.RevokeToken(ctx, "va:"+n, a.Now().Add(3*time.Hour), "impersonation_ended"); err != nil {
		return err
	}
	return a.Audit(ctx, AuditEntry{Action: "support.impersonation.end", ResourceType: "impersonations", ResourceID: n})
}

// ResolveViewAs verifies an X-WM-View-As token for the authenticated staff
// principal and returns the target's principal marked read-only.
func (a *App) ResolveViewAs(ctx context.Context, actor *domain.Principal, token string) (*domain.Principal, *ViewAs, error) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 || parts[0] != "wmva1" {
		return nil, nil, problem.Unauthorized("invalid X-WM-View-As token")
	}
	m := hmac.New(sha256.New, a.viewAsKey())
	m.Write([]byte(parts[1]))
	sig, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil || !hmac.Equal(sig, m.Sum(nil)) {
		return nil, nil, problem.Unauthorized("invalid X-WM-View-As token")
	}
	b, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return nil, nil, problem.Unauthorized("invalid X-WM-View-As token")
	}
	var v ViewAs
	if err := json.Unmarshal(b, &v); err != nil {
		return nil, nil, problem.Unauthorized("invalid X-WM-View-As token")
	}
	if actor == nil || actor.UserID == "" || v.ActorID != actor.UserID {
		return nil, nil, problem.Forbidden("X-WM-View-As belongs to another staff user")
	}
	if a.Now().Unix() >= v.Exp {
		return nil, nil, problem.Unauthorized("X-WM-View-As expired")
	}
	if !actor.Can(PermImpersonate, domain.Global(), a.Now()) {
		return nil, nil, problem.Forbidden("missing permission " + PermImpersonate)
	}
	if revoked, err := a.TokenRevoked(ctx, "va:"+v.ID); err != nil {
		return nil, nil, problem.Unavailable("auth store unavailable", err)
	} else if revoked {
		return nil, nil, problem.Unauthorized("X-WM-View-As ended")
	}
	tp, err := a.LoadPrincipal(ctx, v.TargetID)
	if err != nil {
		return nil, nil, problem.Unauthorized("impersonated user unavailable")
	}
	// confine the view to the impersonated tenant
	var grants []domain.Grant
	for _, g := range tp.Grants {
		if g.TenantID == v.TenantID || (g.Scope == domain.ScopeSite && tp.SiteTenant[g.SiteID] == v.TenantID) {
			grants = append(grants, g)
		}
	}
	tp.Grants = grants
	tp.ReadOnly, tp.ImpersonatedBy = true, actor.UserID
	tp.Method, tp.MFAVerified, tp.SessionID = actor.Method, actor.MFAVerified, actor.SessionID
	return tp, &v, nil
}

func asProblem(err error, pe **problem.Error) bool { return errors.As(err, pe) }
