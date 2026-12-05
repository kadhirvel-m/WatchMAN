/**
 * Gateway /api/v1 wire types used by the mobile app.
 *
 * These are hand-written Zod schemas mirroring contracts/README.md (alert.raise,
 * alert.ack, health.camera, chat.outbound, emergency) while contracts/openapi.yaml
 * is being authored. They live in src/api so they can be replaced by generated
 * code (e.g. `openapi-zod-client contracts/openapi.yaml -o src/api/generated.ts`)
 * without touching screens: screens import types from '@/api' only.
 *
 * Every response is validated at the boundary; unknown extra fields are allowed
 * (forward-compatible) but required fields and enums are enforced.
 */
import { z } from 'zod';

export const Uuid = z.string().min(1).max(64);

/**
 * The generated gateway spec exposes DB rows (`id`, `acknowledged_at`, jsonb
 * columns). These helpers map row field names onto the app's names so the same
 * schema accepts both the row shape and the documented API shape.
 */
type Raw = Record<string, unknown>;
const isObj = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);
export function renameKeys(map: Record<string, string>) {
  return (v: unknown): unknown => {
    if (!isObj(v)) return v;
    const out: Raw = { ...v };
    for (const [from, to] of Object.entries(map)) {
      if (out[to] === undefined && out[from] !== undefined) out[to] = out[from];
    }
    // Gateway rows use null for absent optionals; drop nulls for optional-only fields handled by schemas.
    return out;
  };
}
/** jsonb text columns may arrive as a plain string or {en, ta}. */
const toLocalized = (v: unknown) => (typeof v === 'string' ? { en: v } : v);
export const Timestamp = z.string().min(10);

export const SEVERITIES = ['info', 'low', 'medium', 'high', 'critical'] as const;
export const Severity = z.enum(SEVERITIES);
export type Severity = z.infer<typeof Severity>;

export const Localized = z.preprocess(toLocalized, z.object({ en: z.string(), ta: z.string().optional() }));
export type Localized = z.infer<typeof Localized>;

export const ROLES = [
  'super_admin',
  'support_agent',
  'ops_engineer',
  'dealer_admin',
  'dealer_agent',
  'tenant_owner',
  'tenant_admin',
  'site_manager',
  'viewer',
  'auditor',
  'technician',
] as const;
export const Role = z.enum(ROLES);
export type Role = z.infer<typeof Role>;

export const SiteRef = z.object({ site_id: Uuid, name: z.string(), timezone: z.string().default('Asia/Kolkata') });
export type SiteRef = z.infer<typeof SiteRef>;

export const BILLING_STATES = ['active', 'grace', 'read_only', 'paused'] as const;
export const BillingState = z.enum(BILLING_STATES).catch('active');
export type BillingState = z.infer<typeof BillingState>;
export const MeMaintenance = z.object({
  id: z.string(),
  tenant_id: z.string().optional(),
  site_id: z.string().nullable().optional(),
  camera_id: z.string().nullable().optional(),
  starts_at: z.string(),
  ends_at: z.string(),
  scope: z.string(),
  reason: z.string().nullable().optional(),
});
export const MeEmergency = z.object({
  id: z.string(),
  tenant_id: z.string().optional(),
  scope: z.string(),
  action: z.string(),
  site_id: z.string().nullable().optional(),
  camera_id: z.string().nullable().optional(),
  started_at: z.string(),
  expires_at: z.string().nullable().optional(),
  is_drill: z.boolean().default(false),
});

