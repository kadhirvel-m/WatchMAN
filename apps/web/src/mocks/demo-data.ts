/**
 * Richer demo data for mock mode (ui-rebuild): 16 cameras per demo tenant, ~30 days of alerts with a
 * realistic daily rhythm, hourly footfall, a fuller gate log, an escalation in progress, inbox items
 * and audit activity. Everything is typed with the generated OpenAPI schemas and only fills rows of
 * resources that already exist in contracts/openapi.yaml.
 *
 * The original fixture rows (first 16 cameras, first 24 alerts, …) are left untouched so existing
 * tests keep their meaning; this module only appends. Shapes are generated from a fixed seed, so the
 * data is stable between runs — only the timestamps move with `now`.
 */
import type * as T from '@/lib/api/types';
import { toJson } from '@/lib/api/json';

export interface DemoTables {
  now: number;
  id: (group: number, n: number) => string;
  tenants: { lakshmi: string; kaveri: string };
  users: { owner: string; manager: string; viewer: string; kaveriOwner: string };
  siteIds: { tnagar: string; mylapore: string; peelamedu: string };
  sites: T.Site[];
  recorders: T.Recorder[];
  cameras: T.Camera[];
  cameraHealth: T.CameraHealth[];
  alerts: T.Alert[];
  events: T.WmEvent[];
  alertDeliveries: T.AlertDelivery[];
  alertAcks: T.AlertAck[];
  vehicles: T.VehicleSeen[];
  audit: T.AuditEntry[];
  escalationPolicies: T.EscalationPolicy[];
  inbox: T.InboxItem[];
}

const IST_OFFSET_MIN = 330;
const L = (en: string, ta: string) => toJson({ en, ta });

/** Small deterministic PRNG (mulberry32). */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Tpl {
  rule: string;
  sev: T.Severity;
  en: string;
  ta: string;
  w: number;
  /** camera kinds this template fits (falls back to any camera) */
  kinds?: string[];
  afterHours?: boolean;
  reason: string;
}

const JEWELLERY: Tpl[] = [
  { rule: 'jewellery.counter.unattended', sev: 'medium', en: 'Counter unattended for 6 min', ta: 'கவுண்டர் 6 நிமிடங்களாக கவனிப்பின்றி', w: 30, kinds: ['counter_overhead'], reason: 'Staff zone empty while the customer side is occupied' },
  { rule: 'jewellery.staff.phone_use', sev: 'low', en: 'Phone use at counter for 4 min', ta: 'கவுண்டரில் 4 நிமிடம் கைப்பேசி பயன்பாடு', w: 24, kinds: ['counter_overhead', 'general'], reason: 'Handheld device visible in the staff zone' },
  { rule: 'jewellery.counter.tray_out_too_long', sev: 'high', en: 'Tray out for 12 min at counter', ta: 'கவுண்டரில் தட்டு 12 நிமிடங்களாக வெளியே', w: 18, kinds: ['counter_overhead'], reason: 'Tray visible on counter, no staff in staff zone' },
  { rule: 'jewellery.security.covered_face_entry', sev: 'high', en: 'Helmet not removed at entrance', ta: 'நுழைவாயிலில் ஹெல்மெட் அகற்றப்படவில்லை', w: 9, kinds: ['entrance'], reason: 'Face covered while crossing the door line' },
  { rule: 'jewellery.security.safe_opening', sev: 'info', en: 'Safe opened during allowed hours', ta: 'அனுமதிக்கப்பட்ட நேரத்தில் பெட்டகம் திறக்கப்பட்டது', w: 9, kinds: ['safe'], reason: 'Door state changed with authorised staff present' },
  { rule: 'jewellery.counter.customer_alone_with_tray', sev: 'critical', en: 'Customer alone with open tray', ta: 'திறந்த தட்டுடன் வாடிக்கையாளர் தனியாக', w: 5, kinds: ['counter_overhead'], reason: 'Tray present, customer side occupied and staff zone empty' },
  { rule: 'platform.health.camera_tamper', sev: 'high', en: 'Camera view blocked', ta: 'கேமரா காட்சி மறைக்கப்பட்டது', w: 2, reason: 'Brightness dropped sharply; view may be covered' },
  { rule: 'jewellery.security.after_hours_intrusion', sev: 'critical', en: 'Person detected after hours', ta: 'வேலை நேரத்திற்குப் பின் நபர் கண்டறியப்பட்டார்', w: 2, afterHours: true, reason: 'Person present outside configured business hours' },
  { rule: 'platform.health.camera_offline', sev: 'info', en: 'Camera reconnected after 4 min', ta: '4 நிமிடங்களுக்குப் பின் கேமரா மீண்டும் இணைந்தது', w: 9, afterHours: true, reason: 'Stream recovered automatically' },
  { rule: 'jewellery.counter.unattended', sev: 'low', en: 'Lights left on after closing', ta: 'மூடிய பின் விளக்குகள் அணைக்கப்படவில்லை', w: 5, afterHours: true, reason: 'Scene brightness above the after-hours baseline' },
  { rule: 'jewellery.security.safe_opening', sev: 'high', en: 'Safe opened outside allowed hours', ta: 'அனுமதி நேரத்திற்கு வெளியே பெட்டகம் திறக்கப்பட்டது', w: 2, afterHours: true, kinds: ['safe'], reason: 'Door state changed outside the allowed window' },
];

