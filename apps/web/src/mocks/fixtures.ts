/* Mock fixtures: deterministic demo data used by MSW handlers (NEXT_PUBLIC_WM_MOCK=1) and tests. */
import type * as T from '@/lib/api/types';
import { BUILTIN_ROLE_PERMISSIONS, type BuiltinRole } from '@/lib/rbac/permissions';

export const id = (group: number, n: number) =>
  `00000000-0000-4000-8${String(group).padStart(3, '0')}-${String(n).padStart(12, '0')}`;

export const MOCK_PASSWORD = 'WatchMAN@demo1';
export const MOCK_OTP = '123456';

export interface MockUser {
  id: string;
  email: string;
  phone: string;
  full_name: string;
  role: BuiltinRole;
  tenant_id: string | null;
  dealer_id: string | null;
}

export const TENANT_LAKSHMI = id(1, 1);
export const TENANT_KAVERI = id(1, 2);
export const TENANT_MURUGAN = id(1, 3);
export const TENANT_FREIGHT = id(1, 4);
export const DEALER_SECURETECH = id(2, 1);

export const MOCK_USERS: MockUser[] = [
  { id: id(9, 1), email: 'admin@watchman.in', phone: '+919800000001', full_name: 'Arun Kumar', role: 'super_admin', tenant_id: null, dealer_id: null },
  { id: id(9, 2), email: 'support@watchman.in', phone: '+919800000002', full_name: 'Divya R', role: 'support_agent', tenant_id: null, dealer_id: null },
  { id: id(9, 3), email: 'ops@watchman.in', phone: '+919800000003', full_name: 'Karthik S', role: 'ops_engineer', tenant_id: null, dealer_id: null },
  { id: id(9, 4), email: 'owner@lakshmijewellers.in', phone: '+919876543210', full_name: 'Lakshmi Narayanan', role: 'tenant_owner', tenant_id: TENANT_LAKSHMI, dealer_id: null },
  { id: id(9, 5), email: 'manager@lakshmijewellers.in', phone: '+919876543211', full_name: 'Senthil M', role: 'site_manager', tenant_id: TENANT_LAKSHMI, dealer_id: null },
  { id: id(9, 6), email: 'viewer@lakshmijewellers.in', phone: '+919876543212', full_name: 'Priya V', role: 'viewer', tenant_id: TENANT_LAKSHMI, dealer_id: null },
  { id: id(9, 7), email: 'auditor@lakshmijewellers.in', phone: '+919876543213', full_name: 'Ravi Auditor', role: 'auditor', tenant_id: TENANT_LAKSHMI, dealer_id: null },
  { id: id(9, 8), email: 'owner@kaveri-logistics.in', phone: '+919876543214', full_name: 'Murali Kaveri', role: 'tenant_owner', tenant_id: TENANT_KAVERI, dealer_id: null },
  { id: id(9, 9), email: 'dealer@securetech.in', phone: '+919876543215', full_name: 'Ganesh SecureTech', role: 'dealer_admin', tenant_id: null, dealer_id: DEALER_SECURETECH },
  { id: id(9, 10), email: 'tech@watchman.in', phone: '+919876543216', full_name: 'Bala Technician', role: 'technician', tenant_id: null, dealer_id: null },
];

const minutesAgo = (now: number, m: number) => new Date(now - m * 60_000).toISOString();
const minutesAhead = (now: number, m: number) => new Date(now + m * 60_000).toISOString();

const L = (en: string, ta: string): T.Localized => ({ en, ta });

