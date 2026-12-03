import type { ScreenDef } from './types';

/** configure: sites, devices, rules, notification routing, integrations, tenant emergency. */
export const CONFIGURE_SCREENS: ScreenDef[] = [
  {
    route: '/sites', key: 'sites', title: 'Sites', shell: 'app', perm: 'sites:read', status: 'v1',
    ops: ['GET /sites', 'GET /sites/{id}/health'],
    edge: ['onboarding / shadow-mode badges', 'site offline (V01/V12)'],
  },
  {
    route: '/sites/new', key: 'siteNew', title: 'Add site', shell: 'app', perm: 'sites:write', status: 'placeholder',
    ops: ['POST /sites'],
    edge: ['duplicate code (422)', 'business hours crossing midnight', 'plan site limit (402/409)'],
  },
  {
    route: '/sites/[id]', key: 'siteDetail', title: 'Site', shell: 'app', perm: 'sites:read', status: 'v1',
    ops: ['GET /sites/{id}', 'GET /sites/{id}/health', 'GET /cameras', 'GET /recorders', 'GET /site-connectors', 'GET /maintenance-windows'],
    edge: ['connector offline', 'maintenance window active banner (N06)'],
  },
  {
    route: '/sites/[id]/edit', key: 'siteEdit', title: 'Edit site', shell: 'app', perm: 'sites:write', status: 'placeholder',
    ops: ['GET /sites/{id}', 'PATCH /sites/{id}', 'DELETE /sites/{id}'],
    edge: ['412 conflict', 'decommission with typed confirm', 'timezone change warning'],
  },
  {
    route: '/sites/[id]/floor-plan', key: 'siteFloorPlan', title: 'Floor plan & camera map', shell: 'app', perm: 'sites:read', status: 'placeholder',
    ops: ['GET /sites/{id}', 'PATCH /sites/{id}', 'GET /cameras'],
    edge: ['no floor plan uploaded', 'drag cameras (write only with sites:write)', 'keyboard placement'],
  },
  {
    route: '/recorders', key: 'recorders', title: 'Recorders (DVR/NVR)', shell: 'app', perm: 'cameras:read', status: 'placeholder',
    ops: ['GET /recorders', 'GET /camera-health'],
    edge: ['auth_failed — stop retrying (V02)', 'clock offset (V07)', 'max connections (V03)'],
  },
  {
    route: '/recorders/new', key: 'recorderNew', title: 'Add recorder', shell: 'app', perm: 'cameras:write', status: 'placeholder',
    ops: ['POST /recorders/discover', 'POST /recorders/test', 'POST /recorders'],
    edge: ['credentials never re-displayed', 'SSRF-refused hosts (422)', 'discovery ≤ /24', 'channel import partial'],
  },
  {
    route: '/recorders/[id]', key: 'recorderDetail', title: 'Recorder', shell: 'app', perm: 'cameras:read', status: 'placeholder',
    ops: ['GET /recorders/{id}', 'PATCH /recorders/{id}', 'DELETE /recorders/{id}', 'POST /recorders/test', 'GET /cameras'],
    edge: ['rotate credentials (write-only)', 'delete with cameras attached → typed confirm'],
  },
  {
    route: '/cameras', key: 'cameras', title: 'Cameras', shell: 'app', perm: 'cameras:read', status: 'v1',
    ops: ['GET /cameras', 'GET /camera-health', 'PATCH /cameras/{id}'],
    edge: ['bulk enable/disable analysis', 'status filter chips', '16+ cameras grid virtualisation'],
  },
  {
    route: '/cameras/new', key: 'cameraNew', title: 'Add camera / DVR wizard', shell: 'app', perm: 'cameras:write', status: 'v1',
    ops: ['POST /recorders/test', 'POST /recorders/discover', 'POST /recorders', 'POST /cameras'],
    edge: ['wizard resume', 'test errors with help per code'],
  },
  {
    route: '/cameras/[id]', key: 'cameraDetail', title: 'Camera', shell: 'app', perm: 'cameras:read', status: 'v1',
    ops: ['GET /cameras/{id}', 'PATCH /cameras/{id}', 'GET /cameras/{id}/snapshot', 'POST /cameras/{id}/reconnect'],
    edge: ['reconnect rate limit (429, 30 s)', 'tampered reference frame', '412 conflict'],
  },
  {
    route: '/cameras/[id]/diagnostics', key: 'cameraDiagnostics', title: 'Connection diagnostics', shell: 'app', perm: 'cameras:read', status: 'placeholder',
    ops: ['GET /cameras/{id}', 'GET /camera-health', 'POST /recorders/test', 'POST /cameras/{id}/reconnect', 'GET /analytics/cameras/uptime'],
    edge: ['step-by-step checks (TCP, RTSP, auth, stream)', 'bandwidth degraded (V09)', 'frozen stream (V04)', 'H.265 / codec change (V08)'],
  },
  {
    route: '/cameras/[id]/zones', key: 'zoneEditor', title: 'Zone editor', shell: 'app', perm: 'zones:read', status: 'v1',
    ops: ['GET /zones', 'POST /zones', 'PATCH /zones/{id}', 'DELETE /zones/{id}', 'GET /cameras/{id}/snapshot', 'GET /config-versions', 'POST /config-versions/{id}/rollback'],
    edge: ['self-intersecting polygon', 'lines / tripwires with direction', 'templates + copy to cameras', 'undo/redo', 'rollback (P13)', 'read-only without zones:write'],
  },
  {
    route: '/cameras/[id]/rules', key: 'cameraRules', title: 'Rule packs for camera', shell: 'app', perm: 'rules:read', status: 'placeholder',
    ops: ['GET /rule-definitions', 'GET /rule-configs', 'POST /rule-configs', 'PATCH /rule-configs/{id}'],
    edge: ['rule needs zone kinds the camera lacks', 'site default vs camera override', 'shadow mode'],
  },
  {
    route: '/rules', key: 'rulePacks', title: 'Rule packs', shell: 'app', perm: 'rules:read', status: 'v1',
    ops: ['GET /rule-definitions', 'GET /rule-configs', 'PATCH /rule-configs/{id}'],
    edge: ['pack per vertical', 'enable/disable optimistic + undo', '412 conflict'],
  },
  {
    route: '/rules/[id]', key: 'ruleThresholds', title: 'Rule threshold editor', shell: 'app', perm: 'rules:read', status: 'placeholder',
    ops: ['GET /rule-configs/{id}', 'PATCH /rule-configs/{id}', 'GET /rule-definitions/{id}', 'GET /config-versions'],
    edge: ['schema-driven fields with units', 'out-of-range values', 'version history + rollback'],
  },
  {
    route: '/rules/[id]/test', key: 'ruleTest', title: 'Test rule on a clip', shell: 'app', perm: 'rules:write', status: 'placeholder',
    ops: ['POST /rules/test', 'GET /rules/test/{job_id}', 'GET /clips', 'GET /cameras/{id}/recordings'],
    edge: ['job polling with progress', 'job failed', 'no detections', 'compare two threshold sets', 'backend 501 until implemented'],
  },
  {
    route: '/schedules', key: 'schedules', title: 'Schedules', shell: 'app', perm: 'schedules:read', status: 'placeholder',
    ops: ['GET /schedules', 'POST /schedules', 'DELETE /schedules/{id}'],
    edge: ['overlapping schedules', 'holidays', 'IST display'],
  },
  {
    route: '/schedules/[id]', key: 'scheduleDetail', title: 'Schedule', shell: 'app', perm: 'schedules:read', status: 'placeholder',
    ops: ['GET /schedules/{id}', 'PATCH /schedules/{id}'],
    edge: ['week grid keyboard editing', '412 conflict'],
  },
  {
    route: '/escalation-chains', key: 'escalationChains', title: 'Escalation chains', shell: 'app', perm: 'notifications:read', status: 'placeholder',
    ops: ['GET /escalation-policies', 'DELETE /escalation-policies/{id}'],
    edge: ['policy in use by rules → cannot delete', 'default policy'],
  },
  {
    route: '/escalation-chains/new', key: 'escalationChainNew', title: 'New escalation chain', shell: 'app', perm: 'notifications:write', status: 'placeholder',
    ops: ['POST /escalation-policies', 'GET /members'],
    edge: ['level timers validation', 'WatchMAN support desk as final level (N03)'],
  },
  {
    route: '/escalation-chains/[id]', key: 'escalationChainBuilder', title: 'Escalation-chain builder', shell: 'app', perm: 'notifications:read', status: 'placeholder',
    ops: ['GET /escalation-policies/{id}', 'PATCH /escalation-policies/{id}', 'GET /members'],
    edge: ['drag to reorder levels (keyboard alternative)', 'recipient opted out (N05)', '412 conflict'],
  },
  {
    route: '/notifications', key: 'notificationSettings', title: 'Notification settings', shell: 'app', perm: 'notifications:read', status: 'v1',
    ops: ['GET /notification-settings', 'PUT /notification-settings', 'GET /notification-policies'],
    edge: ['tenant scope needs notifications write', 'critical always delivered'],
  },
  {
    route: '/notifications/quiet-hours', key: 'quietHours', title: 'Quiet hours', shell: 'app', perm: 'notifications:read', status: 'placeholder',
    ops: ['GET /notification-policies', 'POST /notification-policies', 'PATCH /notification-policies/{id}', 'DELETE /notification-policies/{id}'],
    edge: ['crossing midnight', 'per-site overrides', 'digest of suppressed low/medium (N04)'],
  },
  {
    route: '/notifications/recipients', key: 'whatsappRecipients', title: 'WhatsApp recipients & opt-ins', shell: 'app', perm: 'notifications:read', status: 'placeholder',
    ops: ['GET /members', 'GET /notification-settings', 'GET /alert-deliveries'],
    edge: ['STOP opt-out honoured (N05)', 'outside 24 h session window → template (N02)', 'masked phones; reveal needs PII permission'],
  },
  {
    route: '/integrations', key: 'integrations', title: 'ERP connectors', shell: 'app', perm: 'integrations:read', status: 'v1',
    ops: ['GET /integrations', 'GET /integration-runs'],
    edge: ['last run failed badge', 'disabled connectors'],
  },
  {
    route: '/integrations/new', key: 'integrationNew', title: 'Add connector', shell: 'app', perm: 'integrations:write', status: 'placeholder',
    ops: ['POST /integrations', 'POST /integrations/{id}/test'],
    edge: ['credentials write-only', 'test before save'],
  },
  {
    route: '/integrations/[id]', key: 'integrationDetail', title: 'Connector & field mapping', shell: 'app', perm: 'integrations:read', status: 'placeholder',
    ops: ['GET /integrations/{id}', 'PATCH /integrations/{id}', 'DELETE /integrations/{id}', 'POST /integrations/{id}/upload', 'POST /integrations/{id}/test'],
    edge: ['mapping preview with sample rows', 'CSV upload errors per row', '412 conflict'],
  },
  {
    route: '/integrations/[id]/runs', key: 'integrationRuns', title: 'Connector run history', shell: 'app', perm: 'integrations:read', status: 'placeholder',
    ops: ['GET /integration-runs', 'GET /integration-runs/{id}', 'POST /integration-runs/{id}/retry'],
    edge: ['retry only failed/partial with retained source', 'rejected rows drill-down'],
  },
  {
    route: '/api-keys', key: 'apiKeys', title: 'API keys', shell: 'app', perm: 'integrations:read', status: 'placeholder',
    ops: ['GET /api-keys', 'POST /api-keys/{id}/revoke'],
    edge: ['revoke with typed confirm', 'expiring soon', 'last used IP'],
  },
  {
    route: '/api-keys/new', key: 'apiKeyNew', title: 'Create API key', shell: 'app', perm: 'api_keys:manage', status: 'placeholder',
    ops: ['POST /api-keys', 'GET /permissions'],
    edge: ['secret shown once (copy, confirm saved)', 'scopes ⊆ own permissions, no platform-only', 'TTL ≤ 366 days', 'CIDR allow-list validation'],
  },
  {
    route: '/webhooks', key: 'webhooks', title: 'Webhooks', shell: 'app', perm: 'integrations:read', status: 'placeholder',
    ops: ['GET /integrations', 'POST /integrations'],
    edge: ['https only', 'signing secret rotation'],
  },
  {
    route: '/webhooks/[id]', key: 'webhookDetail', title: 'Webhook', shell: 'app', perm: 'integrations:read', status: 'placeholder',
    ops: ['GET /integrations/{id}', 'PATCH /integrations/{id}', 'POST /integrations/{id}/test', 'DELETE /integrations/{id}'],
    edge: ['test delivery failure detail', 'event type selection'],
  },
  {
    route: '/emergency', key: 'tenantEmergency', title: 'Emergency controls', shell: 'app', perm: 'emergency:read', status: 'v1',
    ops: ['GET /emergency', 'POST /emergency', 'DELETE /emergency/{id}'],
    edge: ['typed confirm per action', 'auto-expiry countdown', 'panic call chain status', 'global emergency banner'],
  },
];