const LOGISTICS: Tpl[] = [
  { rule: 'logistics.safety.ppe_missing', sev: 'low', en: 'Worker without helmet at dock', ta: 'டாக்கில் ஹெல்மெட் இல்லாத பணியாளர்', w: 30, kinds: ['dock', 'general'], reason: 'Person in dock zone without a detected helmet' },
  { rule: 'logistics.dock.idle_with_truck', sev: 'medium', en: 'Dock idle with truck waiting 18 min', ta: 'லாரி 18 நிமிடம் காத்திருக்க டாக் செயலற்று உள்ளது', w: 26, kinds: ['dock'], reason: 'Truck parked at the bay, no loading activity' },
  { rule: 'logistics.gate.detention_exceeded', sev: 'high', en: 'Truck detained over 4 h', ta: 'லாரி 4 மணி நேரத்திற்கு மேல் தடுத்து வைக்கப்பட்டுள்ளது', w: 14, kinds: ['anpr'], reason: 'Entry seen 4 h ago, no exit recorded' },
  { rule: 'logistics.gate.plate_seen', sev: 'medium', en: 'Unknown vehicle at main gate', ta: 'முதன்மை வாயிலில் அறியப்படாத வாகனம்', w: 12, kinds: ['anpr'], reason: 'Plate not on the expected-vehicle list' },
  { rule: 'platform.health.camera_offline', sev: 'info', en: 'Camera back online after 6 min', ta: '6 நிமிடங்களுக்குப் பின் கேமரா மீண்டும் இணைந்தது', w: 8, reason: 'Stream recovered automatically' },
  { rule: 'logistics.safety.fire_smoke', sev: 'critical', en: 'Smoke detected near loading bay', ta: 'ஏற்றும் இடத்தின் அருகில் புகை கண்டறியப்பட்டது', w: 2, kinds: ['dock', 'general'], reason: 'Smoke plume confirmed across 6 frames' },
  { rule: 'logistics.safety.ppe_missing', sev: 'high', en: 'Person in yard after hours', ta: 'வேலை நேரத்திற்குப் பின் முற்றத்தில் நபர்', w: 3, afterHours: true, kinds: ['perimeter'], reason: 'Person present in yard outside shift hours' },
  { rule: 'platform.health.camera_offline', sev: 'info', en: 'Camera reconnected after 3 min', ta: '3 நிமிடங்களுக்குப் பின் கேமரா மீண்டும் இணைந்தது', w: 8, afterHours: true, reason: 'Stream recovered automatically' },
];

function pick<X extends { w: number }>(r: () => number, list: X[]): X {
  const total = list.reduce((s, x) => s + x.w, 0);
  let n = r() * total;
  for (const x of list) {
    n -= x.w;
    if (n <= 0) return x;
  }
  return list[list.length - 1]!;
}

