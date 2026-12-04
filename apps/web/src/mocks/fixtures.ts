/**
 * Mock fixtures: deterministic demo data for the MSW gateway (NEXT_PUBLIC_WM_MOCK=1) and tests.
 *
 * Every row is typed with the generated OpenAPI schemas (src/lib/api/types.ts → generated.ts), so the
 * fixtures cannot drift from contracts/openapi.yaml at compile time; src/mocks/contract.test.ts also
 * validates every mocked response against the spec's JSON Schemas at test time.
 */
import type * as T from '@/lib/api/types';
import { toJson } from '@/lib/api/json';
import { BUILTIN_ROLE_PERMISSIONS, type BuiltinRole } from '@/lib/rbac/permissions';
import { GATEWAY_PERMISSION_MAP } from '@/lib/rbac/gateway-adapter';
import { enrichDemoData } from './demo-data';
import { seedAreas } from './areas/fixtures';
import { mockId } from './areas/store';

export const id = mockId;

export const MOCK_PASSWORD = 'WatchMAN@demo1';
export const MOCK_OTP = '123456';

/** Mock-only identity record (stands in for Supabase auth.users + profiles + memberships). */
export interface MockUser {
  id: string;
  email: string;
  phone: string;
  full_name: string;
  role: BuiltinRole;
  tenant_id: string | null;
  dealer_id: string | null;
  locale: T.Locale;
}

export const TENANT_LAKSHMI = id(1, 1);
export const TENANT_KAVERI = id(1, 2);
export const TENANT_MURUGAN = id(1, 3);
export const TENANT_FREIGHT = id(1, 4);
export const DEALER_SECURETECH = id(2, 1);
export const SITE_TNAGAR = id(3, 1);
export const SITE_MYLAPORE = id(3, 2);
export const SITE_PEELAMEDU = id(3, 3);
export const SITE_HOSUR = id(3, 4);

export const MOCK_USERS: MockUser[] = [
  { id: id(9, 1), email: 'admin@watchman.in', phone: '+919800000001', full_name: 'Arun Kumar', role: 'super_admin', tenant_id: null, dealer_id: null, locale: 'en' },
  { id: id(9, 2), email: 'support@watchman.in', phone: '+919800000002', full_name: 'Divya R', role: 'support_agent', tenant_id: null, dealer_id: null, locale: 'en' },
  { id: id(9, 3), email: 'ops@watchman.in', phone: '+919800000003', full_name: 'Karthik S', role: 'ops_engineer', tenant_id: null, dealer_id: null, locale: 'en' },
  { id: id(9, 4), email: 'owner@lakshmijewellers.in', phone: '+919876543210', full_name: 'Lakshmi Narayanan', role: 'tenant_owner', tenant_id: TENANT_LAKSHMI, dealer_id: null, locale: 'ta' },
  { id: id(9, 5), email: 'manager@lakshmijewellers.in', phone: '+919876543211', full_name: 'Senthil M', role: 'site_manager', tenant_id: TENANT_LAKSHMI, dealer_id: null, locale: 'en' },
  { id: id(9, 6), email: 'viewer@lakshmijewellers.in', phone: '+919876543212', full_name: 'Priya V', role: 'viewer', tenant_id: TENANT_LAKSHMI, dealer_id: null, locale: 'ta' },
  { id: id(9, 7), email: 'auditor@lakshmijewellers.in', phone: '+919876543213', full_name: 'Ravi Auditor', role: 'auditor', tenant_id: TENANT_LAKSHMI, dealer_id: null, locale: 'en' },
  { id: id(9, 8), email: 'owner@kaveri-logistics.in', phone: '+919876543214', full_name: 'Murali Kaveri', role: 'tenant_owner', tenant_id: TENANT_KAVERI, dealer_id: null, locale: 'en' },
  { id: id(9, 9), email: 'dealer@securetech.in', phone: '+919876543215', full_name: 'Ganesh SecureTech', role: 'dealer_admin', tenant_id: null, dealer_id: DEALER_SECURETECH, locale: 'en' },
  { id: id(9, 10), email: 'tech@watchman.in', phone: '+919876543216', full_name: 'Bala Technician', role: 'technician', tenant_id: null, dealer_id: null, locale: 'ta' },
];

/** Gateway permission keys (services/gateway/internal/domain/permissions_gen.go). */
export const PERMISSION_CATALOG: T.PermissionInfo[] = [
  'ai_config:manage', 'ai_config:read', 'ai_usage:read', 'alert:ack', 'alert:manage', 'alert:read', 'alert_policy:read', 'alert_policy:write',
  'api_key:manage', 'api_key:read', 'assistant:use', 'attendance:read', 'attendance:write', 'audit:read', 'billing:manage', 'billing:read',
  'camera:credentials_write', 'camera:live_view', 'camera:manage', 'camera:read', 'camera:write', 'clip:export', 'clip:read', 'clip:request', 'commission:manage',
  'commission:read', 'config:read', 'config:rollback', 'connector:read', 'connector:write', 'conversation:read', 'data_request:create',
  'data_request:process', 'data_request:read', 'dealer:manage_tenants', 'dealer:read', 'dealer:write', 'emergency:read', 'emergency:trigger',
  'erp_record:read', 'event:export', 'event:read', 'evidence:create', 'evidence:read', 'face_template:delete', 'face_template:write',
  'feature_flag:manage', 'feature_flag:read', 'incident:read', 'incident:write', 'integration:read', 'integration:run', 'integration:write',
  'legal_hold:manage', 'legal_hold:read', 'maintenance:read', 'maintenance:write', 'member:manage', 'member:read', 'notification:read',
  'pii:read', 'plan:manage', 'platform:impersonate', 'platform:ops', 'report:read', 'retention:manage', 'retention:read', 'role:manage',
  'role:read', 'rule:read', 'rule:write', 'rule_catalog:write', 'schedule:read', 'schedule:write', 'site:read', 'site:write', 'staff:read',
  'staff:write', 'staff_consent:read', 'staff_consent:write', 'support_ticket:create', 'support_ticket:manage', 'support_ticket:read',
  'survey:read', 'survey:write', 'tenant:create', 'tenant:delete', 'tenant:read', 'tenant:suspend', 'tenant:write', 'vehicle:read', 'zone:read', 'zone:write',
].map((Key) => ({ Key, PlatformOnly: /^(platform|plan|tenant:create|tenant:delete|tenant:suspend|feature_flag:manage|ai_config:manage|billing:manage|retention:manage|rule_catalog|support_ticket:manage|commission:manage|dealer:manage)/.test(Key), Sensitive: /credentials|live_view|clip|pii|audit|event:|evidence|face|consent|data_request|api_key:manage|impersonate|legal_hold:manage|conversation/.test(Key) }));

/** Built-in role → gateway permission keys (mirrors supabase reference_rbac seeds via the UI catalogue). */
export function gatewayPermissionsForRole(role: BuiltinRole): string[] {
  const out = new Set<string>();
  for (const p of BUILTIN_ROLE_PERMISSIONS[role]) for (const g of GATEWAY_PERMISSION_MAP[p]) out.add(g);
  if (role === 'tenant_owner' || role === 'tenant_admin') ['config:read', 'config:rollback', 'schedule:read', 'evidence:read', 'tenant:read', 'role:read', 'vehicle:read', 'attendance:read', 'legal_hold:read', 'integration:run', 'staff_consent:read', 'face_template:delete', 'face_template:write', 'connector:read'].forEach((g) => out.add(g));
  if (role === 'site_manager') ['config:read', 'config:rollback', 'schedule:read', 'evidence:read', 'vehicle:read', 'attendance:read'].forEach((g) => out.add(g));
  if (role === 'viewer' || role === 'auditor') ['config:read', 'vehicle:read'].forEach((g) => out.add(g));
  if (role === 'super_admin') PERMISSION_CATALOG.forEach((p) => out.add(p.Key));
  if (role === 'support_agent' || role === 'ops_engineer') ['tenant:read', 'support_ticket:read', 'incident:read', 'maintenance:read', 'ai_usage:read', 'feature_flag:read', 'audit:read'].forEach((g) => out.add(g));
  if (role === 'ops_engineer') ['maintenance:write', 'emergency:trigger', 'emergency:read'].forEach((g) => out.add(g));
  if (role === 'dealer_admin' || role === 'dealer_agent') ['dealer:read', 'tenant:read', 'tenant:create'].forEach((g) => out.add(g));
  if (role === 'tenant_owner' || role === 'tenant_admin' || role === 'ops_engineer') out.add('camera:manage');
  // Maintenance windows (N06): every tenant role can see them; managers and technicians schedule them (gateway seeds).
  if (['tenant_owner', 'tenant_admin', 'site_manager', 'viewer', 'technician'].includes(role)) out.add('maintenance:read');
  if (['tenant_owner', 'tenant_admin', 'site_manager', 'technician'].includes(role)) out.add('maintenance:write');
  return [...out].sort();
}

const minutesAgo = (now: number, m: number) => new Date(now - m * 60_000).toISOString();
const minutesAhead = (now: number, m: number) => new Date(now + m * 60_000).toISOString();
const L = (en: string, ta: string) => toJson({ en, ta });
const sha = (seed: string) => Array.from({ length: 64 }, (_, i) => '0123456789abcdef'[(seed.charCodeAt(i % seed.length) + i * 7) % 16]).join('');