export const RULE_DEFINITIONS: T.RuleDefinition[] = [
  {
    id: 'jewellery.security.mask_at_entry', pack: 'jewellery.security', vertical: 'jewellery',
    name: L('Helmet / mask at entry', 'நுழைவில் ஹெல்மெட் / முகமூடி'),
    description: L('Covered face detected in the door zone during business hours.', 'வணிக நேரத்தில் கதவுப் பகுதியில் மூடிய முகம் கண்டறியப்பட்டது.'),
    default_severity: 'high', zone_kinds: ['door'], phase: 'v1', requires_verification: true,
    params_schema: { type: 'object', properties: {
      min_confidence: { type: 'number', title: L('Minimum confidence', 'குறைந்தபட்ச நம்பகத்தன்மை'), minimum: 0.3, maximum: 0.99, default: 0.7 },
      dwell_s: { type: 'integer', title: L('Seconds in zone', 'பகுதியில் விநாடிகள்'), minimum: 1, maximum: 60, default: 3, unit: 's' },
    }, required: ['min_confidence'] },
  },
  {
    id: 'jewellery.security.after_hours_intrusion', pack: 'jewellery.security', vertical: 'jewellery',
    name: L('After-hours intrusion', 'வேலை நேரத்திற்குப் பின் ஊடுருவல்'),
    description: L('Person detected in any zone outside configured hours.', 'அமைக்கப்பட்ட நேரத்திற்கு வெளியே ஒருவர் கண்டறியப்பட்டார்.'),
    default_severity: 'critical', zone_kinds: ['counter', 'safe', 'door', 'restricted'], phase: 'v1', requires_verification: true,
    params_schema: { type: 'object', properties: {
      min_persons: { type: 'integer', title: L('Minimum people', 'குறைந்தபட்ச நபர்கள்'), minimum: 1, maximum: 10, default: 1, unit: 'count' },
    } },
  },
  {
    id: 'jewellery.security.safe_opened', pack: 'jewellery.security', vertical: 'jewellery',
    name: L('Safe / locker opening', 'பெட்டகம் / லாக்கர் திறப்பு'),
    description: L('Person in the safe zone with door-state change; alert outside allowed hours.', 'பெட்டகப் பகுதியில் கதவு நிலை மாற்றம்; அனுமதி நேரத்திற்கு வெளியே எச்சரிக்கை.'),
    default_severity: 'high', zone_kinds: ['safe'], phase: 'v1', requires_verification: false,
    params_schema: { type: 'object', properties: {
      log_only_in_hours: { type: 'boolean', title: L('Only log during allowed hours', 'அனுமதி நேரத்தில் பதிவு மட்டும்'), default: true },
    } },
  },
  {
    id: 'jewellery.counter.tray_out_too_long', pack: 'jewellery.counter', vertical: 'jewellery',
    name: L('Tray out too long', 'தட்டு நீண்ட நேரம் வெளியே'),
    description: L('Tray on the counter longer than the configured minutes.', 'அமைக்கப்பட்ட நிமிடங்களுக்கு மேல் தட்டு கவுண்டரில் உள்ளது.'),
    default_severity: 'high', zone_kinds: ['counter'], phase: 'v1', requires_verification: true,
    params_schema: { type: 'object', properties: {
      max_minutes: { type: 'integer', title: L('Maximum minutes', 'அதிகபட்ச நிமிடங்கள்'), minimum: 1, maximum: 120, default: 10, unit: 'min' },
    }, required: ['max_minutes'] },
  },
  {
    id: 'jewellery.counter.customer_alone_with_tray', pack: 'jewellery.counter', vertical: 'jewellery',
    name: L('Customer alone with open tray', 'திறந்த தட்டுடன் வாடிக்கையாளர் தனியாக'),
    description: L('Tray present, customer side occupied and staff zone empty.', 'தட்டு உள்ளது, வாடிக்கையாளர் பக்கம் நிரம்பியுள்ளது, ஊழியர் பகுதி காலியாக உள்ளது.'),
    default_severity: 'critical', zone_kinds: ['counter', 'staff', 'customer'], phase: 'v1', requires_verification: true,
    params_schema: { type: 'object', properties: {
      max_seconds: { type: 'integer', title: L('Seconds alone', 'தனியாக விநாடிகள்'), minimum: 5, maximum: 600, default: 20, unit: 's' },
    } },
  },
  {
    id: 'jewellery.counter.unattended', pack: 'jewellery.counter', vertical: 'jewellery',
    name: L('Counter unattended', 'கவுண்டர் கவனிப்பின்றி'),
    description: L('Staff zone empty during business hours.', 'வணிக நேரத்தில் ஊழியர் பகுதி காலியாக உள்ளது.'),
    default_severity: 'medium', zone_kinds: ['staff'], phase: 'v1', requires_verification: false,
    params_schema: { type: 'object', properties: {
      max_minutes: { type: 'integer', title: L('Maximum minutes', 'அதிகபட்ச நிமிடங்கள்'), minimum: 1, maximum: 60, default: 5, unit: 'min' },
    } },
  },
  {
    id: 'jewellery.staff.phone_use', pack: 'jewellery.staff', vertical: 'jewellery',
    name: L('Phone use at counter', 'கவுண்டரில் கைப்பேசி பயன்பாடு'),
    description: L('Staff using a phone in the staff zone for too long.', 'ஊழியர் பகுதியில் நீண்ட நேரம் கைப்பேசி பயன்பாடு.'),
    default_severity: 'low', zone_kinds: ['staff'], phase: 'v1', requires_verification: false,
    params_schema: { type: 'object', properties: {
      max_seconds: { type: 'integer', title: L('Seconds', 'விநாடிகள்'), minimum: 10, maximum: 900, default: 60, unit: 's' },
    } },
  },
  {
    id: 'jewellery.sales.footfall', pack: 'jewellery.sales', vertical: 'jewellery',
    name: L('Footfall counting', 'வருகை எண்ணிக்கை'),
    description: L('Line-crossing count at the door, by hour.', 'கதவில் கோடு கடக்கும் எண்ணிக்கை, மணிநேர வாரியாக.'),
    default_severity: 'info', zone_kinds: ['door'], phase: 'v1', requires_verification: false,
    params_schema: { type: 'object', properties: {
      direction: { type: 'string', title: L('Entry direction', 'நுழைவு திசை'), default: 'up', enum: ['up', 'down', 'left', 'right'] },
    } },
  },
  {
    id: 'logistics.gate.anpr', pack: 'logistics.gate', vertical: 'logistics',
    name: L('Number-plate gate ledger', 'எண் பலகை வாயில் பதிவேடு'),
    description: L('Reads Indian plates at the gate and pairs entry/exit.', 'வாயிலில் இந்திய எண் பலகைகளைப் படித்து நுழைவு/வெளியேற்றத்தை இணைக்கிறது.'),
    default_severity: 'info', zone_kinds: ['gate'], phase: 'v1', requires_verification: false,
    params_schema: { type: 'object', properties: {
      flag_unknown: { type: 'boolean', title: L('Flag trucks not in ERP / e-way bill', 'ERP / இ-வே பில்லில் இல்லாத லாரிகளைக் குறி'), default: true },
      min_ocr_confidence: { type: 'number', title: L('Minimum OCR confidence', 'குறைந்தபட்ச OCR நம்பகத்தன்மை'), minimum: 0.5, maximum: 0.99, default: 0.8 },
    } },
  },
  {
    id: 'logistics.gate.detention', pack: 'logistics.gate', vertical: 'logistics',
    name: L('Detention over limit', 'அனுமதி நேரத்தை மீறிய தங்கல்'),
    description: L('Truck on site longer than N hours.', 'N மணிநேரத்துக்கு மேல் லாரி வளாகத்தில் உள்ளது.'),
    default_severity: 'medium', zone_kinds: ['gate'], phase: 'v1', requires_verification: false,
    params_schema: { type: 'object', properties: {
      max_hours: { type: 'number', title: L('Maximum hours', 'அதிகபட்ச மணிநேரம்'), minimum: 0.5, maximum: 72, default: 4, unit: 'h' },
    }, required: ['max_hours'] },
  },
  {
    id: 'logistics.dock.idle_with_truck', pack: 'logistics.dock', vertical: 'logistics',
    name: L('Idle dock with truck waiting', 'லாரி காத்திருக்கும் செயலற்ற டாக்'),
    description: L('Truck present but no loading activity.', 'லாரி உள்ளது ஆனால் ஏற்றுதல் செயல்பாடு இல்லை.'),
    default_severity: 'medium', zone_kinds: ['dock'], phase: 'v1', requires_verification: false,
    params_schema: { type: 'object', properties: {
      max_idle_minutes: { type: 'integer', title: L('Idle minutes', 'செயலற்ற நிமிடங்கள்'), minimum: 5, maximum: 240, default: 20, unit: 'min' },
    } },
  },
  {
    id: 'logistics.safety.fire_smoke', pack: 'logistics.safety', vertical: 'logistics',
    name: L('Fire / smoke', 'தீ / புகை'),
    description: L('Fire or smoke detected and verified; always high priority.', 'தீ அல்லது புகை கண்டறியப்பட்டு சரிபார்க்கப்பட்டது; எப்போதும் உயர் முன்னுரிமை.'),
    default_severity: 'critical', zone_kinds: [], phase: 'v1', requires_verification: true,
    params_schema: { type: 'object', properties: {
      min_confidence: { type: 'number', title: L('Minimum confidence', 'குறைந்தபட்ச நம்பகத்தன்மை'), minimum: 0.3, maximum: 0.99, default: 0.6 },
    } },
  },
  {
    id: 'logistics.safety.ppe', pack: 'logistics.safety', vertical: 'logistics',
    name: L('PPE missing (vest / helmet)', 'பாதுகாப்பு உடை இல்லை (வேஸ்ட் / ஹெல்மெட்)'),
    description: L('Person without vest or helmet in a PPE zone.', 'PPE பகுதியில் வேஸ்ட் அல்லது ஹெல்மெட் இல்லாத நபர்.'),
    default_severity: 'medium', zone_kinds: ['dock', 'restricted'], phase: 'v1', requires_verification: false,
    params_schema: { type: 'object', properties: {
      require_helmet: { type: 'boolean', title: L('Require helmet', 'ஹெல்மெட் தேவை'), default: true },
      require_vest: { type: 'boolean', title: L('Require vest', 'வேஸ்ட் தேவை'), default: true },
    } },
  },
  {
    id: 'platform.health.camera_tamper', pack: 'platform.health', vertical: 'platform',
    name: L('Camera tamper', 'கேமரா சேதப்படுத்தல்'),
    description: L('Covered, blurred, blacked-out or moved view.', 'மூடப்பட்ட, மங்கலான, கருமையான அல்லது நகர்த்தப்பட்ட காட்சி.'),
    default_severity: 'high', zone_kinds: [], phase: 'v1', requires_verification: false,
    params_schema: { type: 'object', properties: {
      sensitivity: { type: 'string', title: L('Sensitivity', 'உணர்திறன்'), default: 'medium', enum: ['low', 'medium', 'high'] },
    } },
  },
  {
    id: 'platform.health.site_offline', pack: 'platform.health', vertical: 'platform',
    name: L('Site / DVR offline', 'தளம் / DVR இணைப்பில் இல்லை'),
    description: L('Stream lost for more than 2 minutes.', '2 நிமிடங்களுக்கு மேல் ஸ்ட்ரீம் இழப்பு.'),
    default_severity: 'high', zone_kinds: [], phase: 'v1', requires_verification: false,
    params_schema: { type: 'object', properties: {
      offline_minutes: { type: 'integer', title: L('Minutes before alert', 'எச்சரிக்கைக்கு முன் நிமிடங்கள்'), minimum: 2, maximum: 60, default: 2, unit: 'min' },
    } },
  },
];