export function enrichDemoData(d: DemoTables): void {
  const { now, id } = d;
  const iso = (ms: number) => new Date(ms).toISOString();
  const created = iso(now - 120 * 86_400_000);
  const SITE_ANNANAGAR = id(3, 5);
  const SITE_TIRUPPUR = id(3, 6);

  // ---- sites + recorders ---------------------------------------------------------------------
  const site = (sid: string, tenantId: string, name: string, code: string, kind: string, line1: string, city: string, open: string, close: string): T.Site => ({
    id: sid, tenant_id: tenantId, name, code, kind, status: 'active', connection_mode: 'connector', timezone: 'Asia/Kolkata',
    address: toJson({ line1, city, state: 'Tamil Nadu' }), business_hours: toJson({ open, close, days: [1, 2, 3, 4, 5, 6] }),
    upload_mbps_tested: 12, config_version: 1, created_at: created, updated_at: created,
  });
  d.sites.push(
    site(SITE_ANNANAGAR, d.tenants.lakshmi, 'Anna Nagar Showroom', 'ANR', 'showroom', '2nd Avenue, Anna Nagar', 'Chennai', '10:00', '21:00'),
    site(SITE_TIRUPPUR, d.tenants.kaveri, 'Tiruppur Depot', 'TPR', 'warehouse', 'Avinashi Road', 'Tiruppur', '06:00', '22:00'),
  );
  const recorder = (rid: string, sid: string, tid: string, vendor: string, host: string, model: string): T.Recorder => ({
    id: rid, site_id: sid, tenant_id: tid, name: `DVR ${model}`, vendor, host, rtsp_port: 554, http_port: 80, channels: 8, model, firmware: 'V4.001', status: 'online',
    has_credentials: true, auth_failures: 0, clock_offset_ms: 80, last_seen_at: iso(now), config_version: 1, created_at: created, updated_at: created,
  });
  d.recorders.push(recorder(id(4, 4), SITE_ANNANAGAR, d.tenants.lakshmi, 'cpplus', '10.8.0.13', 'CP-UVR-0801'), recorder(id(4, 5), SITE_TIRUPPUR, d.tenants.kaveri, 'hikvision', '10.8.0.22', 'DS-7608NI'));

  // ---- cameras: 16 per demo tenant --------------------------------------------------------------
  const camDefs: [string, string, number, T.CameraStatus, string | null, string][] = [
    [d.siteIds.tnagar, 'Workshop', 7, 'online', null, 'general'],
    [d.siteIds.tnagar, 'Staircase', 8, 'online', null, 'general'],
    [SITE_ANNANAGAR, 'Entrance', 1, 'online', null, 'entrance'],
    [SITE_ANNANAGAR, 'Gold counter', 2, 'online', null, 'counter_overhead'],
    [SITE_ANNANAGAR, 'Diamond counter', 3, 'degraded', 'Bandwidth low: keyframe-only mode', 'counter_overhead'],
    [SITE_ANNANAGAR, 'Strong room', 4, 'online', null, 'safe'],
    [d.siteIds.peelamedu, 'Dock 3', 7, 'online', null, 'dock'],
    [d.siteIds.peelamedu, 'Loading bay', 8, 'online', null, 'general'],
    [SITE_TIRUPPUR, 'Gate ANPR', 1, 'online', null, 'anpr'],
    [SITE_TIRUPPUR, 'Dock A', 2, 'online', null, 'dock'],
    [SITE_TIRUPPUR, 'Dock B', 3, 'online', null, 'dock'],
    [SITE_TIRUPPUR, 'Yard north', 4, 'online', null, 'perimeter'],
    [SITE_TIRUPPUR, 'Yard south', 5, 'offline', 'No frames for 14 min (connector unreachable)', 'perimeter'],
    [SITE_TIRUPPUR, 'Sorting floor', 6, 'online', null, 'general'],
    [SITE_TIRUPPUR, 'Weighbridge', 7, 'online', null, 'anpr'],
    [SITE_TIRUPPUR, 'Office', 8, 'online', null, 'general'],
  ];
  camDefs.forEach(([siteId, name, ch, status, reason, kind], i) => {
    const s = d.sites.find((x) => x.id === siteId)!;
    const cid = id(5, 17 + i);
    const lastFrame = status === 'offline' ? iso(now - 14 * 60_000) : iso(now);
    d.cameras.push({
      id: cid, tenant_id: s.tenant_id, site_id: siteId, recorder_id: d.recorders.find((r) => r.site_id === siteId)?.id ?? null, name, channel: ch, kind, status, status_reason: reason,
      last_frame_at: lastFrame, analysis_enabled: true, analysis_fps: 5, codec: i % 2 ? 'h264' : 'h265', resolution: kind === 'anpr' || kind === 'counter_overhead' ? '1920x1080' : '1280x720',
      use_main_stream: kind === 'anpr' || kind === 'counter_overhead', has_credentials: true, config_version: 1, created_at: created, updated_at: created,
    });
    d.cameraHealth.push({
      camera_id: cid, tenant_id: s.tenant_id, site_id: siteId, status, reason, last_frame_at: lastFrame, consecutive_failures: status === 'online' ? 0 : 4,
      fps_in: status === 'online' ? 5 : status === 'degraded' ? 1 : 0, bitrate_kbps: status === 'online' ? 512 : status === 'degraded' ? 128 : 0, reported_at: iso(now), updated_at: iso(now),
    });
  });

  // ---- 30 days of alert history with a daily rhythm ----------------------------------------------
  const HOURS = 30 * 24;
  const history = (tenantId: string, templates: Tpl[], seed: number, base: number, weight: (hod: number) => number, open: [number, number]) => {
    const r = rng(seed);
    const cams = d.cameras.filter((c) => c.tenant_id === tenantId);
    let n = 0;
    for (let h = 0; h < HOURS; h++) {
      const slotEnd = now - h * 3_600_000;
      const local = new Date(slotEnd + IST_OFFSET_MIN * 60_000);
      const hod = local.getUTCHours();
      const sunday = local.getUTCDay() === 0;
      const openNow = hod >= open[0] && hod < open[1] && !sunday;
      const trend = 0.82 + 0.7 * (h / HOURS); // older weeks were noisier: the rules have been tuned since
      const w = weight(hod) * (sunday ? 0.3 : 1) * trend * (h < 19 ? 0.4 : h < 48 ? 1.9 : 1); // the hand-written alerts already cover the last ~19 h
      const count = (r() < w ? 1 : 0) + (r() < w * 0.45 ? 1 : 0) + (r() < w * 0.12 ? 1 : 0);
      for (let k = 0; k < count; k++) {
        const at = slotEnd - Math.floor(r() * 3_500_000) - 90_000;
        if (now - at < 20 * 60_000) continue; // keep the last minutes for the hand-written open alerts
        const pool = templates.filter((t) => Boolean(t.afterHours) === !openNow);
        const tpl = pick(r, pool.length ? pool : templates);
        const fitting = cams.filter((c) => !tpl.kinds || tpl.kinds.includes(c.kind ?? ''));
        const cam = (fitting.length ? fitting : cams)[Math.floor(r() * (fitting.length || cams.length))]!;
        const camSite = d.sites.find((s) => s.id === cam.site_id)!;
        const roll = r();
        const falseRate = 0.12 + 0.14 * (h / HOURS);
        const status: T.AlertStatus = roll < falseRate ? 'false_alarm' : roll < falseRate + 0.07 ? 'real_incident' : roll < falseRate + 0.2 ? 'resolved' : 'acknowledged';
        const ackAt = at + (20 + Math.floor(r() * 340)) * 1000;
        n += 1;
        const aid = id(base, n);
        const eid = id(base + 1, n);
        const unverified = r() < 0.03;
        d.alerts.push({
          id: aid, event_id: eid, tenant_id: tenantId, site_id: cam.site_id, camera_id: cam.id, rule_id: tpl.rule, severity: tpl.sev, status,
          title: L(tpl.en, tpl.ta), body: L(`${tpl.en} — ${camSite.name}, ${cam.name}`, `${tpl.ta} — ${camSite.name}, ${cam.name}`),
          unverified, clip_id: null, snapshot_key: `${tenantId}/${cam.site_id}/${cam.id}/history/${eid}.jpg`, dedupe_key: `${tpl.rule}:${cam.id}:h${n}`, escalation_level: 1,
          escalation_policy_id: null, event_started_at: iso(at), created_at: iso(at), updated_at: iso(ackAt), is_shadow: false, legal_hold: false, collapsed_count: 0,
          acknowledged_at: iso(ackAt), acknowledged_by: tenantId === d.tenants.lakshmi ? d.users.manager : d.users.kaveriOwner,
        });
        d.events.push({
          id: eid, tenant_id: tenantId, site_id: cam.site_id, camera_id: cam.id, rule_id: tpl.rule, pack: tpl.rule.split('.').slice(0, 2).join('.'), severity: tpl.sev,
          started_at: iso(at), ended_at: iso(at + 90_000), detected_at: iso(at), received_at: iso(at), confidence: 0.7 + r() * 0.25,
          verification: toJson(unverified ? { status: 'unverified', provider: null, model: null, score: null, reason: 'All verifiers unavailable; sent unverified (A01)' } : { status: 'verified', provider: 'vertex-gemini', model: 'gemini-2.5-flash', score: Math.round((0.72 + r() * 0.24) * 100) / 100, reason: tpl.reason }),
          verification_status: unverified ? 'unverified' : 'verified', attributes: toJson({ duration_s: 60 + Math.floor(r() * 600) }), objects: toJson([]), caption: tpl.en,
          snapshot_key: null, zone_ids: [], schema_version: 1, is_shadow: false, legal_hold: false,
        });
      }
    }
  };
  const jewelleryWeight = (hod: number) => (hod >= 10 && hod < 13 ? 0.62 : hod >= 13 && hod < 16 ? 0.4 : hod >= 16 && hod < 21 ? 0.8 : hod >= 21 && hod < 23 ? 0.16 : hod >= 7 && hod < 10 ? 0.1 : 0.045);
  const logisticsWeight = (hod: number) => (hod >= 6 && hod < 10 ? 0.7 : hod >= 10 && hod < 14 ? 0.5 : hod >= 14 && hod < 19 ? 0.62 : hod >= 19 && hod < 22 ? 0.36 : 0.07);
  history(d.tenants.lakshmi, JEWELLERY, 20261202, 50, jewelleryWeight, [10, 21]);
  history(d.tenants.kaveri, LOGISTICS, 20261203, 52, logisticsWeight, [6, 22]);

  // ---- hand-written alerts: the event starts 8 s before the alert is raised (verification latency) and
  //      WhatsApp lands a few seconds later, so the clip timeline has real moments to mark ------------------
  // ---- hand-written alerts: put each on a camera that fits its rule (the base fixture assigns round-robin) ----
  const lCams = d.cameras.filter((c) => c.tenant_id === d.tenants.lakshmi);
  const byName = (name: string, siteId: string) => lCams.find((c) => c.name === name && c.site_id === siteId);
  const FIT: Record<string, T.Camera | undefined> = {
    'jewellery.counter.tray_out_too_long': byName('Counter 2 overhead', d.siteIds.tnagar),
    'jewellery.counter.customer_alone_with_tray': byName('Counter 1 overhead', d.siteIds.tnagar),
    'jewellery.security.covered_face_entry': byName('Main entrance', d.siteIds.tnagar),
    'jewellery.counter.unattended': byName('Counter 1 overhead', d.siteIds.tnagar),
    'jewellery.staff.phone_use': byName('Billing desk', d.siteIds.tnagar),
    'platform.health.camera_tamper': byName('Locker', d.siteIds.mylapore),
    'jewellery.security.after_hours_intrusion': byName('Safe room', d.siteIds.tnagar),
  };
  for (const a of d.alerts.filter((x) => x.tenant_id === d.tenants.lakshmi && x.dedupe_key && !x.dedupe_key.includes(':h'))) {
    const cam = FIT[a.rule_id ?? ''];
    if (!cam) continue;
    const camSite = d.sites.find((s) => s.id === cam.site_id);
    const t0 = toJson(a.title) as { en?: string; ta?: string } | null;
    a.camera_id = cam.id;
    a.site_id = cam.site_id;
    a.body = L(`${t0?.en ?? ''} — ${camSite?.name ?? ''}, ${cam.name ?? ''}`, `${t0?.ta ?? ''} — ${camSite?.name ?? ''}, ${cam.name ?? ''}`);
    const ev = d.events.find((e) => e.id === a.event_id);
    if (ev) {
      ev.camera_id = cam.id;
      ev.site_id = cam.site_id;
      ev.caption = (t0?.en ?? '').replace(/^Unverified: /, '');
    }
  }
  d.alerts.filter((x) => x.tenant_id === d.tenants.lakshmi && x.acknowledged_at).forEach((x, i) => {
    x.acknowledged_at = iso(Date.parse(x.created_at ?? '') + (38 + ((i * 29) % 95)) * 1000); // realistic response times instead of a flat 3 min
  });
  for (const a of d.alerts.filter((x) => x.tenant_id === d.tenants.lakshmi && x.clip_id)) {
    const raised = Date.parse(a.created_at ?? '');
    const ev = d.events.find((e) => e.id === a.event_id);
    if (ev) {
      ev.started_at = iso(raised - 8_000);
      ev.detected_at = iso(raised - 8_000);
    }
    a.event_started_at = iso(raised - 8_000);
    d.alertDeliveries.filter((x) => x.alert_id === a.id).forEach((x, i) => {
      x.at = iso(raised + 4_000 + i * 1_500);
    });
  }

  // ---- the first open jewellery alert is mid-escalation (level 2 notified, level 3 pending) ----------
  const first = d.alerts.find((a) => a.id === id(8, 1));
  if (first) {
    first.escalation_level = 2;
    first.next_escalation_at = iso(now + 150_000);
    d.alertDeliveries.push(
      { id: 9001, alert_id: first.id, tenant_id: d.tenants.lakshmi, recipient_user_id: d.users.viewer, channel: 'whatsapp', status: 'delivered', provider: 'meta', attempt: 1, at: iso(now - 4.9 * 60_000), created_at: iso(now - 5 * 60_000) },
      { id: 9002, alert_id: first.id, tenant_id: d.tenants.lakshmi, recipient_user_id: d.users.viewer, channel: 'voice', status: 'failed', provider: 'exotel', attempt: 1, error: 'no_answer', at: iso(now - 4.2 * 60_000), created_at: iso(now - 4.6 * 60_000) },
    );
  }

  // ---- open logistics alerts so the Kaveri dashboard has a live triage queue ------------------------
  d.escalationPolicies.push({
    id: id(28, 2), tenant_id: d.tenants.kaveri, site_id: null, name: 'Default', is_default: true, min_severity: 'medium', repeat_last_level: false, version: 1,
    levels: toJson([{ level: 1, after_s: 0, channels: ['whatsapp'], targets: [{ user_id: d.users.kaveriOwner }] }, { level: 2, after_s: 180, channels: ['voice'], targets: [{ user_id: d.users.kaveriOwner }] }, { level: 3, after_s: 300, channels: ['voice'], targets: [{ watchman_support: true }] }]),
    created_at: created, updated_at: created,
  });
  const kCams = d.cameras.filter((c) => c.tenant_id === d.tenants.kaveri);
  const kCam = (kind: string, nth = 0) => kCams.filter((c) => c.kind === kind)[nth] ?? kCams[0]!;
  const openLogistics: [Tpl, T.Camera, number, string, string][] = [
    [LOGISTICS[5]!, kCam('dock', 2), 4, 'Smoke detected near Dock 3', 'டாக் 3 அருகில் புகை கண்டறியப்பட்டது'],
    [LOGISTICS[2]!, kCam('anpr'), 19, 'Truck TN38BZ9902 detained over 4 h', 'லாரி TN38BZ9902 4 மணி நேரத்திற்கு மேல் தடுத்து வைக்கப்பட்டுள்ளது'],
    [LOGISTICS[1]!, kCam('dock', 1), 33, 'Dock 2 idle with truck waiting 22 min', 'லாரி 22 நிமிடம் காத்திருக்க டாக் 2 செயலற்று உள்ளது'],
    [LOGISTICS[3]!, kCam('anpr', 2), 58, 'Unknown vehicle KA01AB1234 at gate', 'வாயிலில் அறியப்படாத வாகனம் KA01AB1234'],
    [LOGISTICS[0]!, kCam('dock'), 96, 'Worker without helmet at Dock 1', 'டாக் 1-ல் ஹெல்மெட் இல்லாத பணியாளர்'],
  ];
  openLogistics.forEach(([tpl, cam, minsAgo, en, ta], i) => {
    const at = iso(now - minsAgo * 60_000);
    const aid = id(54, i + 1);
    const eid = id(55, i + 1);
    const camSite = d.sites.find((s) => s.id === cam.site_id)!;
    d.alerts.push({
      id: aid, event_id: eid, tenant_id: d.tenants.kaveri, site_id: cam.site_id, camera_id: cam.id, rule_id: tpl.rule, severity: tpl.sev, status: 'open',
      title: L(en, ta), body: L(`${en} — ${camSite.name}, ${cam.name}`, `${ta} — ${camSite.name}, ${cam.name}`), unverified: false, clip_id: null,
      snapshot_key: `${d.tenants.kaveri}/${cam.site_id}/${cam.id}/open/${eid}.jpg`, dedupe_key: `${tpl.rule}:${cam.id}:open${i}`, escalation_level: i === 0 ? 1 : 2, escalation_policy_id: id(28, 2),
      next_escalation_at: i === 0 ? iso(now + 60_000) : null, event_started_at: at, created_at: at, updated_at: at, is_shadow: false, legal_hold: false, collapsed_count: 0, acknowledged_at: null, acknowledged_by: null,
    });
    d.events.push({
      id: eid, tenant_id: d.tenants.kaveri, site_id: cam.site_id, camera_id: cam.id, rule_id: tpl.rule, pack: tpl.rule.split('.').slice(0, 2).join('.'), severity: tpl.sev, started_at: at, ended_at: null,
      detected_at: at, received_at: at, confidence: 0.88, verification: toJson({ status: 'verified', provider: 'vertex-gemini', model: 'gemini-2.5-flash', score: 0.91 - i * 0.03, reason: tpl.reason }), verification_status: 'verified',
      attributes: toJson({ duration_s: minsAgo * 60 }), objects: toJson([]), caption: `${en} near ${cam.name}`, snapshot_key: null, zone_ids: [], schema_version: 1, is_shadow: false, legal_hold: false,
    });
    d.alertDeliveries.push({ id: 9100 + i, alert_id: aid, tenant_id: d.tenants.kaveri, recipient_user_id: d.users.kaveriOwner, channel: 'whatsapp', status: i % 2 ? 'delivered' : 'read', provider: 'meta', attempt: 1, at: iso(now - minsAgo * 60_000 + 20_000), created_at: at });
  });

  // ---- hourly footfall (jewellery.sales.footfall emits events, never alerts) ---------------------------
  const rf = rng(77);
  const doorCams = d.cameras.filter((c) => c.tenant_id === d.tenants.lakshmi && c.kind === 'entrance');
  let fn = 0;
  for (let h = 0; h < 120; h++) {
    const slot = now - h * 3_600_000;
    const local = new Date(slot + IST_OFFSET_MIN * 60_000);
    const hod = local.getUTCHours();
    if (hod < 10 || hod >= 21 || local.getUTCDay() === 0) continue;
    const curve = hod < 12 ? 0.5 : hod < 14 ? 0.8 : hod < 17 ? 0.55 : hod < 20 ? 1 : 0.6;
    for (const cam of doorCams) {
      fn += 1;
      const hourStart = slot - (slot % 3_600_000);
      d.events.push({
        id: id(56, fn), tenant_id: d.tenants.lakshmi, site_id: cam.site_id, camera_id: cam.id, rule_id: 'jewellery.sales.footfall', pack: 'jewellery.sales', severity: 'info',
        started_at: iso(hourStart), ended_at: iso(hourStart + 3_600_000), detected_at: iso(hourStart), received_at: iso(hourStart), confidence: 0.94, verification: toJson({ status: 'skipped' }), verification_status: 'skipped',
        attributes: toJson({ count_in: Math.round((18 + rf() * 26) * curve), count_out: Math.round((16 + rf() * 24) * curve) }), objects: toJson([]), caption: `Hourly footfall at ${cam.name}`, snapshot_key: null,
        zone_ids: [], schema_version: 1, is_shadow: false, legal_hold: false,
      });
    }
  }

  // ---- a fuller gate log for the logistics tenant -----------------------------------------------------
  const rv = rng(4521);
  const plates = ['TN37CK4521', 'TN38BZ9902', 'TN66Q7781', 'TN39DL0457', 'TN33AZ6610', 'KL07CN2290', 'TN37BY8131', 'AP39TF4406', 'TN42K9027', 'TN38CE1175', 'KA51AD7743', 'TN37DQ3318'];
  const gate = kCam('anpr');
  const exitGate = kCam('anpr', 1);
  for (let i = 0; i < 46; i++) {
    const entryMs = now - (40 + i * 37 + Math.floor(rv() * 30)) * 60_000;
    const dwellMin = 25 + Math.floor(rv() * 170) + (rv() < 0.08 ? 240 : 0);
    const exited = entryMs + dwellMin * 60_000 < now - 5 * 60_000 && rv() > 0.06;
    d.vehicles.push({
      id: id(57, i + 1), tenant_id: d.tenants.kaveri, site_id: d.siteIds.peelamedu, plate: plates[i % plates.length]!, plate_confidence: 0.9 + rv() * 0.09, entry_at: iso(entryMs), entry_camera_id: gate.id,
      entry_event_id: null, exit_at: exited ? iso(entryMs + dwellMin * 60_000) : null, exit_camera_id: exited ? exitGate.id : null, dwell_seconds: exited ? dwellMin * 60 : null, status: exited ? 'exited' : 'on_site',
      expected: rv() > 0.1, vehicle_class: rv() > 0.25 ? 'truck' : 'van', created_at: iso(entryMs), updated_at: iso(now - 10 * 60_000),
    });
  }

  // ---- activity (audit) ---------------------------------------------------------------------------------
  const audit = (n: number, tenantId: string, minsAgo: number, actor: string, action: string, type: string, rid: string | null, details: Record<string, unknown> = {}): T.AuditEntry => ({
    id: id(58, n), tenant_id: tenantId, occurred_at: iso(now - minsAgo * 60_000), actor_id: actor, actor_type: 'user', action, resource_type: type, resource_id: rid, actor_ip: '49.204.0.0', details: toJson(details),
  });
  d.audit.push(
    { ...audit(13, d.tenants.lakshmi, 7, d.users.owner, 'alert.raise', 'alerts', id(8, 1), { severity: 'high' }), actor_id: null, actor_type: 'system' },
    { ...audit(14, d.tenants.lakshmi, 5, d.users.owner, 'alert.escalation.level_2', 'alerts', id(8, 1), { level: 2 }), actor_id: null, actor_type: 'system' },
    audit(15, d.tenants.lakshmi, 4, d.users.owner, 'alert.snapshot_viewed', 'alerts', id(8, 1)),
    audit(1, d.tenants.lakshmi, 22, d.users.manager, 'alert.false_alarm', 'alerts', id(8, 11)),
    audit(2, d.tenants.lakshmi, 41, d.users.owner, 'camera.live_view', 'cameras', id(5, 2)),
    audit(3, d.tenants.lakshmi, 66, d.users.manager, 'alert.ack', 'alerts', id(8, 7)),
    audit(4, d.tenants.lakshmi, 95, d.users.owner, 'evidence_pack.create', 'evidence_packs', null),
    audit(5, d.tenants.lakshmi, 180, d.users.owner, 'rule_config.update', 'rule_configs', id(7, 1), { version: 2 }),
    audit(6, d.tenants.lakshmi, 300, d.users.manager, 'alert.real_incident', 'alerts', id(8, 8)),
    audit(7, d.tenants.kaveri, 12, d.users.kaveriOwner, 'alert.ack', 'alerts', null),
    audit(8, d.tenants.kaveri, 37, d.users.kaveriOwner, 'camera.live_view', 'cameras', id(5, 11)),
    audit(9, d.tenants.kaveri, 75, d.users.kaveriOwner, 'alert.false_alarm', 'alerts', null),
    audit(10, d.tenants.kaveri, 140, d.users.kaveriOwner, 'camera.update', 'cameras', id(5, 14)),
    audit(11, d.tenants.kaveri, 260, d.users.kaveriOwner, 'evidence_pack.create', 'evidence_packs', null),
    audit(12, d.tenants.kaveri, 420, d.users.kaveriOwner, 'alert.real_incident', 'alerts', null),
  );

  // ---- notification inbox ---------------------------------------------------------------------------------
  const note = (n: number, tenantId: string, user: string, kind: string, title: [string, string], body: [string, string], link: string, minsAgo: number, read: boolean, alertId: string | null = null): T.InboxItem => ({
    id: id(59, n), tenant_id: tenantId, user_id: user, kind, title: L(...title), body: L(...body), link, alert_id: alertId, read_at: read ? iso(now - (minsAgo - 2) * 60_000) : null, created_at: iso(now - minsAgo * 60_000),
  });
  d.inbox.push(
    note(1, d.tenants.lakshmi, d.users.owner, 'alert', ['Tray out for 14 min at Counter 2', 'கவுண்டர் 2-ல் தட்டு 14 நிமிடங்களாக வெளியே'], ['T. Nagar Showroom · escalated to level 2', 'தி. நகர் ஷோரூம் · நிலை 2-க்கு உயர்த்தப்பட்டது'], `/alerts/${id(8, 1)}`, 5, false, id(8, 1)),
    note(2, d.tenants.lakshmi, d.users.owner, 'alert', ['Customer alone with open tray', 'திறந்த தட்டுடன் வாடிக்கையாளர் தனியாக'], ['T. Nagar Showroom · Counter 1 overhead', 'தி. நகர் ஷோரூம் · கவுண்டர் 1 மேல்நோக்கு'], `/alerts/${id(8, 2)}`, 54, false, id(8, 2)),
    note(3, d.tenants.lakshmi, d.users.owner, 'camera', ['Locker camera view blocked', 'லாக்கர் கேமரா காட்சி மறைக்கப்பட்டது'], ['Mylapore Branch · brightness dropped 92%', 'மயிலாப்பூர் கிளை · ஒளிர்வு 92% குறைந்தது'], '/cameras', 68, false),
    note(4, d.tenants.lakshmi, d.users.owner, 'camera', ['Back office camera offline', 'பின் அலுவலக கேமரா இணைப்பில் இல்லை'], ['Mylapore Branch · no frames for 9 min', 'மயிலாப்பூர் கிளை · 9 நிமிடங்களாக காட்சி இல்லை'], '/cameras', 130, true),
    note(5, d.tenants.lakshmi, d.users.owner, 'billing', ['Invoice for December is ready', 'டிசம்பர் விலைப்பட்டியல் தயார்'], ['UPI AutoPay will collect on 5 Dec.', 'UPI AutoPay டிச. 5 அன்று வசூலிக்கும்.'], '/billing', 60 * 20, true),
    note(6, d.tenants.kaveri, d.users.kaveriOwner, 'alert', ['Smoke detected near Dock 3', 'டாக் 3 அருகில் புகை கண்டறியப்பட்டது'], ['Peelamedu Warehouse · critical', 'பீளமேடு கிடங்கு · மிக முக்கியம்'], `/alerts/${id(54, 1)}`, 4, false, id(54, 1)),
    note(7, d.tenants.kaveri, d.users.kaveriOwner, 'alert', ['Truck TN38BZ9902 detained over 4 h', 'லாரி TN38BZ9902 4 மணி நேரத்திற்கு மேல்'], ['Peelamedu Warehouse · Main gate ANPR', 'பீளமேடு கிடங்கு · முதன்மை வாயில் ANPR'], `/alerts/${id(54, 2)}`, 19, false, id(54, 2)),
    note(8, d.tenants.kaveri, d.users.kaveriOwner, 'camera', ['Yard south camera offline', 'தெற்கு முற்ற கேமரா இணைப்பில் இல்லை'], ['Tiruppur Depot · no frames for 14 min', 'திருப்பூர் டிப்போ · 14 நிமிடங்களாக காட்சி இல்லை'], '/cameras', 14, false),
    note(9, d.tenants.kaveri, d.users.kaveriOwner, 'digest', ['Daily summary ready', 'தினசரி சுருக்கம் தயார்'], ['Gate visits, dock idle time and open alerts for yesterday.', 'நேற்றைய வாயில் வருகைகள், டாக் செயலற்ற நேரம், திறந்த எச்சரிக்கைகள்.'], '/reports', 60 * 6, true),
  );
}
