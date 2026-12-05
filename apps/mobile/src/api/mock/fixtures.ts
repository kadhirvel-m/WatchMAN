/**
 * Deterministic demo data for mock mode (EXPO_PUBLIC_WM_MOCK=1) and tests.
 * Mirrors the web demo tenants (apps/web/src/mocks/demo-data.ts): Lakshmi Jewellers
 * (T. Nagar, Mylapore, Anna Nagar) and Kaveri Logistics (Peelamedu, Tiruppur, Hosur).
 * Times are relative to module load so "4 minutes ago" stays true in a running demo.
 */
import type { Alert, AlertStatus, BillingState, Camera, CameraStatus, DailySummary, Job, Me, Role, Severity, SiteHealth } from '../types';

export const MEDIA = 'https://media.watchman.test';
export type TenantKey = 'lakshmi' | 'kaveri';

export const TENANT_ID = '0193a000-0000-7000-8000-000000000001';
export const TENANT2_ID = '0193a000-0000-7000-8000-000000000002';
export const SITE_ID = '0193a000-0000-7000-8000-0000000000a1'; // T. Nagar Showroom
export const SITE2_ID = '0193a000-0000-7000-8000-0000000000a2'; // Mylapore Branch
export const SITE3_ID = '0193a000-0000-7000-8000-0000000000a3'; // Anna Nagar Showroom
export const KSITE1 = '0193a000-0000-7000-8000-0000000000b1'; // Peelamedu Warehouse
export const KSITE2 = '0193a000-0000-7000-8000-0000000000b2'; // Tiruppur Depot
export const KSITE3 = '0193a000-0000-7000-8000-0000000000b3'; // Hosur Hub

export const NOW = Math.floor(Date.now() / 60_000) * 60_000;
export const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
export const ahead = (min: number) => new Date(NOW + min * 60_000).toISOString();
export const uid = (group: number, n: number) => `0193a${String(group).padStart(3, '0')}-0000-7000-8000-${String(n).padStart(12, '0')}`;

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

/* ------------------------------------------------------------------ tenants & sites */
export type SiteDef = { site_id: string; tenant: TenantKey; name: string; ta: string; city: string; code: string; lat: number; lng: number };
export const SITES: SiteDef[] = [
  { site_id: SITE_ID, tenant: 'lakshmi', name: 'T. Nagar Showroom', ta: 'தி. நகர் ஷோரூம்', city: 'Chennai', code: 'TNR', lat: 13.0418, lng: 80.2341 },
  { site_id: SITE2_ID, tenant: 'lakshmi', name: 'Mylapore Branch', ta: 'மயிலாப்பூர் கிளை', city: 'Chennai', code: 'MYL', lat: 13.0339, lng: 80.2687 },
  { site_id: SITE3_ID, tenant: 'lakshmi', name: 'Anna Nagar Showroom', ta: 'அண்ணா நகர் ஷோரூம்', city: 'Chennai', code: 'ANN', lat: 13.085, lng: 80.2101 },
  { site_id: KSITE1, tenant: 'kaveri', name: 'Peelamedu Warehouse', ta: 'பீளமேடு கிடங்கு', city: 'Coimbatore', code: 'PLM', lat: 11.0283, lng: 77.0287 },
  { site_id: KSITE2, tenant: 'kaveri', name: 'Tiruppur Depot', ta: 'திருப்பூர் டிப்போ', city: 'Tiruppur', code: 'TPR', lat: 11.1085, lng: 77.3411 },
  { site_id: KSITE3, tenant: 'kaveri', name: 'Hosur Hub', ta: 'ஓசூர் மையம்', city: 'Hosur', code: 'HSR', lat: 12.7409, lng: 77.8253 },
];
export const TENANTS: Record<TenantKey, { id: string; name: string; vertical: 'jewellery' | 'logistics'; owner: string }> = {
  lakshmi: { id: TENANT_ID, name: 'Lakshmi Jewellers', vertical: 'jewellery', owner: 'Lakshmi Narayanan' },
  kaveri: { id: TENANT2_ID, name: 'Kaveri Logistics', vertical: 'logistics', owner: 'Arun Kumar' },
};
export const tenantOf = (tenantId: string | null | undefined): TenantKey => (tenantId === TENANT2_ID ? 'kaveri' : 'lakshmi');
export const siteName = (id: string | null | undefined) => SITES.find((s) => s.site_id === id)?.name ?? 'Site';

/* ------------------------------------------------------------------ identity */
/** Mirrors the gateway role seeds (services/gateway/internal/domain/permissions_gen.go) for the keys the app uses. */
const PERMS: Record<string, string[]> = {
  tenant_owner: ['alert:read', 'alert:ack', 'alert:manage', 'emergency:read', 'emergency:trigger', 'camera:read', 'camera:live_view', 'clip:read', 'clip:export', 'evidence:create', 'schedule:read', 'schedule:write', 'assistant:use', 'alert_policy:write', 'staff:read', 'face_template:write'],
  tenant_admin: ['alert:read', 'alert:ack', 'alert:manage', 'emergency:read', 'camera:read', 'camera:live_view', 'clip:read', 'clip:export', 'evidence:create', 'schedule:read', 'schedule:write', 'assistant:use', 'alert_policy:write', 'staff:read', 'face_template:write'],
  site_manager: ['alert:read', 'alert:ack', 'alert:manage', 'emergency:read', 'camera:read', 'camera:live_view', 'clip:read', 'clip:export', 'evidence:create', 'schedule:read', 'schedule:write', 'assistant:use', 'staff:read', 'face_template:write'],
  viewer: ['alert:read', 'alert:ack', 'emergency:read', 'camera:read', 'camera:live_view', 'clip:read', 'schedule:read', 'assistant:use'],
  technician: ['survey:read', 'survey:write', 'camera:live_view'],
};

