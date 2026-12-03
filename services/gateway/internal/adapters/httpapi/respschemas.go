package httpapi

// Typed JSON response schemas (contract v1.1 R7: no bare objects in OpenAPI).
// Tests validate real responses against these documents.

import (
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/schema"
	"github.com/watchman/gateway/internal/tables"
)

type S = schema.S

func obj(props S, required ...string) S {
	o := S{"type": "object", "properties": props, "additionalProperties": false}
	if len(required) > 0 {
		o["required"] = required
	}
	return o
}

func arr(items S) S  { return S{"type": "array", "items": items} }
func nul(t string) S { return S{"type": []any{t, "null"}} }
func mapOf(v S) S    { return S{"type": "object", "additionalProperties": v} }

var (
	tStr     = S{"type": "string"}
	tStrN    = nul("string")
	tInt     = S{"type": "integer"}
	tIntN    = nul("integer")
	tNum     = S{"type": "number"}
	tNumN    = nul("number")
	tBool    = S{"type": "boolean"}
	tTime    = S{"type": "string", "format": "date-time"}
	tTimeN   = S{"type": []any{"string", "null"}, "format": "date-time"}
	tUUID    = S{"type": "string", "format": "uuid"}
	tUUIDN   = S{"type": []any{"string", "null"}, "format": "uuid"}
	tI18n    = obj(S{"en": tStr, "ta": tStr}, "en")
	tJSON    = S{"type": []any{"object", "array", "string", "number", "boolean", "null"}, "description": "JSON value"}
	tStrArr  = arr(tStr)
	tCounter = mapOf(tInt)
	tSev     = S{"type": "string", "enum": []any{"info", "low", "medium", "high", "critical"}}
)

// ColSchema maps a table column to a JSON Schema (nullable, as rows may omit values).
func ColSchema(c ports.Col) S {
	switch c.Type {
	case ports.TUUID:
		return tUUIDN
	case ports.TTime:
		return tTimeN
	case ports.TDate:
		return S{"type": []any{"string", "null"}, "format": "date"}
	case ports.TInt, ports.TBigInt:
		return tIntN
	case ports.TFloat:
		return tNumN
	case ports.TBool:
		return nul("boolean")
	case ports.TJSON:
		return tJSON
	case ports.TUUIDArr, ports.TTextArr, ports.TEnumArr:
		return S{"type": []any{"array", "null"}, "items": tStr}
	}
	return tStrN
}

// TableSchema is the row schema of a table minus hidden columns, plus extras.
func TableSchema(t *ports.Table, extra S, hidden ...string) S {
	h := map[string]bool{"credential_secret_id": true, "key_hash": true, "template_ciphertext": true, "nonce": true}
	for _, x := range hidden {
		h[x] = true
	}
	props := S{}
	for _, c := range t.Cols {
		if !h[c.Name] {
			props[c.Name] = ColSchema(c)
		}
	}
	for k, v := range extra {
		props[k] = v
	}
	return S{"type": "object", "properties": props, "additionalProperties": false, "description": "Row of " + t.Name}
}

func items(s S) S { return obj(S{"items": arr(s)}, "items") }