// ---------------------------------------------------------------------------
// Rule catalogue (rule_definitions). threshold_schema carries bilingual titles for the form.
// ---------------------------------------------------------------------------
interface ParamDef {
  type: 'number' | 'integer' | 'boolean' | 'string';
  title: { en: string; ta: string };
  minimum?: number;
  maximum?: number;
  default: number | boolean | string;
  unit?: 's' | 'min' | 'h' | 'count' | 'pct';
  enum?: string[];
}
function rd(
  ruleId: string, name: [string, string], description: [string, string], severity: T.Severity, zoneKinds: T.ZoneKind[], phase: 'v1' | 'v1.5' | 'v2',
  verify: boolean, params: Record<string, ParamDef>, required: string[] = [], cooldown = 300, schedule: 'always' | 'business_hours' | 'after_hours' = 'always',
): T.RuleDefinition {
  const [vertical] = ruleId.split('.');
  return {
    id: ruleId, pack: ruleId.split('.').slice(0, 2).join('.'), vertical, name: L(...name), description: L(...description), logic: description[0],
    default_severity: severity, default_cooldown_s: cooldown, default_schedule_kind: schedule, required_zone_kinds: zoneKinds, required_camera_kinds: [],
    default_thresholds: toJson(Object.fromEntries(Object.entries(params).map(([k, p]) => [k, p.default]))),
    threshold_schema: toJson({ type: 'object', properties: params, required }),
    verification_default: toJson(verify ? { mode: 'vlm', min_score: 0.6, frames: 6 } : { mode: 'none' }),
    requires_erp: false, requires_consent: ruleId.includes('attendance'), emits_alert: !ruleId.includes('footfall'), phase, difficulty: 'medium', enabled: true, version: 1,
    created_at: '2026-11-01T00:00:00.000Z', updated_at: '2026-11-01T00:00:00.000Z',
  };
}
const t = (en: string, ta: string) => ({ en, ta });

export const RULE_DEFINITIONS: T.RuleDefinition[] = [
  rd('jewellery.security.covered_face_entry', ['Helmet / mask at entry', 'நுழைவில் ஹெல்மெட் / முகமூடி'], ['Covered face detected in the door zone during business hours.', 'வணிக நேரத்தில் கதவுப் பகுதியில் மூடிய முகம் கண்டறியப்பட்டது.'], 'high', ['entrance'], 'v1', true, {
    min_confidence: { type: 'number', title: t('Minimum confidence', 'குறைந்தபட்ச நம்பகத்தன்மை'), minimum: 0.3, maximum: 0.99, default: 0.7 },
    min_duration_s: { type: 'integer', title: t('Seconds in zone', 'பகுதியில் விநாடிகள்'), minimum: 1, maximum: 60, default: 3, unit: 's' },
  }, ['min_confidence'], 120, 'business_hours'),
  rd('jewellery.security.after_hours_intrusion', ['After-hours intrusion', 'வேலை நேரத்திற்குப் பின் ஊடுருவல்'], ['Person detected in any zone outside configured hours.', 'அமைக்கப்பட்ட நேரத்திற்கு வெளியே ஒருவர் கண்டறியப்பட்டார்.'], 'critical', [], 'v1', true, {
    min_persons: { type: 'integer', title: t('Minimum people', 'குறைந்தபட்ச நபர்கள்'), minimum: 1, maximum: 10, default: 1, unit: 'count' },
  }, [], 300, 'after_hours'),
  rd('jewellery.security.safe_opening', ['Safe / locker opening', 'பெட்டகம் / லாக்கர் திறப்பு'], ['Person in the safe zone with door-state change; alert outside allowed hours.', 'பெட்டகப் பகுதியில் கதவு நிலை மாற்றம்; அனுமதி நேரத்திற்கு வெளியே எச்சரிக்கை.'], 'high', ['safe'], 'v1', false, {
    log_all: { type: 'boolean', title: t('Log every opening', 'ஒவ்வொரு திறப்பையும் பதிவு செய்'), default: true },
  }, [], 60),
  rd('jewellery.counter.tray_out_too_long', ['Tray out too long', 'தட்டு நீண்ட நேரம் வெளியே'], ['Tray on the counter longer than the configured minutes.', 'அமைக்கப்பட்ட நிமிடங்களுக்கு மேல் தட்டு கவுண்டரில் உள்ளது.'], 'high', ['counter_surface'], 'v1', true, {
    max_minutes: { type: 'integer', title: t('Maximum minutes', 'அதிகபட்ச நிமிடங்கள்'), minimum: 1, maximum: 120, default: 10, unit: 'min' },
  }, ['max_minutes'], 600, 'business_hours'),
  rd('jewellery.counter.customer_alone_with_tray', ['Customer alone with open tray', 'திறந்த தட்டுடன் வாடிக்கையாளர் தனியாக'], ['Tray present, customer side occupied and staff zone empty.', 'தட்டு உள்ளது, வாடிக்கையாளர் பக்கம் நிரம்பியுள்ளது, ஊழியர் பகுதி காலியாக உள்ளது.'], 'critical', ['counter_surface', 'counter_staff', 'counter_customer'], 'v1', true, {
    max_seconds: { type: 'integer', title: t('Seconds alone', 'தனியாக விநாடிகள்'), minimum: 5, maximum: 600, default: 20, unit: 's' },
  }, [], 120, 'business_hours'),
  rd('jewellery.counter.unattended', ['Counter unattended', 'கவுண்டர் கவனிப்பின்றி'], ['Staff zone empty during business hours.', 'வணிக நேரத்தில் ஊழியர் பகுதி காலியாக உள்ளது.'], 'medium', ['counter_staff'], 'v1', false, {
    max_minutes: { type: 'integer', title: t('Maximum minutes', 'அதிகபட்ச நிமிடங்கள்'), minimum: 1, maximum: 60, default: 5, unit: 'min' },
  }, [], 600, 'business_hours'),
  rd('jewellery.staff.phone_use', ['Phone use at counter', 'கவுண்டரில் கைப்பேசி பயன்பாடு'], ['Staff using a phone in the staff zone for too long.', 'ஊழியர் பகுதியில் நீண்ட நேரம் கைப்பேசி பயன்பாடு.'], 'low', ['staff_area'], 'v1', false, {
    max_seconds: { type: 'integer', title: t('Seconds', 'விநாடிகள்'), minimum: 10, maximum: 900, default: 60, unit: 's' },
  }, [], 1800, 'business_hours'),
  rd('jewellery.sales.footfall', ['Footfall counting', 'வருகை எண்ணிக்கை'], ['Line-crossing count at the door, by hour.', 'கதவில் கோடு கடக்கும் எண்ணிக்கை, மணிநேர வாரியாக.'], 'info', ['door_line'], 'v1', false, {
    direction: { type: 'string', title: t('Entry direction', 'நுழைவு திசை'), default: 'up', enum: ['up', 'down', 'left', 'right'] },
  }),
  rd('logistics.gate.plate_seen', ['Number-plate gate ledger', 'எண் பலகை வாயில் பதிவேடு'], ['Reads Indian plates at the gate; the gateway pairs entry/exit visits.', 'வாயிலில் இந்திய எண் பலகைகளைப் படித்து நுழைவு/வெளியேற்றத்தை இணைக்கிறது.'], 'info', ['gate_lane'], 'v1', false, {
    flag_unknown: { type: 'boolean', title: t('Flag trucks not in ERP / e-way bill', 'ERP / இ-வே பில்லில் இல்லாத லாரிகளைக் குறி'), default: true },
    min_ocr_confidence: { type: 'number', title: t('Minimum OCR confidence', 'குறைந்தபட்ச OCR நம்பகத்தன்மை'), minimum: 0.5, maximum: 0.99, default: 0.8 },
  }),
  rd('logistics.gate.detention_exceeded', ['Detention over limit', 'அனுமதி நேரத்தை மீறிய தங்கல்'], ['Truck on site longer than N hours.', 'N மணிநேரத்துக்கு மேல் லாரி வளாகத்தில் உள்ளது.'], 'medium', ['gate_lane'], 'v1', false, {
    max_hours: { type: 'number', title: t('Maximum hours', 'அதிகபட்ச மணிநேரம்'), minimum: 0.5, maximum: 72, default: 4, unit: 'h' },
  }, ['max_hours'], 3600),
  rd('logistics.dock.idle_with_truck', ['Idle dock with truck waiting', 'லாரி காத்திருக்கும் செயலற்ற டாக்'], ['Truck present but no loading activity.', 'லாரி உள்ளது ஆனால் ஏற்றுதல் செயல்பாடு இல்லை.'], 'medium', ['dock'], 'v1', false, {
    max_idle_minutes: { type: 'integer', title: t('Idle minutes', 'செயலற்ற நிமிடங்கள்'), minimum: 5, maximum: 240, default: 20, unit: 'min' },
  }),
  rd('logistics.safety.fire_smoke', ['Fire / smoke', 'தீ / புகை'], ['Fire or smoke detected and verified; always high priority.', 'தீ அல்லது புகை கண்டறியப்பட்டு சரிபார்க்கப்பட்டது; எப்போதும் உயர் முன்னுரிமை.'], 'critical', [], 'v1', true, {
    min_confidence: { type: 'number', title: t('Minimum confidence', 'குறைந்தபட்ச நம்பகத்தன்மை'), minimum: 0.3, maximum: 0.99, default: 0.6 },
  }, [], 60),
  rd('logistics.safety.ppe_missing', ['PPE missing (vest / helmet)', 'பாதுகாப்பு உடை இல்லை (வேஸ்ட் / ஹெல்மெட்)'], ['Person without vest or helmet in a PPE zone.', 'PPE பகுதியில் வேஸ்ட் அல்லது ஹெல்மெட் இல்லாத நபர்.'], 'medium', ['dock', 'restricted'], 'v1', false, {
    require_helmet: { type: 'boolean', title: t('Require helmet', 'ஹெல்மெட் தேவை'), default: true },
    require_vest: { type: 'boolean', title: t('Require vest', 'வேஸ்ட் தேவை'), default: true },
  }),
  rd('platform.health.camera_tamper', ['Camera tamper', 'கேமரா சேதப்படுத்தல்'], ['View blocked, moved or blurred.', 'காட்சி மறைக்கப்பட்டது, நகர்த்தப்பட்டது அல்லது மங்கலானது.'], 'high', [], 'v1', false, {
    brightness_drop_pct: { type: 'integer', title: t('Brightness drop %', 'ஒளிர்வு குறைவு %'), minimum: 30, maximum: 100, default: 80, unit: 'pct' },
  }, [], 900),
  rd('platform.health.camera_offline', ['Camera offline', 'கேமரா இணைப்பில் இல்லை'], ['No frames received for N minutes.', 'N நிமிடங்களாக பிரேம்கள் பெறப்படவில்லை.'], 'medium', [], 'v1', false, {
    offline_minutes: { type: 'integer', title: t('Minutes before alert', 'எச்சரிக்கைக்கு முன் நிமிடங்கள்'), minimum: 2, maximum: 60, default: 2, unit: 'min' },
  }, [], 900),
];

