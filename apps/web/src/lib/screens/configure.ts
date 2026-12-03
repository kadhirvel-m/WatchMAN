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
    route: '/sites/[id]', key: 'siteDetail', title: 'Site', shell: 'app', perm: 'sites:read', status: 'v1', bl: ['BL-02', 'BL-21'],
    ops: ['GET /sites/{id}', 'GET /sites/{id}/health', 'GET /cameras', 'GET /recorders', 'GET /site-connectors', 'GET /maintenance-windows', 'GET /sites/{id}/bandwidth', 'GET /escrow'],
    edge: ['connector offline', 'maintenance window active banner (N06)', 'daily recording coverage % per channel (BL-02)'],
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
    route: '/recorders', key: 'recorders', title: 'Recorders (DVR/NVR)', shell: 'app', perm: 'cameras:read', status: 'placeholder', bl: ['BL-02'],
    ops: ['GET /recorders', 'GET /camera-health'],
    edge: ['auth_failed — stop retrying (V02)', 'clock offset (V07)', 'max connections (V03)'],
  },
  {
    route: '/recorders/new', key: 'recorderNew', title: 'Add recorder', shell: 'app', perm: 'cameras:write', status: 'placeholder',
    ops: ['POST /recorders/discover', 'POST /recorders/test', 'POST /recorders'],
    edge: ['credentials never re-displayed', 'SSRF-refused hosts (422)', 'discovery ≤ /24', 'channel import partial'],
  },
  {
    route: '/recorders/[id]', key: 'recorderDetail', title: 'Recorder', shell: 'app', perm: 'cameras:read', status: 'placeholder', bl: ['BL-02'],
    ops: ['GET /recorders/{id}', 'PATCH /recorders/{id}', 'DELETE /recorders/{id}', 'POST /recorders/test', 'GET /cameras', 'GET /recorders/{id}/health'],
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
    route: '/cameras/[id]', key: 'cameraDetail', title: 'Camera', shell: 'app', perm: 'cameras:read', status: 'v1', bl: ['BL-04', 'BL-20', 'BL-39'],
    ops: ['GET /cameras/{id}', 'PATCH /cameras/{id}', 'GET /cameras/{id}/snapshot', 'POST /cameras/{id}/reconnect', 'GET /snoozes', 'GET /analytics/cameras/quality'],
    edge: ['reconnect rate limit (429, 30 s)', 'tampered reference frame', '412 conflict', 'active snoozes with who set them (BL-04)', 'audio events toggle needs signage update (BL-39)'],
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
    route: '/cameras/[id]/rules', key: 'cameraRules', title: 'Rule packs for camera', shell: 'app', perm: 'rules:read', status: 'placeholder', bl: ['BL-20', 'BL-36'],
    ops: ['GET /rule-definitions', 'GET /rule-configs', 'POST /rule-configs', 'PATCH /rule-configs/{id}', 'GET /analytics/cameras/quality', 'GET /sites/{id}/placement-scores'],
    edge: ['rule needs zone kinds the camera lacks', 'site default vs camera override', 'shadow mode', '"Counter pack accuracy will be poor" on low-quality cameras (BL-20)'],
  },
  {
    route: '/rules', key: 'rulePacks', title: 'Rule packs', shell: 'app', perm: 'rules:read', status: 'v1', bl: ['BL-12', 'BL-17', 'BL-18', 'BL-22', 'BL-26', 'BL-27', 'BL-28', 'BL-29', 'BL-30', 'BL-44', 'BL-45'],
    ops: ['GET /rule-definitions', 'GET /rule-configs', 'PATCH /rule-configs/{id}'],
    edge: ['pack per vertical', 'enable/disable optimistic + undo', '412 conflict', 'new packs: loitering, two-person, smoking, fall/fight, dock door, object left/removed, weapons (research)'],
  },
  {
    route: '/rules/[id]', key: 'ruleThresholds', title: 'Rule threshold editor', shell: 'app', perm: 'rules:read', status: 'placeholder',
    ops: ['GET /rule-configs/{id}', 'PATCH /rule-configs/{id}', 'GET /rule-definitions/{id}', 'GET /config-versions'],
    edge: ['schema-driven fields with units', 'out-of-range values', 'version history + rollback'],
  },
  {
    route: '/rules/[id]/test', key: 'ruleTest', title: 'Test rule on a clip', shell: 'app', perm: 'rules:write', status: 'placeholder', bl: ['BL-11'],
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
    route: '/notifications', key: 'notificationSettings', title: 'Notification settings', shell: 'app', perm: 'notifications:read', status: 'v1', bl: ['BL-03', 'BL-04', 'BL-06'],
    ops: ['GET /notification-settings', 'PUT /notification-settings', 'GET /notification-policies'],
    edge: ['tenant scope needs notifications write', 'critical always delivered', 'video-in-WhatsApp, quick-reply snooze and thread window settings'],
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
    route: '/integrations/new', key: 'integrationNew', title: 'Add connector', shell: 'app', perm: 'integrations:write', status: 'placeholder', bl: ['BL-16', 'BL-31', 'BL-41'],
    ops: ['POST /integrations', 'POST /integrations/{id}/test'],
    edge: ['credentials write-only', 'test before save', 'weighbridge, access-control, biometric and alarm-panel connectors'],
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
    route: '/emergency', key: 'tenantEmergency', title: 'Emergency controls', shell: 'app', perm: 'emergency:read', status: 'v1', bl: ['BL-10'],
    ops: ['GET /emergency', 'POST /emergency', 'DELETE /emergency/{id}'],
    edge: ['typed confirm per action', 'auto-expiry countdown', 'panic call chain status', 'global emergency banner'],
  },
  // ---- competitor-study backlog (docs/research/07-backlog.json) ----
  {
    route: '/recorders/[id]/health', key: 'recorderHealth', title: 'Recorder health', shell: 'app', perm: 'cameras:read', status: 'placeholder', bl: ['BL-02'],
    ops: ['GET /recorders/{id}/health', 'POST /recorders/test'],
    edge: ['HDD error / full', 'recording stopped per channel', 'clock drift > 120 s with fix steps', 'unsupported brand family (ONVIF only)'],
  },
  {
    route: '/sites/[id]/escrow', key: 'siteEscrow', title: 'Evidence escrow settings', shell: 'app', perm: 'sites:read', status: 'placeholder', bl: ['BL-01'],
    ops: ['GET /sites/{id}/escrow-config', 'PUT /sites/{id}/escrow-config', 'GET /cameras'],
    edge: ['monthly cost estimate updates live', 'counts toward retention tier', 'limit to chosen cameras'],
  },
  {
    route: '/sites/[id]/checklists', key: 'siteChecklists', title: 'Shutter & checklists', shell: 'app', perm: 'sites:read', status: 'placeholder', bl: ['BL-07'],
    ops: ['GET /sites/{id}/checklists', 'PUT /sites/{id}/checklists', 'GET /cameras'],
    edge: ['auto-arm confirm on WhatsApp', 'grace minutes after closing', 'custom checklist items (Tamil labels)'],
  },
  {
    route: '/sites/[id]/patrol', key: 'sitePatrol', title: 'Patrol checkpoints', shell: 'app', perm: 'sites:read', status: 'placeholder', bl: ['BL-22'],
    ops: ['GET /sites/{id}/patrol-config', 'PUT /sites/{id}/patrol-config', 'GET /zones'],
    edge: ['checkpoints must be zones', 'interval 15–240 min', 'guard zone for post-empty / sleeping'],
  },
  {
    route: '/sites/[id]/bandwidth', key: 'siteBandwidth', title: 'Bandwidth & budget mode', shell: 'app', perm: 'sites:read', status: 'placeholder', bl: ['BL-21'],
    ops: ['GET /sites/{id}/bandwidth', 'PUT /sites/{id}/bandwidth-mode'],
    edge: ['80% of cap warning', 'automatic step-down notice', 'speed-test recommendation', 'write needs sites:write'],
  },
  {
    route: '/sites/[id]/placement', key: 'sitePlacement', title: 'Camera placement scores', shell: 'app', perm: 'sites:read', status: 'placeholder', bl: ['BL-36'],
    ops: ['GET /sites/{id}/placement-scores'],
    edge: ['fail blocks pack enable without override', 'reasons in Tamil'],
  },
  {
    route: '/cameras/[id]/privacy', key: 'privacyMasks', title: 'Privacy masks', shell: 'app', perm: 'zones:read', status: 'placeholder', bl: ['BL-09'],
    ops: ['GET /cameras/{id}/privacy-masks', 'PUT /cameras/{id}/privacy-masks', 'GET /cameras/{id}/snapshot'],
    edge: ['masks apply before inference, storage and live view', 'face blur on exports', 'polygon editor shared with the zone editor', 'versioned'],
  },
  {
    route: '/image-quality', key: 'imageQuality', title: 'Image-quality health', shell: 'app', perm: 'cameras:read', status: 'placeholder', bl: ['BL-20'],
    ops: ['GET /analytics/cameras/quality'],
    edge: ['before / after snapshots', 'ticket opened for the dealer', 'offline cameras unknown'],
  },
  {
    route: '/suppressions', key: 'suppressions', title: 'Snoozes & suppressions', shell: 'app', perm: 'rules:read', status: 'placeholder', bl: ['BL-04', 'BL-05'],
    ops: ['GET /suppressions', 'DELETE /suppressions/{id}', 'GET /snoozes', 'DELETE /snoozes/{id}'],
    edge: ['expiry countdown', 'undo', 'fire / smoke can never be suppressed', 'viewer cannot snooze critical rules'],
  },
  {
    route: '/rules/new', key: 'rulePrompt', title: 'New rule from a prompt', shell: 'app', perm: 'rules:write', status: 'placeholder', bl: ['BL-11'],
    ops: ['POST /rules/compile', 'POST /rules/test', 'GET /rules/test/{job_id}', 'POST /rule-configs'],
    edge: ['Tamil / English prompt', 'test on the last 24 h before enabling', 'daily cost cap', 'starts in 48 h shadow mode'],
  },
  {
    route: '/deterrence', key: 'deterrence', title: 'Sirens & talk-down', shell: 'app', perm: 'cameras:read', status: 'placeholder', bl: ['BL-13'],
    ops: ['GET /deterrence/outputs', 'GET /deterrence/messages', 'POST /deterrence/outputs/{id}/trigger'],
    edge: ['auto-trigger only after verification', 'per-site cooldown', 'custom recording upload', 'test trigger needs emergency trigger'],
  },
  {
    route: '/emergency/setup', key: 'robberyMode', title: 'Robbery mode setup', shell: 'app', perm: 'emergency:read', status: 'placeholder', bl: ['BL-10'],
    ops: ['GET /emergency/config', 'PUT /emergency/config', 'GET /recorders'],
    edge: ['silent mode: no feedback at the shop', 'police station contact', 'typed confirm on save', 'write needs emergency trigger'],
  },
  {
    route: '/emergency/drills', key: 'emergencyDrills', title: 'Panic drills', shell: 'app', perm: 'emergency:read', status: 'placeholder', bl: ['BL-10'],
    ops: ['GET /emergency/drills', 'POST /emergency/drills'],
    edge: ['contacts are not alarmed', 'monthly due date', 'failed step detail'],
  },
  {
    route: '/integrations/exception-rules', key: 'exceptionRules', title: 'Billing exception rules', shell: 'app', perm: 'integrations:read', status: 'placeholder', bl: ['BL-16'],
    ops: ['GET /billing-exception-rules', 'PUT /billing-exception-rules'],
    edge: ['threshold units per kind', 'daily WhatsApp digest', 'CSV first, API later'],
  },
  {
    route: '/packing-stations', key: 'packingStations', title: 'Packing stations', shell: 'app', perm: 'cameras:read', status: 'placeholder', bl: ['BL-25'],
    ops: ['GET /packing-stations', 'PUT /packing-stations', 'GET /cameras'],
    edge: ['scanner agent offline', 'pre / post seconds', 'one camera per station'],
  },
  {
    route: '/edge-boxes', key: 'edgeBoxes', title: 'Edge boxes', shell: 'app', perm: 'sites:read', status: 'placeholder', bl: ['BL-40'],
    ops: ['GET /edge-boxes'],
    edge: ['offline queue size', 'SMS fallback over 4G', 'firmware version'],
  },
];