export function mockMe(role: Role, tenant: TenantKey = 'lakshmi', opts: { readOnly?: boolean; billing?: BillingState } = {}): Me {
  const t = TENANTS[tenant];
  const tech = role === 'technician';
  const billing: BillingState = opts.billing ?? (opts.readOnly ? 'read_only' : 'active');
  const readOnly = billing === 'read_only' || billing === 'paused';
  const day = 86_400_000;
  return {
    user_id: `0193a000-0000-7000-8000-00000000u${role.length}`,
    tenant_id: tech ? null : t.id,
    display_name: tech ? 'Murugan S' : role === 'viewer' ? 'Senthil M' : t.owner,
    phone_last4: tech ? '0000' : tenant === 'kaveri' ? '1111' : '4321',
    locale: 'en',
    roles: [role],
    permissions: PERMS[role] ?? [],
    tenants: tech
      ? []
      : [
          {
            tenant_id: t.id, name: t.name, vertical: t.vertical, status: readOnly ? 'read_only' : 'active', billing_state: billing,
            grace_until: billing === 'grace' ? new Date(Date.now() + 5 * day).toISOString() : null,
            read_only_since: readOnly ? new Date(Date.now() - 3 * day).toISOString() : null,
            paused_since: billing === 'paused' ? new Date(Date.now() - day).toISOString() : null,
          },
        ],
    billing_state: tech ? undefined : billing,
    active_maintenance: [],
    active_emergencies: [],
    sites: tech ? [] : SITES.filter((s) => s.tenant === tenant).map((s) => ({ site_id: s.site_id, name: s.name, timezone: 'Asia/Kolkata' })),
    read_only: readOnly,
    mfa_verified: true,
    profile: { email: tech ? 'murugan@sritech.in' : tenant === 'kaveri' ? 'arun@kaverilogistics.in' : 'lakshmi@lakshmijewellers.in', phone_e164: null, mfa_required: role === 'tenant_owner', whatsapp_opted_out: false },
  };
}

/* ------------------------------------------------------------------ cameras */
export type CamDef = { id: string; site_id: string; name: string; kind: string; ch: number; status: CameraStatus; reason?: string; recorder: string };
const camDefs: [string, string, string, CameraStatus?, string?][] = [
  [SITE_ID, 'Main entrance', 'entrance'],
  [SITE_ID, 'Counter 1 overhead', 'counter_overhead'],
  [SITE_ID, 'Counter 2 overhead', 'counter_overhead'],
  [SITE_ID, 'Strong room', 'safe'],
  [SITE_ID, 'Billing desk', 'general'],
  [SITE_ID, 'Rear door', 'perimeter'],
  [SITE_ID, 'Workshop', 'general'],
  [SITE_ID, 'Staircase', 'general'],
  [SITE2_ID, 'Entrance', 'entrance'],
  [SITE2_ID, 'Counter', 'counter_overhead'],
  [SITE2_ID, 'Back office', 'general', 'offline', 'No frames for 9 min (DVR channel down)'],
  [SITE2_ID, 'Locker', 'safe', 'tampered', 'View blocked (brightness drop 92%)'],
  [SITE3_ID, 'Entrance', 'entrance'],
  [SITE3_ID, 'Gold counter', 'counter_overhead'],
  [SITE3_ID, 'Diamond counter', 'counter_overhead', 'degraded', 'Bandwidth low: keyframe-only mode'],
  [SITE3_ID, 'Strong room', 'safe'],
  [KSITE1, 'Main gate ANPR', 'anpr'],
  [KSITE1, 'Dock 1', 'dock'],
  [KSITE1, 'Dock 2', 'dock'],
  [KSITE1, 'Dock 3', 'dock'],
  [KSITE1, 'Yard', 'perimeter'],
  [KSITE1, 'Loading bay', 'general'],
  [KSITE2, 'Gate ANPR', 'anpr'],
  [KSITE2, 'Dock A', 'dock'],
  [KSITE2, 'Yard north', 'perimeter'],
  [KSITE2, 'Yard south', 'perimeter', 'offline', 'No frames for 14 min (connector unreachable)'],
  [KSITE2, 'Sorting floor', 'general'],
  [KSITE3, 'Gate', 'anpr'],
  [KSITE3, 'Dock', 'dock'],
  [KSITE3, 'Yard', 'perimeter'],
];
const chCount: Record<string, number> = {};
export const CAMERAS: CamDef[] = camDefs.map(([site, name, kind, status, reason], i) => {
  chCount[site] = (chCount[site] ?? 0) + 1;
  return { id: uid(5, i + 1), site_id: site, name, kind, ch: chCount[site]!, status: status ?? 'online', ...(reason ? { reason } : {}), recorder: uid(6, SITES.findIndex((s) => s.site_id === site) + 1) };
});
export const camById = (id: string | null | undefined) => CAMERAS.find((c) => c.id === id);
export const camByName = (site: string, name: string) => CAMERAS.find((c) => c.site_id === site && c.name === name)!;

export function seedCameras(tenant?: TenantKey): Camera[] {
  return CAMERAS.filter((c) => !tenant || SITES.find((s) => s.site_id === c.site_id)?.tenant === tenant).map((c) => ({
    camera_id: c.id,
    site_id: c.site_id,
    name: c.name,
    status: c.status,
    reason: c.reason ?? null,
    last_frame_at: c.status === 'offline' ? ago(c.site_id === KSITE2 ? 14 : 9) : ago(0),
    fps_in: c.status === 'online' ? 12 : c.status === 'degraded' ? 1 : 0,
    analysed: true,
    kind: c.kind,
    channel: c.ch,
    recorder_id: c.recorder,
    resolution: c.kind === 'anpr' ? '1920x1080' : '1280x720',
    codec: 'H.264',
  }));
}