export const Me = z.preprocess(renameKeys({ id: 'user_id', name: 'display_name', full_name: 'display_name' }), z.object({
  user_id: Uuid,
  tenant_id: Uuid.nullable(),
  display_name: z.string(),
  phone_last4: z.string().max(4).optional(),
  locale: z.enum(['en', 'ta']).default('en'),
  // Unknown roles from a newer server are dropped rather than failing the whole response.
  roles: z.array(z.string()).transform((rs) => rs.filter((r): r is Role => (ROLES as readonly string[]).includes(r))),
  permissions: z.array(z.string()).default([]),
  sites: z.array(z.preprocess(renameKeys({ id: 'site_id' }), SiteRef)).default([]),
  tenants: z
    .array(
      z.object({
        tenant_id: Uuid,
        name: z.string(),
        vertical: z.string().optional(),
        status: z.string().optional(),
        billing_state: BillingState.optional(),
        grace_until: z.string().nullable().optional(),
        read_only_since: z.string().nullable().optional(),
        paused_since: z.string().nullable().optional(),
      }),
    )
    .default([]),
  /** Non-payment state of the active tenant (contract v1.2.2 /me): grace → read_only → paused. */
  billing_state: BillingState.optional(),
  /** Maintenance windows in force now for the caller's tenant / sites (banner). */
  active_maintenance: z.array(MeMaintenance).default([]),
  /** Emergency controls in force now, incl. drills — visible to every role (banner). */
  active_emergencies: z.array(MeEmergency).default([]),
  /** Non-payment: tenant is read-only (P11). Writes are rejected server-side; the app explains why. */
  read_only: z.boolean().nullable().optional().transform((v) => v ?? false),
  mfa_verified: z.boolean().nullable().optional().transform((v) => v ?? true),
  profile: z
    .object({ email: z.string().nullable().optional(), phone_e164: z.string().nullable().optional(), mfa_required: z.boolean().nullable().optional(), whatsapp_opted_out: z.boolean().optional() })
    .nullable()
    .optional(),
}));
export type Me = z.infer<typeof Me>;

export const ALERT_STATUSES = ['open', 'acknowledged', 'false_alarm', 'real_incident', 'escalated', 'resolved'] as const;
export const AlertStatus = z.enum(ALERT_STATUSES);
export type AlertStatus = z.infer<typeof AlertStatus>;

export const Alert = z.preprocess(renameKeys({ id: 'alert_id', acknowledged_at: 'acked_at' }), z.object({
  alert_id: Uuid,
  event_id: Uuid.nullable().optional(),
  tenant_id: Uuid,
  site_id: Uuid,
  site_name: z.string().optional(),
  camera_id: Uuid.nullable().optional(),
  camera_name: z.string().optional(),
  rule_id: z.string(),
  severity: Severity,
  status: AlertStatus,
  title: Localized,
  body: Localized,
  snapshot_url: z.string().url().nullable().optional(),
  /** Storage key of the snapshot (gateway rows); signed on demand via GET /alerts/{id}/snapshot-url. */
  snapshot_key: z.string().nullable().optional(),
  clip_url: z.string().url().nullable().optional(),
  clip_id: Uuid.nullable().optional(),
  clip_status: z.enum(['pending', 'ok', 'partial', 'failed']).nullable().optional(),
  clip_sha256: z.string().nullable().optional(),
  verification_status: z.enum(['verified', 'rejected', 'skipped', 'pending', 'unverified']).nullable().optional(),
  created_at: Timestamp,
  acked_by_name: z.string().nullable().optional(),
  acked_at: Timestamp.nullable().optional(),
  unverified: z.boolean().nullable().optional(),
  escalation_level: z.number().int().nullable().optional(),
  next_escalation_at: Timestamp.nullable().optional(),
  escalation_policy_id: Uuid.nullable().optional(),
  event_started_at: Timestamp.nullable().optional(),
  collapsed_count: z.number().int().nullable().optional(),
  legal_hold: z.boolean().nullable().optional(),
  /** BL-06: incident thread this alert belongs to (from /alert-threads alert_ids). */
  thread_id: Uuid.nullable().optional(),
}));
export type Alert = z.infer<typeof Alert>;

export const Page = <T extends z.ZodTypeAny>(item: T) =>
  z.object({ items: z.array(item), next_cursor: z.string().nullable().optional() });

/** Signed, short-lived URL (GET /clips/{id}/url, camera snapshots). */
export const SignedUrl = z.preprocess(renameKeys({ signed_url: 'url' }), z.object({ url: z.string().url(), expires_at: Timestamp.optional() }));
export type SignedUrl = z.infer<typeof SignedUrl>;
export const AlertPage = Page(Alert);
export type AlertPage = z.infer<typeof AlertPage>;

export const ACK_ACTIONS = ['ack', 'false_alarm', 'real_incident', 'escalate'] as const;
export const AckAction = z.enum(ACK_ACTIONS);
export type AckAction = z.infer<typeof AckAction>;
export type AckRequest = { action: AckAction; note?: string };
export const AckResponse = z.object({ alert_id: Uuid, status: AlertStatus, acked_at: Timestamp });
export type AckResponse = z.infer<typeof AckResponse>;

