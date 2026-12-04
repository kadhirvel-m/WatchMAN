package httpapi

// UI v2 backend additions (docs/ui-rebuild/PLAN.md §5, docs/ui-rebuild/SCREENS.md
// "Contract additions"): live video sessions, recorded playback, rule
// test-on-clip, analytics aggregates, plus the small gaps found while writing
// the screen inventory. They started contract-first (typed, guarded, 501);
// contract v1.2 implements every one (handlers in internal/app/v12_*.go).

import (
	"context"
	"io"
	"net/http"

	"github.com/watchman/gateway/internal/app"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/schema"
)

var (
	tDate      = S{"type": "string", "format": "date"}
	tUUIDs     = arr(tUUID)
	tCountMapN = mapOf(tInt)
	enumOf     = func(vals ...any) S { return S{"type": "string", "enum": vals} }
	enumN      = func(vals ...any) S { return S{"type": []any{"string", "null"}, "enum": append(vals, nil)} }
	toAnyStrs  = func(vals []string) []any {
		out := make([]any, len(vals))
		for i, v := range vals {
			out[i] = v
		}
		return out
	}

	// ---- live video -------------------------------------------------------

	reqLiveSession = schema.Obj(schema.S{
		"mode":        schema.Enum("auto", "webrtc", "hls", "mjpeg"),
		"quality":     schema.Enum("main", "sub"),
		"max_seconds": schema.Int(30, 1800),
	})
	// RespLiveSession is POST /cameras/{id}/live-sessions.
	RespLiveSession = obj(S{
		"session_id":  tUUID,
		"camera_id":   tUUID,
		"mode":        enumOf("webrtc", "hls", "mjpeg", "snapshot"),
		"quality":     enumOf("main", "sub"),
		"url":         S{"type": "string", "description": "Short-lived signed URL (WebRTC WHEP endpoint, HLS playlist or MJPEG stream) proxied by the gateway; never the DVR address"},
		"ice_servers": arr(obj(S{"urls": tStrArr, "username": tStr, "credential": tStr}, "urls")),
		"expires_at":  tTime,
		"ttl_seconds": tInt,
		"max_seconds": tInt,
		"started_at":  tTime,
		"viewers":     tInt,
		"fallback": obj(S{
			"snapshot_url":    tStrN,
			"refresh_seconds": tInt,
			"reason":          enumN("browser_unsupported", "bandwidth", "camera_offline", "max_viewers"),
		}, "snapshot_url", "refresh_seconds"),
	}, "session_id", "camera_id", "mode", "quality", "url", "expires_at", "ttl_seconds", "max_seconds", "started_at", "fallback")

	// ---- recorded playback ------------------------------------------------

	respGap = obj(S{"start": tTime, "end": tTime, "reason": enumOf("offline", "no_recording", "retention", "unknown")}, "start", "end", "reason")
	// RespRecordings is GET /cameras/{id}/recordings.
	RespRecordings = obj(S{
		"camera_id":             tUUID,
		"from":                  tTime,
		"to":                    tTime,
		"retention_days":        tInt,
		"earliest_available_at": tTimeN,
		"segments":              arr(obj(S{"start": tTime, "end": tTime, "quality": enumOf("main", "sub")}, "start", "end", "quality")),
		"gaps":                  arr(respGap),
		"events":                arr(obj(S{"id": tUUID, "at": tTime, "severity": tSev, "rule_id": tStr, "alert_id": tUUIDN}, "id", "at", "severity", "rule_id")),
	}, "camera_id", "from", "to", "retention_days", "segments", "gaps", "events")

	reqPlayback = schema.Obj(schema.S{
		"from":    schema.Time(),
		"to":      schema.Time(),
		"quality": schema.Enum("main", "sub"),
		"format":  schema.Enum("hls", "mp4"),
	}, "from", "to")
	// RespPlayback is POST /cameras/{id}/playback.
	RespPlayback = obj(S{
		"playback_id":    tUUID,
		"camera_id":      tUUID,
		"from":           tTime,
		"to":             tTime,
		"format":         enumOf("hls", "mp4"),
		"url":            tStr,
		"expires_at":     tTime,
		"ttl_seconds":    tInt,
		"coverage_ratio": tNum,
		"gaps":           arr(respGap),
	}, "playback_id", "camera_id", "from", "to", "format", "url", "expires_at", "ttl_seconds", "coverage_ratio", "gaps")

	// ---- rule test-on-clip ------------------------------------------------

	reqRuleTest = schema.Obj(schema.S{
		"rule_id":    schema.StrMin(3, 200),
		"thresholds": schema.S{"type": "object", "description": "Rule parameters to test (same shape as rule_configs.thresholds)"},
		"zone_ids":   schema.Arr(schema.UUID(), 20),
		"clip_id":    schema.UUID(),
		"camera_id":  schema.UUID(),
		"from":       schema.Time(),
		"to":         schema.Time(),
	}, "rule_id")
	ruleTestStatus = enumOf("queued", "running", "succeeded", "failed")
	// RespRuleTestJob is POST /rules/test.
	RespRuleTestJob = obj(S{"job_id": tUUID, "status": ruleTestStatus, "rule_id": tStr, "created_at": tTime, "estimated_seconds": tInt},
		"job_id", "status", "rule_id", "created_at")
	// RespRuleTestResult is GET /rules/test/{job_id}.
	RespRuleTestResult = obj(S{
		"job_id":      tUUID,
		"status":      ruleTestStatus,
		"rule_id":     tStr,
		"progress":    tNum,
		"source":      obj(S{"clip_id": tUUIDN, "camera_id": tUUIDN, "from": tTimeN, "to": tTimeN, "duration_s": tNumN}),
		"created_at":  tTime,
		"started_at":  tTimeN,
		"finished_at": tTimeN,
		"error":       tStrN,
		"detections": arr(obj(S{"offset_s": tNum, "at": tTimeN, "track_id": tStr, "class": tStr, "score": tNum, "bbox": arr(tNum), "zone_ids": tStrArr},
			"offset_s", "class", "score", "bbox")),
		"timeline": arr(obj(S{"offset_s": tNum, "value": tNumN, "threshold": tNumN, "would_fire": tBool, "reason": tStr}, "offset_s", "would_fire")),
		"verdicts": arr(obj(S{"offset_s": tNum, "severity": tSev, "title": tI18n,
			"outcome": enumOf("would_fire", "suppressed_cooldown", "suppressed_schedule", "below_threshold", "rejected_by_verifier")}, "offset_s", "severity", "outcome", "title")),
		"summary": obj(S{"would_fire": tInt, "suppressed": tInt, "detections": tInt}, "would_fire", "suppressed", "detections"),
	}, "job_id", "status", "rule_id", "progress", "source", "created_at", "detections", "timeline", "verdicts", "summary")

	// ---- analytics ----------------------------------------------------------

	tBucket = enumOf("hour", "day", "week")
	// RespAlertTimeseries is GET /analytics/alerts/timeseries.
	RespAlertTimeseries = obj(S{
		"tenant_id": tUUID, "from": tTime, "to": tTime, "timezone": tStr, "bucket": tBucket,
		"group_by": enumOf("severity", "rule", "site", "camera"),
		"groups":   arr(obj(S{"key": tStr, "label": tStrN}, "key")),
		"buckets": arr(obj(S{"start": tTime, "total": tInt, "counts": tCountMapN, "false_alarms": tInt, "acknowledged": tInt, "median_ack_seconds": tNumN},
			"start", "total", "counts", "false_alarms", "acknowledged")),
		"totals": obj(S{"total": tInt, "counts": tCountMapN, "false_alarms": tInt, "acknowledged": tInt, "median_ack_seconds": tNumN},
			"total", "counts", "false_alarms", "acknowledged"),
	}, "tenant_id", "from", "to", "timezone", "bucket", "group_by", "groups", "buckets", "totals")
	// RespAlertHeatmap is GET /analytics/alerts/heatmap.
	RespAlertHeatmap = obj(S{
		"tenant_id": tUUID, "from": tTime, "to": tTime, "timezone": tStr, "max": tInt,
		"cells": arr(obj(S{"weekday": S{"type": "integer", "minimum": 0, "maximum": 6, "description": "0 = Monday (ISO), Asia/Kolkata"},
			"hour": S{"type": "integer", "minimum": 0, "maximum": 23}, "count": tInt, "by_severity": tCountMapN}, "weekday", "hour", "count", "by_severity")),
	}, "tenant_id", "from", "to", "timezone", "max", "cells")
	// RespFootfall is GET /analytics/footfall.
	RespFootfall = obj(S{
		"tenant_id": tUUID, "from": tTime, "to": tTime, "timezone": tStr, "bucket": tBucket,
		"sites": arr(obj(S{"site_id": tUUID, "name": tStr}, "site_id", "name")),
		"buckets": arr(obj(S{"start": tTime, "site_id": tUUIDN, "entries": tInt, "exits": tInt, "peak_occupancy": tIntN, "bills": tIntN, "conversion_rate": tNumN},
			"start", "entries", "exits")),
		"totals": obj(S{"entries": tInt, "exits": tInt, "bills": tIntN, "conversion_rate": tNumN, "peak_hour": tIntN}, "entries", "exits"),
	}, "tenant_id", "from", "to", "timezone", "bucket", "sites", "buckets", "totals")
	respRT = S{"alerts": tInt, "acknowledged": tInt, "escalated": tInt, "p50_ack_seconds": tNumN, "p90_ack_seconds": tNumN, "p50_resolve_seconds": tNumN}
	// RespResponseTimes is GET /analytics/response-times.
	RespResponseTimes = obj(S{
		"tenant_id": tUUID, "from": tTime, "to": tTime, "timezone": tStr, "bucket": tBucket,
		"group_by": enumOf("severity", "site", "user"),
		"buckets":  arr(obj(merge(S{"start": tTime}, respRT), "start", "alerts", "acknowledged", "escalated")),
		"groups":   arr(obj(merge(S{"key": tStr, "label": tStrN}, respRT), "key", "alerts", "acknowledged", "escalated")),
		"totals":   obj(respRT, "alerts", "acknowledged", "escalated"),
	}, "tenant_id", "from", "to", "timezone", "bucket", "group_by", "buckets", "groups", "totals")
	// RespCameraUptime is GET /analytics/cameras/uptime.
	RespCameraUptime = obj(S{
		"tenant_id": tUUID, "from": tTime, "to": tTime, "timezone": tStr, "fleet_uptime_pct": tNumN,
		"cameras": arr(obj(S{"camera_id": tUUID, "site_id": tUUID, "name": tStr, "status": tStr, "uptime_pct": tNumN, "offline_seconds": tInt, "outages": tInt,
			"daily": arr(obj(S{"date": tDate, "uptime_pct": tNumN}, "date", "uptime_pct"))}, "camera_id", "site_id", "name", "status", "uptime_pct", "offline_seconds", "outages", "daily")),
	}, "tenant_id", "from", "to", "timezone", "fleet_uptime_pct", "cameras")

	// ---- shared / self ------------------------------------------------------

	// RespSessions is GET /me/sessions.
	RespSessions = items(obj(S{"id": tStr, "current": tBool, "device": tStrN, "user_agent": tStrN, "ip_masked": tStrN, "city": tStrN,
		"aal": enumOf("aal1", "aal2"), "created_at": tTime, "last_seen_at": tTime}, "id", "current", "aal", "created_at", "last_seen_at"))
	reqProfile = schema.Obj(schema.S{
		"display_name":       schema.StrMin(1, 120),
		"locale":             schema.Enum("en", "ta"),
		"timezone":           schema.Str(64),
		"whatsapp_opted_out": schema.Bool(),
	})
	statusEnum = enumOf("operational", "degraded", "partial_outage", "major_outage", "maintenance")
	// RespStatus is GET /status.
	RespStatus = obj(S{
		"status": statusEnum, "updated_at": tTime,
		"components": arr(obj(S{"key": tStr, "name": tI18n, "status": statusEnum}, "key", "name", "status")),
		"incidents": arr(obj(S{"id": tUUID, "title": tI18n, "status": enumOf("investigating", "identified", "monitoring", "resolved"), "impact": statusEnum,
			"started_at": tTime, "resolved_at": tTimeN, "updates": arr(obj(S{"at": tTime, "body": tI18n}, "at", "body"))}, "id", "title", "status", "impact", "started_at", "updates")),
		"maintenance": arr(obj(S{"id": tUUID, "starts_at": tTime, "ends_at": tTime, "reason": tStr, "scope": enumOf("platform", "tenant", "site")}, "id", "starts_at", "ends_at", "reason", "scope")),
	}, "status", "updated_at", "components", "incidents", "maintenance")

	// ---- organisation -------------------------------------------------------

	respFacePhotos = obj(S{"photos": arr(S{"type": "string", "format": "binary", "description": "JPEG/PNG ≤ 5 MB, one face, frontal"})}, "photos")
	// RespFaceEnrol is POST /staff/{id}/face-templates.
	// faceReason is the single rejection-reason enum of contracts/schemas/face.enrol.result.json.
	faceReason    = S{"type": "string", "enum": toAnyStrs(app.FaceRejectionReasons), "description": "Why a photo was not enrolled (contracts/schemas/face.enrol.result.json)"}
	faceRejected  = arr(obj(S{"index": tInt, "reason": faceReason}, "index", "reason"))
	RespFaceEnrol = obj(S{"staff_id": tUUID, "job_id": tUUID, "status": enumOf("queued", "enrolled", "failed"), "accepted": tInt, "rejected": faceRejected},
		"staff_id", "job_id", "status", "accepted", "rejected")
	// RespFaceEnrolJob is GET /staff/{id}/face-templates/jobs/{job_id}.
	RespFaceEnrolJob = obj(S{"staff_id": tUUID, "job_id": tUUID, "status": enumOf("queued", "processing", "enrolled", "failed"), "accepted": tInt, "templates": tInt,
		"rejected": faceRejected, "error": enumN(toAnyStrs(app.FaceEnrolJobErrors)...),
		"created_at": tTime, "finished_at": tTimeN}, "staff_id", "job_id", "status", "accepted", "templates", "rejected", "error", "created_at", "finished_at")
	reqPlanChange = schema.Obj(schema.S{
		"plan_id":   schema.UUID(),
		"effective": schema.Enum("now", "next_cycle"),
		"dry_run":   schema.Bool(),
	}, "plan_id")
	// RespPlanChange is POST /subscriptions/{id}/plan-change.
	RespPlanChange = obj(S{"subscription_id": tUUID, "current_plan_id": tUUID, "plan_id": tUUID, "effective": enumOf("now", "next_cycle"), "effective_at": tTime,
		"proration_paise": tInt, "new_monthly_paise": tInt, "gst_paise": tInt, "status": enumOf("preview", "requested", "applied"), "requires_approval": tBool, "ticket_id": tUUIDN},
		"subscription_id", "current_plan_id", "plan_id", "effective", "effective_at", "proration_paise", "new_monthly_paise", "gst_paise", "status", "requires_approval")
	// RespPaymentLink is POST /invoices/{id}/payment-link.
	RespPaymentLink = obj(S{"invoice_id": tUUID, "provider": enumOf("razorpay"), "link_id": tStr, "url": tStr, "amount_paise": tInt, "expires_at": tTime},
		"invoice_id", "provider", "link_id", "url", "amount_paise", "expires_at")
	// RespIntegrationTest is POST /integrations/{id}/test.
	RespIntegrationTest = obj(S{"integration_id": tUUID, "ok": tBool, "status_code": tIntN, "latency_ms": tIntN, "error": tStrN, "request_id": tStr, "tested_at": tTime},
		"integration_id", "ok", "request_id", "tested_at")

	// ---- super-admin ----------------------------------------------------------

	// RespDlq is GET /admin/dlq.
	RespDlq = obj(S{"at": tTime, "total": tInt, "subjects": arr(obj(S{"subject": tStr, "origin": tStr, "count": tInt, "oldest_at": tTimeN, "newest_at": tTimeN, "last_error": tStrN,
		"samples": arr(obj(S{"seq": tInt, "received_at": tTime, "attempts": tInt, "error": tStrN, "tenant_id": tUUIDN, "preview": tStr}, "seq", "received_at", "attempts", "preview"))},
		"subject", "origin", "count", "samples"))}, "at", "total", "subjects")
	// RespStreamFleet is GET /admin/stream-fleet.
	RespStreamFleet = obj(S{"at": tTime,
		"shards": arr(obj(S{"index": tInt, "instance": tStr, "status": enumOf("ok", "degraded", "down"), "cameras": tInt, "cameras_online": tInt, "cpu_percent": tNumN,
			"mem_mib": tIntN, "spool_bytes": tIntN, "version": tStrN, "last_seen_at": tTimeN}, "index", "instance", "status", "cameras", "cameras_online")),
		"totals": obj(S{"cameras": tInt, "online": tInt, "degraded": tInt, "offline": tInt}, "cameras", "online", "degraded", "offline")}, "at", "shards", "totals")
	// RespWhatsAppTemplates is GET /admin/whatsapp/templates.
	RespWhatsAppTemplates = obj(S{"at": tTime,
		"phone_numbers": arr(obj(S{"phone_number_id": tStr, "display_last4": tStr, "quality_rating": enumOf("GREEN", "YELLOW", "RED", "UNKNOWN"), "messaging_limit": tStrN},
			"phone_number_id", "display_last4", "quality_rating")),
		"templates": arr(obj(S{"name": tStr, "language": tStr, "category": enumOf("utility", "marketing", "authentication"), "status": enumOf("approved", "pending", "rejected", "paused", "disabled"),
			"quality": enumOf("high", "medium", "low", "unknown"), "sent_24h": tInt, "failed_24h": tInt, "delivered_rate": tNumN, "read_rate": tNumN, "last_rejection_reason": tStrN, "updated_at": tTimeN},
			"name", "language", "category", "status", "quality", "sent_24h", "failed_24h"))}, "at", "phone_numbers", "templates")
	respModel = obj(S{"id": tStr, "task": tStr, "name": tStr, "version": tStr, "stage": enumOf("shadow", "canary", "ga", "retired"), "canary_percent": tInt,
		"tenant_ids": tUUIDs, "pinned": tBool, "created_at": tTime, "promoted_at": tTimeN,
		"metrics": obj(S{"precision": tNumN, "recall": tNumN, "false_alarm_rate": tNumN, "eval_set": tStrN})}, "id", "task", "name", "version", "stage", "canary_percent", "tenant_ids", "pinned", "created_at", "metrics")
	// RespModels is GET /admin/models.
	RespModels   = items(respModel)
	reqModelRoll = schema.Obj(schema.S{
		"stage":          schema.Enum("shadow", "canary", "ga", "rollback"),
		"canary_percent": schema.Int(0, 100),
		"tenant_ids":     schema.Arr(schema.UUID(), 200),
		"reason":         schema.StrMin(3, 500),
	}, "stage", "reason")

	// ---- dealer / technician ----------------------------------------------------

	// RespInventory is GET /inventory.
	RespInventory = items(obj(S{"id": tUUID, "sku": tStr, "name": tStr, "kind": enumOf("connector", "nvr", "camera", "poe_switch", "cable", "other"), "serial": tStrN,
		"status": enumOf("in_stock", "assigned", "installed", "rma"), "dealer_id": tUUIDN, "technician_id": tUUIDN, "site_id": tUUIDN, "tenant_id": tUUIDN, "updated_at": tTime},
		"id", "sku", "name", "kind", "status", "updated_at"))
)