/* ------------------------------------------------------------------ alerts */
type Tpl = { rule: string; sev: Severity; en: string; ta: string; kinds: string[]; reason: string };
const JEWELLERY: Tpl[] = [
  { rule: 'jewellery.counter.unattended', sev: 'medium', en: 'Counter unattended for 6 min', ta: 'கவுண்டர் 6 நிமிடங்களாக கவனிப்பின்றி', kinds: ['counter_overhead'], reason: 'Staff zone empty while the customer side is occupied' },
  { rule: 'jewellery.staff.phone_use', sev: 'low', en: 'Phone use at counter for 4 min', ta: 'கவுண்டரில் 4 நிமிடம் கைப்பேசி பயன்பாடு', kinds: ['counter_overhead', 'general'], reason: 'Handheld device visible in the staff zone' },
  { rule: 'jewellery.counter.tray_out_too_long', sev: 'high', en: 'Tray out for 12 min at counter', ta: 'கவுண்டரில் தட்டு 12 நிமிடங்களாக வெளியே', kinds: ['counter_overhead'], reason: 'Tray visible on counter, no staff in staff zone' },
  { rule: 'jewellery.security.covered_face_entry', sev: 'high', en: 'Helmet not removed at entrance', ta: 'நுழைவாயிலில் ஹெல்மெட் அகற்றப்படவில்லை', kinds: ['entrance'], reason: 'Face covered while crossing the door line' },
  { rule: 'jewellery.security.safe_opening', sev: 'info', en: 'Safe opened during allowed hours', ta: 'அனுமதிக்கப்பட்ட நேரத்தில் பெட்டகம் திறக்கப்பட்டது', kinds: ['safe'], reason: 'Door state changed with authorised staff present' },
  { rule: 'platform.health.camera_offline', sev: 'info', en: 'Camera reconnected after 4 min', ta: '4 நிமிடங்களுக்குப் பின் கேமரா மீண்டும் இணைந்தது', kinds: ['general', 'entrance'], reason: 'Stream recovered automatically' },
];
const LOGISTICS: Tpl[] = [
  { rule: 'logistics.safety.ppe_missing', sev: 'low', en: 'Worker without helmet at dock', ta: 'டாக்கில் ஹெல்மெட் இல்லாத பணியாளர்', kinds: ['dock'], reason: 'Person in dock zone without a detected helmet' },
  { rule: 'logistics.dock.idle_with_truck', sev: 'medium', en: 'Dock idle with truck waiting 18 min', ta: 'லாரி 18 நிமிடம் காத்திருக்க டாக் செயலற்று உள்ளது', kinds: ['dock'], reason: 'Truck parked at the bay, no loading activity' },
  { rule: 'logistics.gate.detention_exceeded', sev: 'high', en: 'Truck detained over 4 h', ta: 'லாரி 4 மணி நேரத்திற்கு மேல் தடுத்து வைக்கப்பட்டுள்ளது', kinds: ['anpr'], reason: 'Entry seen 4 h ago, no exit recorded' },
  { rule: 'logistics.gate.plate_seen', sev: 'medium', en: 'Unknown vehicle at main gate', ta: 'முதன்மை வாயிலில் அறியப்படாத வாகனம்', kinds: ['anpr'], reason: 'Plate not on the expected-vehicle list' },
  { rule: 'platform.health.camera_offline', sev: 'info', en: 'Camera back online after 6 min', ta: '6 நிமிடங்களுக்குப் பின் கேமரா மீண்டும் இணைந்தது', kinds: ['general', 'perimeter'], reason: 'Stream recovered automatically' },
];

export type AlertExtra = { reason: string; score: number | null; provider: string | null };
export const ALERT_EXTRA = new Map<string, AlertExtra>();

function mk(n: number, tenant: TenantKey, cam: CamDef, rule: string, sev: Severity, status: AlertStatus, minAgo: number, en: string, ta: string, reason: string, opts: Partial<Alert> & { score?: number | null } = {}): Alert {
  const id = uid(tenant === 'lakshmi' ? 1 : 2, n);
  const { score = 0.86, ...rest } = opts;
  const site = SITES.find((s) => s.site_id === cam.site_id)!;
  ALERT_EXTRA.set(id, { reason, score: rest.unverified ? null : score, provider: rest.unverified ? null : 'vertex-gemini' });
  const acked = status !== 'open' && status !== 'escalated';
  return {
    alert_id: id,
    event_id: uid(tenant === 'lakshmi' ? 3 : 4, n),
    tenant_id: TENANTS[tenant].id,
    site_id: cam.site_id,
    site_name: site.name,
    camera_id: cam.id,
    camera_name: cam.name,
    rule_id: rule,
    severity: sev,
    status,
    title: { en, ta },
    body: { en: `${en} — ${site.name}, ${cam.name}`, ta: `${ta} — ${site.ta}, ${cam.name}` },
    snapshot_key: `snapshots/${id}.jpg`,
    clip_id: sev === 'info' ? null : uid(7, n + (tenant === 'kaveri' ? 500 : 0)),
    clip_status: sev === 'info' ? null : 'ok',
    clip_sha256: sev === 'info' ? null : `9f2c4e0d1b7a5c3e8f6a2b4d0c9e7f1a3b5d7c9e1f2a4b6c8d0e2f4a6b8c${String(n).padStart(4, '0')}`,
    verification_status: rest.unverified ? 'unverified' : 'verified',
    created_at: ago(minAgo),
    event_started_at: ago(minAgo + 1),
    acked_at: acked ? ago(Math.max(0, minAgo - 2)) : null,
    acked_by_name: acked ? (n % 2 ? 'Senthil M' : TENANTS[tenant].owner) : null,
    escalation_level: status === 'open' ? 1 : null,
    next_escalation_at: status === 'open' && sev !== 'info' && sev !== 'low' ? ahead(2) : null,
    escalation_policy_id: uid(9, tenant === 'lakshmi' ? 1 : 2),
    unverified: false,
    ...rest,
  };
}

export const THREAD_L1 = uid(8, 1);
export const THREAD_K1 = uid(8, 2);