const ALERT_TEMPLATES: { rule: string; sev: T.Severity; en: string; ta: string }[] = [
  { rule: 'jewellery.counter.tray_out_too_long', sev: 'high', en: 'Tray out for 14 min at Counter 2', ta: 'கவுண்டர் 2-ல் தட்டு 14 நிமிடங்களாக வெளியே' },
  { rule: 'jewellery.counter.customer_alone_with_tray', sev: 'critical', en: 'Customer alone with open tray', ta: 'திறந்த தட்டுடன் வாடிக்கையாளர் தனியாக' },
  { rule: 'jewellery.security.covered_face_entry', sev: 'high', en: 'Masked person at main entrance', ta: 'முதன்மை நுழைவாயிலில் முகமூடி அணிந்த நபர்' },
  { rule: 'jewellery.counter.unattended', sev: 'medium', en: 'Counter 1 unattended for 7 min', ta: 'கவுண்டர் 1 7 நிமிடங்களாக கவனிப்பின்றி' },
  { rule: 'jewellery.staff.phone_use', sev: 'low', en: 'Phone use at counter for 3 min', ta: 'கவுண்டரில் 3 நிமிடம் கைப்பேசி பயன்பாடு' },
  { rule: 'platform.health.camera_tamper', sev: 'high', en: 'Camera view blocked', ta: 'கேமரா காட்சி மறைக்கப்பட்டது' },
  { rule: 'jewellery.security.after_hours_intrusion', sev: 'critical', en: 'Person detected after hours', ta: 'வேலை நேரத்திற்குப் பின் நபர் கண்டறியப்பட்டார்' },
];

/** Checklist items stored in site_surveys.checklist (jsonb). */
export interface SurveyItem {
  id: string;
  list: 'checklist' | 'install_steps';
  label: { en: string; ta: string };
  done: boolean;
  note: string | null;
}

export interface MockMembership {
  id: string;
  user_id: string;
  role_key: string;
  scope_type: 'global' | 'dealer' | 'tenant' | 'site';
  tenant_id: string | null;
  site_id: string | null;
  dealer_id: string | null;
  expires_at: string | null;
}
export interface MockImpersonation {
  id: string;
  token: string;
  actor_id: string;
  user_id: string;
  tenant_id: string;
  expires_at: string;
  ended: boolean;
}
export interface MockPushDevice extends T.PushDevice {
  user_id: string;
  token: string;
}

export interface MockDb {
  now: number;
  seq: number;
  users: MockUser[];
  memberships: MockMembership[];
  impersonations: MockImpersonation[];
  tenants: T.Tenant[];
  dealers: T.Dealer[];
  dealerTenants: { dealer_id: string; tenant_id: string; commission_bps: number }[];
  commissions: T.Commission[];
  sites: T.Site[];
  recorders: T.Recorder[];
  cameras: T.Camera[];
  cameraHealth: T.CameraHealth[];
  zones: T.Zone[];
  configVersions: T.ConfigVersion[];
  ruleDefinitions: T.RuleDefinition[];
  ruleConfigs: T.RuleConfig[];
  alerts: T.Alert[];
  alertDeliveries: T.AlertDelivery[];
  alertAcks: T.AlertAck[];
  events: T.WmEvent[];
  clips: T.Clip[];
  evidencePacks: T.EvidencePack[];
  vehicles: T.VehicleSeen[];
  staff: T.StaffMember[];
  staffConsents: T.StaffConsent[];
  integrations: T.Integration[];
  integrationRuns: T.IntegrationRun[];
  apiKeys: T.ApiKey[];
  roles: T.Role[];
  escalationPolicies: T.EscalationPolicy[];
  notificationPolicies: T.NotificationPolicy[];
  pushDevices: MockPushDevice[];
  plans: T.Plan[];
  subscriptions: T.Subscription[];
  invoices: T.Invoice[];
  dataRequests: T.DataRequest[];
  retentionPolicies: T.RetentionPolicy[];
  emergencies: T.Emergency[];
  audit: T.AuditEntry[];
  flags: T.FeatureFlag[];
  aiConfigs: T.AiProviderConfig[];
  aiUsage: T.AiUsage[];
  incidents: T.Incident[];
  incidentTimeline: T.IncidentTimelineEntry[];
  tickets: T.SupportTicket[];
  maintenance: T.MaintenanceWindow[];
  surveys: T.SiteSurvey[];
  inbox: T.InboxItem[];
  conversations: (T.Conversation & { user_id: string | null })[];
  chatMessages: (T.ConversationMessage & { conversation_id: string; tenant_id: string })[];
  dealerLeads: T.DealerLead[];
  payments: T.Payment[];
  /** camera id → epoch ms of the last reconnect (per-camera rate limit). */
  reconnects: Record<string, number>;
  /** id → technician_id (site_surveys.technician_id). */
  dlq: { subject: string; count: number }[];
  /**
   * Per-area mock tables (UI v2). Area fixture files (src/mocks/areas/<area>.fixtures.ts) keep their own
   * rows here through `areaStore(db, '<area>', init)` instead of adding fields to this interface.
   */
  ext: Record<string, unknown>;
}