func merge(a, b S) S {
	out := S{}
	for k, v := range a {
		out[k] = v
	}
	for k, v := range b {
		out[k] = v
	}
	return out
}

// UI2Routes returns the UI v2 operations (implemented in internal/app/v12_*.go).
func (s *Server) UI2Routes() []Route {
	A := s.App
	var routes []Route
	add := func(rt Route, f func(ctx context.Context, r app.Req) (any, error)) {
		routes = append(routes, s.v12(rt, f))
	}
	analytics := []string{"tenant_id", "from", "to", "site_id"}

	// live video + recorded playback
	add(Route{Method: "POST", Path: "/cameras/{id}/live-sessions", OpID: "create_live_session", Tag: "cameras", Status: 201, Request: reqLiveSession, Resp: RespLiveSession, Perm: "camera:live_view",
		Summary: "Start a browser live view: short-lived signed WebRTC/HLS/MJPEG URL proxied by the gateway, expiry and a snapshot fallback (audited)"}, m(A.CreateLiveSession))
	add(Route{Method: "DELETE", Path: "/cameras/{id}/live-sessions/{session_id}", OpID: "end_live_session", Tag: "cameras", Status: 204, Perm: "camera:live_view",
		Summary: "End a live view session early (frees the DVR channel)"}, none(A.EndLiveSession))
	add(Route{Method: "GET", Path: "/cameras/{id}/recordings", OpID: "list_camera_recordings", Tag: "cameras", Query: []string{"from", "to"}, Resp: RespRecordings, Perm: "clip:read",
		Summary: "Recorded segments, gaps and event markers of a camera for a time range (≤ 7 days)"}, m(A.CameraRecordings))
	add(Route{Method: "POST", Path: "/cameras/{id}/playback", OpID: "create_playback", Tag: "cameras", Status: 201, Request: reqPlayback, Resp: RespPlayback, Perm: "clip:read",
		Summary: "Signed playback URL (HLS or MP4) for a recorded time range (≤ 2 h; audited)"}, m(A.CreatePlayback))

	// rule test-on-clip
	add(Route{Method: "POST", Path: "/rules/test", OpID: "create_rule_test", Tag: "rules", Status: 202, Request: reqRuleTest, Resp: RespRuleTestJob, Perm: "rule:write",
		Summary: "Dry-run a rule configuration on a stored clip or a camera time range (async job; nothing is alerted)"}, m(A.CreateRuleTest))
	add(Route{Method: "GET", Path: "/rules/test/{job_id}", OpID: "get_rule_test", Tag: "rules", Resp: RespRuleTestResult, Perm: "rule:read",
		Summary: "Rule test job: detections, would-fire timeline and verdicts"}, m(A.GetRuleTest))

	// analytics aggregates (Asia/Kolkata buckets; from/to ≤ 93 days)
	add(Route{Method: "GET", Path: "/analytics/alerts/timeseries", OpID: "alert_timeseries", Tag: "analytics", Query: append([]string{"bucket", "group_by", "camera_id", "severity"}, analytics...),
		Resp: RespAlertTimeseries, Perm: "alert:read", Summary: "Alert counts per time bucket grouped by severity, rule, site or camera, with false-alarm and acknowledgement stats"}, m(A.AlertTimeseries))
	add(Route{Method: "GET", Path: "/analytics/alerts/heatmap", OpID: "alert_heatmap", Tag: "analytics", Query: append([]string{"severity", "camera_id"}, analytics...),
		Resp: RespAlertHeatmap, Perm: "alert:read", Summary: "Alert counts by weekday × hour (IST)"}, m(A.AlertHeatmap))
	add(Route{Method: "GET", Path: "/analytics/footfall", OpID: "footfall", Tag: "analytics", Query: append([]string{"bucket"}, analytics...),
		Resp: RespFootfall, Perm: "report:read", Summary: "Visitor entries/exits per bucket and site, joined with ERP bills for conversion"}, m(A.Footfall))
	add(Route{Method: "GET", Path: "/analytics/response-times", OpID: "response_times", Tag: "analytics", Query: append([]string{"bucket", "group_by"}, analytics...),
		Resp: RespResponseTimes, Perm: "alert:read", Summary: "Acknowledge / resolve latency percentiles and escalation rate per bucket and group"}, m(A.ResponseTimes))
	add(Route{Method: "GET", Path: "/analytics/cameras/uptime", OpID: "camera_uptime", Tag: "analytics", Query: analytics,
		Resp: RespCameraUptime, Perm: "camera:read", Summary: "Per-camera uptime %, outages and daily uptime from camera_health"}, m(A.CameraUptime))

	// shared / self
	add(Route{Method: "GET", Path: "/me/sessions", OpID: "list_my_sessions", Tag: "me", Resp: RespSessions, Summary: "The caller's signed-in sessions and devices"},
		func(ctx context.Context, _ app.Req) (any, error) { return A.ListMySessions(ctx) })
	add(Route{Method: "DELETE", Path: "/me/sessions/{id}", OpID: "revoke_my_session", Tag: "me", Status: 204, Summary: "Sign out one of the caller's other sessions"},
		func(ctx context.Context, r app.Req) (any, error) { return nil, A.RevokeMySession(ctx, r.ID) })
	add(Route{Method: "PATCH", Path: "/me", OpID: "update_me", Tag: "me", Request: reqProfile, Resp: RespMe, Summary: "Update the caller's profile (name, language, timezone, WhatsApp opt-out)"}, m(A.UpdateMe))
	add(Route{Method: "GET", Path: "/status", OpID: "platform_status", Tag: "me", Resp: RespStatus, Summary: "Customer-facing platform status: components, incidents and planned maintenance"},
		func(ctx context.Context, _ app.Req) (any, error) {
			if app.PrincipalFrom(ctx) == nil {
				return nil, problem.Unauthorized("authentication required")
			}
			return A.PlatformStatus(ctx)
		})

	// organisation
	face := s.v12(Route{Method: "POST", Path: "/staff/{id}/face-templates", OpID: "enrol_face_templates", Tag: "staff", Status: 202, Multipart: respFacePhotos, Resp: RespFaceEnrol, Perm: "face_template:write",
		Summary: "Enrol face photos of a consented staff member (multipart photos[] ≤ 5; needs an active face_attendance consent; encrypted by vision-worker)"}, nil)
	face.h = s.h(func(w http.ResponseWriter, r *http.Request) (any, error) {
		req, _ := s.v12Req(w, r, nil)
		photos, err := facePhotos(w, r)
		if err != nil {
			return nil, err
		}
		return A.EnrolFaceTemplates(r.Context(), req, photos)
	}, 202)
	routes = append(routes, face)
	add(Route{Method: "GET", Path: "/staff/{id}/face-templates/jobs/{job_id}", OpID: "get_face_enrolment_job", Tag: "staff", Resp: RespFaceEnrolJob, Perm: "staff:read",
		Summary: "Face enrolment job status with per-photo rejection reasons from vision-worker (poll while queued / processing)"}, m(A.FaceEnrolmentJob))
	add(Route{Method: "POST", Path: "/subscriptions/{id}/plan-change", OpID: "change_plan", Tag: "subscriptions", Request: reqPlanChange, Resp: RespPlanChange, Perm: "tenant:write",
		Summary: "Preview (dry_run) or request a plan change with GST proration; downgrades below usage need WatchMAN approval"}, m(A.ChangePlan))
	add(Route{Method: "POST", Path: "/invoices/{id}/payment-link", OpID: "create_payment_link", Tag: "invoices", Status: 201, Resp: RespPaymentLink, Perm: "billing:read",
		Summary: "Razorpay payment link for an issued invoice (allowed while read-only for non-payment)"}, m(A.CreatePaymentLink))
	add(Route{Method: "POST", Path: "/integrations/{id}/test", OpID: "test_integration", Tag: "integrations", Resp: RespIntegrationTest, Perm: "integration:write",
		Summary: "Send a signed test delivery to a webhook / probe an ERP connector"}, m(A.TestIntegration))

	// super-admin
	add(Route{Method: "GET", Path: "/admin/dlq", OpID: "list_dlq", Tag: "admin", Resp: RespDlq, Perm: "platform:ops", Summary: "Dead-letter queue subjects, counts and redacted samples"},
		func(ctx context.Context, _ app.Req) (any, error) { return A.ListDLQ(ctx) })
	add(Route{Method: "GET", Path: "/admin/stream-fleet", OpID: "stream_fleet", Tag: "admin", Resp: RespStreamFleet, Perm: "platform:ops", Summary: "stream-gateway shards: cameras, health, spool"},
		func(ctx context.Context, _ app.Req) (any, error) { return A.StreamFleet(ctx) })
	add(Route{Method: "GET", Path: "/admin/whatsapp/templates", OpID: "whatsapp_templates", Tag: "admin", Resp: RespWhatsAppTemplates, Perm: "platform:ops",
		Summary: "WhatsApp Business phone quality and template approval / delivery health"},
		func(ctx context.Context, _ app.Req) (any, error) { return A.WhatsAppTemplates(ctx) })
	add(Route{Method: "GET", Path: "/admin/models", OpID: "list_models", Tag: "admin", Resp: RespModels, Perm: "platform:ops", Summary: "Vision model registry: versions, stages, canary cohorts and eval metrics"},
		func(ctx context.Context, _ app.Req) (any, error) { return A.ListModels(ctx) })
	add(Route{Method: "POST", Path: "/admin/models/{id}/rollout", OpID: "rollout_model", Tag: "admin", Request: reqModelRoll, Resp: respModel, Perm: "platform:ops",
		Summary: "Move a model version to shadow / canary (percent or tenant cohort) / GA, or roll back (audited)"}, m(A.RolloutModel))

	// dealer / technician
	add(Route{Method: "GET", Path: "/inventory", OpID: "list_inventory", Tag: "dealers", Query: []string{"dealer_id", "status", "kind"}, Resp: RespInventory, Perm: "dealer:read | survey:read",
		Summary: "Dealer stock and technician parts: connectors, NVRs, cameras and their assignment"}, m(A.ListInventory))
	return routes
}

