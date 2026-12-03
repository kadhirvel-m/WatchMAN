import type { ScreenDef } from './types';

/** monitor: customer operations — watch, triage, investigate, report. */
export const MONITOR_SCREENS: ScreenDef[] = [
  {
    route: '/dashboard', key: 'operationsDashboard', title: 'Operations dashboard', shell: 'app', perm: 'dashboard:view', status: 'v2',
    ops: ['GET /dashboard', 'GET /alerts', 'GET /analytics/alerts/timeseries', 'GET /analytics/alerts/heatmap', 'GET /sites', 'GET /cameras', 'POST /alerts/{id}/ack'],
    edge: ['site scope switcher filters every panel', 'vertical-specific panel (jewellery vs logistics)', 'partial failure per panel', 'move client-side aggregation to /analytics/* aggregates'],
  },
  {
    route: '/live', key: 'liveWall', title: 'Live wall', shell: 'app', perm: 'cameras:live', status: 'v2',
    ops: ['GET /cameras', 'GET /cameras/{id}/snapshot', 'POST /cameras/{id}/live-sessions', 'DELETE /cameras/{id}/live-sessions/{session_id}'],
    edge: ['1/4/9/16 layouts, saved per user', 'session expiry renewal', 'max viewers per DVR channel → snapshot fallback (V03)', 'offline / tampered tiles', 'tab hidden → pause streams'],
  },
  {
    route: '/live/[cameraId]', key: 'liveCamera', title: 'Camera live & playback', shell: 'app', perm: 'cameras:live', status: 'placeholder',
    ops: ['GET /cameras/{id}', 'POST /cameras/{id}/live-sessions', 'GET /cameras/{id}/recordings', 'POST /cameras/{id}/playback', 'POST /clips'],
    edge: ['switch live ↔ recorded on the timeline', 'gaps in recording (offline / retention)', 'clip request > 120 s rejected', 'WebRTC unsupported → HLS → MJPEG → snapshot'],
  },
  {
    route: '/alerts', key: 'alertInbox', title: 'Alert inbox & triage', shell: 'app', perm: 'alerts:read', status: 'v1',
    ops: ['GET /alerts', 'POST /alerts/{id}/ack', 'POST /alerts/{id}/false-alarm', 'POST /alerts/{id}/real-incident', 'POST /alerts/{id}/escalate', 'POST /alerts/{id}/resolve', 'GET /alerts/{id}/snapshot-url'],
    edge: ['bulk ack with undo', 'keyboard triage (j/k/a/f)', 'realtime insert without losing scroll/selection', 'storm summary (collapsed_count)', 'unverified prefix', 'resolve needs alerts manage (not ack)'],
  },
  {
    route: '/alerts/[id]', key: 'alertDetail', title: 'Alert detail', shell: 'app', perm: 'alerts:read', status: 'v2',
    ops: ['GET /alerts/{id}', 'GET /alert-deliveries', 'GET /alert-acks', 'GET /events/{id}', 'GET /clips/{id}/url', 'POST /alerts/{id}/ack', 'POST /evidence-packs'],
    edge: ['clip not in buffer → snapshot (V10)', 'escalation in progress timeline', 'legal hold badge', 'alert of another tenant → 404'],
  },
  {
    route: '/incidents', key: 'incidentCases', title: 'Incident case files', shell: 'app', perm: 'incidents:read', status: 'placeholder',
    ops: ['GET /incidents', 'GET /incident-timeline'],
    edge: ['filter by status / site / priority', 'cases with legal hold', 'empty state explains promoting alerts to cases'],
  },
  {
    route: '/incidents/new', key: 'incidentNew', title: 'New incident case', shell: 'app', perm: 'incidents:write', status: 'placeholder',
    ops: ['POST /incidents', 'GET /alerts'],
    edge: ['prefill from ?alert_id=', 'idempotent create on double submit'],
  },
  {
    route: '/incidents/[id]', key: 'incidentCase', title: 'Incident case', shell: 'app', perm: 'incidents:read', status: 'placeholder',
    ops: ['GET /incidents/{id}', 'PATCH /incidents/{id}', 'GET /incident-timeline', 'POST /incident-timeline', 'POST /evidence-packs', 'POST /legal-holds'],
    edge: ['412 on concurrent edit', 'timeline notes append-only', 'attach alerts/clips', 'export to evidence pack'],
  },
  {
    route: '/events', key: 'eventSearch', title: 'Event search', shell: 'app', perm: 'events:read', status: 'v1',
    ops: ['GET /events', 'POST /assistant/query'],
    edge: ['plain-language query ("tray out yesterday after 8 pm") → filters', 'Tamil query', 'large result sets (cursor)', 'shadow events hidden'],
  },
  {
    route: '/events/[id]', key: 'eventDetail', title: 'Event detail', shell: 'app', perm: 'events:read', status: 'placeholder',
    ops: ['GET /events/{id}', 'GET /storage/signed-url', 'POST /clips'],
    edge: ['verification rejected / unverified', 'bbox overlay on snapshot', 'no snapshot key'],
  },
  {
    route: '/clips', key: 'clipLibrary', title: 'Clip library', shell: 'app', perm: 'clips:view', status: 'placeholder',
    ops: ['GET /clips', 'GET /clips/{id}/url', 'POST /clips'],
    edge: ['processing / failed / partial clips', 'expiring soon (retention)', 'sha256 shown for integrity'],
  },
  {
    route: '/clips/[id]', key: 'clipDetail', title: 'Clip', shell: 'app', perm: 'clips:view', status: 'placeholder',
    ops: ['GET /clips/{id}', 'GET /clips/{id}/url', 'POST /evidence-packs'],
    edge: ['signed URL expiry mid-playback → refresh', 'download needs evidence export permission'],
  },
  {
    route: '/playback', key: 'recordedPlayback', title: 'Recorded playback', shell: 'app', perm: 'clips:view', status: 'placeholder',
    ops: ['GET /cameras', 'GET /cameras/{id}/recordings', 'POST /cameras/{id}/playback'],
    edge: ['range > 2 h rejected', 'synchronised multi-camera scrub', 'retention boundary', 'DVR clock skew note (V07)'],
  },
  {
    route: '/evidence', key: 'evidencePacks', title: 'Evidence packs', shell: 'app', perm: 'evidence:read', status: 'placeholder',
    ops: ['GET /evidence-packs', 'GET /evidence-packs/{id}/verify'],
    edge: ['sealed vs draft', 'verification failed state'],
  },
  {
    route: '/evidence/new', key: 'evidenceBuilder', title: 'Evidence-pack builder', shell: 'app', perm: 'evidence:export', status: 'placeholder',
    ops: ['GET /events', 'GET /clips', 'POST /clips', 'POST /evidence-packs'],
    edge: ['clip still processing when sealing', 'typed confirm before sealing (immutable)', 'reason required'],
  },
  {
    route: '/evidence/[id]', key: 'evidencePack', title: 'Evidence pack', shell: 'app', perm: 'evidence:read', status: 'placeholder',
    ops: ['GET /evidence-packs/{id}', 'GET /evidence-packs/{id}/verify', 'GET /evidence-packs/{id}/download'],
    edge: ['tamper check result (P08)', 'chain of custody list', 'download audited'],
  },
  {
    route: '/vehicles', key: 'vehicleLog', title: 'Vehicle log', shell: 'app', perm: 'vehicles:read', status: 'placeholder',
    ops: ['GET /vehicles-seen', 'POST /integrations/reconcile'],
    edge: ['logistics tenants only (vertical)', 'on-site vs exited', 'detention exceeded highlight', 'low plate confidence'],
  },
  {
    route: '/vehicles/[id]', key: 'vehicleVisit', title: 'Vehicle visit', shell: 'app', perm: 'vehicles:read', status: 'placeholder',
    ops: ['GET /vehicles-seen/{id}', 'GET /erp-records'],
    edge: ['entry without exit', 'matched ERP trip / e-way bill'],
  },
  {
    route: '/attendance', key: 'attendance', title: 'Attendance', shell: 'app', perm: 'attendance:read', status: 'placeholder',
    ops: ['GET /attendance', 'POST /attendance', 'PATCH /attendance/{id}', 'GET /staff'],
    edge: ['consent withdrawn → manual only (P10)', 'corrections audited', 'month view in IST'],
  },
  {
    route: '/footfall', key: 'footfall', title: 'Footfall & conversion', shell: 'app', perm: 'reports:read', status: 'placeholder',
    ops: ['GET /analytics/footfall', 'GET /sites'],
    edge: ['no ERP bills → conversion hidden', 'closed hours', 'compare periods', 'backend 501 until aggregates land'],
  },
  {
    route: '/assistant', key: 'assistant', title: 'AI assistant', shell: 'app', perm: 'assistant:use', status: 'v1',
    ops: ['POST /assistant/query', 'GET /assistant/conversations', 'GET /assistant/conversations/{id}/messages'],
    edge: ['voice note ≤ 2 min / 5 MB (A10)', 'refused answer', 'citations link to events', 'Tamil / Tanglish (A09)'],
  },
  {
    route: '/assistant/history', key: 'assistantHistory', title: 'Assistant history', shell: 'app', perm: 'assistant:use', status: 'placeholder',
    ops: ['GET /assistant/conversations', 'GET /assistant/conversations/{id}/messages'],
    edge: ['tenant scope needs assistant audit permission (audited)', 'redacted messages', 'WhatsApp channel conversations'],
  },
  {
    route: '/timeline', key: 'eventTimeline', title: 'Event timeline', shell: 'app', perm: 'events:read', status: 'placeholder',
    ops: ['GET /events', 'GET /alerts', 'GET /cameras'],
    edge: ['dense periods virtualised', 'jump to time', 'cross-camera lanes'],
  },
  {
    route: '/reports', key: 'reports', title: 'Reports', shell: 'app', perm: 'reports:read', status: 'v1',
    ops: ['GET /reports/summary', 'GET /reports', 'POST /reports/generate', 'GET /analytics/response-times', 'GET /analytics/cameras/uptime'],
    edge: ['range ≤ 93 days', 'generated report still running', 'download via signed URL'],
  },
  {
    route: '/reports/[kind]', key: 'reportDetail', title: 'Report', shell: 'app', perm: 'reports:read', status: 'placeholder',
    ops: ['GET /reports/jewellery', 'GET /reports/logistics', 'GET /reports/claims', 'GET /reports/{id}'],
    edge: ['kind not available for the vertical → not found', 'print layout', 'CSV export'],
  },
];