export function seedAlerts(): Alert[] {
  ALERT_EXTRA.clear();
  const L = 'lakshmi' as const;
  const K = 'kaveri' as const;
  const c1 = camByName(SITE_ID, 'Counter 1 overhead');
  const c2 = camByName(SITE_ID, 'Counter 2 overhead');
  const ent = camByName(SITE_ID, 'Main entrance');
  const bill = camByName(SITE_ID, 'Billing desk');
  const locker = camByName(SITE2_ID, 'Locker');
  const back = camByName(SITE2_ID, 'Back office');
  const myEnt = camByName(SITE2_ID, 'Entrance');
  const strong = camByName(SITE3_ID, 'Strong room');
  const dock3 = camByName(KSITE1, 'Dock 3');
  const gate = camByName(KSITE1, 'Main gate ANPR');
  const dock1 = camByName(KSITE1, 'Dock 1');
  const dockA = camByName(KSITE2, 'Dock A');
  const yardS = camByName(KSITE2, 'Yard south');

  const list: Alert[] = [
    mk(1, L, c1, 'jewellery.counter.customer_alone_with_tray', 'critical', 'open', 4, 'Customer alone with open tray', 'திறந்த தட்டுடன் வாடிக்கையாளர் தனியாக', 'Tray present, customer side occupied and staff zone empty for 45 s', { score: 0.91, thread_id: THREAD_L1 }),
    mk(2, L, c2, 'jewellery.counter.tray_out_too_long', 'high', 'open', 7, 'Tray out for 14 min at Counter 2', 'கவுண்டர் 2-இல் தட்டு 14 நிமிடங்களாக வெளியே', 'Tray visible on counter, no staff in staff zone', { score: 0.86, escalation_level: 2, next_escalation_at: ahead(2), thread_id: THREAD_L1 }),
    mk(3, L, ent, 'jewellery.security.covered_face_entry', 'high', 'open', 12, 'Masked person at main entrance', 'முதன்மை நுழைவாயிலில் முகமூடி அணிந்த நபர்', 'All verifiers timed out; raised because severity is high', { unverified: true, verification_status: 'unverified' }),
    mk(4, L, c1, 'jewellery.counter.unattended', 'medium', 'open', 18, 'Counter 1 unattended for 7 min', 'கவுண்டர் 1 7 நிமிடங்களாக கவனிப்பின்றி', 'Staff zone empty while the customer side is occupied', { score: 0.82, thread_id: THREAD_L1 }),
    mk(5, L, bill, 'jewellery.staff.phone_use', 'low', 'open', 25, 'Phone use at counter for 3 min', 'கவுண்டரில் 3 நிமிடம் கைப்பேசி பயன்பாடு', 'Handheld device visible in the staff zone', { score: 0.78 }),
    mk(6, L, locker, 'platform.health.camera_tamper', 'high', 'acknowledged', 68, 'Locker camera view blocked', 'லாக்கர் கேமரா காட்சி மறைக்கப்பட்டது', 'Brightness dropped 92%; view may be covered', { score: 0.94 }),
    mk(7, L, back, 'platform.health.camera_offline', 'medium', 'acknowledged', 130, 'Back office camera offline', 'பின் அலுவலக கேமரா இணைப்பில் இல்லை', 'No frames for 9 min (DVR channel down)', { score: null, verification_status: 'skipped' }),
    mk(8, L, myEnt, 'jewellery.security.after_hours_intrusion', 'critical', 'real_incident', 60 * 21, 'Person detected after hours', 'வேலை நேரத்திற்குப் பின் நபர் கண்டறியப்பட்டார்', 'Person present outside configured business hours', { score: 0.95, legal_hold: true }),
    mk(9, L, strong, 'jewellery.security.safe_opening', 'high', 'false_alarm', 60 * 26, 'Safe opened outside allowed hours', 'அனுமதி நேரத்திற்கு வெளியே பெட்டகம் திறக்கப்பட்டது', 'Door state changed outside the allowed window', { score: 0.71 }),
    mk(101, K, dock3, 'logistics.safety.fire_smoke', 'critical', 'open', 4, 'Smoke detected near Dock 3', 'டாக் 3 அருகில் புகை கண்டறியப்பட்டது', 'Smoke plume confirmed across 6 frames', { score: 0.93, thread_id: THREAD_K1 }),
    mk(102, K, gate, 'logistics.gate.detention_exceeded', 'high', 'open', 19, 'Truck TN38BZ9902 detained over 4 h', 'லாரி TN38BZ9902 4 மணி நேரத்திற்கு மேல்', 'Entry seen 4 h 12 min ago, no exit recorded', { score: 0.97 }),
    mk(103, K, dock1, 'logistics.dock.idle_with_truck', 'medium', 'open', 31, 'Dock idle with truck waiting 18 min', 'லாரி 18 நிமிடம் காத்திருக்க டாக் செயலற்று உள்ளது', 'Truck parked at the bay, no loading activity', { score: 0.84, thread_id: THREAD_K1 }),
    mk(104, K, dockA, 'logistics.safety.ppe_missing', 'low', 'open', 44, 'Worker without helmet at Dock A', 'டாக் A-இல் ஹெல்மெட் இல்லாத பணியாளர்', 'Person in dock zone without a detected helmet', { score: 0.8 }),
    mk(105, K, yardS, 'platform.health.camera_offline', 'medium', 'acknowledged', 14, 'Yard south camera offline', 'தெற்கு முற்ற கேமரா இணைப்பில் இல்லை', 'No frames for 14 min (connector unreachable)', { score: null, verification_status: 'skipped' }),
  ];
  // ~7 days of generated history per tenant.
  for (const tenant of [L, K]) {
    const r = rng(tenant === L ? 7 : 11);
    const tpls = tenant === L ? JEWELLERY : LOGISTICS;
    const cams = CAMERAS.filter((c) => SITES.find((s) => s.site_id === c.site_id)?.tenant === tenant && c.status !== 'offline');
    for (let i = 0; i < 26; i++) {
      const tpl = tpls[Math.floor(r() * tpls.length)]!;
      const cand = cams.filter((c) => tpl.kinds.includes(c.kind));
      const cam = cand[Math.floor(r() * cand.length)] ?? cams[0]!;
      const minAgo = 90 + Math.floor(r() * 60 * 24 * 7);
      const roll = r();
      const status: AlertStatus = roll < 0.55 ? 'acknowledged' : roll < 0.8 ? 'false_alarm' : roll < 0.9 ? 'resolved' : 'real_incident';
      list.push(mk(200 + i + (tenant === K ? 100 : 0), tenant, cam, tpl.rule, tpl.sev, status, minAgo, tpl.en, tpl.ta, tpl.reason, { score: Math.round((0.7 + r() * 0.28) * 100) / 100 }));
    }
  }
  return list;
}