export const CAMERA_STATUSES = ['online', 'degraded', 'offline', 'tampered', 'auth_failed', 'unreachable'] as const;
export const CameraStatus = z.enum(CAMERA_STATUSES);
export type CameraStatus = z.infer<typeof CameraStatus>;

export const Camera = z.preprocess(renameKeys({ id: 'camera_id', status_reason: 'reason', analysis_enabled: 'analysed' }), z.object({
  camera_id: Uuid,
  site_id: Uuid,
  name: z.string(),
  status: CameraStatus,
  reason: z.string().nullable().optional(),
  last_frame_at: Timestamp.nullable().optional(),
  fps_in: z.number().nullable().optional(),
  analysed: z.boolean().nullable().optional().transform((v) => v ?? true),
  kind: z.string().nullable().optional(),
  channel: z.number().int().nullable().optional(),
  recorder_id: Uuid.nullable().optional(),
  resolution: z.string().nullable().optional(),
  codec: z.string().nullable().optional(),
}));
export type Camera = z.infer<typeof Camera>;
export const CameraList = z.object({ items: z.array(Camera) });

export const Snapshot = z.object({ url: z.string().url(), captured_at: Timestamp, expires_at: Timestamp.optional() });
export type Snapshot = z.infer<typeof Snapshot>;

export const SiteHealth = z.object({
  site_id: Uuid,
  name: z.string(),
  status: z.enum(['healthy', 'degraded', 'offline']),
  cameras_total: z.number().int().nonnegative(),
  cameras_online: z.number().int().nonnegative(),
  last_heartbeat_at: Timestamp.nullable().optional(),
  upload_mbps: z.number().nullable().optional(),
  issues: z
    .array(z.object({ code: z.string(), message: Localized, camera_id: Uuid.nullable().optional(), since: Timestamp }))
    .default([]),
});
export type SiteHealth = z.infer<typeof SiteHealth>;

export const DailySummary = z.object({
  site_id: Uuid.nullable(),
  date: z.string(),
  text: Localized,
  stats: z.object({
    alerts_total: z.number().int(),
    critical: z.number().int().default(0),
    acknowledged: z.number().int().default(0),
    false_alarms: z.number().int().default(0),
    camera_uptime_pct: z.number().nullable().optional(),
  }),
  highlights: z.array(z.object({ alert_id: Uuid, title: Localized.optional(), at: Timestamp, severity: Severity.optional() })).default([]),
  alerts: z
    .object({ by_severity: z.record(z.string(), z.number()).default({}), by_rule: z.record(z.string(), z.number()).default({}), false_alarm_rate: z.number().optional(), median_ack_seconds: z.number().optional(), total: z.number().optional() })
    .optional(),
  footfall: z.object({ in: z.number(), out: z.number() }).nullable().optional(),
  vehicles: z.object({ total: z.number(), unexpected: z.number(), avg_dwell_seconds: z.number() }).nullable().optional(),
});
export type DailySummary = z.infer<typeof DailySummary>;

/** One active emergency control (row of GET /emergency). */
export const ActiveEmergency = z.preprocess(
  renameKeys({ id: 'emergency_id', ends_at: 'until', expires_at: 'until' }),
  z.object({
    emergency_id: Uuid,
    action: z.string(),
    scope: z.union([z.string(), z.object({ type: z.string(), site_id: Uuid.nullable().optional() }).passthrough()]).nullable().optional(),
    site_id: Uuid.nullable().optional(),
    until: Timestamp.nullable().optional(),
  }).passthrough(), // keep panic fields (status, callees, clips_requested) so polling doesn't drop them
);
export type ActiveEmergency = z.infer<typeof ActiveEmergency>;
export const ActiveEmergencies = z.preprocess((v) => (Array.isArray(v) ? { items: v } : v), z.object({ items: z.array(ActiveEmergency) }));

export const TOGGLE_ACTIONS = ['mute', 'pause_analysis', 'lockdown'] as const;
export type ToggleAction = (typeof TOGGLE_ACTIONS)[number];

