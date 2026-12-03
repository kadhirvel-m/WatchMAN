import type { ScreenDef } from './types';

/** monitor: customer operations — watch, triage, investigate, report. */
export const MONITOR_SCREENS: ScreenDef[] = [
  {
    route: '/dashboard', key: 'operationsDashboard', title: 'Operations dashboard', shell: 'app', perm: 'dashboard:view', status: 'v2', bl: ['BL-32', 'BL-33'],
    ops: ['GET /dashboard', 'GET /alerts', 'GET /analytics/alerts/timeseries', 'GET /analytics/alerts/heatmap', 'GET /sites', 'GET /cameras', 'POST /alerts/{id}/ack'],
    edge: ['site scope switcher filters every panel', 'vertical-specific panel (jewellery vs logistics)', 'partial failure per panel', 'move client-side aggregation to /analytics/* aggregates', 'ROI tiles (BL-32)'],
  },
  {
    route: '/live', key: 'liveWall', title: 'Live wall', shell: 'app', perm: 'cameras:live', status: 'v2',
    ops: ['GET /cameras', 'GET /cameras/{id}/snapshot', 'POST /cameras/{id}/live-sessions', 'DELETE /cameras/{id}/live-sessions/{session_id}'],
    edge: ['1/4/9/16 layouts, saved per user', 'session expiry renewal', 'max viewers per DVR channel → snapshot fallback (V03)', 'offline / tampered tiles', 'tab hidden → pause streams'],
  },
  {
    route: '/live/[cameraId]', key: 'liveCamera', title: 'Camera live & playback', shell: 'app', perm: 'cameras:live', status: 'placeholder', bl: ['BL-13', 'BL-35'],
    ops: ['GET /cameras/{id}', 'POST /cameras/{id}/live-sessions', 'GET /cameras/{id}/recordings', 'POST /cameras/{id}/playback', 'POST /clips', 'GET /deterrence/outputs', 'POST /deterrence/outputs/{id}/trigger', 'GET /deterrence/messages', 'POST /live-shares'],
    edge: ['switch live ↔ recorded on the timeline', 'gaps in recording (offline / retention)', 'clip request > 120 s rejected', 'WebRTC unsupported → HLS → MJPEG → snapshot', 'siren / talk-down button with cooldown (BL-13)', 'share a time-boxed live link (BL-35)'],
  },
  {
    route: '/alerts', key: 'alertInbox', title: 'Alert inbox & triage', shell: 'app', perm: 'alerts:read', status: 'v1', bl: ['BL-05', 'BL-06'],
    ops: ['GET /alerts', 'POST /alerts/{id}/ack', 'POST /alerts/{id}/false-alarm', 'POST /alerts/{id}/real-incident', 'POST /alerts/{id}/escalate', 'POST /alerts/{id}/resolve', 'GET /alerts/{id}/snapshot-url', 'GET /alert-threads', 'POST /alert-threads/{id}/ack', 'POST /suppressions'],
    edge: ['bulk ack with undo', 'keyboard triage (j/k/a/f)', 'realtime insert without losing scroll/selection', 'storm summary (collapsed_count)', 'unverified prefix', 'resolve needs alerts manage (not ack)', 'incident threads with expandable child alerts (BL-06)', '❌ proposes a suppression (BL-05)'],
  },
  {
    route: '/alerts/[id]', key: 'alertDetail', title: 'Alert detail', shell: 'app', perm: 'alerts:read', status: 'v2', bl: ['BL-03', 'BL-05', 'BL-13'],
    ops: ['GET /alerts/{id}', 'GET /alert-deliveries', 'GET /alert-acks', 'GET /events/{id}', 'GET /clips/{id}/url', 'POST /alerts/{id}/ack', 'POST /evidence-packs', 'POST /suppressions', 'POST /deterrence/outputs/{id}/trigger', 'GET /escrow/objects'],
    edge: ['clip not in buffer → snapshot (V10)', 'escalation in progress timeline', 'legal hold badge', 'alert of another tenant → 404', 'WhatsApp video delivery status (BL-03)', '"not a threat here" suppression preview on the snapshot (BL-05)'],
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
    route: '/incidents/[id]', key: 'incidentCase', title: 'Incident case', shell: 'app', perm: 'incidents:read', status: 'placeholder', bl: ['BL-01', 'BL-06', 'BL-13'],
    ops: ['GET /incidents/{id}', 'PATCH /incidents/{id}', 'GET /incident-timeline', 'POST /incident-timeline', 'POST /evidence-packs', 'POST /legal-holds', 'GET /escrow/objects'],
    edge: ['412 on concurrent edit', 'timeline notes append-only', 'attach alerts/clips', 'export to evidence pack', 'escrowed objects with SHA-256 (BL-01)', 'deterrence triggers on the timeline (BL-13)'],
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
    route: '/evidence/new', key: 'evidenceBuilder', title: 'Evidence-pack builder', shell: 'app', perm: 'evidence:export', status: 'placeholder', bl: ['BL-08', 'BL-23'],
    ops: ['GET /events', 'GET /clips', 'POST /clips', 'POST /evidence-packs', 'GET /vehicles-seen/{id}/photos'],
    edge: ['clip still processing when sealing', 'typed confirm before sealing (immutable)', 'reason required', 'Tamil + English AI summary draft, editable (BL-08)'],
  },
  {
    route: '/evidence/[id]', key: 'evidencePack', title: 'Evidence pack', shell: 'app', perm: 'evidence:read', status: 'placeholder', bl: ['BL-08'],
    ops: ['GET /evidence-packs/{id}', 'GET /evidence-packs/{id}/verify', 'GET /evidence-packs/{id}/download', 'POST /evidence-packs/{id}/certificate'],
    edge: ['tamper check result (P08)', 'chain of custody list', 'download audited', 'export logged and auto legal hold (BL-08)'],
  },
  {
    route: '/vehicles', key: 'vehicleLog', title: 'Vehicle log', shell: 'app', perm: 'vehicles:read', status: 'placeholder', bl: ['BL-26', 'BL-31'],
    ops: ['GET /vehicles-seen', 'POST /integrations/reconcile', 'GET /analytics/queues', 'GET /weighbridge-tickets'],
    edge: ['logistics tenants only (vertical)', 'on-site vs exited', 'detention exceeded highlight', 'low plate confidence', 'gate queue length / wait (BL-26)'],
  },
  {
    route: '/vehicles/[id]', key: 'vehicleVisit', title: 'Vehicle visit', shell: 'app', perm: 'vehicles:read', status: 'placeholder', bl: ['BL-23'],
    ops: ['GET /vehicles-seen/{id}', 'GET /erp-records', 'GET /vehicles-seen/{id}/photos'],
    edge: ['entry without exit', 'matched ERP trip / e-way bill', 'gate photo set, seal OCR vs ERP mismatch (BL-23)'],
  },
  {
    route: '/attendance', key: 'attendance', title: 'Attendance', shell: 'app', perm: 'attendance:read', status: 'placeholder',
    ops: ['GET /attendance', 'POST /attendance', 'PATCH /attendance/{id}', 'GET /staff'],
    edge: ['consent withdrawn → manual only (P10)', 'corrections audited', 'month view in IST'],
  },
  {
    route: '/footfall', key: 'footfall', title: 'Footfall & conversion', shell: 'app', perm: 'reports:read', status: 'placeholder', bl: ['BL-19'],
    ops: ['GET /analytics/footfall', 'GET /sites', 'GET /analytics/alerts/heatmap'],
    edge: ['no ERP bills → conversion hidden', 'closed hours', 'compare periods', 'backend 501 until aggregates land', 'heatmap overlay on snapshot / floor plan, compare two ranges, PNG/CSV export (BL-19)'],
  },
  {
    route: '/assistant', key: 'assistant', title: 'AI assistant', shell: 'app', perm: 'assistant:use', status: 'v1', bl: ['BL-04'],
    ops: ['POST /assistant/query', 'GET /assistant/conversations', 'GET /assistant/conversations/{id}/messages'],
    edge: ['voice note ≤ 2 min / 5 MB (A10)', 'refused answer', 'citations link to events', 'Tamil / Tanglish (A09)', 'arm / disarm / holiday commands in Tamil, English, Tanglish (BL-04)'],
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
    route: '/reports', key: 'reports', title: 'Reports', shell: 'app', perm: 'reports:read', status: 'v1', bl: ['BL-02', 'BL-22', 'BL-32'],
    ops: ['GET /reports/summary', 'GET /reports', 'POST /reports/generate', 'GET /analytics/response-times', 'GET /analytics/cameras/uptime', 'GET /certificates'],
    edge: ['range ≤ 93 days', 'generated report still running', 'download via signed URL', 'recording coverage and patrol compliance in the weekly report'],
  },
  {
    route: '/reports/[kind]', key: 'reportDetail', title: 'Report', shell: 'app', perm: 'reports:read', status: 'placeholder',
    ops: ['GET /reports/jewellery', 'GET /reports/logistics', 'GET /reports/claims', 'GET /reports/{id}'],
    edge: ['kind not available for the vertical → not found', 'print layout', 'CSV export'],
  },
  // ---- competitor-study backlog (docs/research/07-backlog.json) ----
  {
    route: '/escrow', key: 'evidenceEscrow', title: 'Evidence escrow', shell: 'app', perm: 'clips:view', status: 'placeholder', bl: ['BL-01'],
    ops: ['GET /escrow', 'GET /escrow/objects', 'GET /sites'],
    edge: ['"Recorder offline during armed hours – possible removal" banner', 'per-site monthly bandwidth cost', 'hash copy and object-lock expiry', 'escrow disabled sites'],
  },
  {
    route: '/alerts/threads/[id]', key: 'alertThread', title: 'Incident thread', shell: 'app', perm: 'alerts:read', status: 'placeholder', bl: ['BL-06'],
    ops: ['GET /alert-threads/{id}', 'GET /alerts', 'POST /alert-threads/{id}/ack'],
    edge: ['one acknowledgement closes all child alerts', 'late child alerts arrive in realtime', 'WhatsApp reply count'],
  },
  {
    route: '/checklists', key: 'checklistRuns', title: 'Opening & closing checklists', shell: 'app', perm: 'events:read', status: 'placeholder', bl: ['BL-07'],
    ops: ['GET /checklist-runs', 'GET /sites'],
    edge: ['shutter partly open', 'item result unknown (no keyframe)', 'IST day boundary', 'per-site filter'],
  },
  {
    route: '/patrol', key: 'patrolCompliance', title: 'Night patrol compliance', shell: 'app', perm: 'events:read', status: 'placeholder', bl: ['BL-22'],
    ops: ['GET /patrol/rounds', 'GET /sites'],
    edge: ['missed checkpoint windows', 'guard post empty while armed', 'possible-sleeping alerts link to clips'],
  },
  {
    route: '/search/appearance', key: 'appearanceSearch', title: 'Appearance search', shell: 'app', perm: 'events:read', status: 'placeholder', bl: ['BL-15'],
    ops: ['POST /search/appearance', 'GET /cameras', 'POST /incidents', 'PATCH /incidents/{id}'],
    edge: ['no face recognition notice', 'start from a clip / event track or attributes', 'results < 5 s with skeleton', 'add matches to a case file'],
  },
  {
    route: '/synopsis', key: 'overnightSynopsis', title: 'Overnight synopsis', shell: 'app', perm: 'clips:view', status: 'placeholder', bl: ['BL-14'],
    ops: ['GET /synopsis-reels', 'GET /clips/{id}/url'],
    edge: ['"Nothing detected" nights', 'reel still building', 'tap-through to full clip'],
  },
  {
    route: '/billing-exceptions', key: 'billingExceptions', title: 'Billing exceptions', shell: 'app', perm: 'reports:read', status: 'placeholder', bl: ['BL-16'],
    ops: ['GET /billing-exceptions', 'PATCH /billing-exceptions/{id}'],
    edge: ['jewellery tenants only', 'bulk mark reviewed (optimistic + undo)', 'review needs incidents write', 'no ERP data yet → connector setup CTA'],
  },
  {
    route: '/billing-exceptions/[id]', key: 'billingException', title: 'Billing exception review', shell: 'app', perm: 'reports:read', status: 'placeholder', bl: ['BL-16'],
    ops: ['GET /billing-exceptions/{id}', 'PATCH /billing-exceptions/{id}', 'POST /cameras/{id}/playback'],
    edge: ['clip window ±2 min with DVR clock-offset correction', 'counter camera missing', '412 conflict'],
  },
  {
    route: '/shipments', key: 'shipments', title: 'Load / unload proof', shell: 'app', perm: 'vehicles:read', status: 'placeholder', bl: ['BL-24'],
    ops: ['GET /shipments', 'POST /shipments/{id}/share'],
    edge: ['logistics tenants only', 'unmatched dock sessions (no LR)', 'auto-send per client'],
  },
  {
    route: '/shipments/[id]', key: 'shipmentDetail', title: 'Shipment proof', shell: 'app', perm: 'vehicles:read', status: 'placeholder', bl: ['BL-24'],
    ops: ['GET /shipments/{id}', 'POST /shipments/{id}/share', 'GET /clips/{id}/url'],
    edge: ['share needs evidence export', 'proof not ready (409)', 'client opens list'],
  },
  {
    route: '/packing', key: 'packingClips', title: 'Packing-station video', shell: 'app', perm: 'clips:view', status: 'placeholder', bl: ['BL-25'],
    ops: ['GET /packing-clips', 'GET /clips/{id}/url', 'POST /clips'],
    edge: ['search by order ID < 5 s', 'clip pending / expired', 'marketplace-friendly export'],
  },
  {
    route: '/weighbridge', key: 'weighbridge', title: 'Weighbridge reconciliation', shell: 'app', perm: 'vehicles:read', status: 'placeholder', bl: ['BL-31'],
    ops: ['GET /weighbridge-tickets', 'GET /vehicles-seen/{id}'],
    edge: ['plate mismatch', 'weighed twice without exit', 'no vehicle seen'],
  },
  {
    route: '/headcount', key: 'headcount', title: 'Headcount by zone & shift', shell: 'app', perm: 'reports:read', status: 'placeholder', bl: ['BL-29'],
    ops: ['GET /analytics/occupancy'],
    edge: ['contractor claimed vs counted', 'shift CSV export', 'no identities kept'],
  },
  {
    route: '/service-times', key: 'timeToGreet', title: 'Time to greet', shell: 'app', perm: 'reports:read', status: 'placeholder', bl: ['BL-17'],
    ops: ['GET /analytics/service-times'],
    edge: ['customer vs staff zones not set up', 'abandonment metric', 'per-counter threshold'],
  },
  {
    route: '/branches', key: 'branchLeague', title: 'Branch league table', shell: 'app', perm: 'reports:read', status: 'placeholder', bl: ['BL-33'],
    ops: ['GET /analytics/branches'],
    edge: ['single-site tenants see an explainer', 'sortable columns + sparkline', 'weekly WhatsApp ranking toggle'],
  },
  {
    route: '/reports/certificates', key: 'insurerCertificates', title: 'Insurer & ROI certificates', shell: 'app', perm: 'reports:read', status: 'placeholder', bl: ['BL-32'],
    ops: ['GET /certificates', 'POST /certificates'],
    edge: ['generating state', 'verification QR', 'month with no data'],
  },
  {
    route: '/live/shares', key: 'liveShares', title: 'Live share links', shell: 'app', perm: 'cameras:live', status: 'placeholder', bl: ['BL-35'],
    ops: ['GET /live-shares', 'POST /live-shares', 'DELETE /live-shares/{id}', 'GET /cameras'],
    edge: ['expiry 5–120 min', 'link shown once', 'revoke with confirm', 'viewer IP and views'],
  },
  {
    route: '/evidence/[id]/certificate', key: 'evidenceCertificate', title: 'Court & insurer certificate', shell: 'app', perm: 'evidence:export', status: 'placeholder', bl: ['BL-08'],
    ops: ['GET /evidence-packs/{id}', 'POST /evidence-packs/{id}/certificate'],
    edge: ['legal review banner before release', 'pack not sealed (409)', 'insurer template field order', 'signer name / designation', 'auto legal hold'],
  },
  {
    route: '/watchlist', key: 'faceWatchlist', title: 'Face watch-list', shell: 'app', perm: 'incidents:read', status: 'placeholder', bl: ['BL-38'],
    ops: ['GET /watchlist', 'POST /watchlist', 'GET /watchlist/matches'],
    edge: ['off by default: DPIA + signed undertaking (409)', 'entries need an incident reference, auto-expiry', 'every match is human-reviewed and audited'],
  },
  {
    route: '/crime-network', key: 'crimeNetwork', title: 'Association crime alerts', shell: 'app', perm: 'alerts:read', status: 'placeholder', bl: ['BL-43'],
    ops: ['GET /crime-alerts', 'POST /crime-alerts'],
    edge: ['opt-in', 'faces blurred in stills', 'pending moderation', '30-day expiry'],
  },
  {
    route: '/access-events', key: 'accessEvents', title: 'Access & alarm events', shell: 'app', perm: 'events:read', status: 'placeholder', bl: ['BL-41'],
    ops: ['GET /access-events', 'GET /clips/{id}/url'],
    edge: ['door forced / held', 'tailgating and buddy punching rules', 'no connector yet → setup CTA'],
  },
];