// facePhotos reads multipart photos[] (1..5 JPEG/PNG, ≤ 5 MB each).
func facePhotos(w http.ResponseWriter, r *http.Request) ([]app.FacePhoto, error) {
	if !isMultipart(r) {
		return nil, problem.Validation("multipart", "send multipart/form-data with photos[]")
	}
	const maxPhoto = 5 << 20
	if err := parseMultipart(w, r, 5*maxPhoto); err != nil {
		return nil, err
	}
	files := r.MultipartForm.File["photos"]
	if len(files) == 0 {
		files = r.MultipartForm.File["photos[]"]
	}
	if len(files) == 0 || len(files) > 5 {
		return nil, problem.Validation("photos", "send 1 to 5 photos")
	}
	var out []app.FacePhoto
	for _, fh := range files {
		if fh.Size > maxPhoto {
			return nil, &problem.Error{Kind: problem.KindTooLarge, Code: "photo_too_large", Detail: "each photo must be ≤ 5 MB"}
		}
		f, err := fh.Open()
		if err != nil {
			return nil, problem.Validation("photos", "could not read a photo")
		}
		b, err := io.ReadAll(io.LimitReader(f, maxPhoto+1))
		_ = f.Close()
		if err != nil || len(b) > maxPhoto {
			return nil, problem.Validation("photos", "could not read a photo")
		}
		ct := http.DetectContentType(b)
		if ct != "image/jpeg" && ct != "image/png" {
			return nil, problem.Validation("photos", "photos must be JPEG or PNG")
		}
		out = append(out, app.FacePhoto{ContentType: ct, Data: b})
	}
	return out, nil
}