/* ------------------------------------------------------------------ threads (BL-06) */
export function seedThreads(alerts: Alert[]) {
  const t = (id: string, tenant: TenantKey, site: string, family: string, en: string, ta: string, ids: string[], wa: number) => {
    const rows = alerts.filter((a) => ids.includes(a.alert_id));
    const sev = rows.reduce<Severity>((m, a) => (rank(a.severity) > rank(m) ? a.severity : m), 'info');
    const open = rows.some((a) => a.status === 'open');
    const times = rows.map((a) => a.created_at).sort();
    return { id, tenant, site_id: site, severity: sev, status: open ? 'open' : 'acknowledged', rule_family: family, alert_count: rows.length, alert_ids: ids, first_alert_at: times[0] ?? ago(0), last_alert_at: times[times.length - 1] ?? ago(0), acknowledged_at: open ? null : ago(1), acknowledged_by: null, whatsapp_messages: wa, title: { en, ta } };
  };
  return [
    t(THREAD_L1, 'lakshmi', SITE_ID, 'jewellery.counter', 'Counter incident at T. Nagar', 'தி. நகர் கவுண்டர் சம்பவம்', [uid(1, 4), uid(1, 2), uid(1, 1)], 3),
    t(THREAD_K1, 'kaveri', KSITE1, 'logistics.dock', 'Dock 3 smoke and idle bay', 'டாக் 3 புகை மற்றும் செயலற்ற இடம்', [uid(2, 103), uid(2, 101)], 2),
  ];
}
export const rank = (s: Severity) => ({ critical: 4, high: 3, medium: 2, low: 1, info: 0 })[s];

/* ------------------------------------------------------------------ people / escalation */
export const PEOPLE: Record<TenantKey, { id: string; name: string; role: string; last4: string }[]> = {
  lakshmi: [
    { id: 'u-ln', name: 'Lakshmi Narayanan', role: 'tenant_owner', last4: '4321' },
    { id: 'u-sm', name: 'Senthil M', role: 'site_manager', last4: '9876' },
    { id: 'u-pv', name: 'Priya V', role: 'tenant_admin', last4: '5544' },
    { id: 'u-desk', name: 'WatchMAN support desk', role: 'support', last4: '' },
  ],
  kaveri: [
    { id: 'u-ak', name: 'Arun Kumar', role: 'tenant_owner', last4: '1111' },
    { id: 'u-dr', name: 'Divya R', role: 'site_manager', last4: '2468' },
    { id: 'u-kb', name: 'Karthik B', role: 'tenant_admin', last4: '1357' },
    { id: 'u-desk', name: 'WatchMAN support desk', role: 'support', last4: '' },
  ],
};

export function escalationPolicy(tenant: TenantKey) {
  const p = PEOPLE[tenant];
  return {
    id: uid(9, tenant === 'lakshmi' ? 1 : 2),
    name: 'Default',
    is_default: true,
    min_severity: 'medium',
    levels: [
      { level: 1, after_s: 0, channels: ['whatsapp', 'push'], recipients: [p[0]!, p[1]!].map((x) => ({ user_id: x.id, name: x.name, role: x.role, phone_last4: x.last4 })) },
      { level: 2, after_s: 120, channels: ['whatsapp', 'voice'], recipients: [{ user_id: p[2]!.id, name: p[2]!.name, role: p[2]!.role, phone_last4: p[2]!.last4 }] },
      { level: 3, after_s: 300, channels: ['voice'], recipients: [{ user_id: 'u-desk', name: p[3]!.name, role: 'support', phone_last4: null }] },
    ],
  };
}

export function deliveriesFor(a: Alert) {
  const tenant = tenantOf(a.tenant_id);
  const p = PEOPLE[tenant];
  const at = (m: number) => new Date(Date.parse(a.created_at) + m * 60_000).toISOString();
  const rows = [
    { id: 1, alert_id: a.alert_id, recipient_user_id: p[0]!.id, recipient_name: p[0]!.name, channel: 'whatsapp', status: a.status === 'open' ? 'read' : 'read', escalation_level: 1, at: at(0.2) },
    { id: 2, alert_id: a.alert_id, recipient_user_id: p[1]!.id, recipient_name: p[1]!.name, channel: 'whatsapp', status: 'delivered', escalation_level: 1, at: at(0.2) },
  ];
  if ((a.escalation_level ?? 1) >= 2 || a.status === 'escalated') {
    rows.push({ id: 3, alert_id: a.alert_id, recipient_user_id: p[2]!.id, recipient_name: p[2]!.name, channel: 'whatsapp', status: 'delivered', escalation_level: 2, at: at(2) });
    rows.push({ id: 4, alert_id: a.alert_id, recipient_user_id: p[2]!.id, recipient_name: p[2]!.name, channel: 'voice', status: 'no_answer', escalation_level: 2, at: at(2.5) });
  }
  return rows;
}

/* ------------------------------------------------------------------ health */
export function siteHealth(siteId: string): SiteHealth {
  const site = SITES.find((s) => s.site_id === siteId) ?? SITES[0]!;
  const cams = CAMERAS.filter((c) => c.site_id === site.site_id);
  const bad = cams.filter((c) => c.status !== 'online');
  return {
    site_id: site.site_id,
    name: site.name,
    status: bad.some((c) => c.status === 'offline') ? 'degraded' : bad.length ? 'degraded' : 'healthy',
    cameras_total: cams.length,
    cameras_online: cams.filter((c) => c.status === 'online').length,
    last_heartbeat_at: ago(0),
    upload_mbps: site.site_id === SITE3_ID ? 2.1 : 8.4,
    issues: bad.map((c) => ({ code: c.status === 'offline' ? 'camera_offline' : c.status === 'tampered' ? 'camera_tamper' : 'bandwidth_low', message: { en: `${c.name}: ${c.reason ?? c.status}` }, camera_id: c.id, since: ago(9) })),
  };
}