/** Effective emergency state for one site, derived client-side from the active list. */
export type EmergencyState = {
  scope: { type: 'tenant' | 'site'; id: string };
  muted: boolean;
  analysis_paused: boolean;
  lockdown: boolean;
  until: string | null;
  /** Active emergency ids per toggle, used to end them (DELETE /emergency/{id}). */
  ids: Partial<Record<ToggleAction, string>>;
};

export const EMERGENCY_ACTIONS = ['mute', 'pause_analysis', 'force_escalate', 'lockdown', 'panic'] as const;
export type EmergencyAction = (typeof EMERGENCY_ACTIONS)[number];
/** POST /emergency body (contracts/openapi.yaml trigger_emergency). */
export type EmergencyRequest = {
  action: EmergencyAction;
  scope: 'tenant' | 'site';
  site_id?: string;
  reason: string;
  duration_minutes?: number;
};

export const PanicCallee = z.object({
  name: z.string(),
  role: z.string().optional(),
  phone_last4: z.string().max(4).optional(),
  channel: z.enum(['voice', 'sms', 'whatsapp', 'push']),
  status: z.enum(['queued', 'calling', 'answered', 'sent', 'delivered', 'failed', 'no_answer']),
});
export type PanicCallee = z.infer<typeof PanicCallee>;
export const Panic = z.preprocess(
  (v) => {
    const r = renameKeys({ id: 'panic_id', emergency_id: 'panic_id', at: 'created_at', until: 'expires_at' })(v);
    if (r && typeof r === 'object' && !Array.isArray(r)) {
      const o = r as Record<string, unknown>;
      return { status: 'triggered', created_at: new Date().toISOString(), ...Object.fromEntries(Object.entries(o).filter(([, x]) => x !== null)) };
    }
    return r;
  },
  z.object({
  panic_id: Uuid,
  site_id: Uuid.nullable().optional(),
  status: z.enum(['triggered', 'calling', 'acknowledged', 'cancelled', 'expired']).catch('triggered'),
  created_at: Timestamp,
  expires_at: Timestamp.nullable().optional(),
  callees: z.array(PanicCallee).default([]),
  clips_requested: z.number().int().default(0),
}));
export type Panic = z.infer<typeof Panic>;

export const AssistantPart = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('image'), url: z.string().url(), caption: z.string().optional() }),
  z.object({ type: z.literal('video'), url: z.string().url(), caption: z.string().optional() }),
  z.object({ type: z.literal('audio'), url: z.string().url() }),
]);
export type AssistantPart = z.infer<typeof AssistantPart>;
export const AssistantReply = z.object({
  conversation_id: z.string().optional(),
  answer: z.string(),
  parts: z.array(AssistantPart).default([]),
  locale: z.enum(['en', 'ta']).optional(),
});
export type AssistantReply = z.infer<typeof AssistantReply>;

export const NotificationPrefs = z.object({
  push_enabled: z.boolean(),
  min_push_severity: Severity,
  quiet_hours: z
    .object({
      enabled: z.boolean(),
      start: z.string().regex(/^\d{2}:\d{2}$/),
      end: z.string().regex(/^\d{2}:\d{2}$/),
      timezone: z.string().default('Asia/Kolkata'),
    })
    .default({ enabled: false, start: '22:00', end: '07:00', timezone: 'Asia/Kolkata' }),
  locale: z.enum(['en', 'ta']),
});
export type NotificationPrefs = z.infer<typeof NotificationPrefs>;

export type PushTokenRegistration = {
  token: string;
  provider: 'expo' | 'fcm' | 'apns';
  platform: 'ios' | 'android';
  device_id: string;
  locale: 'en' | 'ta';
  app_version: string;
};

/* ----------------------------- Technician ----------------------------- */

export const Job = z.object({
  job_id: Uuid,
  kind: z.enum(['survey', 'install', 'maintenance']),
  status: z.enum(['assigned', 'in_progress', 'submitted', 'completed', 'cancelled']),
  site_id: Uuid,
  site_name: z.string(),
  tenant_name: z.string(),
  address: z.string().optional(),
  contact_name: z.string().optional(),
  contact_phone_last4: z.string().max(4).optional(),
  scheduled_for: Timestamp.nullable().optional(),
  notes: z.string().optional(),
  vertical: z.enum(['jewellery', 'logistics']).default('jewellery'),
  latitude: z.number().nullable().optional(),
  longitude: z.number().nullable().optional(),
  priority: z.enum(['normal', 'urgent']).nullable().optional(),
  cameras_planned: z.number().int().nullable().optional(),
  distance_km: z.number().nullable().optional(),
});
export type Job = z.infer<typeof Job>;
export const JobList = z.object({ items: z.array(Job) });