var (
	respAlertBrief = obj(S{"id": tUUID, "rule_id": tStr, "severity": tSev, "status": tStr, "title": tI18n, "site_id": tUUID, "camera_id": tUUIDN,
		"unverified": tBool, "created_at": tTime}, "id", "rule_id", "severity", "status", "title", "site_id", "created_at")
	respEmergencyBrief = obj(S{"id": tUUID, "action": tStr, "tenant_id": tUUIDN, "site_id": tUUIDN, "until": tTimeN, "reason": tStr}, "id", "action")

	// RespDashboard is GET /dashboard.
	RespDashboard = obj(S{"tenant_id": tUUID, "generated_at": tTime,
		"tenant":             obj(S{"id": tUUID, "name": tStr, "vertical": tStr, "status": tStr}, "id", "name"),
		"alerts":             obj(S{"open_total": tInt, "open_by_severity": tCounter, "last_24h": tInt}, "open_total", "open_by_severity", "last_24h"),
		"recent_alerts":      arr(respAlertBrief),
		"cameras":            obj(S{"total": tInt, "by_status": tCounter}, "total", "by_status"),
		"sites":              obj(S{"total": tInt}, "total"),
		"events_24h":         tInt,
		"vehicles_on_site":   tInt,
		"active_emergencies": arr(respEmergencyBrief),
	}, "tenant_id", "generated_at", "alerts", "recent_alerts", "active_emergencies")

	respServiceHealth = S{"type": "object", "additionalProperties": true, "description": "Latest health.service report (contracts/schemas/health.service.json)",
		"properties": S{"schema_version": tInt, "service": tStr, "instance": tStr, "status": tStr, "version": tStr, "at": tStr, "stale": tBool, "checks": tJSON}}

	// RespSystemHealth is GET /admin/health.
	RespSystemHealth = obj(S{"at": tTime, "database": obj(S{"status": tStr, "latency_ms": tInt, "error": tStr}, "status"),
		"nats":    obj(S{"connected": tBool, "status": tStr, "streams": mapOf(obj(S{"messages": tInt, "bytes": tInt, "consumers": tInt, "error": tStr}))}),
		"tenants": tCounter, "cameras": tCounter, "open_alerts": tCounter, "active_emergencies": tInt, "failed_deliveries_1h": tInt,
		"overdue_data_requests": tInt, "services": mapOf(respServiceHealth)}, "at", "database", "tenants", "cameras", "open_alerts")

	// RespAdminOverview is GET /admin/overview.
	RespAdminOverview = func() S {
		o := cloneObj(RespSystemHealth)
		p := o["properties"].(S)
		p["open_support_tickets"], p["alerts_24h"], p["vehicles_on_site"] = tInt, tInt, tInt
		p["recent_tenants"] = arr(obj(S{"id": tUUID, "name": tStr, "vertical": tStr, "status": tStr, "created_at": tTimeN}, "id", "name"))
		return o
	}()

	respProbe = obj(S{"host": tStr, "port": tInt, "reachable": tBool, "latency_ms": tInt, "rtsp_status": tInt, "server": tStr, "auth_scheme": tStr,
		"auth_ok": tBool, "vendor_hint": tStr, "codec": tStr, "error": tStr}, "host", "port", "reachable", "latency_ms")

	// RespRecorderTest is POST /recorders/test (mobile DvrTestResult + raw probe).
	RespRecorderTest = obj(S{"ok": tBool, "latency_ms": tIntN, "channels_detected": tIntN, "substream_ok": nul("boolean"), "resolution": tStrN, "codec": tStrN,
		"error_code": S{"type": []any{"string", "null"}, "enum": []any{"unreachable", "auth_failed", "max_connections", "timeout", "unsupported", "other", nil}},
		"message":    tStrN, "tenant_id": tUUID, "site_id": tUUIDN, "result": respProbe, "tested_at": tTime}, "ok", "tenant_id", "result", "tested_at")

	// RespRecorderDiscover is POST /recorders/discover.
	RespRecorderDiscover = obj(S{"tenant_id": tUUID, "site_id": tUUID, "scanned": tInt, "found": arr(respProbe), "completed_at": tTime},
		"tenant_id", "site_id", "scanned", "found", "completed_at")

	respPart = obj(S{"type": S{"type": "string", "enum": []any{"text", "image", "video", "audio"}}, "text": tStr, "url": tStr, "caption": tStr,
		"mime": tStr, "duration_s": tNum}, "type")

	// RespAssistant is POST /assistant/query.
	RespAssistant = obj(S{"answer": tStr, "parts": arr(respPart), "conversation_id": tStr}, "answer", "parts")

	// RespVoiceForm documents the multipart voice question.
	RespVoiceForm = obj(S{"audio": S{"type": "string", "format": "binary", "description": "Voice note (m4a/aac/mp3/ogg/webm/wav/3gp), ≤ 5 MB, ≤ 120 s"},
		"locale": S{"type": "string", "enum": []any{"en", "ta"}}, "audio_duration_s": S{"type": "number", "minimum": 1, "maximum": 120},
		"audio_mime": tStr, "conversation_id": tUUID}, "audio", "audio_duration_s")

	// RespPhotoForm documents the survey photo upload.
	RespPhotoForm = obj(S{"site_id": tUUID, "survey_id": S{"type": "string", "format": "uuid", "description": "defaults to the caller's (else the site's) latest open survey"},
		"photo": S{"type": "string", "format": "binary", "description": "JPEG/PNG/WebP ≤ 5 MB"}}, "site_id", "photo")

	respPolicy = S{"oneOf": []any{S{"type": "null"}, obj(S{"id": tUUID, "site_id": tUUIDN, "user_id": tUUIDN, "updated_at": tTimeN, "quiet_hours": tJSON,
		"quiet_min_severity_passthrough": tStrN, "digest_enabled": nul("boolean"), "digest_time_local": tStrN, "daily_summary": nul("boolean"),
		"channels": S{"type": []any{"array", "null"}, "items": tStr}, "max_alerts_per_hour": tIntN, "locale": tStrN}, "id")}}

	// RespNotificationSettings is GET/PUT /notification-settings.
	RespNotificationSettings = obj(S{"tenant_id": tUUID, "can_edit_tenant": tBool,
		"push_enabled": tBool, "min_push_severity": tSev, "channels": tStrArr, "locale": S{"type": "string", "enum": []any{"en", "ta"}},
		"quiet_hours": obj(S{"enabled": tBool, "start": tStr, "end": tStr, "timezone": tStr}, "enabled", "start", "end", "timezone"),
		"user":        obj(S{"user_id": tUUIDN, "locale": tStr, "phone_masked": tStrN, "whatsapp_opted_out": tBool, "phone_invalid": tBool}, "user_id"),
		"my_policy":   respPolicy, "tenant_policy": respPolicy,
		"escalation_policies": arr(obj(S{"id": tUUID, "name": tStr, "site_id": tUUIDN, "is_default": tBool, "min_severity": tStr, "levels": tJSON}, "id", "name")),
		"push_devices":        arr(RespPushSubscription),
	}, "tenant_id", "push_enabled", "min_push_severity", "quiet_hours", "locale", "user", "escalation_policies", "push_devices")

	// RespPushSubscription is one registered device.
	RespPushSubscription = obj(S{"id": tUUID, "tenant_id": tUUID, "platform": tStr, "token_hint": tStr, "device_label": tStrN, "app_version": tStrN,
		"locale": tStr, "created_at": tTimeN, "last_seen_at": tTimeN, "revoked_at": tTimeN}, "id", "tenant_id", "platform", "token_hint")

	// RespRevoked is DELETE /push/subscriptions.
	RespRevoked = obj(S{"revoked": tInt}, "revoked")

	respRuleCount = obj(S{"rule_id": tStr, "events": tInt}, "rule_id", "events")

	// RespVerticalReport is GET /reports/jewellery|logistics.
	RespVerticalReport = obj(S{"tenant_id": tUUID, "vertical": tStr, "from": tTime, "to": tTime, "site_ids": tStrArr,
		"events":   obj(S{"total": tInt, "by_rule": arr(respRuleCount), "by_verification": tCounter, "confirmed_incidents": tInt}, "total", "by_rule"),
		"alerts":   obj(S{"raised": tInt, "by_status": tCounter, "false_alarm_rate": tNumN}, "raised", "by_status"),
		"footfall": tInt,
		"gate": obj(S{"visits": tInt, "unique_plates": tInt, "by_status": tCounter, "unknown_vehicles": tInt, "detention_exceeded": tInt, "detention_limit_s": tInt,
			"dwell_p50_s": tIntN, "dwell_p90_s": tIntN}, "visits"),
	}, "tenant_id", "vertical", "from", "to", "events", "alerts")

	// RespClaimsReport is GET /reports/claims.
	RespClaimsReport = obj(S{"tenant_id": tUUID, "from": tTime, "to": tTime, "site_ids": tStrArr, "acknowledged_alerts": tInt,
		"incidents": arr(obj(S{"id": tUUID, "kind": tStrN, "site_id": tUUIDN, "title": tStrN, "status": tStrN, "priority": tStrN, "alert_ids": tStrArr,
			"started_at": tTimeN, "resolved_at": tTimeN}, "id")),
		"evidence_packs": arr(obj(S{"id": tUUID, "title": tStrN, "case_ref": tStrN, "site_id": tUUIDN, "status": tStrN, "clip_ids": tStrArr, "event_ids": tStrArr,
			"manifest_sha256": tStrN, "signature": tStrN, "signing_key_id": tStrN, "sealed_at": tTimeN, "created_at": tTimeN}, "id")),
	}, "tenant_id", "incidents", "evidence_packs")

	// RespDLQReplay is POST /admin/dlq/replay.
	RespDLQReplay = obj(S{"scanned": tInt, "replayed": tInt, "skipped": tInt, "dry_run": tBool, "subjects": tStrArr, "last_seq": tInt, "errors": tStrArr,
		"from_seq": tInt, "origin_prefix": tStr}, "scanned", "replayed", "skipped", "dry_run", "subjects", "errors")

	// RespImpersonation is POST /admin/impersonations.
	RespImpersonation = obj(S{"id": tUUID, "token": tStr, "header": tStr, "user_id": tUUID, "tenant_id": tUUID, "expires_at": tTime, "read_only": tBool},
		"id", "token", "header", "user_id", "tenant_id", "expires_at", "read_only")

	// RespSnapshot is GET /cameras/{id}/snapshot.
	RespSnapshot = obj(S{"url": tStr, "camera_id": tUUID, "storage_key": tStr, "captured_at": tTime, "expires_at": tTime}, "url", "captured_at", "expires_at")

	// RespSiteHealth is GET /sites/{id}/health.
	RespSiteHealth = obj(S{"site_id": tUUID, "tenant_id": tUUID, "name": tStr, "status": S{"type": "string", "enum": []any{"healthy", "degraded", "offline"}},
		"cameras_total": tInt, "cameras_online": tInt, "last_heartbeat_at": tTimeN, "upload_mbps": tNumN,
		"issues": arr(obj(S{"code": tStr, "message": tI18n, "camera_id": tUUIDN, "since": tTime}, "code", "message", "since")),
	}, "site_id", "name", "status", "cameras_total", "cameras_online", "issues")

	// RespJob is one technician job.
	RespJob = obj(S{"job_id": tUUID, "kind": S{"type": "string", "enum": []any{"survey", "install", "maintenance"}},
		"status":  S{"type": "string", "enum": []any{"assigned", "in_progress", "submitted", "completed", "cancelled"}},
		"site_id": tUUID, "tenant_id": tUUID, "site_name": tStr, "tenant_name": tStr, "address": tStr, "contact_name": tStr, "contact_phone_last4": tStr,
		"scheduled_for": tJSON, "notes": tStr, "vertical": S{"type": "string", "enum": []any{"jewellery", "logistics"}}, "created_at": tTimeN, "updated_at": tTimeN},
		"job_id", "kind", "status", "site_id", "site_name", "tenant_name", "vertical")

	// RespJobList is GET /technician/jobs.
	RespJobList = items(RespJob)

	// RespConnectorEnrollment is GET /technician/jobs/{id}/connector.
	RespConnectorEnrollment = obj(S{"job_id": tUUID, "site_id": tUUID, "enrollment_code": tStr, "enrollment_expires_at": tTime, "endpoint_host": tStr,
		"device_model_hint": tStr, "status": S{"type": "string", "enum": []any{"pending", "enrolled", "online", "offline"}}},
		"job_id", "enrollment_code", "enrollment_expires_at", "endpoint_host", "status")

	// RespConnectorEnrolled is POST /connectors/enroll.
	RespConnectorEnrolled = obj(S{"connector_id": tUUID, "site_id": tUUID, "tenant_id": tUUID, "status": tStr}, "connector_id", "site_id", "tenant_id", "status")

	// RespUpload is POST /site-surveys/photos.
	RespUpload = obj(S{"storage_key": tStr, "bucket": S{"type": "string", "enum": []any{"surveys"}}, "survey_id": tUUID, "sha256": tStr, "size_bytes": tInt, "content_type": tStr}, "storage_key", "bucket", "survey_id", "sha256")

	// RespSpeedTest is POST /technician/speed-test.
	RespSpeedTest = obj(S{"received_bytes": tInt, "server_duration_ms": tNum, "server_mbps": tNum}, "received_bytes", "server_duration_ms")

	respCallee = obj(S{"user_id": tUUID, "name": tStr, "role": tStr, "phone_last4": tStr, "escalation_level": tInt,
		"channel": S{"type": "string", "enum": []any{"voice", "sms", "whatsapp", "push"}},
		"status":  S{"type": "string", "enum": []any{"queued", "calling", "answered", "sent", "delivered", "failed", "no_answer"}}}, "name", "channel", "status")

	// RespEmergency is one emergency control with panic call-chain state.
	RespEmergency = obj(S{"id": tUUID, "emergency_id": tUUID, "action": tStr, "tenant_id": tUUIDN, "site_id": tUUIDN, "camera_id": tUUIDN,
		"scope":  obj(S{"type": S{"type": "string", "enum": []any{"global", "tenant", "site", "camera"}}, "tenant_id": tUUIDN, "site_id": tUUIDN, "camera_id": tUUIDN}, "type"),
		"reason": tStr, "source": tStr, "actor_id": tUUIDN, "started_at": tTimeN, "created_at": tTimeN, "until": tTimeN, "expires_at": tTimeN, "ended_at": tTimeN,
		"status":  S{"type": "string", "enum": []any{"active", "calling", "acknowledged", "ended", "cancelled", "expired"}},
		"callees": arr(respCallee), "clips_requested": tInt}, "id", "emergency_id", "action", "scope", "status", "callees", "clips_requested")

	// RespEmergencyList is GET /emergency.
	RespEmergencyList = items(RespEmergency)

	respGrant = obj(S{"role": tStr, "scope_type": tStr, "tenant_id": tStr, "site_id": tStr, "dealer_id": tStr, "expires_at": tTimeN, "permissions": tStrArr},
		"role", "scope_type", "permissions")

	// /me banners (contract v1.2): billing state of each tenant (and the worst
	// across them at the top level), maintenance windows active now and
	// emergencies in force.
	tBillingState     = S{"type": "string", "enum": []any{"active", "grace", "read_only", "paused"}}
	respMeMaintenance = obj(S{"id": tUUID, "tenant_id": tUUID, "site_id": tUUIDN, "camera_id": tUUIDN, "starts_at": tTime, "ends_at": tTime, "reason": tStr, "scope": tStr},
		"id", "tenant_id", "starts_at", "ends_at", "scope")
	respMeEmergency = obj(S{"id": tUUID, "tenant_id": tUUID, "site_id": tUUIDN, "camera_id": tUUIDN, "scope": tStr, "action": tStr, "started_at": tTime, "expires_at": tTimeN, "is_drill": tBool},
		"id", "tenant_id", "scope", "action", "started_at", "is_drill")

	// RespMe is GET /me.
	RespMe = obj(S{"user_id": tStr, "auth_method": tStr, "is_platform_staff": tBool, "mfa_verified": tBool, "api_key_id": tStr,
		"tenant_id": tUUIDN, "default_tenant_id": tUUIDN, "display_name": tStr, "locale": S{"type": "string", "enum": []any{"en", "ta"}}, "phone_last4": tStr,
		"roles": tStrArr, "permissions": tStrArr, "verticals": tStrArr, "read_only": tBool, "impersonated_by": tUUIDN, "grants": arr(respGrant),
		"billing_state": tBillingState, "active_maintenance": arr(respMeMaintenance), "active_emergencies": arr(respMeEmergency),
		"tenants": arr(obj(S{"id": tUUID, "tenant_id": tUUID, "name": tStr, "slug": tStrN, "vertical": tStr, "status": tStr, "roles": tStrArr, "permissions": tStrArr,
			"billing_state": tBillingState, "grace_until": tTimeN, "read_only_since": tTimeN, "paused_since": tTimeN},
			"id", "tenant_id", "name", "vertical", "roles", "permissions")),
		"sites": arr(obj(S{"site_id": tUUID, "tenant_id": tUUID, "name": tStr, "timezone": tStr}, "site_id", "tenant_id", "name", "timezone")),
		"profile": obj(S{"full_name": tStrN, "email": tStrN, "phone_e164": tStrN, "locale": tStrN, "timezone": tStrN, "mfa_required": nul("boolean"),
			"whatsapp_opted_out": tBool}),
	}, "user_id", "auth_method", "display_name", "locale", "roles", "permissions", "tenants", "sites", "grants", "verticals")

	// RespSummary is GET /reports/summary (incl. the mobile daily-summary view).
	RespSummary = obj(S{"tenant_id": tUUID, "site_id": tUUIDN, "period": tStr, "from": tTime, "to": tTime, "timezone": tStr, "date": tStr, "text": tI18n,
		"stats": obj(S{"alerts_total": tInt, "critical": tInt, "acknowledged": tInt, "false_alarms": tInt, "camera_uptime_pct": tNumN},
			"alerts_total", "critical", "acknowledged", "false_alarms"),
		"highlights": arr(obj(S{"alert_id": tUUID, "title": tI18n, "severity": tSev, "at": tTime}, "alert_id", "title", "at")),
		"alerts":     obj(S{"total": tInt, "by_severity": tCounter, "by_status": tCounter, "by_rule": tCounter, "false_alarm_rate": tNum, "median_ack_seconds": tNum}),
		"events":     obj(S{"total": tInt, "by_rule": tCounter}),
		"footfall":   obj(S{"in": tNum, "out": tNum}),
		"vehicles":   obj(S{"total": tInt, "avg_dwell_seconds": tNum, "unexpected": tInt}),
		"uptime":     obj(S{"average_percent": tNum, "cameras": mapOf(tNum)}),
	}, "tenant_id", "period", "from", "to", "date", "text", "stats", "highlights")

	// Smaller shapes for existing routes.
	RespFlags         = mapOf(obj(S{"enabled": tBool, "value": tJSON, "kill_switch": tBool}, "enabled"))
	RespNotifications = items(TableSchema(tables.NotificationsInbox, nil))
	RespDealers       = items(TableSchema(tables.Dealers, nil))
	RespDealer        = TableSchema(tables.Dealers, nil)
	RespCommissions   = items(TableSchema(tables.Commissions, nil))
	RespDealerTenant  = TableSchema(tables.DealerTenants, nil)
	RespMembers       = items(obj(S{"membership_id": tUUID, "user_id": tUUID, "role_key": tStr, "scope_type": tStr, "tenant_id": tUUIDN, "site_id": tUUIDN,
		"expires_at": tTimeN, "full_name": tStrN, "email": tStrN, "phone_e164": tStr, "locale": tStrN, "whatsapp_opted_out": tBool, "phone_invalid": tBool},
		"membership_id", "user_id", "role_key"))
	RespMembership  = TableSchema(tables.Memberships, nil)
	RespRole        = TableSchema(tables.Roles, S{"permissions": tStrArr})
	RespRoles       = items(RespRole)
	RespPermissions = items(obj(S{"Key": tStr, "PlatformOnly": tBool, "Sensitive": tBool}, "Key"))
	RespAPIKey      = TableSchema(tables.ApiKeys, S{"key": S{"type": "string", "description": "Secret, shown once"}})
	RespClipURL     = obj(S{"url": tStr, "expires_at": tStr, "sha256": tStrN}, "url", "expires_at")
	RespVerifyPack  = obj(S{"valid": tBool, "reason": tStr, "signature_valid": tBool, "clip_hash_mismatches": tStrArr, "manifest_sha256": tStr,
		"key_id": tStr, "algorithm": tStr}, "valid")
	RespDeleted   = obj(S{"deleted": tInt}, "deleted")
	RespImport    = obj(S{"run_id": tStr, "rows_read": tInt, "rows_upserted": tInt, "rows_rejected": tInt, "errors": S{"type": []any{"array", "null"}, "items": tJSON}}, "run_id")
	RespReconcile = obj(S{"vehicles_seen": tInt, "matched": tInt, "unknown_vehicles": tStrArr, "expected_not_seen": tJSON}, "vehicles_seen", "matched")
	RespSweep     = mapOf(tStr)
	RespProcessed = obj(S{"processed": tInt}, "processed")
	RespOK        = obj(S{"ok": tBool}, "ok")
	RespClipPend  = obj(S{"status": tStr, "message": tI18n}, "status", "message")
	RespRollback  = S{"type": "object", "description": "The restored entity row (table named by config_versions.entity_type)", "required": []any{"id"},
		"properties": S{"id": tUUID, "tenant_id": tUUIDN, "config_version": tIntN, "version": tIntN, "updated_at": tTimeN}, "additionalProperties": tJSON}
)