export function recorderHealth(recorderId: string) {
  const idx = Number(recorderId.slice(-2)) - 1;
  const site = SITES[idx] ?? SITES[0]!;
  const cams = CAMERAS.filter((c) => c.site_id === site.site_id);
  const isMyl = site.site_id === SITE2_ID;
  const isAnn = site.site_id === SITE3_ID;
  return {
    recorder_id: recorderId,
    status: isMyl ? 'critical' : isAnn ? 'warning' : 'ok',
    brand_family: site.tenant === 'kaveri' ? 'dahua' : 'hikvision',
    checked_at: ago(3),
    clock_drift_s: isAnn ? 184 : 2,
    hdds: [
      { slot: 1, status: isMyl ? 'error' : 'ok', capacity_gb: 2000, free_gb: isMyl ? 0 : 640 },
      ...(site.tenant === 'kaveri' ? [{ slot: 2, status: 'ok' as const, capacity_gb: 4000, free_gb: 1810 }] : []),
    ],
    channels: cams.map((c) => ({ channel: c.ch, camera_id: c.id, recording: !(isMyl && c.status !== 'online'), coverage_pct_24h: c.status === 'offline' ? 71.4 : c.status === 'tampered' ? 88.2 : 99.6, gaps: c.status === 'offline' ? [{ start: ago(9), end: ago(0) }] : [] })),
    issues: [
      ...(isMyl ? [{ code: 'hdd_error' as const, severity: 'critical' as const, since: ago(55), fix: { en: 'Hard disk 1 reports read errors. Recording on 2 channels has stopped. A technician ticket was opened; keep the DVR powered and do not format the disk.', ta: 'ஹார்ட் டிஸ்க் 1 வாசிப்புப் பிழைகளைக் காட்டுகிறது. 2 சேனல்களில் பதிவு நின்றுவிட்டது. தொழில்நுட்பவியலாளர் டிக்கெட் திறக்கப்பட்டது; DVR-ஐ இயக்கத்தில் வைத்திருங்கள், டிஸ்கை ஃபார்மேட் செய்ய வேண்டாம்.' }, ticket_id: 'T-2291' }] : []),
      ...(isMyl ? [{ code: 'recording_stopped' as const, severity: 'high' as const, since: ago(55), fix: { en: 'Back office and Locker are not being recorded on the DVR. WatchMAN escrow is still keeping keyframes off-site.', ta: 'பின் அலுவலகம் மற்றும் லாக்கர் DVR-இல் பதிவு செய்யப்படவில்லை. WatchMAN எஸ்க்ரோ இன்னும் முக்கிய பிரேம்களை வெளியே சேமிக்கிறது.' }, ticket_id: 'T-2291' }] : []),
      ...(isAnn ? [{ code: 'clock_drift' as const, severity: 'medium' as const, since: ago(60 * 26), fix: { en: 'DVR clock is 3 min 4 s fast. Turn on NTP in the DVR (Menu → System → Time) so footage times hold up as evidence.', ta: 'DVR கடிகாரம் 3 நிமி 4 வி முன்னால் உள்ளது. காட்சிகளின் நேரம் சான்றாக ஏற்கப்பட DVR-இல் NTP-ஐ இயக்கவும் (மெனு → சிஸ்டம் → நேரம்).' }, ticket_id: null }] : []),
    ],
  };
}

export function escrowStatus(tenant: TenantKey) {
  return {
    items: SITES.filter((s) => s.tenant === tenant).map((s, i) => {
      const cams = CAMERAS.filter((c) => c.site_id === s.site_id);
      const myl = s.site_id === SITE2_ID;
      return {
        site_id: s.site_id,
        site_name: s.name,
        status: myl ? 'degraded' : i === 2 ? 'disabled' : 'ok',
        armed: i !== 2,
        buffer_hours: 72,
        cameras_escrowed: i === 2 ? 0 : myl ? cams.length - 1 : cams.length,
        cameras_total: cams.length,
        objects_24h: i === 2 ? 0 : 1240 + i * 311,
        bytes_month: i === 2 ? 0 : 41_200_000_000 + i * 9_000_000_000,
        cost_month_paise: i === 2 ? 0 : 38_500 + i * 9_000,
        last_keyframe_at: i === 2 ? null : ago(0),
        recorder_online: !myl,
      };
    }),
  };
}

export function cameraQuality(tenant: TenantKey) {
  const r = rng(tenant === 'lakshmi' ? 3 : 5);
  return {
    checked_at: ago(60 * 7),
    cameras: CAMERAS.filter((c) => SITES.find((s) => s.site_id === c.site_id)?.tenant === tenant).map((c, i) => {
      const special = i === 3 ? 'ir' : i === 13 ? 'blur' : i === 20 ? 'cobweb' : i === 11 ? 'dark' : null;
      const score = special ? 38 + Math.round(r() * 18) : 78 + Math.round(r() * 20);
      return {
        camera_id: c.id,
        site_id: c.site_id,
        name: c.name,
        status: special ? 'poor' : score < 84 ? 'fair' : 'good',
        score,
        previous_score: special ? score + 31 : score + Math.round(r() * 4 - 2),
        sharpness: special === 'blur' ? 0.21 : 0.8,
        exposure: special === 'dark' ? 0.12 : 0.55,
        noise: 0.1,
        ir_ok: special !== 'ir',
        blobs: special === 'cobweb' ? 3 : 0,
        issues: special === 'ir' ? ['ir_failed'] : special === 'blur' ? ['out_of_focus'] : special === 'cobweb' ? ['cobweb', 'near_lens_blob'] : special === 'dark' ? ['low_light'] : [],
        snapshot_url: `${MEDIA}/snapshots/${c.id}.jpg`,
        ticket_id: special ? `T-23${10 + i}` : null,
      };
    }),
  };
}

export function bandwidth(siteId: string) {
  const r = rng(siteId.charCodeAt(siteId.length - 1));
  const low = siteId === SITE3_ID;
  return {
    site_id: siteId,
    mode: low ? 'saver' : 'normal',
    month_used_gb: low ? 61.2 : 34.8,
    month_projected_gb: low ? 96 : 52,
    month_cap_gb: low ? 100 : null,
    uplink_kbps_now: low ? 1800 : 5400,
    uplink_mbps_capacity: low ? 2.1 : 8.4,
    daily: Array.from({ length: 14 }, (_, i) => ({ date: new Date(NOW - (13 - i) * 86_400_000).toISOString().slice(0, 10), gb: Math.round((low ? 3 : 1.6) * (0.7 + r() * 0.6) * 10) / 10 })),
    last_speed_test: { at: ago(60 * 24 * 3), up_mbps: low ? 2.1 : 8.4, down_mbps: low ? 18 : 48, recommended_mode: low ? 'saver' : 'normal' },
  };
}

