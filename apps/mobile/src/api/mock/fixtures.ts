/** Deterministic fixtures for mock mode (EXPO_PUBLIC_WM_MOCK=1) and tests. */
import type { Alert, Camera, DailySummary, Job, Me, Role, SiteHealth } from '../types';

export const TENANT_ID = '0193a000-0000-7000-8000-000000000001';
export const SITE_ID = '0193a000-0000-7000-8000-0000000000a1';
export const SITE2_ID = '0193a000-0000-7000-8000-0000000000a2';
export const MEDIA = 'https://media.watchman.test';

export function mockMe(role: Role): Me {
  const perms: Record<string, string[]> = {
    tenant_owner: ['alerts:read', 'alerts:ack', 'emergency:panic', 'emergency:mute', 'emergency:pause', 'emergency:lockdown', 'cameras:read', 'assistant:use'],
    tenant_admin: ['alerts:read', 'alerts:ack', 'emergency:panic', 'emergency:mute', 'emergency:pause', 'cameras:read', 'assistant:use'],
    site_manager: ['alerts:read', 'alerts:ack', 'emergency:panic', 'emergency:mute', 'cameras:read', 'assistant:use'],
    viewer: ['alerts:read', 'cameras:read', 'emergency:panic'],
    technician: ['jobs:read', 'surveys:write', 'dvr:test'],
  };
  return {
    user_id: `0193a000-0000-7000-8000-00000000u${role.length}`,
    tenant_id: role === 'technician' ? null : TENANT_ID,
    display_name: role === 'technician' ? 'Murugan (Technician)' : 'Lakshmi Jewellers',
    phone_last4: '4321',
    locale: 'en',
    roles: [role],
    permissions: perms[role] ?? [],
    tenants: role === 'technician' ? [] : [{ tenant_id: TENANT_ID, name: 'Lakshmi Jewellers', vertical: 'jewellery' }],
    sites:
      role === 'technician'
        ? []
        : [
            { site_id: SITE_ID, name: 'T. Nagar Showroom', timezone: 'Asia/Kolkata' },
            { site_id: SITE2_ID, name: 'Mylapore Branch', timezone: 'Asia/Kolkata' },
          ],
  };
}

const base = Date.parse('2026-12-01T10:30:00.000Z');
const iso = (minutesAgo: number) => new Date(base - minutesAgo * 60_000).toISOString();

export function seedAlerts(): Alert[] {
  return [
    {
      alert_id: '0193a001-0000-7000-8000-000000000001',
      event_id: '0193a001-0000-7000-8000-0000000000e1',
      tenant_id: TENANT_ID,
      site_id: SITE_ID,
      site_name: 'T. Nagar Showroom',
      camera_id: 'cam-1',
      camera_name: 'Counter 2 overhead',
      rule_id: 'jewellery.counter.customer_alone_with_tray',
      severity: 'critical',
      status: 'open',
      title: { en: 'Customer alone with open tray', ta: 'திறந்த தட்டுடன் வாடிக்கையாளர் தனியாக' },
      body: {
        en: 'Counter 2: tray open and staff zone empty for 45 s.',
        ta: 'கவுண்டர் 2: தட்டு திறந்துள்ளது, 45 வினாடிகளாக ஊழியர் இல்லை.',
      },
      snapshot_url: `${MEDIA}/snapshots/a1.jpg`,
      clip_url: `${MEDIA}/clips/a1.mp4`,
      clip_status: 'ok',
      clip_sha256: '9f2c4e0d1b7a5c3e8f6a2b4d0c9e7f1a3b5d7c9e1f2a4b6c8d0e2f4a6b8c0d2e',
      verification_status: 'verified',
      created_at: iso(3),
      acked_by_name: null,
      acked_at: null,
    },
    {
      alert_id: '0193a001-0000-7000-8000-000000000002',
      event_id: '0193a001-0000-7000-8000-0000000000e2',
      tenant_id: TENANT_ID,
      site_id: SITE_ID,
      site_name: 'T. Nagar Showroom',
      camera_id: 'cam-3',
      camera_name: 'Entrance',
      rule_id: 'jewellery.security.helmet_at_entry',
      severity: 'high',
      status: 'open',
      title: { en: 'Helmet worn at entry', ta: 'நுழைவாயிலில் தலைக்கவசம் அணிந்தவர்' },
      body: { en: 'A person entered wearing a helmet.', ta: 'ஒருவர் தலைக்கவசம் அணிந்து நுழைந்தார்.' },
      snapshot_url: `${MEDIA}/snapshots/a2.jpg`,
      clip_url: null,
      clip_status: 'pending',
      verification_status: 'unverified',
      created_at: iso(25),
    },
    {
      alert_id: '0193a001-0000-7000-8000-000000000003',
      tenant_id: TENANT_ID,
      site_id: SITE2_ID,
      site_name: 'Mylapore Branch',
      camera_id: 'cam-7',
      camera_name: 'Safe room',
      rule_id: 'platform.health.camera_tamper',
      severity: 'medium',
      status: 'acknowledged',
      title: { en: 'Camera view blocked', ta: 'கேமரா காட்சி மறைக்கப்பட்டது' },
      body: { en: 'Safe room camera looks covered.', ta: 'பாதுகாப்பு அறை கேமரா மூடப்பட்டதாகத் தெரிகிறது.' },
      snapshot_url: null,
      // gateway rows carry only the storage key; the app asks for a signed URL (GET /alerts/{id}/snapshot-url)
      snapshot_key: 'tenant-1/site-1/cam-7/2026/12/01/a3.jpg',
      clip_url: null,
      created_at: iso(180),
      acked_by_name: 'Ravi',
      acked_at: iso(170),
    },
  ];
}

