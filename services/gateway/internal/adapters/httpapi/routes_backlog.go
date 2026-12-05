package httpapi

// Competitor-study backlog (docs/research/07-backlog.json, BL-xx ids) contract
// additions: the API surface the new web screens in docs/ui-rebuild/SCREENS.md
// need (evidence escrow, recorder health, learned suppression, incident
// threads, closing checklists, court/insurer evidence certificates, DPDP
// privacy kit, prompt rules, deterrence, appearance search, billing
// exceptions, logistics proof, analytics, live share links, …). Contract v1.2
// implements every operation (internal/app/v12_*.go); public (no-login) links
// live in BacklogPublicRoutes.

import (
	"context"
	"net/http"

	"github.com/go-chi/chi/v5"

	"github.com/watchman/gateway/internal/app"
	"github.com/watchman/gateway/internal/schema"
)

var (
	tBoolN = nul("boolean")
	paged  = func(row S) S {
		return obj(S{"items": arr(row), "next_cursor": S{"type": "string", "description": "Opaque cursor; absent on the last page"}}, "items")
	}
	tPolygon = arr(arr(tNum))
	sPolygon = schema.Arr(schema.Arr(schema.Num(0, 1), 2), 64)
	tGap     = obj(S{"start": tTime, "end": tTime}, "start", "end")
	anaHead  = S{"tenant_id": tUUID, "from": tTime, "to": tTime, "timezone": tStr}
	anaReq   = []string{"tenant_id", "from", "to", "timezone"}

	// ---- BL-01 evidence escrow ------------------------------------------------
	respEscrowObject = obj(S{"id": tUUID, "tenant_id": tUUID, "site_id": tUUID, "camera_id": tUUID, "kind": enumOf("clip", "keyframe"),
		"trigger": enumOf("critical_alert", "armed_buffer", "recorder_offline"), "alert_id": tUUIDN, "incident_id": tUUIDN, "started_at": tTime, "ended_at": tTimeN,
		"bytes": tInt, "sha256": tStr, "object_lock_until": tTime, "url": tStrN, "created_at": tTime},
		"id", "tenant_id", "site_id", "camera_id", "kind", "trigger", "started_at", "bytes", "sha256", "object_lock_until", "created_at")
	// RespEscrowStatus is GET /escrow.
	RespEscrowStatus = items(obj(S{"site_id": tUUID, "site_name": tStr, "status": enumOf("ok", "degraded", "recorder_offline", "disabled"), "armed": tBool,
		"buffer_hours": tInt, "cameras_escrowed": tInt, "cameras_total": tInt, "last_keyframe_at": tTimeN, "objects_24h": tInt, "bytes_month": tInt,
		"cost_month_paise": tInt, "recorder_online": tBool}, "site_id", "site_name", "status", "armed", "buffer_hours", "cameras_escrowed", "cameras_total",
		"objects_24h", "bytes_month", "cost_month_paise", "recorder_online"))
	respEscrowConfig = obj(S{"site_id": tUUID, "enabled": tBool, "buffer_hours": tInt, "keyframe_interval_s": tInt, "camera_ids": tUUIDs, "pre_seconds": tInt,
		"post_seconds": tInt, "estimated_month_bytes": tInt, "estimated_month_cost_paise": tInt, "updated_at": tTimeN},
		"site_id", "enabled", "buffer_hours", "keyframe_interval_s", "camera_ids", "pre_seconds", "post_seconds", "estimated_month_bytes", "estimated_month_cost_paise")
	reqEscrowConfig = schema.Obj(schema.S{"enabled": schema.Bool(), "buffer_hours": schema.Int(1, 168), "keyframe_interval_s": schema.Int(5, 60),
		"camera_ids": schema.Arr(schema.UUID(), 64)}, "enabled")

	// ---- BL-02 recorder health ---------------------------------------------------
	respRecorderHealth = obj(S{"recorder_id": tUUID, "status": enumOf("ok", "warning", "critical", "unknown"),
		"brand_family": enumOf("hikvision", "dahua", "xm", "onvif", "unknown"), "checked_at": tTimeN, "clock_drift_s": tNumN,
		"hdds":     arr(obj(S{"slot": tInt, "status": enumOf("ok", "error", "unformatted", "missing"), "capacity_gb": tNum, "free_gb": tNum}, "slot", "status", "capacity_gb", "free_gb")),
		"channels": arr(obj(S{"channel": tInt, "camera_id": tUUIDN, "recording": tBool, "coverage_pct_24h": tNumN, "gaps": arr(tGap)}, "channel", "recording", "gaps")),
		"issues": arr(obj(S{"code": enumOf("recording_stopped", "hdd_error", "hdd_full", "clock_drift"), "severity": tSev, "since": tTime, "fix": tI18n, "ticket_id": tUUIDN},
			"code", "severity", "since", "fix"))},
		"recorder_id", "status", "brand_family", "hdds", "channels", "issues")

	// ---- BL-05 learned suppression, BL-04 snoozes -----------------------------------
	respSuppression = obj(S{"id": tUUID, "tenant_id": tUUID, "camera_id": tUUID, "rule_id": tStr, "class": tStr, "region": tPolygon, "has_embedding": tBool,
		"source": enumOf("alert_feedback", "tuner", "manual"), "alert_id": tUUIDN, "created_by": tUUIDN, "created_at": tTime, "expires_at": tTime,
		"suppressed_count": tInt, "status": enumOf("active", "expired", "revoked")},
		"id", "tenant_id", "camera_id", "rule_id", "class", "region", "has_embedding", "source", "created_at", "expires_at", "suppressed_count", "status")
	reqSuppression = schema.Obj(schema.S{"camera_id": schema.UUID(), "rule_id": schema.StrMin(3, 200), "class": schema.StrMin(1, 64), "region": sPolygon,
		"alert_id": schema.UUID(), "expires_days": schema.Int(1, 90), "include_embedding": schema.Bool()}, "camera_id", "rule_id", "class", "region")
	reqSnooze = schema.Obj(schema.S{"scope": schema.Enum("camera", "rule", "camera_rule"), "camera_id": schema.UUID(), "rule_id": schema.StrMin(1, 200), "alert_id": schema.UUID(),
		"minutes": schema.Int(5, 10080), "until": schema.Time(), "reason": schema.Str(500), "channel": schema.Enum("web", "mobile")}, "scope")
	respSnoozeCreated = obj(S{"snooze_id": tUUID, "snooze_ids": arr(tUUID), "until": tTime, "refused_rule_ids": arr(tStr)}, "snooze_id", "snooze_ids", "until", "refused_rule_ids")
	respSnoozes       = items(obj(S{"id": tUUID, "tenant_id": tUUID, "camera_id": tUUIDN, "rule_id": tStrN, "scope": enumOf("camera", "rule", "camera_rule"),
		"set_by": tUUIDN, "set_by_name": tStrN, "channel": enumOf("whatsapp", "web", "mobile"), "created_at": tTime, "expires_at": tTime},
		"id", "tenant_id", "scope", "channel", "created_at", "expires_at"))

	// ---- BL-06 incident threads ------------------------------------------------------
	respAlertThread = obj(S{"id": tUUID, "tenant_id": tUUID, "site_id": tUUID, "status": enumOf("open", "acknowledged", "resolved"), "severity": tSev, "title": tI18n,
		"rule_family": tStr, "alert_ids": tUUIDs, "alert_count": tInt, "first_alert_at": tTime, "last_alert_at": tTime, "acknowledged_at": tTimeN,
		"acknowledged_by": tUUIDN, "whatsapp_messages": tInt},
		"id", "tenant_id", "site_id", "status", "severity", "title", "rule_family", "alert_ids", "alert_count", "first_alert_at", "last_alert_at", "whatsapp_messages")

	// ---- BL-07 shutter & checklists ------------------------------------------------------
	respChecklistRuns = items(obj(S{"id": tUUID, "tenant_id": tUUID, "site_id": tUUID, "kind": enumOf("opening", "closing"), "status": enumOf("passed", "failed", "partial", "pending"),
		"shutter_state": enumOf("open", "closed", "partly_open", "unknown"), "started_at": tTime, "completed_at": tTimeN, "by_name": tStrN,
		"items": arr(obj(S{"key": tStr, "label": tI18n, "result": enumOf("pass", "fail", "unknown"), "snapshot_url": tStrN, "note": tStrN}, "key", "label", "result"))},
		"id", "tenant_id", "site_id", "kind", "status", "shutter_state", "started_at", "items"))
	respSiteChecklists = obj(S{"site_id": tUUID, "auto_arm": tBool, "auto_arm_after_hours": tNumN, "shutter_camera_ids": tUUIDs, "shutter_open_grace_min": tInt,
		"opening_report": tBool, "closing_items": arr(obj(S{"key": tStr, "label": tI18n, "camera_id": tUUIDN, "enabled": tBool}, "key", "label", "enabled")), "updated_at": tTimeN},
		"site_id", "auto_arm", "shutter_camera_ids", "shutter_open_grace_min", "opening_report", "closing_items")
	reqSiteChecklists = schema.Obj(schema.S{"auto_arm": schema.Bool(), "auto_arm_after_hours": schema.Num(0, 24), "shutter_camera_ids": schema.Arr(schema.UUID(), 8),
		"shutter_open_grace_min": schema.Int(0, 240), "opening_report": schema.Bool(),
		"closing_items": schema.Arr(schema.Obj(schema.S{"key": schema.StrMin(1, 64), "label": schema.I18n(120), "camera_id": schema.UUID(), "enabled": schema.Bool()}, "key", "label"), 20)})

	// ---- BL-08 / BL-32 certificates & verification ----------------------------------------
	respArmState = obj(S{"site_id": tUUID, "tenant_id": tUUID, "state": enumOf("armed", "disarmed", "schedule"), "armed": tBoolN, "mode": tStrN, "armed_at": tTimeN,
		"armed_by": tUUIDN, "armed_until": tTimeN, "reason": tStrN, "source": tStr, "version": tInt}, "site_id", "tenant_id", "state", "armed", "armed_until", "reason", "source", "version")
	reqArmState = schema.Obj(schema.S{"action": schema.Enum("arm", "disarm", "extend", "schedule"), "mode": schema.Enum("away", "night", "perimeter", "manual"),
		"until": schema.Time(), "reason": schema.Str(200), "source": schema.Enum("web", "mobile")}, "action")
	reqEvidenceCert = schema.Obj(schema.S{"variant": schema.Enum("court_bsa63", "insurer"), "signer_name": schema.StrMin(2, 120), "signer_designation": schema.Str(120),
		"language": schema.Enum("en", "ta"), "insurer_template": schema.Str(64)}, "variant", "signer_name")
	respEvidenceCert = obj(S{"evidence_pack_id": tUUID, "certificate_id": tUUID, "variant": enumOf("court_bsa63", "insurer"), "status": enumOf("draft", "ready"), "pdf_url": tStr,
		"sha256": tStr, "verify_url": tStr, "legal_hold_id": tUUIDN, "generated_at": tTime},
		"evidence_pack_id", "certificate_id", "variant", "status", "pdf_url", "sha256", "verify_url", "generated_at")
	// custodyEvent is one public chain-of-custody entry: actors appear by role only (never a name, id or IP).
	custodyEvent = obj(S{"at": tTime, "action": tStr, "actor_role": S{"type": "string", "description": "Role key of the actor in the tenant (e.g. tenant_owner, site_manager), or system / watchman_staff / member"}},
		"at", "action", "actor_role")
	respVerify = obj(S{"sha256": tStr, "match": tBool, "kind": enumN("evidence_file", "certificate", "report"), "evidence_pack_id": tUUIDN, "sealed_at": tTimeN,
		"issuer_masked": tStrN, "checked_at": tTime, "custody": arr(custodyEvent)}, "sha256", "match", "checked_at", "custody")
	respPublicInvite = obj(S{"state": enumOf("valid", "expired", "revoked", "accepted"), "tenant_name_masked": tStr, "vertical": enumN("jewellery", "logistics", "both"),
		"billing_hold": tBool, "role_key": tStr, "scope_type": enumOf("tenant", "site"), "site_name_masked": tStrN, "inviter_first_name": tStrN, "expires_at": tTime,
		"locale": enumN("en", "ta")}, "state", "tenant_name_masked", "billing_hold", "role_key", "scope_type", "expires_at")
	respPublicSignage = obj(S{"code": tStr, "status": enumOf("active", "revoked"), "business_name": tStr, "site_name": tStrN, "purposes": arr(tI18n), "retention_days": tIntN,
		"grievance": obj(S{"name": tStrN, "phone": tStrN, "email": tStrN}, "name", "phone", "email"), "languages": arr(enumOf("en", "ta")), "generated_at": tTime},
		"code", "status", "business_name", "site_name", "purposes", "retention_days", "grievance", "languages", "generated_at")
	respCertificate = obj(S{"id": tUUID, "tenant_id": tUUID, "kind": enumOf("monthly_insurer", "roi"), "period": tStr, "site_id": tUUIDN, "status": enumOf("generating", "ready", "failed"),
		"pdf_url": tStrN, "sha256": tStrN, "verify_url": tStrN, "generated_at": tTimeN,
		"metrics": obj(S{"uptime_pct": tNumN, "armed_coverage_pct": tNumN, "alerts": tInt, "real_incidents": tInt, "p50_ack_seconds": tNumN, "false_alarm_rate": tNumN}, "alerts", "real_incidents")},
		"id", "tenant_id", "kind", "period", "status", "metrics")
	reqCertificate = schema.Obj(schema.S{"kind": schema.Enum("monthly_insurer", "roi"), "period": schema.Pattern(`^[0-9]{4}-[0-9]{2}$`), "site_id": schema.UUID()}, "kind", "period")

	// ---- BL-09 DPDP privacy kit -----------------------------------------------------------
	reqSignage = schema.Obj(schema.S{"site_id": schema.UUID(), "size": schema.Enum("A4", "A3"), "languages": schema.Arr(schema.Enum("en", "ta"), 2),
		"grievance_name": schema.Str(120), "grievance_phone": schema.Phone(), "grievance_email": schema.Email()}, "site_id", "size")
	respSignage = obj(S{"site_id": tUUID, "size": enumOf("A4", "A3"), "pdf_url": tStr, "qr_url": tStr, "intake_code": tStr, "generated_at": tTime},
		"site_id", "size", "pdf_url", "qr_url", "intake_code", "generated_at")
	respPrivacyRegister = items(obj(S{"camera_id": tUUID, "camera_name": tStr, "site_id": tUUID, "site_name": tStr, "purpose": tI18n, "lawful_basis": tStr, "retention_days": tInt,
		"masks": tInt, "face_blur_exports": tBool, "audio": tBool, "signage_at": tTimeN},
		"camera_id", "camera_name", "site_id", "site_name", "purpose", "lawful_basis", "retention_days", "masks", "face_blur_exports", "audio"))
	respPrivacyMasks = obj(S{"camera_id": tUUID, "version": tInt, "face_blur_exports": tBool,
		"masks": arr(obj(S{"id": tStr, "label": tStrN, "polygon": tPolygon}, "id", "polygon")), "updated_at": tTimeN}, "camera_id", "version", "face_blur_exports", "masks")
	reqPrivacyMasks = schema.Obj(schema.S{"face_blur_exports": schema.Bool(),
		"masks": schema.Arr(schema.Obj(schema.S{"id": schema.StrMin(1, 64), "label": schema.Str(80), "polygon": sPolygon}, "id", "polygon"), 32)}, "masks")
	reqPublicPrivacy = schema.Obj(schema.S{"code": schema.StrMin(4, 64), "subject_type": schema.Enum("visitor", "customer", "staff", "vendor", "other"),
		"request_type": schema.Enum("access", "erasure", "correction", "grievance", "withdraw_consent"), "name": schema.StrMin(1, 120), "phone": schema.Phone(), "email": schema.Email(),
		"details": schema.Str(2000), "occurred_at": schema.Time()}, "code", "subject_type", "request_type", "name")
	respPublicPrivacy = obj(S{"reference": tStr, "status": enumOf("received"), "due_at": tTime}, "reference", "status", "due_at")

	// ---- BL-11 prompt rules -------------------------------------------------------------------
	reqRuleCompile = schema.Obj(schema.S{"prompt": schema.StrMin(5, 1000), "language": schema.Enum("en", "ta", "auto"), "site_id": schema.UUID(),
		"camera_ids": schema.Arr(schema.UUID(), 64)}, "prompt")
	respRuleCompile = obj(S{
		"rule": obj(S{"name": tI18n, "severity": tSev, "cooldown_s": tInt, "vlm_question": tI18n,
			"trigger":  obj(S{"detector": tStr, "classes": tStrArr, "zone_kind": tStrN, "min_duration_s": tNumN}, "detector", "classes"),
			"schedule": obj(S{"kind": enumOf("always", "business_hours", "armed", "custom"), "windows": tStrArr}, "kind", "windows")},
			"name", "severity", "cooldown_s", "vlm_question", "trigger", "schedule"),
		"explanation": tI18n, "warnings": arr(tI18n), "estimated_daily_cost_paise": tInt, "shadow_hours": tInt},
		"rule", "explanation", "warnings", "estimated_daily_cost_paise", "shadow_hours")

	// ---- BL-13 deterrence -----------------------------------------------------------------------
	respDeterrenceOutputs = items(obj(S{"id": tUUID, "tenant_id": tUUID, "site_id": tUUID, "name": tStr, "kind": enumOf("dvr_alarm_out", "ip_speaker", "sip_horn", "strobe"),
		"recorder_id": tUUIDN, "channel": tIntN, "status": enumOf("ok", "offline", "unknown"), "cooldown_s": tInt, "auto_trigger": tBool, "last_triggered_at": tTimeN},
		"id", "tenant_id", "site_id", "name", "kind", "status", "cooldown_s", "auto_trigger"))
	reqDeterrenceTrigger  = schema.Obj(schema.S{"message_id": schema.UUID(), "duration_s": schema.Int(3, 120), "alert_id": schema.UUID(), "reason": schema.Str(500)})
	respDeterrenceTrigger = obj(S{"output_id": tUUID, "trigger_id": tUUID, "status": enumOf("sent", "cooldown", "failed"), "message_id": tUUIDN, "triggered_at": tTime, "cooldown_until": tTimeN},
		"output_id", "trigger_id", "status", "triggered_at")
	respDeterrenceMessages = items(obj(S{"id": tUUID, "tenant_id": tUUIDN, "name": tI18n, "language": enumOf("en", "ta"), "duration_s": tNum, "builtin": tBool, "audio_url": tStr, "created_at": tTime},
		"id", "name", "language", "duration_s", "builtin", "audio_url", "created_at"))

	// ---- BL-15 appearance search ------------------------------------------------------------------
	reqAppearance = schema.Obj(schema.S{"kind": schema.Enum("person", "vehicle"), "track_id": schema.Str(128), "event_id": schema.UUID(), "clip_id": schema.UUID(),
		"site_id": schema.UUID(), "camera_ids": schema.Arr(schema.UUID(), 64), "from": schema.Time(), "to": schema.Time(), "limit": schema.Int(1, 100),
		"attributes": schema.Obj(schema.S{"upper_color": schema.Str(32), "lower_color": schema.Str(32), "bag": schema.Bool(), "helmet": schema.Bool(),
			"vehicle_type": schema.Str(32), "vehicle_color": schema.Str(32)})}, "kind")
	respAppearance = obj(S{"query_id": tUUID, "kind": enumOf("person", "vehicle"), "took_ms": tInt,
		"results": arr(obj(S{"track_id": tStr, "camera_id": tUUID, "site_id": tUUID, "event_id": tUUIDN, "at": tTime, "score": tNum, "snapshot_url": tStrN, "attributes": mapOf(tStr)},
			"track_id", "camera_id", "site_id", "at", "score", "attributes"))}, "query_id", "kind", "took_ms", "results")

	// ---- BL-16 billing exceptions ------------------------------------------------------------------
	exceptionStatus      = enumOf("new", "reviewed", "flagged", "dismissed")
	respBillingException = obj(S{"id": tUUID, "tenant_id": tUUID, "site_id": tUUID, "rule_key": tStr, "erp_record_id": tStrN, "bill_no": tStr, "bill_at": tTime,
		"amount_paise": tInt, "discount_pct": tNumN, "staff_name": tStrN, "counter": tStrN, "camera_id": tUUIDN, "clip_id": tUUIDN, "clip_from": tTimeN, "clip_to": tTimeN,
		"clock_offset_s": tNumN, "status": exceptionStatus, "reviewed_by": tUUIDN, "reviewed_at": tTimeN, "note": tStrN, "created_at": tTime},
		"id", "tenant_id", "site_id", "rule_key", "bill_no", "bill_at", "amount_paise", "status", "created_at")
	reqBillingException = schema.Obj(schema.S{"status": schema.Enum("reviewed", "flagged", "dismissed"), "note": schema.Str(1000)}, "status")
	exceptionKinds      = []string{"void", "return", "discount_over", "amount_over", "manual_price", "staff_self_bill"}
	respExceptionRules  = obj(S{"rules": arr(obj(S{"key": tStr, "kind": enumOf("void", "return", "discount_over", "amount_over", "manual_price", "staff_self_bill"), "threshold": tNumN, "enabled": tBool}, "key", "kind", "enabled")),
		"digest_whatsapp": tBool, "updated_at": tTimeN}, "rules", "digest_whatsapp")
	reqExceptionRules = schema.Obj(schema.S{"digest_whatsapp": schema.Bool(),
		"rules": schema.Arr(schema.Obj(schema.S{"key": schema.StrMin(1, 64), "kind": schema.Enum(exceptionKinds...), "threshold": schema.Num(0, 1e12), "enabled": schema.Bool()}, "key", "kind", "enabled"), 50)}, "rules")

	// ---- BL-20 image quality, BL-21 bandwidth ------------------------------------------------------------
	respCameraQuality = obj(merge(anaHead, S{"checked_at": tTimeN,
		"cameras": arr(obj(S{"camera_id": tUUID, "site_id": tUUID, "name": tStr, "score": tNumN, "previous_score": tNumN, "sharpness": tNumN, "exposure": tNumN, "ir_ok": tBoolN,
			"noise": tNumN, "blobs": tInt, "status": enumOf("good", "fair", "poor", "unknown"), "issues": tStrArr, "ticket_id": tUUIDN, "snapshot_url": tStrN},
			"camera_id", "site_id", "name", "blobs", "status", "issues"))}), append(anaReq, "cameras")...)
	bwMode        = enumOf("normal", "saver", "event_only")
	respBandwidth = obj(S{"site_id": tUUID, "mode": bwMode, "uplink_kbps_now": tNumN, "uplink_mbps_capacity": tNumN, "month_used_gb": tNum, "month_projected_gb": tNum,
		"month_cap_gb": tNumN, "cap_alert_pct": tInt, "auto_step_down": tBool,
		"last_speed_test": obj(S{"at": tTimeN, "down_mbps": tNumN, "up_mbps": tNumN, "recommended_mode": enumN("normal", "saver", "event_only")}),
		"daily":           arr(obj(S{"date": tDate, "gb": tNum}, "date", "gb"))},
		"site_id", "mode", "month_used_gb", "month_projected_gb", "cap_alert_pct", "auto_step_down", "last_speed_test", "daily")
	reqBandwidth = schema.Obj(schema.S{"mode": schema.Enum("normal", "saver", "event_only"), "month_cap_gb": schema.Num(1, 100000), "cap_alert_pct": schema.Int(50, 100),
		"auto_step_down": schema.Bool()}, "mode")

	// ---- BL-22 night watchman ------------------------------------------------------------------------------
	respPatrolRounds = items(obj(S{"id": tUUID, "tenant_id": tUUID, "site_id": tUUID, "night": tDate, "armed_from": tTime, "armed_to": tTimeN, "compliance_pct": tNumN,
		"checkpoints":              arr(obj(S{"zone_id": tUUIDN, "name": tStr, "expected": tInt, "visited": tInt, "missed_windows": arr(tGap)}, "name", "expected", "visited", "missed_windows")),
		"guard_post_empty_minutes": tInt, "sleeping_alerts": tInt, "alert_ids": tUUIDs},
		"id", "tenant_id", "site_id", "night", "armed_from", "checkpoints", "guard_post_empty_minutes", "sleeping_alerts", "alert_ids"))
	respPatrolConfig = obj(S{"site_id": tUUID, "enabled": tBool, "round_interval_min": tInt, "checkpoints": arr(obj(S{"zone_id": tUUID, "name": tStr}, "zone_id", "name")),
		"guard_zone_id": tUUIDN, "post_empty_min": tInt, "sleeping_min": tInt, "updated_at": tTimeN},
		"site_id", "enabled", "round_interval_min", "checkpoints", "post_empty_min", "sleeping_min")
	reqPatrolConfig = schema.Obj(schema.S{"enabled": schema.Bool(), "round_interval_min": schema.Int(15, 240), "guard_zone_id": schema.UUID(), "post_empty_min": schema.Int(5, 120),
		"sleeping_min": schema.Int(10, 60), "checkpoints": schema.Arr(schema.Obj(schema.S{"zone_id": schema.UUID(), "name": schema.StrMin(1, 80)}, "zone_id", "name"), 20)}, "enabled")

	// ---- BL-23..26, BL-31 logistics ----------------------------------------------------------------------------
	respShipment = obj(S{"id": tUUID, "tenant_id": tUUID, "site_id": tUUID, "lr_number": tStrN, "client_name": tStrN, "dock": tStr, "direction": enumOf("load", "unload"),
		"vehicle_plate": tStrN, "started_at": tTime, "ended_at": tTimeN, "matched_by": enumOf("erp", "manual", "none"), "proof_status": enumOf("pending", "ready", "sent", "failed"),
		"summary_clip_id": tUUIDN, "stills": tInt, "case_count": tIntN, "auto_send": tBool,
		"shares": arr(obj(S{"link_id": tUUID, "contact_name": tStr, "created_at": tTime, "expires_at": tTime, "opened_at": tTimeN, "opens": tInt}, "link_id", "contact_name", "created_at", "expires_at", "opens"))},
		"id", "tenant_id", "site_id", "dock", "direction", "started_at", "matched_by", "proof_status", "stills", "auto_send", "shares")
	reqShipmentShare = schema.Obj(schema.S{"contact_name": schema.StrMin(1, 120), "phone": schema.Phone(), "email": schema.Email(), "expires_hours": schema.Int(1, 168),
		"channel": schema.Enum("link", "whatsapp"), "locale": schema.Enum("en", "ta")}, "contact_name")
	respShipmentShare = obj(S{"shipment_id": tUUID, "link_id": tUUID, "url": tStr, "channel": enumOf("whatsapp", "email", "link"), "expires_at": tTime,
		"whatsapp": S{"oneOf": []any{S{"type": "null"}, obj(S{"status": enumOf("sent", "failed", "unavailable"), "message_id": tStrN, "error": tStrN}, "status", "message_id", "error")}}},
		"shipment_id", "link_id", "url", "channel", "expires_at", "whatsapp")
	respPublicProof = obj(S{"shipment_id": tUUID, "lr_number": tStrN, "client_name": tStrN, "direction": enumOf("load", "unload"), "started_at": tTime, "ended_at": tTimeN,
		"clip_url": tStrN, "stills": tStrArr, "expires_at": tTime, "seal_number": tStrN, "sealed_at": tTimeN, "shared_by_masked": tStrN, "custody": arr(custodyEvent)},
		"shipment_id", "direction", "started_at", "stills", "expires_at", "custody")
	respPackingClips = paged(obj(S{"id": tUUID, "tenant_id": tUUID, "order_id": tStr, "station_id": tStr, "station_name": tStr, "camera_id": tUUID, "scanned_at": tTime,
		"clip_from": tTime, "clip_to": tTime, "clip_id": tUUIDN, "status": enumOf("pending", "ready", "expired"), "source": enumOf("scanner", "erp_webhook", "csv")},
		"id", "tenant_id", "order_id", "station_id", "station_name", "camera_id", "scanned_at", "clip_from", "clip_to", "status", "source"))
	respPackingStations = obj(S{"stations": arr(obj(S{"id": tStr, "name": tStr, "camera_id": tUUID, "site_id": tUUID, "pre_s": tInt, "post_s": tInt,
		"scanner_agent_status": enumOf("online", "offline", "unknown")}, "id", "name", "camera_id", "site_id", "pre_s", "post_s", "scanner_agent_status")), "updated_at": tTimeN}, "stations")
	reqPackingStations = schema.Obj(schema.S{"stations": schema.Arr(schema.Obj(schema.S{"id": schema.StrMin(1, 64), "name": schema.StrMin(1, 80), "camera_id": schema.UUID(),
		"site_id": schema.UUID(), "pre_s": schema.Int(0, 300), "post_s": schema.Int(0, 1800)}, "id", "name", "camera_id", "site_id"), 100)}, "stations")
	respWeighbridge = paged(obj(S{"id": tUUID, "tenant_id": tUUID, "site_id": tUUID, "ticket_no": tStr, "plate": tStr, "weighed_at": tTime, "gross_kg": tNumN, "tare_kg": tNumN,
		"net_kg": tNumN, "vehicle_seen_id": tUUIDN, "match": enumOf("matched", "plate_mismatch", "no_vehicle", "double_weigh", "unmatched"), "alert_id": tUUIDN, "source": enumOf("csv", "api")},
		"id", "tenant_id", "site_id", "ticket_no", "plate", "weighed_at", "match", "source"))
	respVehiclePhotos = obj(S{"vehicle_seen_id": tUUID, "plate": tStrN, "damage_notes": tStrN,
		"frames": arr(obj(S{"camera_id": tUUID, "camera_name": tStr, "at": tTime, "url": tStr, "kind": enumOf("front", "rear", "side", "top", "seal"), "quality": tNumN}, "camera_id", "camera_name", "at", "url", "kind")),
		"seal":   obj(S{"ocr": tStrN, "erp": tStrN, "match": enumOf("match", "mismatch", "unknown")}, "match")}, "vehicle_seen_id", "frames", "seal")

	// ---- analytics (BL-17, BL-26, BL-29, BL-33) -------------------------------------------------------------------
	zoneRef           = obj(S{"zone_id": tUUID, "name": tStr, "site_id": tUUID}, "zone_id", "name", "site_id")
	respQueueAnalytic = obj(merge(anaHead, S{"zones": arr(zoneRef),
		"buckets": arr(obj(S{"start": tTime, "zone_id": tUUID, "max_count": tInt, "avg_count": tNum, "avg_wait_s": tNumN, "alerts": tInt}, "start", "zone_id", "max_count", "avg_count", "alerts")),
		"totals":  obj(S{"alerts": tInt, "avg_wait_s": tNumN, "p90_wait_s": tNumN}, "alerts")}), append(anaReq, "zones", "buckets", "totals")...)
	respOccupancy = obj(merge(anaHead, S{"zones": arr(zoneRef),
		"buckets": arr(obj(S{"start": tTime, "zone_id": tUUID, "peak": tInt, "avg": tNum}, "start", "zone_id", "peak", "avg")),
		"shifts":  arr(obj(S{"date": tDate, "shift": tStr, "zone_id": tUUID, "peak": tInt, "avg": tNum, "claimed": tIntN}, "date", "shift", "zone_id", "peak", "avg"))}), append(anaReq, "zones", "buckets", "shifts")...)
	respServiceTimes = obj(merge(anaHead, S{"counters": arr(obj(S{"zone_id": tUUID, "name": tStr, "site_id": tUUID, "threshold_s": tInt, "visits": tInt, "median_greet_s": tNumN,
		"p90_greet_s": tNumN, "abandoned": tInt, "alerts": tInt}, "zone_id", "name", "site_id", "threshold_s", "visits", "abandoned", "alerts"))}), append(anaReq, "counters")...)
	respBranches = obj(merge(anaHead, S{"sites": arr(obj(S{"site_id": tUUID, "name": tStr, "rank": tInt, "score": tNum, "uptime_pct": tNumN, "armed_coverage_pct": tNumN,
		"alerts": tInt, "real_incidents": tInt, "false_alarm_rate": tNumN, "p50_ack_seconds": tNumN, "trend": arr(tNum)}, "site_id", "name", "rank", "score", "alerts", "real_incidents", "trend"))}),
		append(anaReq, "sites")...)

	// ---- BL-35 live share links -----------------------------------------------------------------------------------
	respLiveShare = obj(S{"id": tUUID, "tenant_id": tUUID, "camera_ids": tUUIDs, "label": tStrN, "created_by": tUUIDN, "created_at": tTime, "expires_at": tTime, "revoked_at": tTimeN,
		"views": tInt, "last_viewer_ip_masked": tStrN, "status": enumOf("active", "expired", "revoked"), "url": S{"type": []any{"string", "null"}, "description": "Only returned once, on create"}},
		"id", "tenant_id", "camera_ids", "created_at", "expires_at", "views", "status")
	reqLiveShare = schema.Obj(schema.S{"camera_ids": schema.Arr(schema.UUID(), 16), "expires_minutes": schema.Int(5, 120), "label": schema.Str(80), "recipient_phone": schema.Phone()},
		"camera_ids", "expires_minutes")
	respPublicLive = obj(S{"share_id": tUUID, "expires_at": tTime,
		"cameras": arr(obj(S{"camera_id": tUUID, "name": tStr, "mode": enumOf("webrtc", "hls", "snapshot"), "url": tStr}, "camera_id", "name", "mode", "url"))}, "share_id", "expires_at", "cameras")

	// ---- BL-10 robbery mode v2 ---------------------------------------------------------------------------------------
	respEmergencyConfig = obj(S{"tenant_id": tUUID, "silent_mode": tBool, "live_link_minutes": tInt, "updated_at": tTimeN,
		"panic_inputs": arr(obj(S{"id": tStr, "kind": enumOf("dvr_alarm_in", "wireless_button"), "recorder_id": tUUIDN, "input": tIntN, "site_id": tUUID, "label": tStr,
			"last_tested_at": tTimeN}, "id", "kind", "site_id", "label")),
		"police_contact": obj(S{"station": tStrN, "phone": tStrN, "verified": tBool}, "verified")},
		"tenant_id", "silent_mode", "live_link_minutes", "panic_inputs", "police_contact")
	reqEmergencyConfig = schema.Obj(schema.S{"silent_mode": schema.Bool(), "live_link_minutes": schema.Int(5, 120),
		"panic_inputs": schema.Arr(schema.Obj(schema.S{"id": schema.Str(64), "kind": schema.Enum("dvr_alarm_in", "wireless_button"), "recorder_id": schema.UUID(),
			"input": schema.Int(1, 16), "site_id": schema.UUID(), "label": schema.StrMin(1, 80)}, "kind", "site_id", "label"), 20),
		"police_contact": schema.Obj(schema.S{"station": schema.Str(120), "phone": schema.Phone()})})
	respDrill = obj(S{"id": tUUID, "tenant_id": tUUID, "site_id": tUUID, "status": enumOf("scheduled", "running", "passed", "failed"), "scheduled_at": tTime, "completed_at": tTimeN,
		"steps": arr(obj(S{"key": tStr, "ok": tBoolN, "latency_s": tNumN, "note": tStrN}, "key")), "next_due_at": tTimeN},
		"id", "tenant_id", "site_id", "status", "scheduled_at", "steps")
	reqDrill = schema.Obj(schema.S{"site_id": schema.UUID(), "scheduled_at": schema.Time()}, "site_id")

	// ---- BL-14 synopsis, BL-38 watch-list, BL-43 crime network, BL-42 operator console -------------------------------
	respSynopsis = items(obj(S{"id": tUUID, "tenant_id": tUUID, "site_id": tUUID, "night": tDate, "armed_from": tTime, "armed_to": tTime,
		"status": enumOf("ready", "empty", "building", "failed"), "objects": tInt, "duration_s": tNumN, "video_url": tStrN, "thumbnail_url": tStrN, "summary": tI18n,
		"items": arr(obj(S{"at": tTime, "camera_id": tUUID, "class": tStr, "clip_id": tUUIDN}, "at", "camera_id", "class"))},
		"id", "tenant_id", "site_id", "night", "armed_from", "armed_to", "status", "objects", "summary", "items"))
	respWatchEntry = obj(S{"id": tUUID, "tenant_id": tUUID, "label": tStr, "incident_id": tUUID, "reason": tStr, "photo_count": tInt, "status": enumOf("active", "expired", "removed"),
		"created_by": tUUIDN, "created_at": tTime, "expires_at": tTime, "matches": tInt},
		"id", "tenant_id", "label", "incident_id", "reason", "photo_count", "status", "created_at", "expires_at", "matches")
	reqWatchEntry    = schema.Obj(schema.S{"label": schema.StrMin(1, 80), "incident_id": schema.UUID(), "reason": schema.StrMin(5, 500), "expires_days": schema.Int(1, 180)}, "label", "incident_id", "reason")
	respWatchMatches = items(obj(S{"id": tUUID, "entry_id": tUUID, "camera_id": tUUID, "site_id": tUUID, "at": tTime, "score": tNum, "snapshot_url": tStrN,
		"review": enumOf("pending", "confirmed", "rejected"), "reviewed_by": tUUIDN}, "id", "entry_id", "camera_id", "site_id", "at", "score", "review"))
	respCrimeAlert = obj(S{"id": tUUID, "tenant_id": tUUIDN, "author_masked": tStr, "title": tStr, "body": tStr, "plates": tStrArr, "district": tStrN, "occurred_at": tTimeN,
		"stills": tStrArr, "status": enumOf("pending", "published", "rejected", "expired"), "created_at": tTime, "expires_at": tTime},
		"id", "author_masked", "title", "body", "plates", "stills", "status", "created_at", "expires_at")
	reqCrimeAlert = schema.Obj(schema.S{"title": schema.StrMin(5, 160), "body": schema.StrMin(10, 2000), "plates": schema.Arr(schema.Str(16), 10), "occurred_at": schema.Time(),
		"district": schema.Str(80), "still_ids": schema.Arr(schema.UUID(), 6)}, "title", "body")
	reqCrimeModerate = schema.Obj(schema.S{"status": schema.Enum("published", "rejected", "expired"), "note": schema.Str(500)}, "status")
	respOperatorItem = obj(S{"id": tUUID, "alert_id": tUUID, "tenant_id": tUUID, "tenant_name": tStr, "site_id": tUUID, "site_name": tStr, "severity": tSev, "title": tI18n,
		"priority": tInt, "created_at": tTime, "sla_due_at": tTime, "claimed_by": tUUIDN, "status": enumOf("waiting", "claimed", "done"), "sop": tI18n,
		"disposition": enumN("false_alarm", "real_police_called", "real_owner_handled", "test", "no_response", "other")},
		"id", "alert_id", "tenant_id", "tenant_name", "site_id", "site_name", "severity", "title", "priority", "created_at", "sla_due_at", "status", "sop")
	reqDisposition = schema.Obj(schema.S{"code": schema.Enum("false_alarm", "real_police_called", "real_owner_handled", "test", "no_response", "other"), "note": schema.Str(2000),
		"talk_down": schema.Bool(), "called_customer": schema.Bool()}, "code")

	// ---- BL-41 access events, BL-40 edge boxes, BL-36 placement, BL-46 SSO ------------------------------------------
	respAccessEvents = paged(obj(S{"id": tUUID, "tenant_id": tUUID, "site_id": tUUID, "source": enumOf("access_control", "biometric", "alarm_panel"), "vendor": tStr,
		"kind": enumOf("door_open", "door_forced", "door_held", "punch", "arm", "disarm", "alarm"), "door": tStrN, "person_ref": tStrN, "at": tTime,
		"camera_id": tUUIDN, "clip_id": tUUIDN, "alert_id": tUUIDN}, "id", "tenant_id", "site_id", "source", "vendor", "kind", "at"))
	respEdgeBoxes = items(obj(S{"id": tUUID, "tenant_id": tUUID, "site_id": tUUID, "serial": tStr, "model": tStr, "status": enumOf("online", "offline", "syncing"), "version": tStrN,
		"last_seen_at": tTimeN, "queue_events": tInt, "queue_bytes": tInt, "sms_fallback": tBool, "gpu_util_pct": tNumN},
		"id", "tenant_id", "site_id", "serial", "model", "status", "queue_events", "queue_bytes", "sms_fallback"))
	respPlacement = obj(S{"camera_id": tUUID, "camera_name": tStr, "pack": tStr, "result": enumOf("pass", "warn", "fail"), "reasons": arr(tI18n), "metrics": mapOf(tNum),
		"override": tBool, "scored_at": tTime, "scored_by": tStrN}, "camera_id", "camera_name", "pack", "result", "reasons", "metrics", "override", "scored_at")
	reqPlacement = schema.Obj(schema.S{"camera_id": schema.UUID(), "pack": schema.StrMin(2, 64), "override_reason": schema.Str(500)}, "camera_id", "pack")
	respSSO      = obj(S{"tenant_id": tUUID, "enabled": tBool, "protocol": enumN("oidc", "saml"), "issuer": tStrN, "client_id": tStrN, "metadata_url": tStrN, "domains": tStrArr,
		"enforced": tBool, "scim_enabled": tBool, "updated_at": tTimeN}, "tenant_id", "enabled", "domains", "enforced", "scim_enabled")
	reqSSO = schema.Obj(schema.S{"enabled": schema.Bool(), "protocol": schema.Enum("oidc", "saml"), "issuer": schema.Str(500), "client_id": schema.Str(200),
		"client_secret": schema.Str(500), "metadata_url": schema.Str(1000), "domains": schema.Arr(schema.Str(253), 10), "enforced": schema.Bool(), "scim_enabled": schema.Bool()}, "enabled")
)