/* ------------------------------------------------------------------ reports */
export function dailySummary(siteId: string | null, tenant: TenantKey = 'lakshmi'): DailySummary {
  const l = tenant === 'lakshmi';
  return {
    site_id: siteId,
    date: new Date(NOW).toISOString().slice(0, 10),
    text: l
      ? {
          en: 'Quiet morning overall. 29 alerts in 24 h (7 critical, 13 high), mostly counter discipline at T. Nagar between 18:00 and 21:00. Median response 83 s, 2 s faster than yesterday. The Mylapore Locker camera is still blocked and Back office has been offline since 10:21 — a technician visit is booked for 16:00.',
          ta: 'காலை பொதுவாக அமைதியாக இருந்தது. 24 மணி நேரத்தில் 29 எச்சரிக்கைகள் (7 மிக முக்கியம், 13 அதிகம்), பெரும்பாலும் மாலை 6 முதல் 9 வரை தி. நகர் கவுண்டர் ஒழுங்கு பற்றியவை. சராசரி பதில் நேரம் 83 வினாடிகள், நேற்றை விட 2 வினாடி வேகம். மயிலாப்பூர் லாக்கர் கேமரா இன்னும் மறைக்கப்பட்டுள்ளது, பின் அலுவலக கேமரா 10:21 முதல் இணைப்பில் இல்லை — மாலை 4 மணிக்கு தொழில்நுட்பவியலாளர் வருகை பதிவு செய்யப்பட்டுள்ளது.',
        }
      : {
          en: 'Busy dock day. 22 alerts in 24 h, one critical smoke alert at Peelamedu Dock 3 (verified, fire team called). 3 trucks exceeded the 4 h detention limit. Yard south at Tiruppur has been offline for 14 min.',
          ta: 'டாக்கில் பரபரப்பான நாள். 24 மணி நேரத்தில் 22 எச்சரிக்கைகள், பீளமேடு டாக் 3-இல் ஒரு மிக முக்கிய புகை எச்சரிக்கை (சரிபார்க்கப்பட்டது, தீயணைப்புக் குழு அழைக்கப்பட்டது). 3 லாரிகள் 4 மணி நேர வரம்பைக் கடந்தன. திருப்பூர் தெற்கு முற்ற கேமரா 14 நிமிடங்களாக இணைப்பில் இல்லை.',
        },
    stats: { alerts_total: l ? 29 : 22, critical: l ? 7 : 1, acknowledged: l ? 24 : 18, false_alarms: l ? 4 : 3, camera_uptime_pct: l ? 97.8 : 96.1 },
    highlights: [
      { alert_id: uid(l ? 1 : 2, l ? 1 : 101), title: l ? { en: 'Customer alone with open tray', ta: 'திறந்த தட்டுடன் வாடிக்கையாளர் தனியாக' } : { en: 'Smoke detected near Dock 3', ta: 'டாக் 3 அருகில் புகை கண்டறியப்பட்டது' }, at: ago(4), severity: 'critical' },
      { alert_id: uid(l ? 1 : 2, l ? 2 : 102), title: l ? { en: 'Tray out for 14 min at Counter 2', ta: 'கவுண்டர் 2-இல் தட்டு 14 நிமிடங்களாக வெளியே' } : { en: 'Truck TN38BZ9902 detained over 4 h', ta: 'லாரி TN38BZ9902 4 மணி நேரத்திற்கு மேல்' }, at: ago(7), severity: 'high' },
    ],
    alerts: { by_severity: l ? { critical: 7, high: 13, medium: 6, low: 3 } : { critical: 1, high: 6, medium: 9, low: 6 }, by_rule: {}, false_alarm_rate: l ? 0.14 : 0.13, median_ack_seconds: l ? 83 : 112, total: l ? 29 : 22 },
    footfall: l ? { in: 95, out: 88 } : null,
    vehicles: l ? null : { total: 46, unexpected: 2, avg_dwell_seconds: 7_920 },
  };
}

export function timeseries(alerts: Alert[], from: number, to: number, bucket: 'hour' | 'day') {
  const step = bucket === 'hour' ? 3_600_000 : 86_400_000;
  const n = Math.max(1, Math.round((to - from) / step));
  const r = rng(from % 997);
  const buckets = Array.from({ length: n }, (_, i) => {
    const start = from + i * step;
    const real = alerts.filter((a) => {
      const t = Date.parse(a.created_at);
      return t >= start && t < start + step;
    });
    const counts: Record<string, number> = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
    real.forEach((a) => (counts[a.severity] = (counts[a.severity] ?? 0) + 1));
    // pad with plausible background volume so charts look like a real shop
    if (bucket === 'hour') {
      const h = new Date(start + 330 * 60_000).getUTCHours();
      const busy = h >= 10 && h <= 21 ? 1 : 0.2;
      counts.medium! += r() < 0.45 * busy ? 1 : 0;
      counts.low! += r() < 0.35 * busy ? 1 : 0;
      counts.high! += r() < 0.18 * busy ? 1 : 0;
    }
    const total = Object.values(counts).reduce((s, v) => s + v, 0);
    return { start: new Date(start).toISOString(), total, counts, acknowledged: Math.max(0, total - 1), false_alarms: total > 2 ? 1 : 0, median_ack_seconds: 60 + Math.round(r() * 60) };
  });
  const totals = buckets.reduce(
    (acc, b) => {
      acc.total += b.total;
      for (const [k, v] of Object.entries(b.counts)) acc.counts[k] = (acc.counts[k] ?? 0) + v;
      acc.acknowledged += b.acknowledged;
      acc.false_alarms += b.false_alarms;
      return acc;
    },
    { total: 0, counts: {} as Record<string, number>, acknowledged: 0, false_alarms: 0, median_ack_seconds: 83 },
  );
  return { bucket, buckets, totals, from: new Date(from).toISOString(), to: new Date(to).toISOString(), group_by: 'severity', groups: [], tenant_id: TENANT_ID, timezone: 'Asia/Kolkata' };
}