func cloneObj(s S) S {
	out := S{}
	for k, v := range s {
		out[k] = v
	}
	props := S{}
	for k, v := range s["properties"].(S) {
		props[k] = v
	}
	out["properties"] = props
	return out
}

// Web panel completion (signed URLs, documents, reconnect, assistant history,
// dealer leads, provider tests, manual payments, tenant status, retention,
// integration-run retries, capacity).
var (
	signedProps = S{"url": S{"type": "string", "description": "Short-lived signed URL (5 min)"}, "bucket": tStr, "storage_key": tStr, "expires_at": tTime, "ttl_seconds": tInt}
	// RespSignedObject is GET /storage/signed-url and /alerts/{id}/snapshot-url.
	RespSignedObject = obj(signedProps, "url", "bucket", "storage_key", "expires_at", "ttl_seconds")
	// RespDocument is a generated PDF download (invoice, evidence pack, DPDP certificate).
	RespDocument = func() S {
		p := S{"sha256": S{"type": "string", "pattern": "^[0-9a-f]{64}$"}, "filename": tStr, "content_type": S{"type": "string", "enum": []any{"application/pdf"}},
			"cached": S{"type": "boolean", "description": "true when the stored PDF was reused"}}
		for k, v := range signedProps {
			p[k] = v
		}
		return obj(p, "url", "bucket", "storage_key", "expires_at", "sha256", "filename", "content_type")
	}()
	// RespReconnect is POST /cameras/{id}/reconnect.
	RespReconnect    = obj(S{"camera_id": tUUID, "status": tStr, "shard": tInt, "requested_at": tTime}, "camera_id", "status", "shard", "requested_at")
	respConversation = obj(S{"id": tUUID, "tenant_id": tUUID, "user_id": tUUIDN, "channel": S{"type": "string", "enum": []any{"whatsapp", "web", "mobile", "mcp"}},
		"locale": tStr, "status": tStr, "summary": tStrN, "started_at": tTimeN, "last_message_at": tTimeN, "own": tBool}, "id", "tenant_id", "channel", "own")
	// RespConversations is GET /assistant/conversations.
	RespConversations = obj(S{"items": arr(respConversation), "tenant_id": tUUID}, "items", "tenant_id")
	respChatMessage   = obj(S{"id": tStr, "role": S{"type": "string", "enum": []any{"user", "assistant"}}, "type": tStr, "content": tStrN, "parts": arr(respPart),
		"locale": tStrN, "cited_event_ids": tStrArr, "created_at": tTimeN, "redacted": tBool}, "id", "role", "parts", "created_at")
	// RespConversationMessages is GET /assistant/conversations/{id}/messages.
	RespConversationMessages = obj(S{"conversation": obj(S{"id": tUUID, "tenant_id": tUUID, "user_id": tUUIDN, "channel": tStr, "status": tStr,
		"started_at": tTimeN, "last_message_at": tTimeN, "own": tBool}, "id", "tenant_id", "channel", "own"), "items": arr(respChatMessage)}, "conversation", "items")
	// RespDealerLead is one dealer lead.
	RespDealerLead = TableSchema(tables.DealerLeads, nil)
	// RespDealerLeads is GET /dealer-leads.
	RespDealerLeads = items(RespDealerLead)
	// RespProviderTest is POST /admin/ai-providers/{provider}/test.
	RespProviderTest = obj(S{"provider": tStr, "ok": tBool, "capability": tStr, "model": tStr, "latency_ms": tInt, "round_trip_ms": tInt, "error": tStr, "tested_at": tTime},
		"provider", "ok", "tested_at")
	// RespManualPayment is POST /invoices/{id}/payments.
	RespManualPayment = obj(S{"payment": TableSchema(tables.Payments, nil, "raw"), "invoice": TableSchema(tables.Invoices, nil)}, "payment", "invoice")
	// RespTenant is a tenant row.
	RespTenant = TableSchema(tables.Tenants, nil)
	// RespRetention is GET/PUT /tenants/{id}/retention.
	RespRetention = obj(S{"tenant_id": tUUID, "retention_days": tInt, "max_retention_days": tInt, "options": arr(tInt), "subscriptions": tInt, "can_change": tBool},
		"tenant_id", "retention_days", "max_retention_days", "options", "can_change")
	capStatus = S{"type": "string", "enum": []any{"ok", "no_data", "unavailable"}}
	// RespCapacity is GET /admin/system/capacity.
	RespCapacity = obj(S{"at": tTime, "source": tStr, "status": S{"type": "string", "enum": []any{"ok", "degraded", "unavailable"}}, "reason": tStr,
		"gpus": obj(S{"status": capStatus, "items": arr(obj(S{"host": tStr, "gpu": tStr, "model": tStrN, "util_percent": tNumN, "mem_used_mib": tIntN,
			"mem_total_mib": tIntN, "temp_c": tNumN}, "host", "gpu"))}, "status", "items"),
		"queues": obj(S{"status": capStatus, "items": arr(obj(S{"stream": tStr, "consumer": tStr, "pending": tInt, "ack_pending": tIntN}, "stream", "consumer", "pending"))}, "status", "items"),
		"dlq":    obj(S{"status": capStatus, "messages": tIntN}, "status", "messages")}, "at", "status", "gpus", "queues", "dlq")
)