// BacklogRoutes returns the competitor-backlog operations.
func (s *Server) BacklogRoutes() []Route {
	A := s.App
	var routes []Route
	add := func(bl, method, path, op, tag, perm string, status int, req, resp S, query []string, summary string, f func(context.Context, app.Req) (any, error)) {
		if status == 0 {
			status = 200
		}
		rt := Route{Method: method, Path: path, OpID: op, Tag: tag, Perm: perm, Status: status, Request: req, Resp: resp, Query: query, Summary: summary + " (" + bl + ")"}
		routes = append(routes, s.v12(rt, f))
	}
	rng := []string{"tenant_id", "site_id", "from", "to"}
	ana := []string{"tenant_id", "site_id", "from", "to", "bucket"}

	// BL-01 evidence escrow
	add("BL-01", "GET", "/escrow", "escrow_status", "escrow", "clip:read", 0, nil, RespEscrowStatus, []string{"tenant_id", "site_id"},
		"Evidence escrow status per site: armed keyframe buffer, escrowed cameras, bandwidth cost", m(A.EscrowStatus))
	add("BL-01", "GET", "/escrow/objects", "list_escrow_objects", "escrow", "clip:read", 0, nil, paged(respEscrowObject), append([]string{"camera_id", "alert_id", "incident_id", "kind", "cursor", "limit"}, rng...),
		"Write-once escrowed clips and keyframes with SHA-256 and object-lock expiry", m(A.ListEscrowObjects))
	add("BL-01", "GET", "/sites/{id}/escrow-config", "get_escrow_config", "escrow", "site:read", 0, nil, respEscrowConfig, nil,
		"Escrow settings of a site (buffer hours, keyframe interval, cameras) with the monthly cost estimate", row(A.GetEscrowConfig))
	add("BL-01", "PUT", "/sites/{id}/escrow-config", "put_escrow_config", "escrow", "site:write", 0, reqEscrowConfig, respEscrowConfig, nil,
		"Update escrow settings of a site (audited)", row(A.PutEscrowConfig))

	// BL-02 recorder health
	add("BL-02", "GET", "/recorders/{id}/health", "recorder_health", "recorders", "camera:read", 0, nil, respRecorderHealth, nil,
		"DVR/NVR health: HDD status, recording per channel, 24 h coverage and gaps, clock drift, open issues with fix steps", m(A.RecorderHealthView))

	// BL-05 learned suppression, BL-04 snoozes
	add("BL-05", "GET", "/suppressions", "list_suppressions", "rules", "rule:read", 0, nil, items(respSuppression), []string{"tenant_id", "camera_id", "rule_id", "status"},
		"Learned 'not a threat here' suppressions (region + class + optional appearance embedding)", m(A.ListSuppressions))
	add("BL-05", "POST", "/suppressions", "create_suppression", "rules", "rule:write", 201, reqSuppression, respSuppression, nil,
		"Create a suppression from alert feedback or the shadow-mode tuner; fire/smoke classes are refused", m(A.CreateSuppression))
	add("BL-05", "DELETE", "/suppressions/{id}", "revoke_suppression", "rules", "rule:write", 204, nil, nil, nil, "Undo a suppression", none(A.RevokeSuppression))
	add("BL-04", "GET", "/snoozes", "list_snoozes", "alerts", "alert:read", 0, nil, respSnoozes, []string{"tenant_id", "camera_id", "rule_id"},
		"Active camera/rule snoozes (set from WhatsApp, web or mobile) and who set them", m(A.ListSnoozes))
	add("BL-04", "POST", "/snoozes", "create_snooze", "alerts", "alert:ack", 201, reqSnooze, respSnoozeCreated, nil,
		"Snooze a camera, a rule or a camera+rule from the web or mobile app (minutes or until, at most 7 days; life-safety rules are never snoozed; a rule snooze without a camera needs alert:manage)", m(A.CreateSnooze))
	add("BL-04", "DELETE", "/snoozes/{id}", "cancel_snooze", "alerts", "alert:ack", 204, nil, nil, nil, "Cancel a snooze early", none(A.CancelSnooze))

	// BL-06 incident threads
	add("BL-06", "GET", "/alert-threads", "list_alert_threads", "alerts", "alert:read", 0, nil, paged(respAlertThread), append([]string{"status", "cursor", "limit"}, rng...),
		"Related alerts grouped into incident threads (same site, window, track/zone/rule family)", m(A.ListAlertThreads))
	add("BL-06", "GET", "/alert-threads/{id}", "get_alert_thread", "alerts", "alert:read", 0, nil, respAlertThread, nil, "One incident thread", m(A.GetAlertThread))
	add("BL-06", "POST", "/alert-threads/{id}/ack", "ack_alert_thread", "alerts", "alert:ack", 0, nil, respAlertThread, nil,
		"Acknowledge a thread: closes the escalation for every child alert", m(A.AckAlertThread))

	// v1.2.1 arm state (web / mobile; ETag + If-Match -> 412)
	add("BL-07", "GET", "/sites/{id}/arm-state", "get_site_arm_state", "sites", "site:read", 0, nil, respArmState, nil,
		"Current arm state of a site: armed / disarmed override or schedule, until, reason, source", row(A.GetArmState))
	add("BL-07", "PUT", "/sites/{id}/arm-state", "put_site_arm_state", "sites", "schedule:write", 0, reqArmState, respArmState, nil,
		"Arm, disarm, extend or return a site to its schedule (audited; pushed to every stream-gateway shard; publishes cmd.emergency arm/disarm)", row(A.PutArmState))

	// BL-07 shutter & checklists
	add("BL-07", "GET", "/checklist-runs", "list_checklist_runs", "sites", "event:read", 0, nil, respChecklistRuns, append([]string{"kind"}, rng...),
		"Opening / closing checklist runs with shutter state and per-item VLM results", m(A.ListChecklistRuns))
	add("BL-07", "GET", "/sites/{id}/checklists", "get_site_checklists", "sites", "site:read", 0, nil, respSiteChecklists, nil,
		"Shutter cameras, auto-arm and closing checklist items of a site", row(A.GetSiteChecklists))
	add("BL-07", "PUT", "/sites/{id}/checklists", "put_site_checklists", "sites", "site:write", 0, reqSiteChecklists, respSiteChecklists, nil,
		"Update shutter / checklist settings of a site", row(A.PutSiteChecklists))

	// BL-08 / BL-32 certificates
	add("BL-08", "POST", "/evidence-packs/{id}/certificate", "create_evidence_certificate", "evidence", "evidence:create", 201, reqEvidenceCert, respEvidenceCert, nil,
		"Generate the BSA s.63 court certificate or an insurer claim variant for a sealed pack; places a legal hold (audited)", m(A.CreateEvidenceCertificate))
	add("BL-32", "GET", "/certificates", "list_certificates", "reports", "report:read", 0, nil, items(respCertificate), []string{"tenant_id", "kind", "site_id"},
		"Monthly insurer / ROI certificates with verification QR", m(A.ListCertificates))
	add("BL-32", "POST", "/certificates", "create_certificate", "reports", "report:read", 202, reqCertificate, respCertificate, nil,
		"Generate a monthly insurer / ROI certificate (async)", m(A.CreateCertificate))

	// BL-09 privacy kit
	add("BL-09", "POST", "/privacy/signage", "create_privacy_signage", "privacy", "retention:read", 201, reqSignage, respSignage, nil,
		"Tamil + English DPDP CCTV notice (A4/A3 PDF) with purpose, retention, grievance contact and an intake QR code", m(A.CreatePrivacySignage))
	add("BL-09", "GET", "/privacy/register", "privacy_register", "privacy", "retention:read", 0, nil, respPrivacyRegister, []string{"tenant_id", "site_id"},
		"Per-camera purpose, lawful basis, retention and masking register (exportable for audits)", m(A.PrivacyRegister))
	add("BL-09", "GET", "/cameras/{id}/privacy-masks", "get_privacy_masks", "cameras", "zone:read", 0, nil, respPrivacyMasks, nil,
		"Privacy mask polygons applied before inference, storage and live view", row(A.GetPrivacyMasks))
	add("BL-09", "PUT", "/cameras/{id}/privacy-masks", "put_privacy_masks", "cameras", "zone:write", 0, reqPrivacyMasks, respPrivacyMasks, nil,
		"Replace privacy masks of a camera (versioned, audited)", row(A.PutPrivacyMasks))

	// BL-11 prompt rules
	add("BL-11", "POST", "/rules/compile", "compile_rule_prompt", "rules", "rule:write", 0, reqRuleCompile, respRuleCompile, nil,
		"Compile a Tamil/English plain-language prompt into a structured rule draft (nothing is enabled)", m(A.CompileRulePrompt))

	// BL-13 deterrence
	add("BL-13", "GET", "/deterrence/outputs", "list_deterrence_outputs", "deterrence", "camera:read", 0, nil, respDeterrenceOutputs, []string{"tenant_id", "site_id"},
		"Sirens, IP speakers, SIP horns and DVR alarm outputs per site", m(A.ListDeterrenceOutputs))
	add("BL-13", "POST", "/deterrence/outputs/{id}/trigger", "trigger_deterrence", "deterrence", "emergency:trigger", 202, reqDeterrenceTrigger, respDeterrenceTrigger, nil,
		"Manually trigger a siren / talk-down message (cooldown enforced; logged on the incident timeline)", m(A.TriggerDeterrence))
	add("BL-13", "GET", "/deterrence/messages", "list_deterrence_messages", "deterrence", "camera:read", 0, nil, respDeterrenceMessages, []string{"tenant_id", "language"},
		"Recorded Tamil + English warning messages (built-in and custom)", m(A.ListDeterrenceMessages))

	// BL-15 appearance search
	add("BL-15", "POST", "/search/appearance", "appearance_search", "events", "event:read", 0, reqAppearance, respAppearance, nil,
		"Find similar people/vehicles across a site's cameras by appearance embedding or attributes (no face ID)", m(A.AppearanceSearch))

	// BL-16 billing exceptions
	add("BL-16", "GET", "/billing-exceptions", "list_billing_exceptions", "integrations", "report:read", 0, nil, paged(respBillingException), append([]string{"status", "rule_key", "cursor", "limit"}, rng...),
		"ERP billing exceptions with the counter-camera clip window", m(A.ListBillingExceptions))
	add("BL-16", "GET", "/billing-exceptions/{id}", "get_billing_exception", "integrations", "report:read", 0, nil, respBillingException, nil, "One billing exception", row(A.GetBillingException))
	add("BL-16", "PATCH", "/billing-exceptions/{id}", "review_billing_exception", "integrations", "incident:write", 0, reqBillingException, respBillingException, nil,
		"Mark a billing exception reviewed / flagged / dismissed (If-Match)", row(A.ReviewBillingException))
	add("BL-16", "GET", "/billing-exception-rules", "get_billing_exception_rules", "integrations", "integration:read", 0, nil, respExceptionRules, []string{"tenant_id"},
		"Billing exception rules and the WhatsApp digest switch", row(A.GetBillingExceptionRules))
	add("BL-16", "PUT", "/billing-exception-rules", "put_billing_exception_rules", "integrations", "integration:write", 0, reqExceptionRules, respExceptionRules, nil,
		"Replace billing exception rules", row(A.PutBillingExceptionRules))

	// BL-20 image quality, BL-21 bandwidth
	add("BL-20", "GET", "/analytics/cameras/quality", "camera_quality", "analytics", "camera:read", 0, nil, respCameraQuality, []string{"tenant_id", "site_id"},
		"Nightly image-quality score per camera (sharpness, exposure, IR, noise, near-lens blobs)", m(A.CameraQualityReport))
	add("BL-21", "GET", "/sites/{id}/bandwidth", "site_bandwidth", "sites", "site:read", 0, nil, respBandwidth, nil,
		"Live uplink usage, monthly projection, cap and budget mode of a site", row(A.SiteBandwidth))
	add("BL-21", "PUT", "/sites/{id}/bandwidth-mode", "put_site_bandwidth_mode", "sites", "site:write", 0, reqBandwidth, respBandwidth, nil,
		"Set the budget mode (Normal / Saver / Event-only), monthly cap and auto step-down", row(A.PutSiteBandwidthMode))

	// BL-22 night watchman
	add("BL-22", "GET", "/patrol/rounds", "list_patrol_rounds", "sites", "event:read", 0, nil, respPatrolRounds, rng,
		"Nightly patrol compliance per site: checkpoint visits, guard post empty minutes, sleeping alerts", m(A.ListPatrolRounds))
	add("BL-22", "GET", "/sites/{id}/patrol-config", "get_patrol_config", "sites", "site:read", 0, nil, respPatrolConfig, nil, "Patrol checkpoints and intervals of a site", row(A.GetPatrolConfig))
	add("BL-22", "PUT", "/sites/{id}/patrol-config", "put_patrol_config", "sites", "site:write", 0, reqPatrolConfig, respPatrolConfig, nil, "Update patrol checkpoints and intervals", row(A.PutPatrolConfig))

	// BL-23..26, BL-31 logistics
	add("BL-24", "GET", "/shipments", "list_shipments", "vehicles", "vehicle:read", 0, nil, paged(respShipment), append([]string{"proof_status", "direction", "client", "cursor", "limit"}, rng...),
		"Dock sessions matched to LRs with their load/unload proof status", m(A.ListShipments))
	add("BL-24", "GET", "/shipments/{id}", "get_shipment", "vehicles", "vehicle:read", 0, nil, respShipment, nil, "One shipment with its proof and share history", m(A.GetShipment))
	add("BL-24", "POST", "/shipments/{id}/share", "share_shipment_proof", "vehicles", "clip:export", 201, reqShipmentShare, respShipmentShare, nil,
		"Share the proof as an expiring link with a client contact, optionally sent as the WhatsApp shipment_proof template (opens are logged)", m(A.ShareShipmentProof))
	add("BL-25", "GET", "/packing-clips", "list_packing_clips", "vehicles", "clip:read", 0, nil, respPackingClips, append([]string{"order_id", "station_id", "cursor", "limit"}, rng...),
		"Packing-station clips bookmarked by order scan; search by order ID", m(A.ListPackingClips))
	add("BL-25", "GET", "/packing-stations", "get_packing_stations", "vehicles", "camera:read", 0, nil, respPackingStations, []string{"tenant_id"}, "Packing station → camera mapping", row(A.GetPackingStations))
	add("BL-25", "PUT", "/packing-stations", "put_packing_stations", "vehicles", "camera:write", 0, reqPackingStations, respPackingStations, nil, "Replace the packing station mapping", row(A.PutPackingStations))
	add("BL-31", "GET", "/weighbridge-tickets", "list_weighbridge_tickets", "vehicles", "vehicle:read", 0, nil, respWeighbridge, append([]string{"match", "cursor", "limit"}, rng...),
		"Weighbridge tickets reconciled against plate reads", m(A.ListWeighbridgeTickets))
	add("BL-23", "GET", "/vehicles-seen/{id}/photos", "vehicle_photo_set", "vehicles", "vehicle:read", 0, nil, respVehiclePhotos, nil,
		"Gate photo set of a vehicle visit (best frames from every gate camera, seal OCR vs ERP)", m(A.VehiclePhotoSet))

	// analytics (BL-17, BL-26, BL-29, BL-33)
	add("BL-26", "GET", "/analytics/queues", "queue_analytics", "analytics", "report:read", 0, nil, respQueueAnalytic, ana, "Vehicle/billing queue length and wait per zone", m(A.QueueAnalytics))
	add("BL-29", "GET", "/analytics/occupancy", "occupancy_analytics", "analytics", "report:read", 0, nil, respOccupancy, ana, "Headcount per zone and shift (vs contractor claims)", m(A.OccupancyAnalytics))
	add("BL-17", "GET", "/analytics/service-times", "service_time_analytics", "analytics", "report:read", 0, nil, respServiceTimes, ana, "Time-to-greet and abandonment per counter", m(A.ServiceTimeAnalytics))
	add("BL-33", "GET", "/analytics/branches", "branch_league", "analytics", "report:read", 0, nil, respBranches, ana, "Branch league table with trend per site", m(A.BranchLeague))

	// BL-35 live share links
	add("BL-35", "GET", "/live-shares", "list_live_shares", "cameras", "camera:live_view", 0, nil, items(respLiveShare), []string{"tenant_id", "status"},
		"Time-boxed live share links with views and last viewer IP", m(A.ListLiveShares))
	add("BL-35", "POST", "/live-shares", "create_live_share", "cameras", "camera:live_view", 201, reqLiveShare, respLiveShare, nil,
		"Create a revocable live link for chosen cameras (5–120 min; audited)", m(A.CreateLiveShare))
	add("BL-35", "DELETE", "/live-shares/{id}", "revoke_live_share", "cameras", "camera:live_view", 204, nil, nil, nil, "Revoke a live share link", none(A.RevokeLiveShare))

	// BL-10 robbery mode v2
	add("BL-10", "GET", "/emergency/config", "get_emergency_config", "emergency", "emergency:read", 0, nil, respEmergencyConfig, []string{"tenant_id"},
		"Panic inputs, silent mode, police contact and live-link length", row(A.GetEmergencyConfig))
	add("BL-10", "PUT", "/emergency/config", "put_emergency_config", "emergency", "emergency:trigger", 0, reqEmergencyConfig, respEmergencyConfig, nil,
		"Update robbery-mode settings (typed confirm in UI; audited)", row(A.PutEmergencyConfig))
	add("BL-10", "GET", "/emergency/drills", "list_emergency_drills", "emergency", "emergency:read", 0, nil, items(respDrill), []string{"tenant_id", "site_id"},
		"Monthly panic-chain drills and their results", m(A.ListEmergencyDrills))
	add("BL-10", "POST", "/emergency/drills", "create_emergency_drill", "emergency", "emergency:trigger", 201, reqDrill, respDrill, nil,
		"Schedule or start a drill (contacts are not alarmed)", m(A.CreateEmergencyDrill))

	// BL-14, BL-38, BL-43, BL-42
	add("BL-14", "GET", "/synopsis-reels", "list_synopsis_reels", "clips", "clip:read", 0, nil, respSynopsis, rng, "Overnight synopsis reels built from armed-hours escrow", m(A.ListSynopsisReels))
	add("BL-38", "GET", "/watchlist", "list_watchlist", "incidents", "incident:read", 0, nil, items(respWatchEntry), []string{"tenant_id", "status"},
		"Opt-in face watch-list entries (off by default; DPIA required)", m(A.ListWatchlist))
	add("BL-38", "POST", "/watchlist", "create_watchlist_entry", "incidents", "incident:write", 201, reqWatchEntry, respWatchEntry, nil,
		"Add a watch-list entry linked to an incident (409 unless enabled for the tenant)", m(A.CreateWatchlistEntry))
	add("BL-38", "GET", "/watchlist/matches", "list_watchlist_matches", "incidents", "incident:read", 0, nil, respWatchMatches, append([]string{"review"}, rng...),
		"Watch-list matches awaiting human review", m(A.ListWatchlistMatches))
	add("BL-43", "GET", "/crime-alerts", "list_crime_alerts", "alerts", "alert:read", 0, nil, items(respCrimeAlert), []string{"tenant_id", "district"},
		"Association crime-alert feed (text, plates, redacted stills)", m(A.ListCrimeAlerts))
	add("BL-43", "POST", "/crime-alerts", "create_crime_alert", "alerts", "incident:write", 201, reqCrimeAlert, respCrimeAlert, nil,
		"Share a crime alert with the association (moderated; 30-day expiry)", m(A.CreateCrimeAlert))
	add("BL-43", "GET", "/admin/crime-alerts", "admin_list_crime_alerts", "admin", "platform:ops", 0, nil, items(respCrimeAlert), []string{"status"},
		"Crime-alert moderation queue", m(A.AdminListCrimeAlerts))
	add("BL-43", "PATCH", "/admin/crime-alerts/{id}", "moderate_crime_alert", "admin", "platform:ops", 0, reqCrimeModerate, respCrimeAlert, nil,
		"Publish / reject / expire a crime alert (audited)", m(A.ModerateCrimeAlert))
	add("BL-42", "GET", "/admin/operator/queue", "operator_queue", "admin", "support_ticket:manage", 0, nil, items(respOperatorItem), []string{"status"},
		"Monitoring-centre prioritised alert queue with SOP cards", m(A.OperatorQueue))
	add("BL-42", "POST", "/admin/operator/queue/{id}/disposition", "operator_disposition", "admin", "support_ticket:manage", 0, reqDisposition, respOperatorItem, nil,
		"Record an operator disposition (audited)", m(A.OperatorDisposition))

	// BL-41, BL-40, BL-36, BL-46
	add("BL-41", "GET", "/access-events", "list_access_events", "events", "event:read", 0, nil, respAccessEvents, append([]string{"source", "kind", "cursor", "limit"}, rng...),
		"Access-control, biometric and alarm-panel events linked to clips", m(A.ListAccessEvents))
	add("BL-40", "GET", "/edge-boxes", "list_edge_boxes", "sites", "site:read", 0, nil, respEdgeBoxes, []string{"tenant_id", "site_id"},
		"Edge boxes: status, queued events/escrow, SMS fallback", m(A.ListEdgeBoxes))
	add("BL-36", "GET", "/sites/{id}/placement-scores", "site_placement_scores", "sites", "site:read", 0, nil, items(respPlacement), nil,
		"Camera placement scores per rule pack (pass / warn / fail with reasons)", m(A.SitePlacementScores))
	add("BL-36", "POST", "/placement-scores", "score_camera_placement", "surveys", "survey:write", 201, reqPlacement, respPlacement, nil,
		"Score a camera's placement for a pack from a live frame (installer tool)", m(A.ScoreCameraPlacement))
	add("BL-46", "GET", "/sso/config", "get_sso_config", "members", "role:manage", 0, nil, respSSO, []string{"tenant_id"}, "Tenant SSO (OIDC/SAML) settings", row(A.GetSSOConfig))
	add("BL-46", "PUT", "/sso/config", "put_sso_config", "members", "role:manage", 0, reqSSO, respSSO, nil, "Update tenant SSO (client secret is write-only; audited)", row(A.PutSSOConfig))
	return routes
}