function snapshotPath(cameraId: string) {
  return `/cameras/${cameraId}/snapshot.jpg`;
}

export interface MockDb {
  now: number;
  users: MockUser[];
  tenants: T.AdminTenant[];
  dealers: T.Dealer[];
  sites: T.Site[];
  dvrs: T.Dvr[];
  cameras: T.Camera[];
  zones: Map<string, T.ZoneSet>;
  zoneHistory: Map<string, T.ZoneSet[]>;
  ruleConfigs: T.RuleConfig[];
  ruleHistory: Map<string, T.RuleConfig[]>;
  alerts: T.Alert[];
  events: T.WmEvent[];
  assistant: T.AssistantMessage[];
  staff: T.StaffMember[];
  integrations: T.Integration[];
  apiKeys: T.ApiKey[];
  webhooks: T.Webhook[];
  notifications: T.NotificationSettings;
  tenantUsers: T.TenantUser[];
  roles: T.Role[];
  subscription: T.Subscription;
  plans: T.Plan[];
  invoices: T.Invoice[];
  dataRequests: T.DataRequest[];
  retention: T.RetentionPolicy;
  emergency: T.EmergencyState[];
  audit: T.AuditEntry[];
  flags: T.FeatureFlag[];
  aiProviders: T.AiProvider[];
  aiPolicies: T.AiPolicy[];
  incidents: T.Incident[];
  tickets: T.SupportTicket[];
  health: T.SystemHealth;
  maintenance: T.MaintenanceWindow[];
  dealerCustomers: T.DealerCustomer[];
  commissions: T.Commission[];
  leads: T.Lead[];
  surveys: T.SiteSurvey[];
  seq: number;
}

const ALERT_TEMPLATES: { rule: string; sev: T.Severity; en: string; ta: string }[] = [
  { rule: 'jewellery.counter.tray_out_too_long', sev: 'high', en: 'Tray out for 14 min at Counter 2', ta: 'கவுண்டர் 2-ல் தட்டு 14 நிமிடங்களாக வெளியே' },
  { rule: 'jewellery.counter.customer_alone_with_tray', sev: 'critical', en: 'Customer alone with open tray', ta: 'திறந்த தட்டுடன் வாடிக்கையாளர் தனியாக' },
  { rule: 'jewellery.security.mask_at_entry', sev: 'high', en: 'Masked person at main entrance', ta: 'முதன்மை நுழைவாயிலில் முகமூடி அணிந்த நபர்' },
  { rule: 'jewellery.counter.unattended', sev: 'medium', en: 'Counter 1 unattended for 7 min', ta: 'கவுண்டர் 1 7 நிமிடங்களாக கவனிப்பின்றி' },
  { rule: 'jewellery.staff.phone_use', sev: 'low', en: 'Phone use at counter for 3 min', ta: 'கவுண்டரில் 3 நிமிடம் கைப்பேசி பயன்பாடு' },
  { rule: 'platform.health.camera_tamper', sev: 'high', en: 'Camera view blocked', ta: 'கேமரா காட்சி மறைக்கப்பட்டது' },
  { rule: 'jewellery.security.after_hours_intrusion', sev: 'critical', en: 'Person detected after hours', ta: 'வேலை நேரத்திற்குப் பின் நபர் கண்டறியப்பட்டார்' },
];