/* ------------------------------------------------------------------ clips / evidence / shares */
export function seedClips(alerts: Alert[]) {
  return alerts
    .filter((a) => a.clip_id)
    .slice(0, 24)
    .map((a, i) => ({
      clip_id: a.clip_id!,
      camera_id: a.camera_id,
      site_id: a.site_id,
      event_id: a.event_id,
      status: i === 5 ? 'pending' : 'ready',
      duration_s: 30,
      from_ts: new Date(Date.parse(a.created_at) - 30_000).toISOString(),
      to_ts: new Date(Date.parse(a.created_at) + 60_000).toISOString(),
      created_at: a.created_at,
      expires_at: new Date(Date.parse(a.created_at) + 30 * 86_400_000).toISOString(),
      sha256: a.clip_sha256,
      size_bytes: 4_200_000 + i * 51_000,
      legal_hold: !!a.legal_hold,
      reason: a.title.en,
      quality: 'main',
      tenant: tenantOf(a.tenant_id),
    }));
}

export function seedEvidence() {
  return [
    { pack_id: uid(10, 1), tenant: 'lakshmi' as TenantKey, title: 'Mylapore after-hours entry', case_ref: 'FIR 412/2026 · R-1 Mylapore PS', status: 'sealed', clip_ids: [uid(7, 8)], event_ids: [uid(3, 8)], legal_hold: true, manifest_sha256: 'b3a9e5f7c2d1084e6f9a3b5c7d9e1f20a4c6e8b0d2f4a6c8e0b2d4f6a8c0e2b4', sealed_at: ago(60 * 19), created_at: ago(60 * 20) },
    { pack_id: uid(10, 2), tenant: 'kaveri' as TenantKey, title: 'Dock 3 smoke — insurance claim', case_ref: 'Claim NIA/CBE/88213', status: 'building', clip_ids: [uid(7, 601)], event_ids: [uid(4, 101)], legal_hold: false, manifest_sha256: null, sealed_at: null, created_at: ago(2) },
  ];
}

/* ------------------------------------------------------------------ technician */
export function seedJobs(): Job[] {
  return [
    { job_id: 'job-1', kind: 'install', status: 'in_progress', site_id: SITE3_ID, site_name: 'Anna Nagar Showroom', tenant_name: 'Lakshmi Jewellers', address: '2nd Avenue, Anna Nagar, Chennai 600040', contact_name: 'Priya V', contact_phone_last4: '5544', scheduled_for: ago(-30), notes: 'Install connector + commission 4 cameras. Diamond counter on a weak uplink: check saver mode.', vertical: 'jewellery', latitude: 13.085, longitude: 80.2101, priority: 'urgent', cameras_planned: 4, distance_km: 3.2 },
    { job_id: 'job-2', kind: 'survey', status: 'assigned', site_id: 'site-new-1', site_name: 'Velachery Showroom (new)', tenant_name: 'Lakshmi Jewellers', address: '100 Feet Road, Velachery, Chennai 600042', contact_name: 'Senthil M', contact_phone_last4: '9876', scheduled_for: ahead(150), notes: 'Pre-sales survey: DVR model, upload speed, 8 camera positions.', vertical: 'jewellery', latitude: 12.9791, longitude: 80.2183, priority: 'normal', cameras_planned: 8, distance_km: 11.8 },
    { job_id: 'job-3', kind: 'maintenance', status: 'assigned', site_id: SITE2_ID, site_name: 'Mylapore Branch', tenant_name: 'Lakshmi Jewellers', address: 'Luz Church Road, Mylapore, Chennai 600004', contact_name: 'Lakshmi Narayanan', contact_phone_last4: '4321', scheduled_for: ahead(60 * 5), notes: 'HDD 1 errors (ticket T-2291). Locker camera blocked. Bring a 2 TB surveillance disk.', vertical: 'jewellery', latitude: 13.0339, longitude: 80.2687, priority: 'urgent', cameras_planned: 4, distance_km: 6.4 },
    { job_id: 'job-4', kind: 'install', status: 'assigned', site_id: KSITE3, site_name: 'Hosur Hub', tenant_name: 'Kaveri Logistics', address: 'SIPCOT Phase II, Hosur 635109', contact_name: 'Divya R', contact_phone_last4: '2468', scheduled_for: ahead(60 * 26), notes: 'Gate ANPR camera height check (BL-36).', vertical: 'logistics', latitude: 12.7409, longitude: 77.8253, priority: 'normal', cameras_planned: 3, distance_km: 312 },
    { job_id: 'job-5', kind: 'survey', status: 'completed', site_id: SITE_ID, site_name: 'T. Nagar Showroom', tenant_name: 'Lakshmi Jewellers', address: 'Usman Road, T. Nagar, Chennai 600017', contact_name: 'Lakshmi Narayanan', contact_phone_last4: '4321', scheduled_for: ago(60 * 24 * 6), notes: '', vertical: 'jewellery', latitude: 13.0418, longitude: 80.2341, priority: 'normal', cameras_planned: 8, distance_km: 4.1 },
  ];
}

export const PARTS = [
  { sku: 'WM-CONN-01', name: 'WatchMAN connector (GL.iNet MT300N)', unit: 'pc' },
  { sku: 'HDD-2TB-SV', name: '2 TB surveillance HDD', unit: 'pc' },
  { sku: 'CAT6-M', name: 'CAT6 cable', unit: 'm' },
  { sku: 'BNC-PR', name: 'BNC connector pair', unit: 'pair' },
  { sku: 'PSU-12V2A', name: '12 V 2 A camera adapter', unit: 'pc' },
  { sku: 'PANIC-WL', name: 'Wireless panic button', unit: 'pc' },
  { sku: 'MOUNT-JB', name: 'Junction box + wall mount', unit: 'pc' },
];