export function seedCameras(): Camera[] {
  return [
    { camera_id: 'cam-1', site_id: SITE_ID, name: 'Counter 2 overhead', status: 'online', last_frame_at: iso(0), fps_in: 4, analysed: true },
    { camera_id: 'cam-2', site_id: SITE_ID, name: 'Counter 1', status: 'online', last_frame_at: iso(0), fps_in: 4, analysed: true },
    { camera_id: 'cam-3', site_id: SITE_ID, name: 'Entrance', status: 'degraded', reason: 'low_bandwidth', last_frame_at: iso(1), fps_in: 1, analysed: true },
    { camera_id: 'cam-7', site_id: SITE2_ID, name: 'Safe room', status: 'tampered', reason: 'view_covered', last_frame_at: iso(2), fps_in: 3, analysed: true },
    { camera_id: 'cam-8', site_id: SITE2_ID, name: 'Back door', status: 'offline', reason: 'unreachable', last_frame_at: iso(42), fps_in: 0, analysed: true },
  ];
}

export function siteHealth(siteId: string): SiteHealth {
  const cams = seedCameras().filter((c) => c.site_id === siteId);
  const online = cams.filter((c) => c.status === 'online' || c.status === 'degraded').length;
  return {
    site_id: siteId,
    name: siteId === SITE_ID ? 'T. Nagar Showroom' : 'Mylapore Branch',
    status: online === cams.length ? 'healthy' : online === 0 ? 'offline' : 'degraded',
    cameras_total: cams.length,
    cameras_online: online,
    last_heartbeat_at: iso(0),
    upload_mbps: siteId === SITE_ID ? 6.2 : 2.1,
    issues: cams
      .filter((c) => c.status !== 'online')
      .map((c) => ({
        code: `camera_${c.status}`,
        message: { en: `${c.name}: ${c.status}`, ta: `${c.name}: ${c.status}` },
        camera_id: c.camera_id,
        since: c.last_frame_at ?? iso(5),
      })),
  };
}

export function dailySummary(siteId: string | null): DailySummary {
  return {
    site_id: siteId,
    date: '2026-11-30',
    text: {
      en: 'Quiet day. 7 alerts, 1 critical (acknowledged in 40 s). Footfall 212, peak 6–7 pm. All cameras online except Back door (offline since 9:48 pm).',
      ta: 'அமைதியான நாள். 7 எச்சரிக்கைகள், 1 அவசரம் (40 வினாடிகளில் ஒப்புக்கொள்ளப்பட்டது). வருகை 212, மாலை 6–7 உச்சம். பின் கதவு தவிர அனைத்து கேமராக்களும் இயங்குகின்றன.',
    },
    stats: { alerts_total: 7, critical: 1, acknowledged: 6, false_alarms: 1, camera_uptime_pct: 98.7 },
    highlights: [{ alert_id: '0193a001-0000-7000-8000-000000000001', title: { en: 'Customer alone with open tray', ta: 'திறந்த தட்டுடன் வாடிக்கையாளர் தனியாக' }, at: iso(3) }],
  };
}

export function seedJobs(): Job[] {
  return [
    {
      job_id: '0193a002-0000-7000-8000-000000000001',
      kind: 'survey',
      status: 'assigned',
      site_id: '0193a002-0000-7000-8000-0000000000s1',
      site_name: 'Sri Ganesh Jewellers, Velachery',
      tenant_name: 'Sri Ganesh Jewellers',
      address: '12, 100 Feet Rd, Velachery, Chennai',
      contact_name: 'Mr. Ganesh',
      contact_phone_last4: '7788',
      scheduled_for: iso(-120),
      notes: 'Owner wants counter overhead camera on counter 1.',
      vertical: 'jewellery',
    },
    {
      job_id: '0193a002-0000-7000-8000-000000000002',
      kind: 'install',
      status: 'in_progress',
      site_id: '0193a002-0000-7000-8000-0000000000s2',
      site_name: 'KPR Logistics Yard, Ambattur',
      tenant_name: 'KPR Logistics',
      address: 'Plot 7, SIDCO Estate, Ambattur',
      scheduled_for: iso(-1440),
      vertical: 'logistics',
    },
  ];
}