export function createMockDb(now = Date.now()): MockDb {
  const tenants: T.AdminTenant[] = [
    { id: TENANT_LAKSHMI, name: 'Lakshmi Jewellers', vertical: 'jewellery', city: 'Chennai', dealer_name: 'SecureTech Systems', plan_id: 'pro', status: 'active', sites: 2, cameras: 10, cameras_online: 8, mrr_paise: 1_500_000, created_at: minutesAgo(now, 60 * 24 * 120) },
    { id: TENANT_KAVERI, name: 'Kaveri Logistics', vertical: 'logistics', city: 'Coimbatore', dealer_name: null, plan_id: 'enterprise', status: 'active', sites: 1, cameras: 6, cameras_online: 6, mrr_paise: 2_400_000, created_at: minutesAgo(now, 60 * 24 * 80) },
    { id: TENANT_MURUGAN, name: 'Sri Murugan Gold House', vertical: 'jewellery', city: 'Madurai', dealer_name: 'SecureTech Systems', plan_id: 'starter', status: 'grace', sites: 1, cameras: 4, cameras_online: 3, mrr_paise: 600_000, created_at: minutesAgo(now, 60 * 24 * 40) },
    { id: TENANT_FREIGHT, name: 'TN Freight Movers', vertical: 'logistics', city: 'Hosur', dealer_name: null, plan_id: 'pro', status: 'shadow', sites: 1, cameras: 8, cameras_online: 7, mrr_paise: 0, created_at: minutesAgo(now, 60 * 24 * 6) },
  ];

  const siteTN = id(3, 1);
  const siteMy = id(3, 2);
  const siteKv = id(3, 3);
  const sites: T.Site[] = [
    { id: siteTN, tenant_id: TENANT_LAKSHMI, name: 'T. Nagar Showroom', address: '42 Usman Road, T. Nagar', city: 'Chennai', timezone: 'Asia/Kolkata', connection: 'connector', status: 'online', cameras_total: 6, cameras_online: 6, shadow_mode_until: null, business_hours: { open: '10:00', close: '21:00', days: [1, 2, 3, 4, 5, 6, 0] } },
    { id: siteMy, tenant_id: TENANT_LAKSHMI, name: 'Mylapore Branch', address: '7 Kutchery Road, Mylapore', city: 'Chennai', timezone: 'Asia/Kolkata', connection: 'fibre', status: 'partial', cameras_total: 4, cameras_online: 2, shadow_mode_until: null, business_hours: { open: '10:00', close: '20:30', days: [1, 2, 3, 4, 5, 6] } },
    { id: siteKv, tenant_id: TENANT_KAVERI, name: 'Peelamedu Warehouse', address: 'SIDCO Industrial Estate', city: 'Coimbatore', timezone: 'Asia/Kolkata', connection: 'connector', status: 'online', cameras_total: 6, cameras_online: 6, shadow_mode_until: null, business_hours: { open: '06:00', close: '22:00', days: [1, 2, 3, 4, 5, 6] } },
  ];

  const dvrs: T.Dvr[] = [
    { id: id(4, 1), site_id: siteTN, vendor: 'dahua', host: '10.8.0.11', port: 554, channels: 8, username_set: true },
    { id: id(4, 2), site_id: siteMy, vendor: 'xmeye', host: '10.8.0.12', port: 554, channels: 4, username_set: true },
    { id: id(4, 3), site_id: siteKv, vendor: 'hikvision', host: '10.8.0.21', port: 554, channels: 8, username_set: true },
  ];

  const camDefs: [string, string, number, T.CameraStatus, string | null][] = [
    [siteTN, 'Main entrance', 1, 'online', null],
    [siteTN, 'Counter 1 overhead', 2, 'online', null],
    [siteTN, 'Counter 2 overhead', 3, 'online', null],
    [siteTN, 'Safe room', 4, 'online', null],
    [siteTN, 'Billing desk', 5, 'online', null],
    [siteTN, 'Street view', 6, 'online', null],
    [siteMy, 'Entrance', 1, 'online', null],
    [siteMy, 'Counter', 2, 'online', null],
    [siteMy, 'Back office', 3, 'offline', 'No frames for 9 min (DVR channel down)'],
    [siteMy, 'Locker', 4, 'tampered', 'View blocked (brightness drop 92%)'],
    [siteKv, 'Main gate ANPR', 1, 'online', null],
    [siteKv, 'Exit gate ANPR', 2, 'online', null],
    [siteKv, 'Dock 1', 3, 'online', null],
    [siteKv, 'Dock 2', 4, 'degraded', 'Bandwidth low: keyframe-only mode'],
    [siteKv, 'Yard', 5, 'online', null],
    [siteKv, 'Warehouse aisle', 6, 'online', null],
  ];
  const cameras: T.Camera[] = camDefs.map(([siteId, name, ch, status, reason], i) => {
    const site = sites.find((s) => s.id === siteId)!;
    const cid = id(5, i + 1);
    return {
      id: cid, tenant_id: site.tenant_id, site_id: siteId, site_name: site.name, dvr_id: dvrs.find((d) => d.site_id === siteId)?.id ?? null,
      name, channel: ch, status, status_reason: reason,
      last_frame_at: status === 'offline' ? minutesAgo(now, 9) : minutesAgo(now, 0),
      fps_in: status === 'online' ? 5 : status === 'degraded' ? 1 : 0, bitrate_kbps: status === 'online' ? 512 : status === 'degraded' ? 128 : 0,
      analysis_enabled: true, stream: name.includes('ANPR') || name.includes('overhead') ? 'main' : 'sub', snapshot_path: snapshotPath(cid),
    };
  });

  const zones = new Map<string, T.ZoneSet>();
  const zoneHistory = new Map<string, T.ZoneSet[]>();
  const counterCam = cameras[1]!;
  const initialZones: T.ZoneSet = {
    camera_id: counterCam.id, version: 3, updated_at: minutesAgo(now, 60 * 24 * 2), updated_by: 'Lakshmi Narayanan',
    zones: [
      { id: id(6, 1), camera_id: counterCam.id, name: 'Counter top', kind: 'counter', polygon: [[0.2, 0.45], [0.8, 0.45], [0.8, 0.7], [0.2, 0.7]] },
      { id: id(6, 2), camera_id: counterCam.id, name: 'Staff side', kind: 'staff', polygon: [[0.15, 0.05], [0.85, 0.05], [0.85, 0.42], [0.15, 0.42]] },
    ],
  };
  zones.set(counterCam.id, initialZones);
  zoneHistory.set(counterCam.id, [
    { ...initialZones, version: 1, updated_at: minutesAgo(now, 60 * 24 * 30), zones: initialZones.zones.slice(0, 1) },
    { ...initialZones, version: 2, updated_at: minutesAgo(now, 60 * 24 * 10) },
    initialZones,
  ]);

  const ruleConfigs: T.RuleConfig[] = [
    { id: id(7, 1), rule_id: 'jewellery.counter.tray_out_too_long', site_id: siteTN, camera_ids: [counterCam.id, cameras[2]!.id], zone_ids: [id(6, 1)], enabled: true, severity: 'high', params: { max_minutes: 10 }, schedule: { mode: 'business_hours', days: [0, 1, 2, 3, 4, 5, 6], start: '10:00', end: '21:00' }, cooldown_s: 600, verification: 'ai', version: 2 },
    { id: id(7, 2), rule_id: 'jewellery.security.after_hours_intrusion', site_id: siteTN, camera_ids: cameras.slice(0, 6).map((c) => c.id), zone_ids: [], enabled: true, severity: 'critical', params: { min_persons: 1 }, schedule: { mode: 'after_hours', days: [0, 1, 2, 3, 4, 5, 6], start: '21:00', end: '10:00' }, cooldown_s: 300, verification: 'ai_required', version: 1 },
    { id: id(7, 3), rule_id: 'jewellery.staff.phone_use', site_id: siteTN, camera_ids: [counterCam.id], zone_ids: [id(6, 2)], enabled: false, severity: 'low', params: { max_seconds: 60 }, schedule: { mode: 'business_hours', days: [1, 2, 3, 4, 5, 6], start: '10:00', end: '21:00' }, cooldown_s: 1800, verification: 'none', version: 1 },
  ];
  const ruleHistory = new Map<string, T.RuleConfig[]>();
  ruleHistory.set(id(7, 1), [{ ...ruleConfigs[0]!, version: 1, params: { max_minutes: 15 } }, ruleConfigs[0]!]);

  const tenantCams = cameras.filter((c) => c.tenant_id === TENANT_LAKSHMI);
  const alerts: T.Alert[] = [];
  const events: T.WmEvent[] = [];
  for (let i = 0; i < 24; i++) {
    const tpl = ALERT_TEMPLATES[i % ALERT_TEMPLATES.length]!;
    const cam = tenantCams[i % tenantCams.length]!;
    const created = minutesAgo(now, 7 + i * 47);
    const status: T.AlertStatus = i < 5 ? 'open' : i % 5 === 0 ? 'false_alarm' : i % 7 === 0 ? 'real_incident' : 'acknowledged';
    const aid = id(8, i + 1);
    const eid = id(10, i + 1);
    const verification: T.Verification =
      i === 2 ? { status: 'unverified', provider: null, model: null, score: null, reason: 'All verifiers unavailable; sent unverified (A01)' }
        : { status: 'verified', provider: 'vertex-gemini', model: 'gemini-2.5-flash', score: 0.86, reason: 'Tray visible on counter, no staff in staff zone' };
    alerts.push({
      id: aid, event_id: eid, tenant_id: TENANT_LAKSHMI, site_id: cam.site_id, site_name: cam.site_name, camera_id: cam.id, camera_name: cam.name,
      rule_id: tpl.rule, severity: tpl.sev, status, title: L(tpl.en, tpl.ta), body: L(`${tpl.en} — ${cam.site_name}, ${cam.name}`, `${tpl.ta} — ${cam.site_name}, ${cam.name}`),
      created_at: created, snapshot_path: cam.snapshot_path, clip_path: `/clips/${eid}.mp4`, clip_sha256: 'a3f1c9e2b7d04c6e9f1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f70',
      verification,
      deliveries: [
        { recipient_name: 'Lakshmi Narayanan', channel: 'whatsapp', status: 'read', at: minutesAgo(now, 6 + i * 47) },
        { recipient_name: 'Senthil M', channel: 'whatsapp', status: 'delivered', at: minutesAgo(now, 6 + i * 47) },
      ],
      acks: status === 'open' ? [] : [{ user_name: 'Senthil M', action: status === 'false_alarm' ? 'false_alarm' : status === 'real_incident' ? 'real_incident' : 'ack', via: i % 2 ? 'whatsapp' : 'web', at: minutesAgo(now, 4 + i * 47), note: null }],
    });
    events.push({
      id: eid, tenant_id: TENANT_LAKSHMI, site_id: cam.site_id, site_name: cam.site_name, camera_id: cam.id, camera_name: cam.name,
      rule_id: tpl.rule, pack: tpl.rule.split('.').slice(0, 2).join('.'), severity: tpl.sev, started_at: created, ended_at: minutesAgo(now, 5 + i * 47),
      confidence: 0.82, verification, attributes: { duration_s: 120 + i * 13 }, objects: [{ track_id: `t${i}`, class: 'person', bbox: [0.3, 0.2, 0.2, 0.5], score: 0.91 }],
      caption: L(`${tpl.en} near ${cam.name}`, `${cam.name} அருகே ${tpl.ta}`), snapshot_path: cam.snapshot_path, alert_id: aid,
    });
  }
  // logistics events (ANPR) for Kaveri
  const plates = ['TN37CK4521', 'TN38BZ9902', 'KA01AB1234', 'TN66Q7781', 'MH12PQ5566'];
  plates.forEach((plate, i) => {
    const cam = cameras[10]!;
    events.push({
      id: id(11, i + 1), tenant_id: TENANT_KAVERI, site_id: cam.site_id, site_name: cam.site_name, camera_id: cam.id, camera_name: cam.name,
      rule_id: 'logistics.gate.anpr', pack: 'logistics.gate', severity: 'info', started_at: minutesAgo(now, 30 + i * 90), ended_at: null, confidence: 0.93,
      verification: { status: 'skipped', provider: null, model: null, score: null, reason: null }, attributes: { plate, direction: 'in', waybill: `LR-2026-${1000 + i}` },
      objects: [], caption: L(`Truck ${plate} entered main gate`, `லாரி ${plate} முதன்மை வாயிலில் நுழைந்தது`), snapshot_path: cam.snapshot_path, alert_id: null,
    });
  });

  const staff: T.StaffMember[] = [
    { id: id(12, 1), name: 'Meena K', designation: 'Sales — Counter 1', phone_last4: '4410', site_id: siteTN, consent: { status: 'granted', granted_at: minutesAgo(now, 60 * 24 * 60), withdrawn_at: null, method: 'paper' }, face_enrolled: true, face_delete_due_at: null },
    { id: id(12, 2), name: 'Suresh P', designation: 'Sales — Counter 2', phone_last4: '7781', site_id: siteTN, consent: { status: 'granted', granted_at: minutesAgo(now, 60 * 24 * 58), withdrawn_at: null, method: 'digital' }, face_enrolled: true, face_delete_due_at: null },
    { id: id(12, 3), name: 'Anitha R', designation: 'Cashier', phone_last4: '0921', site_id: siteTN, consent: { status: 'pending', granted_at: null, withdrawn_at: null, method: null }, face_enrolled: false, face_delete_due_at: null },
    { id: id(12, 4), name: 'Vignesh S', designation: 'Security guard', phone_last4: '3345', site_id: siteMy, consent: { status: 'withdrawn', granted_at: minutesAgo(now, 60 * 24 * 90), withdrawn_at: minutesAgo(now, 60 * 5), method: 'paper' }, face_enrolled: true, face_delete_due_at: minutesAhead(now, 60 * 19) },
  ];

  const roles: T.Role[] = (['tenant_owner', 'tenant_admin', 'site_manager', 'viewer', 'auditor'] as const).map((r) => ({
    id: r, name: r, builtin: true, permissions: [...BUILTIN_ROLE_PERMISSIONS[r]], users: r === 'tenant_owner' ? 1 : r === 'site_manager' ? 1 : r === 'viewer' ? 1 : r === 'auditor' ? 1 : 0,
  }));
  roles.push({ id: id(13, 1), name: 'Night supervisor', builtin: false, permissions: ['dashboard:view', 'alerts:read', 'alerts:ack', 'cameras:read', 'cameras:live', 'clips:view', 'emergency:read', 'emergency:trigger'], users: 0 });

  const plans: T.Plan[] = [
    { id: 'starter', name: 'Starter', price_paise_per_camera_month: 99_900, retention_days: 7, features: ['alerts', 'whatsapp', 'health'], active: true },
    { id: 'pro', name: 'Pro', price_paise_per_camera_month: 149_900, retention_days: 30, features: ['alerts', 'whatsapp', 'health', 'reports', 'assistant', 'attendance'], active: true },
    { id: 'enterprise', name: 'Enterprise', price_paise_per_camera_month: 199_900, retention_days: 90, features: ['alerts', 'whatsapp', 'health', 'reports', 'assistant', 'attendance', 'erp_api', 'sso', 'evidence_packs'], active: true },
  ];
  const invoices: T.Invoice[] = [0, 1, 2, 3].map((i) => ({
    id: id(14, i + 1), number: `WM/2026-27/${String(140 + i).padStart(5, '0')}`, tenant_name: i === 3 ? 'Sri Murugan Gold House' : 'Lakshmi Jewellers',
    period: ['2026-11', '2026-10', '2026-09', '2026-11'][i]!, amount_paise: i === 3 ? 400_000 : 1_499_000, gst_paise: i === 3 ? 72_000 : 269_820,
    status: i === 0 ? 'due' : i === 3 ? 'overdue' : 'paid', issued_at: minutesAgo(now, 60 * 24 * (1 + i * 30)), pdf_path: `/billing/invoices/${id(14, i + 1)}.pdf`,
  }));

  const recipients: T.Recipient[] = [
    { user_id: id(9, 4), name: 'Lakshmi Narayanan', phone_last4: '3210', channels: ['whatsapp', 'voice'], locale: 'ta', whatsapp_opt_in: true, opted_out: false },
    { user_id: id(9, 5), name: 'Senthil M', phone_last4: '3211', channels: ['whatsapp', 'sms'], locale: 'en', whatsapp_opt_in: true, opted_out: false },
    { user_id: id(9, 6), name: 'Priya V', phone_last4: '3212', channels: ['whatsapp'], locale: 'ta', whatsapp_opt_in: false, opted_out: false },
  ];

  return {
    now, users: MOCK_USERS.map((u) => ({ ...u })), tenants,
    dealers: [
      { id: DEALER_SECURETECH, name: 'SecureTech Systems', city: 'Chennai', tenants: 2, commission_pct: 15, status: 'active', contact_phone_last4: '3215' },
      { id: id(2, 2), name: 'Kongu CCTV Solutions', city: 'Erode', tenants: 0, commission_pct: 12, status: 'active', contact_phone_last4: '8812' },
    ],
    sites, dvrs, cameras, zones, zoneHistory, ruleConfigs, ruleHistory, alerts, events,
    assistant: [
      { id: id(15, 1), role: 'user', created_at: minutesAgo(now, 60), parts: [{ type: 'text', text: 'How many alerts yesterday evening?' }] },
      { id: id(15, 2), role: 'assistant', created_at: minutesAgo(now, 59), parts: [{ type: 'text', text: 'There were 3 alerts between 6 pm and 10 pm yesterday at T. Nagar Showroom: 2 tray-out-too-long (Counter 2) and 1 counter unattended. All were acknowledged by Senthil M.' }, { type: 'event_ref', event_id: id(10, 1), caption: 'Tray out — Counter 2' }] },
    ],
    staff,
    integrations: [
      { id: id(16, 1), kind: 'erp_csv', name: 'Billing ERP (CSV import)', status: 'connected', last_run_at: minutesAgo(now, 60 * 14), last_run_status: 'ok', records_last_run: 212 },
      { id: id(16, 2), kind: 'eway_bill', name: 'E-way bill (GSP)', status: 'disabled', last_run_at: null, last_run_status: null, records_last_run: null },
    ],
    apiKeys: [{ id: id(17, 1), name: 'ERP sync', prefix: 'wm_live_8f2a', scopes: ['events:read', 'integrations:write'], created_at: minutesAgo(now, 60 * 24 * 30), expires_at: minutesAhead(now, 60 * 24 * 335), last_used_at: minutesAgo(now, 60 * 3), revoked: false }],
    webhooks: [{ id: id(18, 1), url: 'https://erp.lakshmijewellers.in/hooks/watchman', events: ['alert.raised', 'alert.acknowledged'], active: true, secret_last4: '9c1e', last_delivery_status: 200 }],
    notifications: {
      recipients,
      escalation: [
        { level: 1, after_s: 0, user_ids: [id(9, 4), id(9, 5)] },
        { level: 2, after_s: 120, user_ids: [id(9, 6)] },
        { level: 3, after_s: 300, user_ids: [] },
      ],
      quiet_hours: { enabled: true, start: '22:30', end: '07:00', digest: true },
      default_locale: 'ta', min_severity_whatsapp: 'medium',
    },
    tenantUsers: MOCK_USERS.filter((u) => u.tenant_id === TENANT_LAKSHMI).map((u, i) => ({
      id: u.id, full_name: u.full_name, email: u.email, phone_last4: u.phone.slice(-4), role_id: u.role, role_name: u.role, site_ids: [],
      status: 'active', mfa_enabled: u.role === 'tenant_owner', last_seen_at: minutesAgo(now, 10 + i * 300),
    })),
    roles,
    subscription: {
      plan: plans[1]!, cameras: 10, retention_days: 30, status: 'active', grace_until: null,
      autopay: { status: 'active', vpa_masked: 'lak****@okhdfcbank', next_debit_at: minutesAhead(now, 60 * 24 * 9), max_amount_paise: 2_500_000 },
      invoices: invoices.slice(0, 3),
    },
    plans, invoices,
    dataRequests: [
      { id: id(19, 1), kind: 'export', subject: 'Customer: R. Kannan', status: 'completed', created_at: minutesAgo(now, 60 * 24 * 12), due_at: minutesAgo(now, 60 * 24 * 2), certificate_path: `/privacy/requests/${id(19, 1)}/certificate.pdf` },
      { id: id(19, 2), kind: 'delete', subject: 'Former staff: Vignesh S', status: 'in_progress', created_at: minutesAgo(now, 60 * 5), due_at: minutesAhead(now, 60 * 24 * 29), certificate_path: null },
    ],
    retention: { clips_days: 30, events_days: 180, snapshots_days: 30, audit_days: 730, max_clips_days: 30 },
    emergency: [],
    audit: [
      { id: id(20, 1), at: minutesAgo(now, 15), actor_name: 'Senthil M', actor_role: 'site_manager', tenant_name: 'Lakshmi Jewellers', action: 'alert.ack', resource: 'alert', resource_id: id(8, 6), ip: '49.204.x.x', via_impersonation: false, details: { action: 'ack' } },
      { id: id(20, 2), at: minutesAgo(now, 60 * 26), actor_name: 'Lakshmi Narayanan', actor_role: 'tenant_owner', tenant_name: 'Lakshmi Jewellers', action: 'zones.update', resource: 'camera', resource_id: counterCam.id, ip: '49.204.x.x', via_impersonation: false, details: { version: 3 } },
      { id: id(20, 3), at: minutesAgo(now, 60 * 30), actor_name: 'Divya R', actor_role: 'support_agent', tenant_name: 'Lakshmi Jewellers', action: 'impersonation.start', resource: 'tenant', resource_id: TENANT_LAKSHMI, ip: '10.0.0.5', via_impersonation: true, details: { mode: 'read_only', ticket: 'WM-1042' } },
      { id: id(20, 4), at: minutesAgo(now, 60 * 48), actor_name: 'Lakshmi Narayanan', actor_role: 'tenant_owner', tenant_name: 'Lakshmi Jewellers', action: 'clip.view', resource: 'clip', resource_id: id(10, 3), ip: '49.204.x.x', via_impersonation: false, details: {} },
    ],
    flags: [
      { key: 'assistant.voice_notes', description: 'Voice-note questions on WhatsApp (Sarvam STT)', enabled: true, rollout_pct: 100, tenant_overrides: [], updated_at: minutesAgo(now, 60 * 24 * 3) },
      { key: 'vision.tray_count_v15', description: 'Tray count in vs out (v1.5 beta)', enabled: false, rollout_pct: 10, tenant_overrides: [{ tenant_id: TENANT_LAKSHMI, tenant_name: 'Lakshmi Jewellers', enabled: true }], updated_at: minutesAgo(now, 60 * 24 * 7) },
      { key: 'search.semantic_events', description: 'Plain-language Tamil/English event search (VLM embeddings)', enabled: true, rollout_pct: 50, tenant_overrides: [], updated_at: minutesAgo(now, 60 * 24) },
      { key: 'notify.voice_fallback', description: 'Voice-call fallback for unacknowledged critical alerts', enabled: true, rollout_pct: 100, tenant_overrides: [], updated_at: minutesAgo(now, 60 * 24 * 20) },
    ],
    aiProviders: [
      { id: 'vertex-gemini', name: 'Vertex AI Gemini (asia-south1)', kind: 'cloud', status: 'healthy', circuit: 'closed', p95_ms: 1820, error_rate: 0.004, cost_today_paise: 182_300 },
      { id: 'anthropic-claude', name: 'Anthropic Claude', kind: 'cloud', status: 'healthy', circuit: 'closed', p95_ms: 2400, error_rate: 0.002, cost_today_paise: 41_200 },
      { id: 'openai', name: 'OpenAI', kind: 'cloud', status: 'degraded', circuit: 'half_open', p95_ms: 5100, error_rate: 0.08, cost_today_paise: 9_800 },
      { id: 'azure-openai', name: 'Azure OpenAI (Central India)', kind: 'cloud', status: 'disabled', circuit: 'closed', p95_ms: null, error_rate: 0, cost_today_paise: 0 },
      { id: 'bedrock', name: 'AWS Bedrock (Mumbai)', kind: 'cloud', status: 'healthy', circuit: 'closed', p95_ms: 2900, error_rate: 0.01, cost_today_paise: 0 },
      { id: 'vllm-qwen', name: 'Self-hosted Qwen-VL (vLLM)', kind: 'self_hosted', status: 'healthy', circuit: 'closed', p95_ms: 950, error_rate: 0.001, cost_today_paise: 0 },
      { id: 'sarvam', name: 'Sarvam (Tamil speech)', kind: 'cloud', status: 'healthy', circuit: 'closed', p95_ms: 1300, error_rate: 0.003, cost_today_paise: 12_400 },
    ],
    aiPolicies: [
      { id: id(21, 1), tenant_id: null, tenant_name: null, task: 'verify', chain: ['vertex-gemini', 'anthropic-claude', 'vllm-qwen'], daily_budget_paise: 1_000_000, spent_today_paise: 160_000 },
      { id: id(21, 2), tenant_id: null, tenant_name: null, task: 'assistant', chain: ['vertex-gemini', 'anthropic-claude', 'openai'], daily_budget_paise: 500_000, spent_today_paise: 72_000 },
      { id: id(21, 3), tenant_id: null, tenant_name: null, task: 'voice', chain: ['sarvam', 'vertex-gemini'], daily_budget_paise: 200_000, spent_today_paise: 12_400 },
      { id: id(21, 4), tenant_id: TENANT_LAKSHMI, tenant_name: 'Lakshmi Jewellers', task: 'verify', chain: ['vertex-gemini', 'vllm-qwen'], daily_budget_paise: 150_000, spent_today_paise: 124_000 },
    ],
    incidents: [
      { id: id(22, 1), title: 'Elevated WhatsApp delivery latency', severity: 'sev2', status: 'monitoring', started_at: minutesAgo(now, 95), resolved_at: null, affected_tenants: 31,
        timeline: [{ at: minutesAgo(now, 95), author: 'Karthik S', note: 'p95 event→WhatsApp at 48 s; BSP reports degraded API.' }, { at: minutesAgo(now, 40), author: 'Karthik S', note: 'SMS fallback engaged for critical; latency recovering.' }] },
      { id: id(22, 2), title: 'GPU node gpu-02 restarted (OOM)', severity: 'sev3', status: 'resolved', started_at: minutesAgo(now, 60 * 30), resolved_at: minutesAgo(now, 60 * 29), affected_tenants: 4, timeline: [] },
    ],
    tickets: [
      { id: id(23, 1), number: 'WM-1042', tenant_name: 'Lakshmi Jewellers', subject: 'Mylapore locker camera shows tampered', priority: 'high', status: 'open', assignee: 'Divya R', created_at: minutesAgo(now, 60 * 4) },
      { id: id(23, 2), number: 'WM-1039', tenant_name: 'Kaveri Logistics', subject: 'ANPR misreads on HSRP plates at night', priority: 'normal', status: 'pending', assignee: null, created_at: minutesAgo(now, 60 * 30) },
      { id: id(23, 3), number: 'WM-1031', tenant_name: 'Sri Murugan Gold House', subject: 'UPI AutoPay mandate failed', priority: 'urgent', status: 'open', assignee: 'Divya R', created_at: minutesAgo(now, 60 * 50) },
    ],
    health: {
      services: [
        { name: 'gateway', status: 'up', version: '1.0.0', replicas: '3/3', p95_ms: 84 },
        { name: 'notifier', status: 'up', version: '1.0.0', replicas: '2/2', p95_ms: 120 },
        { name: 'stream-gateway', status: 'up', version: '1.0.0', replicas: '2/2', p95_ms: null },
        { name: 'vision-worker', status: 'degraded', version: '1.0.0', replicas: '3/4', p95_ms: 210 },
        { name: 'ai-brain', status: 'up', version: '1.0.0', replicas: '2/2', p95_ms: 2300 },
        { name: 'web', status: 'up', version: '1.0.0', replicas: '2/2', p95_ms: 95 },
      ],
      queues: [
        { stream: 'WM_EVENTS', pending: 12, consumers: 3, redeliveries_1h: 4 },
        { stream: 'WM_ALERTS', pending: 0, consumers: 2, redeliveries_1h: 1 },
        { stream: 'WM_HEALTH', pending: 3, consumers: 2, redeliveries_1h: 0 },
        { stream: 'WM_CHAT', pending: 1, consumers: 2, redeliveries_1h: 0 },
      ],
      dlq: [{ subject: 'wm.dlq.wm.alert.raise', count: 2, oldest_at: minutesAgo(now, 70) }],
      gpus: [
        { node: 'gpu-01', util_pct: 71, mem_used_gb: 17.2, mem_total_gb: 24, temp_c: 68, cameras: 96 },
        { node: 'gpu-02', util_pct: 64, mem_used_gb: 15.9, mem_total_gb: 24, temp_c: 66, cameras: 88 },
      ],
    },
    maintenance: [{ id: id(24, 1), scope: { type: 'site', id: siteMy, name: 'Mylapore Branch' }, starts_at: minutesAhead(now, 60 * 20), ends_at: minutesAhead(now, 60 * 23), reason: 'DVR firmware upgrade', suppress_non_critical: true }],
    dealerCustomers: [
      { tenant_id: TENANT_LAKSHMI, name: 'Lakshmi Jewellers', vertical: 'jewellery', city: 'Chennai', cameras: 10, status: 'active', mrr_paise: 1_500_000, onboarded_at: minutesAgo(now, 60 * 24 * 120) },
      { tenant_id: TENANT_MURUGAN, name: 'Sri Murugan Gold House', vertical: 'jewellery', city: 'Madurai', cameras: 4, status: 'grace', mrr_paise: 600_000, onboarded_at: minutesAgo(now, 60 * 24 * 40) },
    ],
    commissions: [
      { id: id(25, 1), period: '2026-11', customers: 2, amount_paise: 315_000, status: 'accrued' },
      { id: id(25, 2), period: '2026-10', customers: 2, amount_paise: 315_000, status: 'approved' },
      { id: id(25, 3), period: '2026-09', customers: 1, amount_paise: 225_000, status: 'paid' },
    ],
    leads: [
      { id: id(26, 1), name: 'Thangamayil Jewels (Salem)', city: 'Salem', vertical: 'jewellery', phone_last4: '1122', stage: 'demo', created_at: minutesAgo(now, 60 * 24 * 3) },
      { id: id(26, 2), name: 'Velan Transports', city: 'Trichy', vertical: 'logistics', phone_last4: '9090', stage: 'new', created_at: minutesAgo(now, 60 * 8) },
    ],
    surveys: [
      {
        id: id(27, 1), tenant_name: 'TN Freight Movers', site_name: 'Hosur Hub', address: 'SIPCOT Phase II, Hosur', scheduled_at: minutesAhead(now, 60 * 3), status: 'in_progress', connection: 'connector',
        checklist: [
          { id: 'power', label: L('UPS / stable power at DVR', 'DVR-க்கு UPS / நிலையான மின்சாரம்'), done: true, note: null },
          { id: 'upload', label: L('Upload ≥ 0.6 Mbps per camera (10-min test)', 'ஒரு கேமராவுக்கு ≥ 0.6 Mbps பதிவேற்றம் (10 நிமிட சோதனை)'), done: false, note: null },
          { id: 'substream', label: L('Substream enabled on every channel', 'ஒவ்வொரு சேனலிலும் சப்ஸ்ட்ரீம் இயக்கப்பட்டது'), done: false, note: null },
          { id: 'password', label: L('DVR default password changed', 'DVR இயல்புநிலை கடவுச்சொல் மாற்றப்பட்டது'), done: true, note: null },
          { id: 'views', label: L('Gate / dock cameras framed for plates', 'எண் பலகைகளுக்கு வாயில் / டாக் கேமராக்கள் சரிசெய்யப்பட்டது'), done: false, note: null },
        ],
        install_steps: [
          { id: 'router', label: L('Plug WireGuard connector into shop LAN', 'WireGuard இணைப்பியை கடை LAN-ல் இணைக்கவும்'), done: true, note: null },
          { id: 'tunnel', label: L('Confirm tunnel handshake in panel', 'பேனலில் டன்னல் இணைப்பை உறுதிசெய்யவும்'), done: false, note: null },
          { id: 'rtsp', label: L('Verify RTSP on each channel', 'ஒவ்வொரு சேனலிலும் RTSP சரிபார்க்கவும்'), done: false, note: null },
          { id: 'label', label: L('Label connector with site ID', 'இணைப்பியில் தள ID ஒட்டவும்'), done: false, note: null },
        ],
        results: null,
      },
      {
        id: id(27, 2), tenant_name: 'Lakshmi Jewellers', site_name: 'Mylapore Branch', address: '7 Kutchery Road, Mylapore', scheduled_at: minutesAhead(now, 60 * 26), status: 'scheduled', connection: 'fibre',
        checklist: [{ id: 'locker', label: L('Re-mount locker camera (tamper)', 'லாக்கர் கேமராவை மீண்டும் பொருத்தவும் (சேதம்)'), done: false, note: null }],
        install_steps: [], results: null,
      },
    ],
    seq: 1000,
  };
}