export function createMockDb(now = Date.now()): MockDb {
  const created = minutesAgo(now, 60 * 24 * 120);
  const tenants: T.Tenant[] = [
    { id: TENANT_LAKSHMI, name: 'Lakshmi Jewellers', slug: 'lakshmi-jewellers', legal_name: 'Lakshmi Jewellers Pvt Ltd', vertical: 'jewellery', status: 'active', timezone: 'Asia/Kolkata', default_locale: 'ta', gstin: '33AAACL1234F1Z5', state_code: '33', data_region: 'in', settings: toJson({ city: 'Chennai' }), created_at: created, updated_at: created },
    { id: TENANT_KAVERI, name: 'Kaveri Logistics', slug: 'kaveri-logistics', legal_name: 'Kaveri Logistics LLP', vertical: 'logistics', status: 'active', timezone: 'Asia/Kolkata', default_locale: 'en', state_code: '33', data_region: 'in', settings: toJson({ city: 'Coimbatore' }), created_at: minutesAgo(now, 60 * 24 * 80), updated_at: created },
    { id: TENANT_MURUGAN, name: 'Sri Murugan Gold House', slug: 'sri-murugan-gold', vertical: 'jewellery', status: 'grace', grace_until: minutesAhead(now, 60 * 24 * 5), timezone: 'Asia/Kolkata', default_locale: 'ta', state_code: '33', data_region: 'in', settings: toJson({ city: 'Madurai' }), created_at: minutesAgo(now, 60 * 24 * 40), updated_at: created },
    { id: TENANT_FREIGHT, name: 'TN Freight Movers', slug: 'tn-freight', vertical: 'logistics', status: 'shadow', shadow_mode_until: minutesAhead(now, 60 * 24 * 8), timezone: 'Asia/Kolkata', default_locale: 'en', state_code: '33', data_region: 'in', settings: toJson({ city: 'Hosur' }), created_at: minutesAgo(now, 60 * 24 * 6), updated_at: created },
  ];

  const site = (sid: string, tenantId: string, name: string, code: string, kind: T.SiteKind, conn: T.SiteConnection, line1: string, city: string, open: string, close: string): T.Site => ({
    id: sid, tenant_id: tenantId, name, code, kind, status: 'active', connection_mode: conn, timezone: 'Asia/Kolkata',
    address: toJson({ line1, city, state: 'Tamil Nadu' }), business_hours: toJson({ open, close, days: [1, 2, 3, 4, 5, 6] }),
    shadow_mode_until: null, upload_mbps_tested: 12, config_version: 3, created_at: created, updated_at: created,
  });
  const sites: T.Site[] = [
    site(SITE_TNAGAR, TENANT_LAKSHMI, 'T. Nagar Showroom', 'TNR', 'showroom', 'connector', '42 Usman Road, T. Nagar', 'Chennai', '10:00', '21:00'),
    site(SITE_MYLAPORE, TENANT_LAKSHMI, 'Mylapore Branch', 'MYL', 'shop', 'direct_fibre', '7 Kutchery Road, Mylapore', 'Chennai', '10:00', '20:30'),
    site(SITE_PEELAMEDU, TENANT_KAVERI, 'Peelamedu Warehouse', 'PLM', 'warehouse', 'connector', 'SIDCO Industrial Estate', 'Coimbatore', '06:00', '22:00'),
    { ...site(SITE_HOSUR, TENANT_FREIGHT, 'Hosur Hub', 'HSR', 'hub', 'connector', 'SIPCOT Phase II', 'Hosur', '00:00', '23:59'), status: 'onboarding' },
  ];

  const recorders: T.Recorder[] = [
    [id(4, 1), SITE_TNAGAR, TENANT_LAKSHMI, 'dahua', '10.8.0.11', 8, 'XVR5108HS'],
    [id(4, 2), SITE_MYLAPORE, TENANT_LAKSHMI, 'xmeye', '10.8.0.12', 4, 'AHB7804'],
    [id(4, 3), SITE_PEELAMEDU, TENANT_KAVERI, 'hikvision', '10.8.0.21', 8, 'DS-7608NI'],
  ].map(([rid, sid, tid, vendor, host, ch, model]) => ({
    id: rid as string, site_id: sid as string, tenant_id: tid as string, name: `DVR ${model as string}`, vendor: vendor as string, host: host as string, rtsp_port: 554, http_port: 80,
    channels: ch as number, model: model as string, firmware: 'V4.001', status: 'online', has_credentials: true, auth_failures: 0, clock_offset_ms: 120,
    last_seen_at: minutesAgo(now, 0), config_version: 1, created_at: created, updated_at: created,
  }));

  const camDefs: [string, string, number, T.CameraStatus, string | null, T.CameraKind][] = [
    [SITE_TNAGAR, 'Main entrance', 1, 'online', null, 'entrance'],
    [SITE_TNAGAR, 'Counter 1 overhead', 2, 'online', null, 'counter_overhead'],
    [SITE_TNAGAR, 'Counter 2 overhead', 3, 'online', null, 'counter_overhead'],
    [SITE_TNAGAR, 'Safe room', 4, 'online', null, 'safe'],
    [SITE_TNAGAR, 'Billing desk', 5, 'online', null, 'general'],
    [SITE_TNAGAR, 'Street view', 6, 'online', null, 'perimeter'],
    [SITE_MYLAPORE, 'Entrance', 1, 'online', null, 'entrance'],
    [SITE_MYLAPORE, 'Counter', 2, 'online', null, 'counter_overhead'],
    [SITE_MYLAPORE, 'Back office', 3, 'offline', 'No frames for 9 min (DVR channel down)', 'general'],
    [SITE_MYLAPORE, 'Locker', 4, 'tampered', 'View blocked (brightness drop 92%)', 'safe'],
    [SITE_PEELAMEDU, 'Main gate ANPR', 1, 'online', null, 'anpr'],
    [SITE_PEELAMEDU, 'Exit gate ANPR', 2, 'online', null, 'anpr'],
    [SITE_PEELAMEDU, 'Dock 1', 3, 'online', null, 'dock'],
    [SITE_PEELAMEDU, 'Dock 2', 4, 'degraded', 'Bandwidth low: keyframe-only mode', 'dock'],
    [SITE_PEELAMEDU, 'Yard', 5, 'online', null, 'perimeter'],
    [SITE_PEELAMEDU, 'Warehouse aisle', 6, 'online', null, 'general'],
  ];
  const cameras: T.Camera[] = [];
  const cameraHealth: T.CameraHealth[] = [];
  camDefs.forEach(([siteId, name, ch, status, reason, kind], i) => {
    const s = sites.find((x) => x.id === siteId)!;
    const cid = id(5, i + 1);
    const lastFrame = status === 'offline' ? minutesAgo(now, 9) : minutesAgo(now, 0);
    cameras.push({
      id: cid, tenant_id: s.tenant_id, site_id: siteId, recorder_id: recorders.find((r) => r.site_id === siteId)?.id ?? null, name, channel: ch, kind, status, status_reason: reason,
      last_frame_at: lastFrame, analysis_enabled: true, analysis_fps: 5, codec: i % 3 ? 'h264' : 'h265', resolution: kind === 'anpr' || kind === 'counter_overhead' ? '1920x1080' : '704x576',
      use_main_stream: kind === 'anpr' || kind === 'counter_overhead', has_credentials: true, config_version: 1, created_at: created, updated_at: created,
    });
    cameraHealth.push({
      camera_id: cid, tenant_id: s.tenant_id, site_id: siteId, status, reason, last_frame_at: lastFrame, consecutive_failures: status === 'online' ? 0 : 4,
      fps_in: status === 'online' ? 5 : status === 'degraded' ? 1 : 0, bitrate_kbps: status === 'online' ? 512 : status === 'degraded' ? 128 : 0, reported_at: minutesAgo(now, 0), updated_at: minutesAgo(now, 0),
    });
  });

  const counterCam = cameras[1]!;
  const zone = (zid: string, name: string, kind: T.ZoneKind, polygon: number[][], version: number): T.Zone => ({
    id: zid, tenant_id: TENANT_LAKSHMI, site_id: SITE_TNAGAR, camera_id: counterCam.id, name, kind, polygon: toJson(polygon), shape_type: 'polygon', enabled: true,
    direction: null, attributes: toJson({}), version, created_by: id(9, 4), created_at: minutesAgo(now, 60 * 24 * 30), updated_at: minutesAgo(now, 60 * 24 * 2),
  });
  const zones: T.Zone[] = [
    zone(id(6, 1), 'Counter top', 'counter_surface', [[0.2, 0.45], [0.8, 0.45], [0.8, 0.7], [0.2, 0.7]], 2),
    zone(id(6, 2), 'Staff side', 'counter_staff', [[0.15, 0.05], [0.85, 0.05], [0.85, 0.42], [0.15, 0.42]], 1),
  ];
  const configVersions: T.ConfigVersion[] = [
    { id: 101, tenant_id: TENANT_LAKSHMI, site_id: SITE_TNAGAR, entity_type: 'zones', entity_id: id(6, 1), operation: 'INSERT', changed_by: id(9, 4), created_at: minutesAgo(now, 60 * 24 * 30), snapshot: toJson({ ...zones[0], polygon: [[0.25, 0.5], [0.75, 0.5], [0.75, 0.7], [0.25, 0.7]], version: 1 }) },
    { id: 102, tenant_id: TENANT_LAKSHMI, site_id: SITE_TNAGAR, entity_type: 'zones', entity_id: id(6, 2), operation: 'INSERT', changed_by: id(9, 4), created_at: minutesAgo(now, 60 * 24 * 10), snapshot: toJson(zones[1]) },
    { id: 103, tenant_id: TENANT_LAKSHMI, site_id: SITE_TNAGAR, entity_type: 'zones', entity_id: id(6, 1), operation: 'UPDATE', changed_by: id(9, 4), created_at: minutesAgo(now, 60 * 24 * 2), snapshot: toJson(zones[0]) },
    { id: 104, tenant_id: TENANT_LAKSHMI, site_id: SITE_TNAGAR, entity_type: 'rule_configs', entity_id: id(7, 1), operation: 'INSERT', changed_by: id(9, 4), created_at: minutesAgo(now, 60 * 24 * 3), snapshot: toJson({ id: id(7, 1), rule_id: 'jewellery.counter.tray_out_too_long', thresholds: { max_minutes: 15 }, version: 1 }) },
  ];

  const ruleConfig = (rid: string, ruleId: string, cameraId: string | null | undefined, zoneIds: string[], enabled: boolean, severity: T.Severity, thresholds: Record<string, unknown>, cooldown: number, mode: T.VerificationMode, version: number): T.RuleConfig => ({
    id: rid, tenant_id: TENANT_LAKSHMI, site_id: SITE_TNAGAR, camera_id: cameraId ?? null, rule_id: ruleId, enabled, shadow: false, severity, thresholds: toJson(thresholds), zone_ids: zoneIds,
    schedule_id: null, cooldown_s: cooldown, verification_policy: toJson(mode === 'none' ? { mode } : { mode, min_score: 0.6, frames: 6 }), escalation_policy_id: id(28, 1),
    notification_policy_id: null, version, updated_by: id(9, 4), created_at: minutesAgo(now, 60 * 24 * 3), updated_at: minutesAgo(now, 60 * 24),
  });
  const ruleConfigs: T.RuleConfig[] = [
    ruleConfig(id(7, 1), 'jewellery.counter.tray_out_too_long', counterCam.id, [id(6, 1)], true, 'high', { max_minutes: 10 }, 600, 'vlm', 2),
    ruleConfig(id(7, 2), 'jewellery.security.after_hours_intrusion', null, [], true, 'critical', { min_persons: 1 }, 300, 'vlm', 1),
    ruleConfig(id(7, 3), 'jewellery.staff.phone_use', counterCam.id, [id(6, 2)], false, 'low', { max_seconds: 60 }, 1800, 'none', 1),
  ];

  const tenantCams = cameras.filter((c) => c.tenant_id === TENANT_LAKSHMI);
  const alerts: T.Alert[] = [];
  const events: T.WmEvent[] = [];
  const clips: T.Clip[] = [];
  const alertDeliveries: T.AlertDelivery[] = [];
  const alertAcks: T.AlertAck[] = [];
  for (let i = 0; i < 24; i++) {
    const tpl = ALERT_TEMPLATES[i % ALERT_TEMPLATES.length]!;
    const cam = tenantCams[i % tenantCams.length]!;
    const camSite = sites.find((s) => s.id === cam.site_id)!;
    const at = minutesAgo(now, 7 + i * 47);
    const status: T.AlertStatus = i < 5 ? 'open' : i % 5 === 0 ? 'false_alarm' : i % 7 === 0 ? 'real_incident' : 'acknowledged';
    const aid = id(8, i + 1);
    const eid = id(10, i + 1);
    const clipId = id(29, i + 1);
    const verification = i === 2
      ? { status: 'unverified', provider: null, model: null, score: null, reason: 'All verifiers unavailable; sent unverified (A01)' }
      : { status: 'verified', provider: 'vertex-gemini', model: 'gemini-2.5-flash', score: 0.86, reason: 'Tray visible on counter, no staff in staff zone' };
    const snapshotKey = `${TENANT_LAKSHMI}/${cam.site_id}/${cam.id}/2026/12/01/${eid}.jpg`;
    alerts.push({
      id: aid, event_id: eid, tenant_id: TENANT_LAKSHMI, site_id: cam.site_id, camera_id: cam.id, rule_id: tpl.rule, severity: tpl.sev, status,
      title: L(i === 2 ? `Unverified: ${tpl.en}` : tpl.en, i === 2 ? `சரிபார்க்கப்படவில்லை: ${tpl.ta}` : tpl.ta),
      body: L(`${tpl.en} — ${camSite.name}, ${cam.name}`, `${tpl.ta} — ${camSite.name}, ${cam.name}`),
      unverified: i === 2, clip_id: i % 4 === 3 ? null : clipId, snapshot_key: snapshotKey, dedupe_key: `${tpl.rule}:${cam.id}:${i}`, escalation_level: 1,
      escalation_policy_id: id(28, 1), event_started_at: at, created_at: at, updated_at: at, is_shadow: false, legal_hold: false, collapsed_count: 0,
      acknowledged_at: status === 'open' ? null : minutesAgo(now, 4 + i * 47), acknowledged_by: status === 'open' ? null : id(9, 5),
    });
    events.push({
      id: eid, tenant_id: TENANT_LAKSHMI, site_id: cam.site_id, camera_id: cam.id, rule_id: tpl.rule, pack: tpl.rule.split('.').slice(0, 2).join('.'), severity: tpl.sev,
      started_at: at, ended_at: minutesAgo(now, 5 + i * 47), detected_at: at, received_at: at, confidence: 0.82, verification: toJson(verification), verification_status: verification.status,
      attributes: toJson({ duration_s: 120 + i * 13 }), objects: toJson([{ track_id: `t${i}`, class: 'person', bbox: [0.3, 0.2, 0.2, 0.5], score: 0.91 }]),
      caption: `${tpl.en} near ${cam.name}`, snapshot_key: snapshotKey, zone_ids: [], clip_request_id: clipId, schema_version: 1, is_shadow: false, legal_hold: false,
    });
    if (i % 4 !== 3) {
      clips.push({ id: clipId, tenant_id: TENANT_LAKSHMI, site_id: cam.site_id, camera_id: cam.id, event_id: eid, status: i % 4 === 1 ? 'failed' : 'ready', quality: 'sub', reason: 'event',
        from_ts: at, to_ts: minutesAgo(now, 6 + i * 47), duration_s: 30, size_bytes: 2_400_000, storage_bucket: 'clips', storage_key: `${TENANT_LAKSHMI}/${cam.site_id}/${clipId}.mp4`,
        sha256: sha(clipId), error: i % 4 === 1 ? 'not_in_buffer' : null, created_at: at, ready_at: at, expires_at: minutesAhead(now, 60 * 24 * 30) });
    }
    alertDeliveries.push(
      { id: i * 2 + 1, alert_id: aid, tenant_id: TENANT_LAKSHMI, recipient_user_id: id(9, 4), channel: 'whatsapp', status: 'read', provider: 'meta', attempt: 1, at: minutesAgo(now, 6 + i * 47), created_at: at },
      { id: i * 2 + 2, alert_id: aid, tenant_id: TENANT_LAKSHMI, recipient_user_id: id(9, 5), channel: 'whatsapp', status: 'delivered', provider: 'meta', attempt: 1, at: minutesAgo(now, 6 + i * 47), created_at: at },
    );
    if (status !== 'open') {
      alertAcks.push({ id: id(30, i + 1), alert_id: aid, tenant_id: TENANT_LAKSHMI, user_id: id(9, 5), action: status === 'false_alarm' ? 'false_alarm' : status === 'real_incident' ? 'real_incident' : 'ack', via: i % 2 ? 'whatsapp' : 'web', note: null, at: minutesAgo(now, 4 + i * 47), created_at: minutesAgo(now, 4 + i * 47) });
    }
  }
  const plates = ['TN37CK4521', 'TN38BZ9902', 'KA01AB1234', 'TN66Q7781', 'MH12PQ5566'];
  const gateCam = cameras[10]!;
  const vehicles: T.VehicleSeen[] = [];
  plates.forEach((plate, i) => {
    const eid = id(11, i + 1);
    events.push({
      id: eid, tenant_id: TENANT_KAVERI, site_id: gateCam.site_id, camera_id: gateCam.id, rule_id: 'logistics.gate.plate_seen', pack: 'logistics.gate', severity: 'info',
      started_at: minutesAgo(now, 30 + i * 90), ended_at: null, detected_at: minutesAgo(now, 30 + i * 90), confidence: 0.93, verification: toJson({ status: 'skipped' }), verification_status: 'skipped',
      attributes: toJson({ plate, direction: 'entry', plate_confidence: 0.93 }), objects: toJson([]), caption: `Truck ${plate} entered main gate`, snapshot_key: null, zone_ids: [], schema_version: 1,
    });
    const exited = i === 1 || i === 3;
    vehicles.push({
      id: id(31, i + 1), tenant_id: TENANT_KAVERI, site_id: SITE_PEELAMEDU, plate, plate_confidence: 0.93, entry_at: minutesAgo(now, 30 + i * 90), entry_camera_id: gateCam.id, entry_event_id: eid,
      exit_at: exited ? minutesAgo(now, 10 + i * 40) : null, exit_camera_id: exited ? cameras[11]!.id : null, dwell_seconds: exited ? (20 + i * 50) * 60 : null,
      status: exited ? 'exited' : 'on_site', expected: i !== 2, vehicle_class: 'truck', created_at: minutesAgo(now, 30 + i * 90), updated_at: minutesAgo(now, 10),
    });
  });

  const staff: T.StaffMember[] = [
    [id(12, 1), 'Meena K', 'Sales — Counter 1', '+919840014410', SITE_TNAGAR],
    [id(12, 2), 'Suresh P', 'Sales — Counter 2', '+919840027781', SITE_TNAGAR],
    [id(12, 3), 'Anitha R', 'Cashier', '+919840030921', SITE_TNAGAR],
    [id(12, 4), 'Vignesh S', 'Security guard', '+919840043345', SITE_MYLAPORE],
  ].map(([sid, name, designation, phone, siteId], i) => ({
    id: sid, tenant_id: TENANT_LAKSHMI, site_id: siteId, full_name: name, designation, phone_e164: phone, employee_code: `LJ-${101 + i}`, attendance_mode: i < 2 ? 'face' : 'manual',
    active: true, joined_on: '2025-04-01', left_on: null, created_at: created, updated_at: created,
  }));
  const consent = (cid: string, staffId: string, status: string, method: T.ConsentMethod, grantedAgo: number, withdrawnAgo: number | null): T.StaffConsent => ({
    id: cid, tenant_id: TENANT_LAKSHMI, staff_id: staffId, purpose: 'face_attendance', method, status, notice_version: '2026-01', notice_locale: 'ta',
    granted_at: minutesAgo(now, grantedAgo), withdrawn_at: withdrawnAgo === null ? null : minutesAgo(now, withdrawnAgo), withdrawal_reason: withdrawnAgo === null ? null : 'Staff request',
    recorded_by: id(9, 4), created_at: minutesAgo(now, grantedAgo), updated_at: minutesAgo(now, withdrawnAgo ?? grantedAgo),
  });
  const staffConsents: T.StaffConsent[] = [
    consent(id(32, 1), id(12, 1), 'granted', 'signed_paper', 60 * 24 * 60, null),
    consent(id(32, 2), id(12, 2), 'granted', 'e_sign', 60 * 24 * 58, null),
    consent(id(32, 4), id(12, 4), 'withdrawn', 'signed_paper', 60 * 24 * 90, 60 * 5),
  ];

  const systemRoles: T.Role[] = (['tenant_owner', 'tenant_admin', 'site_manager', 'viewer', 'auditor'] as const).map((r, i) => ({
    id: id(13, 10 + i), key: r, name: r.replace('_', ' ').replace(/^\w/, (c) => c.toUpperCase()), description: null, is_system: true, tenant_id: null,
    allowed_scopes: ['tenant', 'site'], permissions: gatewayPermissionsForRole(r), created_at: created, updated_at: created, deleted_at: null,
  }));
  const roles: T.Role[] = [
    ...systemRoles,
    { id: id(13, 1), key: 'night_supervisor', name: 'Night supervisor', description: 'Acknowledge alerts and trigger emergencies overnight', is_system: false, tenant_id: TENANT_LAKSHMI, allowed_scopes: ['tenant', 'site'],
      permissions: ['alert:read', 'alert:ack', 'camera:read', 'camera:live_view', 'clip:read', 'emergency:read', 'emergency:trigger'], created_at: created, updated_at: created, deleted_at: null },
  ];

  const memberships: MockMembership[] = MOCK_USERS.map((u, i) => ({
    id: id(33, i + 1), user_id: u.id, role_key: u.role, scope_type: u.tenant_id ? 'tenant' : u.dealer_id ? 'dealer' : 'global', tenant_id: u.tenant_id, site_id: null, dealer_id: u.dealer_id, expires_at: null,
  }));

  const plan = (pid: string, code: string, name: [string, string], price: number, retention: number, features: string[], vertical: string): T.Plan => ({
    id: pid, code, name: L(...name), description: `${name[0]} plan`, price_paise: price, billing_period: 'month', unit: 'camera', retention_days: retention, features: toJson(Object.fromEntries(features.map((f) => [f, true]))),
    gst_rate_bps: 1800, sac_code: '998319', active: true, is_custom: false, kind: 'subscription', vertical, min_quantity: 1, min_term_months: 1, created_at: created, updated_at: created,
  });
  const plans: T.Plan[] = [
    plan(id(34, 1), 'starter', ['Starter', 'தொடக்கம்'], 99_900, 7, ['alerts', 'whatsapp', 'health'], 'jewellery'),
    plan(id(34, 2), 'pro', ['Pro', 'புரோ'], 149_900, 30, ['alerts', 'whatsapp', 'health', 'reports', 'assistant', 'attendance'], 'jewellery'),
    plan(id(34, 3), 'enterprise', ['Enterprise', 'நிறுவனம்'], 199_900, 90, ['alerts', 'whatsapp', 'health', 'reports', 'assistant', 'attendance', 'erp_api', 'sso', 'evidence_packs'], 'logistics'),
  ];
  const subscriptions: T.Subscription[] = [
    { id: id(35, 1), tenant_id: TENANT_LAKSHMI, plan_id: plans[1]!.id, quantity: 10, retention_days: 30, status: 'active', billing_interval: 'month', dealer_id: DEALER_SECURETECH,
      current_period_start: minutesAgo(now, 60 * 24 * 21), current_period_end: minutesAhead(now, 60 * 24 * 9), mandate_provider: 'razorpay', mandate_type: 'upi_autopay', mandate_status: 'active',
      mandate_ref: 'lak****@okhdfcbank', mandate_max_paise: 2_500_000, grace_until: null, created_at: created, updated_at: created },
    { id: id(35, 2), tenant_id: TENANT_KAVERI, plan_id: plans[2]!.id, quantity: 6, retention_days: 90, status: 'active', billing_interval: 'month', current_period_start: minutesAgo(now, 60 * 24 * 10),
      current_period_end: minutesAhead(now, 60 * 24 * 20), mandate_status: null, created_at: created, updated_at: created },
    { id: id(35, 3), tenant_id: TENANT_MURUGAN, plan_id: plans[0]!.id, quantity: 4, retention_days: 30, status: 'past_due', billing_interval: 'month', dealer_id: DEALER_SECURETECH,
      current_period_start: minutesAgo(now, 60 * 24 * 35), current_period_end: minutesAgo(now, 60 * 24 * 5), mandate_status: 'failed', grace_until: minutesAhead(now, 60 * 24 * 5), created_at: created, updated_at: created },
  ];
  const invoices: T.Invoice[] = [0, 1, 2, 3].map((i) => {
    const tenantId = i === 3 ? TENANT_MURUGAN : TENANT_LAKSHMI;
    const sub = i === 3 ? 400_000 : 1_499_000;
    return {
      id: id(14, i + 1), tenant_id: tenantId, subscription_id: i === 3 ? id(35, 3) : id(35, 1), number: `WM/2026-27/${String(140 + i).padStart(5, '0')}`,
      period_start: ['2026-11-01', '2026-10-01', '2026-09-01', '2026-11-01'][i], period_end: ['2026-11-30', '2026-10-31', '2026-09-30', '2026-11-30'][i],
      issue_date: ['2026-12-01', '2026-11-01', '2026-10-01', '2026-11-01'][i], due_date: ['2026-12-08', '2026-11-08', '2026-10-08', '2026-11-08'][i],
      subtotal_paise: sub, taxable_paise: sub, cgst_paise: Math.round(sub * 0.09), sgst_paise: Math.round(sub * 0.09), igst_paise: 0, total_paise: Math.round(sub * 1.18),
      amount_paid_paise: i === 1 || i === 2 ? Math.round(sub * 1.18) : 0, status: i === 0 ? 'issued' : i === 3 ? 'overdue' : 'paid', currency: 'INR', gst_rate_bps: 1800,
      customer_legal_name: i === 3 ? 'Sri Murugan Gold House' : 'Lakshmi Jewellers Pvt Ltd', place_of_supply: '33', pdf_storage_key: null, created_at: created, updated_at: created,
    };
  });

  const escalationPolicies: T.EscalationPolicy[] = [
    { id: id(28, 1), tenant_id: TENANT_LAKSHMI, site_id: null, name: 'Default', is_default: true, min_severity: 'medium', repeat_last_level: false, version: 2,
      levels: toJson([{ level: 1, after_s: 0, channels: ['whatsapp'], targets: [{ user_id: id(9, 4) }, { user_id: id(9, 5) }] }, { level: 2, after_s: 120, channels: ['whatsapp', 'voice'], targets: [{ user_id: id(9, 6) }] }, { level: 3, after_s: 300, channels: ['voice'], targets: [{ watchman_support: true }] }]),
      created_at: created, updated_at: created },
  ];
  const notificationPolicies: T.NotificationPolicy[] = [
    { id: id(36, 1), tenant_id: TENANT_LAKSHMI, site_id: null, user_id: null, channels: ['whatsapp', 'push'], locale: 'ta', quiet_hours: toJson({ enabled: true, start: '22:30', end: '07:00', timezone: 'Asia/Kolkata' }),
      quiet_min_severity_passthrough: 'critical', digest_enabled: true, digest_time_local: '08:00', daily_summary: true, max_alerts_per_hour: 30, created_at: created, updated_at: created },
    { id: id(36, 2), tenant_id: TENANT_LAKSHMI, site_id: null, user_id: id(9, 4), channels: ['whatsapp', 'voice', 'push'], locale: 'ta', quiet_hours: toJson({ enabled: false, start: '23:00', end: '06:00', timezone: 'Asia/Kolkata' }),
      quiet_min_severity_passthrough: 'high', digest_enabled: false, daily_summary: true, created_at: created, updated_at: created },
  ];

  const audit: T.AuditEntry[] = [
    { id: id(20, 1), tenant_id: TENANT_LAKSHMI, occurred_at: minutesAgo(now, 15), actor_id: id(9, 5), actor_type: 'user', action: 'alert.ack', resource_type: 'alerts', resource_id: id(8, 6), actor_ip: '49.204.0.0', details: toJson({ action: 'ack' }) },
    { id: id(20, 2), tenant_id: TENANT_LAKSHMI, occurred_at: minutesAgo(now, 60 * 26), actor_id: id(9, 4), actor_type: 'user', action: 'zones.update', resource_type: 'zones', resource_id: id(6, 1), actor_ip: '49.204.0.0', details: toJson({ version: 2 }) },
    { id: id(20, 3), tenant_id: TENANT_LAKSHMI, occurred_at: minutesAgo(now, 60 * 30), actor_id: id(9, 2), actor_type: 'user', action: 'support.impersonation.start', resource_type: 'profiles', resource_id: id(9, 4), actor_ip: '10.0.0.5', details: toJson({ read_only: true, reason: 'Ticket WM-1042' }) },
    { id: id(20, 4), tenant_id: TENANT_LAKSHMI, occurred_at: minutesAgo(now, 60 * 48), actor_id: id(9, 4), actor_type: 'user', action: 'clip.url', resource_type: 'clips', resource_id: id(29, 3), actor_ip: '49.204.0.0', details: toJson({}) },
  ];

  const flag = (fid: string, key: string, description: string, enabled: boolean, pct: number, tenantId: string | null = null): T.FeatureFlag => ({
    id: fid, key, description, enabled, rollout_percent: pct, tenant_id: tenantId, site_id: null, is_kill_switch: false, value: null, expires_at: null, updated_by: id(9, 1), created_at: created, updated_at: minutesAgo(now, 60 * 24 * 3),
  });
  const flags: T.FeatureFlag[] = [
    flag(id(37, 1), 'assistant.voice_notes', 'Voice-note questions on WhatsApp (Sarvam STT)', true, 100),
    flag(id(37, 2), 'vision.tray_count_v15', 'Tray count in vs out (v1.5 beta)', false, 10),
    flag(id(37, 3), 'vision.tray_count_v15', 'Tray count in vs out (v1.5 beta)', true, 100, TENANT_LAKSHMI),
    flag(id(37, 4), 'search.semantic_events', 'Plain-language Tamil/English event search (VLM embeddings)', true, 50),
    flag(id(37, 5), 'notify.voice_fallback', 'Voice-call fallback for unacknowledged critical alerts', true, 100),
  ];

  const aiConfig = (cid: string, task: T.AiTask, chain: [T.AiProviderId, string][], budget: number, tenantId: string | null = null): T.AiProviderConfig => ({
    id: cid, task, tenant_id: tenantId, chain: toJson(chain.map(([provider, model]) => ({ provider, model, timeout_ms: 8000 }))), daily_budget_paise: budget, monthly_budget_paise: budget * 30,
    alert_at_percent: 80, enabled: true, pii_redaction: true, allow_cross_border: false, has_credentials: true, degrade_to: null, version: 1, updated_by: id(9, 3), created_at: created, updated_at: created,
  });
  const aiConfigs: T.AiProviderConfig[] = [
    aiConfig(id(21, 1), 'verify', [['vertex_gemini', 'gemini-2.5-flash'], ['anthropic', 'claude-haiku'], ['vllm', 'qwen2.5-vl-7b']], 1_000_000),
    aiConfig(id(21, 2), 'assistant', [['vertex_gemini', 'gemini-2.5-pro'], ['anthropic', 'claude-sonnet'], ['openai', 'gpt-4.1-mini']], 500_000),
    aiConfig(id(21, 3), 'transcribe', [['sarvam', 'saarika-v2'], ['vertex_gemini', 'gemini-2.5-flash']], 200_000),
    aiConfig(id(21, 4), 'verify', [['vertex_gemini', 'gemini-2.5-flash'], ['vllm', 'qwen2.5-vl-7b']], 150_000, TENANT_LAKSHMI),
  ];
  const usageRows: [T.AiProviderId, string, string, number, number, number][] = [
    ['vertex_gemini', 'gemini-2.5-flash', 'verify', 1820, 1, 220], ['vertex_gemini', 'gemini-2.5-pro', 'assistant', 2600, 1, 900], ['anthropic', 'claude-haiku', 'verify', 2400, 1, 180],
    ['openai', 'gpt-4.1-mini', 'assistant', 5100, 0, 140], ['openai', 'gpt-4.1-mini', 'assistant', 5300, 0, 0], ['vllm', 'qwen2.5-vl-7b', 'verify', 950, 1, 0], ['sarvam', 'saarika-v2', 'transcribe', 1300, 1, 60],
  ];
  const aiUsage: T.AiUsage[] = usageRows.map(([provider, model, task, latency, ok, cost], i) => ({
    id: i + 1, tenant_id: TENANT_LAKSHMI, provider, model, task, latency_ms: latency, status: ok ? 'ok' : 'error', cost_paise: cost, input_tokens: 1200, output_tokens: 80, images: task === 'verify' ? 6 : 0, at: minutesAgo(now, 5 + i * 11), request_id: `req-${i}`,
  }));

  const incidents: T.Incident[] = [
    { id: id(22, 1), kind: 'platform', title: 'Elevated WhatsApp delivery latency', priority: 'p2', status: 'monitoring', started_at: minutesAgo(now, 95), detected_at: minutesAgo(now, 95), resolved_at: null,
      affected_services: ['notifier'], affected_tenant_ids: [TENANT_LAKSHMI, TENANT_KAVERI], description: 'BSP reports degraded API', tenant_id: null, created_at: minutesAgo(now, 95), updated_at: minutesAgo(now, 40) },
    { id: id(22, 2), kind: 'platform', title: 'GPU node gpu-02 restarted (OOM)', priority: 'p3', status: 'resolved', started_at: minutesAgo(now, 60 * 30), detected_at: minutesAgo(now, 60 * 30), resolved_at: minutesAgo(now, 60 * 29),
      affected_services: ['vision-worker'], affected_tenant_ids: [TENANT_KAVERI], tenant_id: null, created_at: minutesAgo(now, 60 * 30), updated_at: minutesAgo(now, 60 * 29) },
  ];
  const incidentTimeline: T.IncidentTimelineEntry[] = [
    { id: 1, incident_id: id(22, 1), kind: 'note', body: 'p95 event→WhatsApp at 48 s; BSP reports degraded API.', actor_id: id(9, 3), internal: true, at: minutesAgo(now, 95) },
    { id: 2, incident_id: id(22, 1), kind: 'action', body: 'SMS fallback engaged for critical; latency recovering.', actor_id: id(9, 3), internal: true, at: minutesAgo(now, 40) },
  ];
  const tickets: T.SupportTicket[] = [
    { id: id(23, 1), number: 1042, tenant_id: TENANT_LAKSHMI, subject: 'Mylapore locker camera shows tampered', category: 'camera', priority: 'p2', status: 'open', assignee_id: id(9, 2), channel: 'whatsapp', created_at: minutesAgo(now, 60 * 4), updated_at: minutesAgo(now, 60), sla_due_at: minutesAhead(now, 60 * 4) },
    { id: id(23, 2), number: 1039, tenant_id: TENANT_KAVERI, subject: 'ANPR misreads on HSRP plates at night', category: 'alerts', priority: 'p3', status: 'pending_customer', assignee_id: null, channel: 'web', created_at: minutesAgo(now, 60 * 30), updated_at: minutesAgo(now, 60 * 5) },
    { id: id(23, 3), number: 1031, tenant_id: TENANT_MURUGAN, subject: 'UPI AutoPay mandate failed', category: 'billing', priority: 'p1', status: 'open', assignee_id: id(9, 2), channel: 'phone', created_at: minutesAgo(now, 60 * 50), updated_at: minutesAgo(now, 60 * 2) },
  ];

  const checklist = (items: SurveyItem[]) => toJson({ items });
  const item = (iid: string, list: SurveyItem['list'], en: string, ta: string, done: boolean): SurveyItem => ({ id: iid, list, label: { en, ta }, done, note: null });
  const surveys: T.SiteSurvey[] = [
    { id: id(27, 1), tenant_id: TENANT_FREIGHT, site_id: SITE_HOSUR, technician_id: id(9, 10), status: 'draft', upload_mbps: null, jitter_ms: null, notes: null, photo_keys: [], created_at: minutesAgo(now, 60 * 24), updated_at: minutesAgo(now, 60),
      checklist: checklist([
        item('power', 'checklist', 'UPS / stable power at DVR', 'DVR-க்கு UPS / நிலையான மின்சாரம்', true),
        item('upload', 'checklist', 'Upload ≥ 0.6 Mbps per camera (10-min test)', 'ஒரு கேமராவுக்கு ≥ 0.6 Mbps பதிவேற்றம் (10 நிமிட சோதனை)', false),
        item('substream', 'checklist', 'Substream enabled on every channel', 'ஒவ்வொரு சேனலிலும் சப்ஸ்ட்ரீம் இயக்கப்பட்டது', false),
        item('password', 'checklist', 'DVR default password changed', 'DVR இயல்புநிலை கடவுச்சொல் மாற்றப்பட்டது', true),
        item('views', 'checklist', 'Gate / dock cameras framed for plates', 'எண் பலகைகளுக்கு வாயில் / டாக் கேமராக்கள் சரிசெய்யப்பட்டது', false),
        item('router', 'install_steps', 'Plug WireGuard connector into shop LAN', 'WireGuard இணைப்பியை கடை LAN-ல் இணைக்கவும்', true),
        item('tunnel', 'install_steps', 'Confirm tunnel handshake in panel', 'பேனலில் டன்னல் இணைப்பை உறுதிசெய்யவும்', false),
        item('rtsp', 'install_steps', 'Verify RTSP on each channel', 'ஒவ்வொரு சேனலிலும் RTSP சரிபார்க்கவும்', false),
        item('label', 'install_steps', 'Label connector with site ID', 'இணைப்பியில் தள ID ஒட்டவும்', false),
      ]) },
    { id: id(27, 2), tenant_id: TENANT_LAKSHMI, site_id: SITE_MYLAPORE, technician_id: id(9, 10), status: 'draft', upload_mbps: null, jitter_ms: null, notes: null, photo_keys: [], created_at: minutesAgo(now, 60 * 5), updated_at: minutesAgo(now, 60 * 5),
      checklist: checklist([item('locker', 'checklist', 'Re-mount locker camera (tamper)', 'லாக்கர் கேமராவை மீண்டும் பொருத்தவும் (சேதம்)', false)]) },
  ];

  const demoInbox: T.InboxItem[] = [];
  enrichDemoData({
    now, id, tenants: { lakshmi: TENANT_LAKSHMI, kaveri: TENANT_KAVERI }, users: { owner: id(9, 4), manager: id(9, 5), viewer: id(9, 6), kaveriOwner: id(9, 8) },
    siteIds: { tnagar: SITE_TNAGAR, mylapore: SITE_MYLAPORE, peelamedu: SITE_PEELAMEDU },
    sites, recorders, cameras, cameraHealth, alerts, events, alertDeliveries, alertAcks, vehicles, audit, escalationPolicies, inbox: demoInbox,
  });

  const db: MockDb = {
    now, seq: 1000,
    users: MOCK_USERS.map((u) => ({ ...u })),
    memberships,
    impersonations: [],
    tenants,
    dealers: [
      { id: DEALER_SECURETECH, name: 'SecureTech Systems', legal_name: 'SecureTech Systems Pvt Ltd', contact_email: 'dealer@securetech.in', contact_phone_e164: '+919876543215', default_commission_bps: 1500, status: 'active', state_code: '33', metadata: toJson({ city: 'Chennai' }), created_at: created, updated_at: created },
      { id: id(2, 2), name: 'Kongu CCTV Solutions', contact_phone_e164: '+919876508812', default_commission_bps: 1200, status: 'active', state_code: '33', metadata: toJson({ city: 'Erode' }), created_at: created, updated_at: created },
    ],
    dealerTenants: [{ dealer_id: DEALER_SECURETECH, tenant_id: TENANT_LAKSHMI, commission_bps: 1500 }, { dealer_id: DEALER_SECURETECH, tenant_id: TENANT_MURUGAN, commission_bps: 1500 }],
    commissions: [
      { id: id(25, 1), dealer_id: DEALER_SECURETECH, tenant_id: TENANT_LAKSHMI, period_month: '2026-11-01', base_paise: 1_499_000, rate_bps: 1500, amount_paise: 224_850, status: 'accrued', created_at: created, updated_at: created },
      { id: id(25, 2), dealer_id: DEALER_SECURETECH, tenant_id: TENANT_MURUGAN, period_month: '2026-11-01', base_paise: 400_000, rate_bps: 1500, amount_paise: 60_000, status: 'accrued', created_at: created, updated_at: created },
      { id: id(25, 3), dealer_id: DEALER_SECURETECH, tenant_id: TENANT_LAKSHMI, period_month: '2026-10-01', base_paise: 1_499_000, rate_bps: 1500, amount_paise: 224_850, status: 'paid', paid_at: minutesAgo(now, 60 * 24 * 20), payout_ref: 'NEFT-88121', created_at: created, updated_at: created },
    ],
    sites, recorders, cameras, cameraHealth, zones, configVersions,
    ruleDefinitions: RULE_DEFINITIONS.map((r) => ({ ...r })),
    ruleConfigs, alerts, alertDeliveries, alertAcks, events, clips, vehicles,
    evidencePacks: [],
    staff, staffConsents,
    integrations: [
      { id: id(16, 1), tenant_id: TENANT_LAKSHMI, kind: 'csv_import', name: 'Billing ERP (CSV import)', provider: 'csv', status: 'active', has_credentials: false, last_success_at: minutesAgo(now, 60 * 14), last_error: null, config: toJson({}), field_mapping: toJson({}), schedule_cron: null, site_id: null, created_at: created, updated_at: created },
      { id: id(16, 2), tenant_id: TENANT_LAKSHMI, kind: 'eway_bill', name: 'E-way bill (GSP)', provider: 'nic', status: 'disabled', has_credentials: false, last_success_at: null, last_error: null, config: toJson({ gstin: '' }), field_mapping: toJson({}), schedule_cron: null, site_id: null, created_at: created, updated_at: created },
      { id: id(18, 1), tenant_id: TENANT_LAKSHMI, kind: 'webhook', name: 'ERP alert webhook', provider: 'https', status: 'active', has_credentials: true, last_success_at: minutesAgo(now, 30), last_error: null, config: toJson({ url: 'https://erp.lakshmijewellers.in/hooks/watchman', events: ['alert.raised', 'alert.acknowledged'] }), field_mapping: toJson({}), schedule_cron: null, site_id: null, created_at: created, updated_at: created },
    ],
    integrationRuns: [
      { id: id(38, 1), tenant_id: TENANT_LAKSHMI, integration_id: id(16, 1), status: 'succeeded', trigger: 'upload', rows_read: 212, rows_upserted: 212, rows_rejected: 0, errors: toJson([]), started_at: minutesAgo(now, 60 * 14), finished_at: minutesAgo(now, 60 * 14), created_at: minutesAgo(now, 60 * 14), source_file_key: `${TENANT_LAKSHMI}/${id(16, 1)}/runs/${id(38, 1)}.csv`, retry_of: null },
      { id: id(38, 2), tenant_id: TENANT_LAKSHMI, integration_id: id(16, 1), status: 'partial', trigger: 'webhook', rows_read: 40, rows_upserted: 37, rows_rejected: 3, errors: toJson([{ row: 12, error: 'invalid amount "12,0O0"' }, { row: 19, error: 'missing external id' }, { row: 33, error: 'missing external id' }]), started_at: minutesAgo(now, 60 * 2), finished_at: minutesAgo(now, 60 * 2), created_at: minutesAgo(now, 60 * 2), source_file_key: `${TENANT_LAKSHMI}/${id(16, 1)}/runs/${id(38, 2)}.json`, retry_of: null },
    ],
    apiKeys: [{ id: id(17, 1), tenant_id: TENANT_LAKSHMI, name: 'ERP sync', prefix: 'wm_live_8f2a', scopes: ['event:read', 'integration:write'], allowed_cidrs: [], site_ids: [], created_by: id(9, 4), created_at: minutesAgo(now, 60 * 24 * 30), expires_at: minutesAhead(now, 60 * 24 * 335), last_used_at: minutesAgo(now, 60 * 3), last_used_ip: '49.204.0.0', revoked_at: null, revoked_by: null, updated_at: created }],
    roles, escalationPolicies, notificationPolicies,
    pushDevices: [{ id: id(39, 1), tenant_id: TENANT_LAKSHMI, user_id: id(9, 4), token: 'ExponentPushToken[demo-lakshmi]', platform: 'expo', token_hint: '…kshmi]', device_label: 'Pixel 8', locale: 'ta', app_version: '1.0.0', last_seen_at: minutesAgo(now, 30), created_at: created, revoked_at: null }],
    plans, subscriptions, invoices,
    dataRequests: [
      { id: id(19, 1), tenant_id: TENANT_LAKSHMI, request_type: 'export', subject_type: 'visitor', subject_name: 'R. Kannan', status: 'completed', received_via: 'email', created_at: minutesAgo(now, 60 * 24 * 12), due_at: minutesAgo(now, 60 * 24 * 2), completed_at: minutesAgo(now, 60 * 24 * 3), certificate_sha256: sha('cert-1'), updated_at: minutesAgo(now, 60 * 24 * 3) },
      { id: id(19, 2), tenant_id: TENANT_LAKSHMI, request_type: 'erasure', subject_type: 'staff', subject_name: 'Vignesh S', subject_staff_id: id(12, 4), status: 'in_progress', received_via: 'paper', created_at: minutesAgo(now, 60 * 5), due_at: minutesAhead(now, 60 * 24 * 29), updated_at: minutesAgo(now, 60 * 5) },
    ],
    retentionPolicies: ([['clips', 30], ['events', 180], ['alerts', 365], ['audit_logs', 730]] as const).map(([cls, days], i) => ({ id: id(40, i + 1), tenant_id: TENANT_LAKSHMI, data_class: cls, retention_days: days, action: 'delete', enabled: true, updated_by: id(9, 4), created_at: created, updated_at: created })),
    emergencies: [],
    audit, flags, aiConfigs, aiUsage, incidents, incidentTimeline, tickets,
    maintenance: [{ id: id(24, 1), tenant_id: TENANT_LAKSHMI, site_id: SITE_MYLAPORE, camera_id: null, starts_at: minutesAhead(now, 60 * 20), ends_at: minutesAhead(now, 60 * 23), reason: 'DVR firmware upgrade', allow_critical: true, created_by: id(9, 3), cancelled_at: null, created_at: created, updated_at: created }],
    surveys,
    inbox: [...demoInbox, { id: id(41, 1), tenant_id: TENANT_LAKSHMI, user_id: id(9, 4), kind: 'digest', title: L('Daily summary ready', 'தினசரி சுருக்கம் தயார்'), body: L('5 open alerts, 1 camera offline.', '5 திறந்த எச்சரிக்கைகள், 1 கேமரா இணைப்பில் இல்லை.'), link: '/dashboard', alert_id: null, read_at: null, created_at: minutesAgo(now, 60 * 3) }],
    dlq: [{ subject: 'wm.dlq.wm.alert.raise', count: 2 }],
    conversations: [
      { id: id(15, 1), tenant_id: TENANT_LAKSHMI, user_id: id(9, 4), channel: 'web', locale: 'en', status: 'open', summary: null, started_at: minutesAgo(now, 60 * 26), last_message_at: minutesAgo(now, 60 * 24), own: true },
      { id: id(15, 2), tenant_id: TENANT_LAKSHMI, user_id: id(9, 5), channel: 'whatsapp', locale: 'ta', status: 'open', summary: null, started_at: minutesAgo(now, 60 * 5), last_message_at: minutesAgo(now, 60 * 4), own: false },
    ],
    chatMessages: [
      { id: id(43, 1), tenant_id: TENANT_LAKSHMI, conversation_id: id(15, 1), role: 'user', type: 'text', content: 'How many visitors came to T. Nagar yesterday?', parts: [], locale: 'en', cited_event_ids: [], created_at: minutesAgo(now, 60 * 24 + 2), redacted: false },
      { id: id(43, 2), tenant_id: TENANT_LAKSHMI, conversation_id: id(15, 1), role: 'assistant', type: 'text', content: 'T. Nagar had 612 visitors yesterday, 8% more than the previous Monday.', parts: [{ type: 'text', text: 'T. Nagar had 612 visitors yesterday, 8% more than the previous Monday.' }], locale: 'en', cited_event_ids: [], created_at: minutesAgo(now, 60 * 24), redacted: false },
      { id: id(43, 3), tenant_id: TENANT_LAKSHMI, conversation_id: id(15, 2), role: 'user', type: 'text', content: 'இன்று கவுண்டர் 2 எச்சரிக்கைகள்?', parts: [], locale: 'ta', cited_event_ids: [], created_at: minutesAgo(now, 60 * 4 + 1), redacted: false },
      { id: id(43, 4), tenant_id: TENANT_LAKSHMI, conversation_id: id(15, 2), role: 'assistant', type: 'text', content: 'இன்று கவுண்டர் 2-ல் 2 எச்சரிக்கைகள்.', parts: [{ type: 'text', text: 'இன்று கவுண்டர் 2-ல் 2 எச்சரிக்கைகள்.' }], locale: 'ta', cited_event_ids: [], created_at: minutesAgo(now, 60 * 4), redacted: false },
    ],
    dealerLeads: [
      { id: id(44, 1), dealer_id: DEALER_SECURETECH, business_name: 'Thangamayil Jewellery (Trichy)', contact_name: 'S. Ramesh', phone_e164: '+919840012345', email: null, city: 'Tiruchirappalli', state_code: '33', vertical: 'jewellery', est_sites: 2, est_cameras: 24, status: 'qualified', source: 'referral', notes: 'Wants counter + safe room analytics first.', lost_reason: null, next_follow_up_at: minutesAhead(now, 60 * 24 * 2), converted_tenant_id: null, assigned_to: id(9, 9), created_by: id(9, 9), created_at: minutesAgo(now, 60 * 24 * 9), updated_at: minutesAgo(now, 60 * 24), deleted_at: null },
      { id: id(44, 2), dealer_id: DEALER_SECURETECH, business_name: 'Salem Parcel Hub', contact_name: 'K. Prakash', phone_e164: null, email: 'ops@salemparcel.in', city: 'Salem', state_code: '33', vertical: 'logistics', est_sites: 1, est_cameras: 10, status: 'new', source: 'event', notes: null, lost_reason: null, next_follow_up_at: null, converted_tenant_id: null, assigned_to: null, created_by: id(9, 9), created_at: minutesAgo(now, 60 * 30), updated_at: minutesAgo(now, 60 * 30), deleted_at: null },
    ],
    payments: [],
    reconnects: {},
    ext: {},
  };
  // UI v2 area fixtures (src/mocks/areas/<area>.fixtures.ts) append rows / fill their own stores.
  seedAreas(db, { now, id, tenants: { lakshmi: TENANT_LAKSHMI, kaveri: TENANT_KAVERI, murugan: TENANT_MURUGAN, freight: TENANT_FREIGHT }, dealer: DEALER_SECURETECH, sites: { tnagar: SITE_TNAGAR, mylapore: SITE_MYLAPORE, peelamedu: SITE_PEELAMEDU, hosur: SITE_HOSUR } });
  return db;
}