// BacklogPublicRoutes are the no-login links of the backlog (mounted at the root
// like /c/{token}). Each is limited per client IP on top of the public group
// limit; tokens are HMAC-signed (kind-bound, expiring, revocable by hash).
func (s *Server) BacklogPublicRoutes() []Route {
	A := s.App
	var routes []Route
	add := func(bl, method, path, op string, status int, req, resp S, summary string, lim keyedLimiter, f func(ctx context.Context, r *http.Request, b app.Req) (any, error)) {
		rt := Route{Method: method, Path: path, OpID: op, Tag: "public", Status: status, Request: req, Resp: resp, Summary: summary + " (" + bl + ")", Public: true}
		var v *schema.Validator
		if req != nil {
			v = schema.MustCompile(req)
		}
		rt.h = s.h(func(w http.ResponseWriter, r *http.Request) (any, error) {
			if err := s.allowIP(r, lim, op); err != nil {
				return nil, err
			}
			b, err := s.v12Req(w, r, v)
			if err != nil {
				return nil, err
			}
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("Referrer-Policy", "no-referrer")
			return f(r.Context(), r, b)
		}, status)
		routes = append(routes, rt)
	}
	add("BL-08", "GET", "/public/verify/{sha256}", "public_verify_hash", 200, nil, respVerify,
		"Public evidence verification: is this SHA-256 (computed in the browser) a sealed WatchMAN evidence file or certificate?", s.pubLim,
		func(ctx context.Context, r *http.Request, _ app.Req) (any, error) {
			return A.PublicVerify(ctx, chi.URLParam(r, "sha256"))
		})
	add("BL-09", "POST", "/public/privacy-requests", "public_privacy_request", 201, reqPublicPrivacy, respPublicPrivacy,
		"Privacy request intake from the CCTV signage QR code (rate limited; creates a data request with SLA)", s.intakeLim,
		func(ctx context.Context, _ *http.Request, b app.Req) (any, error) {
			return A.PublicPrivacyRequest(ctx, b)
		})
	add("BL-24", "GET", "/public/proof/{token}", "public_shipment_proof", 200, nil, respPublicProof, "Client view of a shipment's load/unload proof (expiring link; opens logged)", s.pubLim,
		func(ctx context.Context, r *http.Request, b app.Req) (any, error) {
			return A.PublicShipmentProof(ctx, chi.URLParam(r, "token"), b.IP)
		})
	add("v1.2.2", "GET", "/public/invitations/{token}", "public_invitation_preview", 200, nil, respPublicInvite,
		"Invitation preview before accepting: masked business name, role, inviter's first name and state (valid / expired / revoked / accepted)", s.pubLim,
		func(ctx context.Context, r *http.Request, _ app.Req) (any, error) {
			return A.PublicInvitation(ctx, chi.URLParam(r, "token"))
		})
	add("BL-09", "GET", "/public/signage/{code}", "public_signage", 200, nil, respPublicSignage,
		"CCTV notice behind the signage QR code: business, site, purposes, retention, grievance contact, languages", s.pubLim,
		func(ctx context.Context, r *http.Request, _ app.Req) (any, error) {
			return A.PublicSignage(ctx, chi.URLParam(r, "code"))
		})
	add("BL-35", "POST", "/public/live-shares/{token}/session", "public_live_share_session", 201, nil, respPublicLive, "Open a time-boxed live share link (no download; viewer IP logged)", s.pubLim,
		func(ctx context.Context, r *http.Request, b app.Req) (any, error) {
			return A.PublicLiveShareSession(ctx, chi.URLParam(r, "token"), b.IP)
		})
	return routes
}