export const DVR_BRANDS = ['xmeye', 'dahua', 'hikvision', 'cpplus', 'prama', 'onvif', 'other'] as const;
export type DvrBrand = (typeof DVR_BRANDS)[number];

export type DvrTestRequest = {
  site_id: string;
  brand: DvrBrand;
  host: string;
  port: number;
  username: string;
  password: string;
  channel: number;
};
export const DvrTestResult = z.object({
  ok: z.boolean(),
  latency_ms: z.number().nullable().optional(),
  channels_detected: z.number().int().nullable().optional(),
  substream_ok: z.boolean().nullable().optional(),
  resolution: z.string().nullable().optional(),
  codec: z.string().nullable().optional(),
  error_code: z.enum(['unreachable', 'auth_failed', 'max_connections', 'timeout', 'unsupported', 'other']).nullable().optional(),
  message: z.string().nullable().optional(),
});
export type DvrTestResult = z.infer<typeof DvrTestResult>;

export const UploadResult = z.object({ storage_key: z.string(), sha256: z.string().optional() });
export type UploadResult = z.infer<typeof UploadResult>;

export const SpeedTestResult = z.object({ received_bytes: z.number().int(), server_duration_ms: z.number() });

export const ChecklistItem = z.object({
  camera_label: z.string().min(1).max(60),
  channel: z.number().int().min(1).max(256),
  purpose: z.enum(['entry', 'counter_overhead', 'counter', 'safe', 'gate', 'dock', 'general']),
  focus_ok: z.boolean(),
  angle_ok: z.boolean(),
  ir_ok: z.boolean(),
  notes: z.string().max(500).optional(),
});
export type ChecklistItem = z.infer<typeof ChecklistItem>;

export const SurveySubmission = z.object({
  job_id: Uuid,
  site_id: Uuid,
  client_submission_id: z.string().min(8),
  dvr: z.object({
    brand: z.enum(DVR_BRANDS),
    model: z.string().min(1).max(80),
    host: z.string().min(1).max(253),
    port: z.number().int().min(1).max(65535),
    username: z.string().max(64),
    channels: z.number().int().min(1).max(256),
    connection_option: z.enum(['connector', 'port_forward', 'fibre_direct']),
    dvr_test_ok: z.boolean().nullable(),
  }),
  network: z.object({
    upload_mbps: z.number().nonnegative().nullable(),
    isp: z.string().max(80).optional(),
    cgnat_suspected: z.boolean().optional(),
  }),
  cameras: z.array(ChecklistItem),
  photo_keys: z.array(z.string()),
  connector_installed: z.boolean(),
  notes: z.string().max(2000).optional(),
  captured_at: Timestamp,
});
export type SurveySubmission = z.infer<typeof SurveySubmission>;
export const SurveyAccepted = z.preprocess(
  renameKeys({ id: 'survey_id' }),
  z.object({ survey_id: Uuid, status: z.string().nullable().optional().transform((v) => (v === 'duplicate' ? 'duplicate' : 'accepted')) }),
);
export type SurveyAccepted = z.infer<typeof SurveyAccepted>;

export const ConnectorProvisioning = z.object({
  job_id: Uuid,
  enrollment_code: z.string(),
  enrollment_expires_at: Timestamp,
  endpoint_host: z.string(),
  device_model_hint: z.string().optional(),
  status: z.enum(['pending', 'enrolled', 'online', 'offline']),
});
export type ConnectorProvisioning = z.infer<typeof ConnectorProvisioning>;

/** RFC 9457 problem+json */
export const Problem = z.object({
  type: z.string().optional(),
  title: z.string().optional(),
  status: z.number().optional(),
  detail: z.string().optional(),
  instance: z.string().optional(),
  code: z.string().optional(),
});
export type Problem = z.infer<typeof Problem>;