// Contract v1.2 internal control endpoint (full schemas:
// contracts/schemas/gateway.action.request.json / .response.json; the handler
// validates against the embedded contract, these are the OpenAPI shapes).
var (
	reqGatewayAction = S{"type": "object", "additionalProperties": true, "description": "contracts/schemas/gateway.action.request.json",
		"required": []any{"schema_version", "action_id", "tenant_id", "actor_user_id", "source", "kind", "params", "confirmed", "reason", "requested_at"},
		"properties": S{"schema_version": tStr, "action_id": tUUID, "tenant_id": tUUID, "actor_user_id": tStr, "source": tStr,
			"kind":    S{"type": "string", "enum": []any{"site.arm", "site.disarm", "site.status", "schedule.extend_hours", "schedule.holiday", "snooze.create", "emergency", "deterrence.trigger", "contacts.list", "alert.raise_platform"}},
			"site_id": tUUIDN, "camera_id": tUUIDN, "alert_id": tUUIDN, "rule_id": S{"type": []any{"string", "null"}}, "conversation_id": S{"type": []any{"string", "null"}},
			"params": S{"type": "object"}, "emergency": S{"type": []any{"object", "null"}}, "confirmed": tBool, "reason": tStr, "requested_at": tTime}}
	respGatewayAction = S{"type": "object", "additionalProperties": false, "description": "contracts/schemas/gateway.action.response.json", "required": []any{"action_id", "status"},
		"properties": S{"action_id": tUUID, "status": S{"type": "string", "enum": []any{"applied", "noop", "rejected"}}, "result": S{"type": "object", "additionalProperties": true, "description": "Kind-specific result (see the contract)",
			"properties": S{"armed": tBool, "armed_mode": tStrN, "snoozes": S{"type": "array", "items": tJSON}, "muted_until": tTimeN, "contacts": S{"type": "array", "items": tJSON},
				"outputs_triggered": tInt, "cooldown_until_local": tStr, "snooze_id": tStr, "until": tStrN}}, "audit_id": tStr,
			"error": S{"type": []any{"object", "null"}, "properties": S{"code": tStr, "message": tStr}}}}
)
