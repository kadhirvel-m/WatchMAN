package domain

// Permission keys ("resource:action") as seeded in public.permissions by
// supabase/migrations/*_reference_rbac.sql (authoritative). The constant names
// are the gateway's vocabulary; values must exist in PermissionCatalog
// (enforced by TestPermissionConstantsExistInCatalog).
const (
	PermTenantsRead       = "tenant:read"
	PermTenantsWrite      = "tenant:write"
	PermTenantsCreate     = "tenant:create"
	PermTenantsSuspend    = "tenant:suspend"
	PermDealersRead       = "dealer:read"
	PermDealersWrite      = "dealer:write"
	PermDealerTenants     = "dealer:manage_tenants"
	PermCommissionsRead   = "commission:read"
	PermCommissionsWrite  = "commission:manage"
	PermUsersRead         = "member:read"
	PermUsersWrite        = "member:manage"
	PermRolesRead         = "role:read"
	PermRolesWrite        = "role:manage"
	PermSitesRead         = "site:read"
	PermSitesWrite        = "site:write"
	PermCamerasRead       = "camera:read"
	PermCamerasWrite      = "camera:write"
	PermCameraCredsWrite  = "camera:credentials_write"
	PermLiveView          = "camera:live_view"
	PermConnectorRead     = "connector:read"
	PermConnectorWrite    = "connector:write"
	PermSurveyRead        = "survey:read"
	PermSurveyWrite       = "survey:write"
	PermZonesRead         = "zone:read"
	PermZonesWrite        = "zone:write"
	PermRulesRead         = "rule:read"
	PermRulesWrite        = "rule:write"
	PermRuleCatalogWrite  = "rule_catalog:write"
	PermConfigRead        = "config:read"
	PermConfigRollback    = "config:rollback"
	PermSchedulesRead     = "schedule:read"
	PermSchedulesWrite    = "schedule:write"
	PermEventsRead        = "event:read"
	PermEventsExport      = "event:export"
	PermAlertsRead        = "alert:read"
	PermAlertsAck         = "alert:ack"
	PermAlertsManage      = "alert:manage"
	PermClipsRead         = "clip:read"
	PermClipsRequest      = "clip:request"
	PermClipsExport       = "clip:export"
	PermEvidenceRead      = "evidence:read"
	PermEvidenceCreate    = "evidence:create"
	PermStaffRead         = "staff:read"
	PermStaffWrite        = "staff:write"
	PermConsentRead       = "staff_consent:read"
	PermConsentWrite      = "staff_consent:write"
	PermFaceTemplateWrite = "face_template:write"
	PermFaceTemplateDel   = "face_template:delete"
	PermAttendanceRead    = "attendance:read"
	PermAttendanceWrite   = "attendance:write"
	PermPIIRead           = "pii:read"
	PermIntegrationsRead  = "integration:read"
	PermIntegrationsWrite = "integration:write"
	PermIntegrationsRun   = "integration:run"
	PermERPRead           = "erp_record:read"
	PermVehiclesRead      = "vehicle:read"
	PermReportsRead       = "report:read"
	PermBillingRead       = "billing:read"
	PermBillingWrite      = "billing:manage"
	PermPlansWrite        = "plan:manage"
	PermFlagsRead         = "feature_flag:read"
	PermFlagsWrite        = "feature_flag:manage"
	PermEmergencyTrigger  = "emergency:trigger"
	PermEmergencyRead     = "emergency:read"
	PermMaintenanceRead   = "maintenance:read"
	PermMaintenanceWrite  = "maintenance:write"
	PermIncidentsRead     = "incident:read"
	PermIncidentsWrite    = "incident:write"
	PermSupportRead       = "support_ticket:read"
	PermSupportWrite      = "support_ticket:create"
	PermSupportManage     = "support_ticket:manage"
	PermDataRequestsRead  = "data_request:read"
	PermDataRequestsWrite = "data_request:create"
	PermDataRequestsExec  = "data_request:process"
	PermLegalHoldRead     = "legal_hold:read"
	PermLegalHoldManage   = "legal_hold:manage"
	PermRetentionRead     = "retention:read"
	PermRetentionManage   = "retention:manage"
	PermAuditRead         = "audit:read"
	PermAIConfigRead      = "ai_config:read"
	PermAIConfigWrite     = "ai_config:manage"
	PermAIUsageRead       = "ai_usage:read"
	PermAPIKeysRead       = "api_key:read"
	PermAPIKeysWrite      = "api_key:manage"
	PermNotifyPolicyRead  = "alert_policy:read"
	PermNotifyPolicyWrite = "alert_policy:write"
	PermNotificationRead  = "notification:read"
	PermConversationRead  = "conversation:read"
	PermSystemHealthRead  = "platform:ops"
	PermSystemAdmin       = "platform:ops"
)

func set(perms ...string) map[string]bool {
	m := make(map[string]bool, len(perms))
	for _, p := range perms {
		m[p] = true
	}
	return m
}

// PlatformOnly reports whether a key is platform-only (never in custom roles or API keys).
func PlatformOnly(key string) bool {
	for _, p := range PermissionCatalog {
		if p.Key == key {
			return p.PlatformOnly
		}
	}
	return false
}

// KnownPermission reports whether key exists in the catalog.
func KnownPermission(key string) bool {
	for _, p := range PermissionCatalog {
		if p.Key == key {
			return true
		}
	}
	return false
}

// AllPermissions lists every permission key.
func AllPermissions() []string {
	out := make([]string, 0, len(PermissionCatalog))
	for _, p := range PermissionCatalog {
		out = append(out, p.Key)
	}
	return out
}

// AllowedWhenFrozen mirrors wm.perm_allowed_when_frozen (P11): read actions,
// billing/payment/invoice/data_request/support_ticket/notification resources,
// alert:ack and assistant:use remain usable when a tenant is read_only/paused.
func AllowedWhenFrozen(perm string) bool {
	res, act := perm, ""
	for i := 0; i < len(perm); i++ {
		if perm[i] == ':' {
			res, act = perm[:i], perm[i+1:]
			break
		}
	}
	if act == "read" || act == "list" {
		return true
	}
	switch res {
	case "billing", "payment", "invoice", "data_request", "support_ticket", "notification":
		return true
	}
	return perm == "alert:ack" || perm == "assistant:use"
}
