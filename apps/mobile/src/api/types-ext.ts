/**
 * Schemas for the v2 (ui-rebuild) gateway operations used by the mobile app:
 * live sessions, recorded playback, recordings index, alert threads, deliveries,
 * events, clips, evidence packs, live shares, snoozes, schedules, checklists,
 * recorder health, escrow, image quality, placement scores, bandwidth, status,
 * notifications inbox, sessions, emergency config/drills, deterrence, appearance search.
 * Mirrors contracts/openapi.yaml (lenient: optional/nullable where the spec is).
 */
/* eslint-disable @typescript-eslint/no-redeclare -- zod pattern: each schema const shares its name with its inferred type. */
import { z } from 'zod';

import { Localized, renameKeys, Severity, Timestamp, Uuid } from './types';

const N = <T extends z.ZodTypeAny>(t: T) => t.nullable().optional();
const LocalizedPair = z.object({ en: z.string(), ta: z.string().optional() });

export const Site = z.preprocess(
  renameKeys({ id: 'site_id' }),
  z.object({
    site_id: Uuid,
    name: z.string(),
    code: N(z.string()),
    kind: N(z.string()),
    status: N(z.string()),
    timezone: N(z.string()),
    city: N(z.string()),
    address: N(z.unknown()),
    latitude: N(z.number()),
    longitude: N(z.number()),
  }),
);
export type Site = z.infer<typeof Site>;
export const SitePage = z.object({ items: z.array(Site), next_cursor: N(z.string()) });

export const Dashboard = z.object({
  alerts: z.object({ last_24h: z.number(), open_by_severity: z.record(z.string(), z.number()).default({}), open_total: z.number() }),
  cameras: z.object({ by_status: z.record(z.string(), z.number()).default({}), total: z.number() }),
  events_24h: z.number().default(0),
  generated_at: Timestamp,
  sites: z.object({ total: z.number() }),
  tenant: N(z.object({ id: z.string(), name: z.string(), status: z.string().optional(), vertical: z.string().optional() })),
  vehicles_on_site: N(z.number()),
  active_emergencies: z.array(z.object({ action: z.string(), id: z.string(), reason: N(z.string()), site_id: N(z.string()), until: N(z.string()) })).default([]),
});
export type Dashboard = z.infer<typeof Dashboard>;

export const Timeseries = z.object({
  bucket: z.enum(['hour', 'day', 'week']),
  buckets: z.array(z.object({ start: Timestamp, total: z.number(), counts: z.record(z.string(), z.number()).default({}), acknowledged: z.number().default(0), false_alarms: z.number().default(0), median_ack_seconds: N(z.number()) })),
  totals: z.object({ total: z.number(), counts: z.record(z.string(), z.number()).default({}), acknowledged: z.number().default(0), false_alarms: z.number().default(0), median_ack_seconds: N(z.number()) }),
});
export type Timeseries = z.infer<typeof Timeseries>;

/* ---------------- live / playback / recordings ---------------- */
export const LiveSession = z.object({
  session_id: Uuid,
  camera_id: Uuid,
  mode: z.enum(['webrtc', 'hls', 'mjpeg', 'snapshot']),
  quality: z.enum(['main', 'sub']).default('sub'),
  url: z.string(),
  started_at: Timestamp,
  expires_at: Timestamp,
  ttl_seconds: z.number().int(),
  max_seconds: z.number().int(),
  viewers: z.number().int().default(1),
  fallback: N(z.object({ reason: N(z.enum(['browser_unsupported', 'bandwidth', 'camera_offline', 'max_viewers'])), refresh_seconds: z.number().int().default(5), snapshot_url: N(z.string()) })),
});
export type LiveSession = z.infer<typeof LiveSession>;

const Gap = z.object({ start: Timestamp, end: Timestamp, reason: z.enum(['offline', 'no_recording', 'retention', 'unknown']).catch('unknown') });
export const Playback = z.object({
  playback_id: Uuid,
  camera_id: Uuid,
  format: z.enum(['hls', 'mp4']),
  from: Timestamp,
  to: Timestamp,
  url: z.string(),
  expires_at: Timestamp,
  ttl_seconds: z.number().int(),
  coverage_ratio: z.number(),
  gaps: z.array(Gap).default([]),
});
export type Playback = z.infer<typeof Playback>;

export const Recordings = z.object({
  camera_id: Uuid,
  from: Timestamp,
  to: Timestamp,
  retention_days: z.number().int(),
  earliest_available_at: N(Timestamp),
  segments: z.array(z.object({ start: Timestamp, end: Timestamp, quality: z.enum(['main', 'sub']).catch('sub') })).default([]),
  gaps: z.array(Gap).default([]),
  events: z.array(z.object({ id: Uuid, at: Timestamp, rule_id: z.string(), severity: Severity, alert_id: N(Uuid) })).default([]),
});
export type Recordings = z.infer<typeof Recordings>;

/* ---------------- threads / deliveries / escalation ---------------- */
export const AlertThread = z.object({
  id: Uuid,
  site_id: Uuid,
  severity: Severity,
  status: z.enum(['open', 'acknowledged', 'resolved']),
  rule_family: z.string(),
  alert_count: z.number().int(),
  alert_ids: z.array(Uuid),
  first_alert_at: Timestamp,
  last_alert_at: Timestamp,
  acknowledged_at: N(Timestamp),
  acknowledged_by: N(z.string()),
  whatsapp_messages: z.number().int().default(0),
  title: N(LocalizedPair),
});
export type AlertThread = z.infer<typeof AlertThread>;
export const AlertThreadPage = z.object({ items: z.array(AlertThread) });

export const Delivery = z.object({
  id: z.union([z.number(), z.string()]),
  alert_id: N(z.string()),
  recipient_user_id: N(z.string()),
  recipient_name: N(z.string()),
  channel: N(z.string()),
  status: N(z.string()),
  escalation_level: N(z.number()),
  at: N(Timestamp),
  error: N(z.string()),
});
export type Delivery = z.infer<typeof Delivery>;
export const DeliveryPage = z.object({ items: z.array(Delivery) });

export const EscalationPolicy = z.object({
  id: Uuid,
  name: z.string(),
  is_default: z.boolean().default(false),
  min_severity: N(Severity),
  levels: z.array(z.object({ level: z.number().int(), after_s: z.number().int(), channels: z.array(z.string()).default([]), recipients: z.array(z.object({ user_id: N(z.string()), name: z.string(), role: N(z.string()), phone_last4: N(z.string()) })).default([]) })),
});
export type EscalationPolicy = z.infer<typeof EscalationPolicy>;
export const EscalationPolicyPage = z.object({ items: z.array(EscalationPolicy) });

/* ---------------- events / clips / evidence ---------------- */
export const Verification = z.object({ status: N(z.string()), provider: N(z.string()), model: N(z.string()), score: N(z.number()), reason: N(z.string()) });
export const EventRow = z.preprocess(
  renameKeys({ id: 'event_id' }),
  z.object({
    event_id: Uuid,
    site_id: N(Uuid),
    camera_id: N(Uuid),
    rule_id: N(z.string()),
    pack: N(z.string()),
    severity: N(Severity),
    started_at: N(Timestamp),
    ended_at: N(Timestamp),
    detected_at: N(Timestamp),
    confidence: N(z.number()),
    caption: N(z.string()),
    verification_status: N(z.string()),
    verification: N(Verification),
    snapshot_key: N(z.string()),
    attributes: N(z.record(z.string(), z.unknown())),
  }),
);
export type EventRow = z.infer<typeof EventRow>;
export const EventPage = z.object({ items: z.array(EventRow), next_cursor: N(z.string()) });

export const Clip = z.preprocess(
  renameKeys({ id: 'clip_id' }),
  z.object({
    clip_id: Uuid,
    camera_id: N(Uuid),
    site_id: N(Uuid),
    event_id: N(Uuid),
    status: z.string(),
    duration_s: N(z.number()),
    from_ts: N(Timestamp),
    to_ts: N(Timestamp),
    created_at: N(Timestamp),
    expires_at: N(Timestamp),
    sha256: N(z.string()),
    size_bytes: N(z.number()),
    legal_hold: N(z.boolean()),
    reason: N(z.string()),
    quality: N(z.string()),
  }),
);
export type Clip = z.infer<typeof Clip>;
export const ClipPage = z.object({ items: z.array(Clip), next_cursor: N(z.string()) });

export const EvidencePack = z.preprocess(
  renameKeys({ id: 'pack_id' }),
  z.object({
    pack_id: Uuid,
    title: N(z.string()),
    case_ref: N(z.string()),
    status: N(z.string()),
    clip_ids: N(z.array(z.string())),
    event_ids: N(z.array(z.string())),
    legal_hold: N(z.boolean()),
    manifest_sha256: N(z.string()),
    sealed_at: N(Timestamp),
    created_at: N(Timestamp),
  }),
);
export type EvidencePack = z.infer<typeof EvidencePack>;
export const EvidencePackPage = z.object({ items: z.array(EvidencePack) });

export const LiveShare = z.object({
  id: Uuid,
  camera_ids: z.array(z.string()),
  label: N(z.string()),
  url: N(z.string()),
  status: z.enum(['active', 'expired', 'revoked']),
  expires_at: Timestamp,
  created_at: Timestamp,
  views: z.number().int().default(0),
  last_viewer_ip_masked: N(z.string()),
});
export type LiveShare = z.infer<typeof LiveShare>;
export const LiveSharePage = z.object({ items: z.array(LiveShare) });

export const AppearanceResults = z.object({
  query_id: z.string(),
  kind: z.string(),
  took_ms: z.number(),
  results: z.array(z.object({ event_id: N(z.string()), camera_id: N(z.string()), camera_name: N(z.string()), at: Timestamp, score: z.number(), snapshot_url: N(z.string()), caption: N(z.string()) })),
});
export type AppearanceResults = z.infer<typeof AppearanceResults>;

/* ---------------- schedules / snoozes / arming / checklists ---------------- */
export const Snooze = z.object({
  id: Uuid,
  scope: z.enum(['camera', 'rule', 'camera_rule']),
  camera_id: N(z.string()),
  rule_id: N(z.string()),
  expires_at: Timestamp,
  created_at: Timestamp,
  set_by_name: N(z.string()),
  channel: z.enum(['whatsapp', 'web', 'mobile']).catch('mobile'),
});
export type Snooze = z.infer<typeof Snooze>;
export const SnoozePage = z.object({ items: z.array(Snooze) });

export const Schedule = z.object({
  id: Uuid,
  name: z.string(),
  kind: z.enum(['business_hours', 'after_hours', 'always', 'custom']).catch('custom'),
  site_id: N(z.string()),
  timezone: z.string().default('Asia/Kolkata'),
  windows: z.array(z.object({ days: z.array(z.number().int()), start: z.string(), end: z.string() })).default([]),
  exceptions: z.array(z.object({ date: z.string(), closed: z.boolean().optional(), start: z.string().optional(), end: z.string().optional(), note: z.string().optional() })).default([]),
});
export type Schedule = z.infer<typeof Schedule>;
export const SchedulePage = z.object({ items: z.array(Schedule) });

/**
 * GET/PUT /sites/{id}/arm-state (contract v1.2.1). `state` is the manual override: armed | disarmed, or
 * `schedule` when there is none and the site follows its schedule (`armed` is then null).
 */
export const ARM_STATES = ['armed', 'disarmed', 'schedule'] as const;
export const ArmState = z.object({
  site_id: Uuid,
  tenant_id: z.string().optional(),
  state: z.enum(ARM_STATES),
  armed: N(z.boolean()),
  mode: N(z.string()).optional(),
  armed_at: N(Timestamp).optional(),
  armed_by: N(z.string()).optional(),
  armed_until: N(Timestamp),
  reason: N(z.string()),
  source: z.string(),
  version: z.number().int(),
});
export type ArmState = z.infer<typeof ArmState>;
/** PUT /sites/{id}/arm-state body (put_site_arm_state). */
export type ArmAction = 'arm' | 'disarm' | 'extend' | 'schedule';
export type ArmRequest = { action: ArmAction; mode?: 'away' | 'night' | 'perimeter' | 'manual'; reason?: string; until?: string; source?: 'web' | 'mobile' };

export const ChecklistConfig = z.object({
  site_id: Uuid,
  auto_arm: z.boolean(),
  auto_arm_after_hours: N(z.number()),
  closing_items: z.array(z.object({ key: z.string(), label: LocalizedPair, enabled: z.boolean(), camera_id: N(z.string()) })),
  opening_report: z.boolean(),
  shutter_camera_ids: z.array(z.string()).default([]),
  shutter_open_grace_min: z.number().int(),
});
export type ChecklistConfig = z.infer<typeof ChecklistConfig>;

export const ChecklistRun = z.object({
  id: Uuid,
  site_id: Uuid,
  kind: z.enum(['opening', 'closing']),
  status: z.enum(['passed', 'failed', 'partial', 'pending']),
  shutter_state: z.enum(['open', 'closed', 'partly_open', 'unknown']).catch('unknown'),
  started_at: Timestamp,
  completed_at: N(Timestamp),
  by_name: N(z.string()),
  items: z.array(z.object({ key: z.string(), label: LocalizedPair, result: z.enum(['pass', 'fail', 'unknown']), note: N(z.string()), snapshot_url: N(z.string()) })),
});
export type ChecklistRun = z.infer<typeof ChecklistRun>;
export const ChecklistRunPage = z.object({ items: z.array(ChecklistRun) });

/* ---------------- health: recorder / escrow / quality / bandwidth / placement ---------------- */
export const RecorderRow = z.preprocess(
  renameKeys({ id: 'recorder_id' }),
  z.object({ recorder_id: Uuid, site_id: Uuid, name: z.string(), vendor: N(z.string()), model: N(z.string()), channels: N(z.number()), status: N(z.string()), host: N(z.string()) }),
);
export type RecorderRow = z.infer<typeof RecorderRow>;
export const RecorderPage = z.object({ items: z.array(RecorderRow) });

export const RecorderHealth = z.object({
  recorder_id: Uuid,
  status: z.enum(['ok', 'warning', 'critical', 'unknown']),
  brand_family: z.enum(['hikvision', 'dahua', 'xm', 'onvif', 'unknown']).catch('unknown'),
  checked_at: N(Timestamp),
  clock_drift_s: N(z.number()),
  hdds: z.array(z.object({ slot: z.number().int(), status: z.enum(['ok', 'error', 'unformatted', 'missing']), capacity_gb: z.number(), free_gb: z.number() })).default([]),
  channels: z.array(z.object({ channel: z.number().int(), camera_id: N(z.string()), recording: z.boolean(), coverage_pct_24h: N(z.number()), gaps: z.array(z.object({ start: Timestamp, end: Timestamp })).default([]) })).default([]),
  issues: z.array(z.object({ code: z.enum(['recording_stopped', 'hdd_error', 'hdd_full', 'clock_drift']), severity: Severity, since: Timestamp, fix: LocalizedPair, ticket_id: N(z.string()) })).default([]),
});
export type RecorderHealth = z.infer<typeof RecorderHealth>;

export const EscrowStatus = z.object({
  items: z.array(
    z.object({
      site_id: Uuid,
      site_name: z.string(),
      status: z.enum(['ok', 'degraded', 'recorder_offline', 'disabled']),
      armed: z.boolean(),
      buffer_hours: z.number().int(),
      cameras_escrowed: z.number().int(),
      cameras_total: z.number().int(),
      objects_24h: z.number().int(),
      bytes_month: z.number(),
      cost_month_paise: z.number(),
      last_keyframe_at: N(Timestamp),
      recorder_online: z.boolean(),
    }),
  ),
});
export type EscrowStatus = z.infer<typeof EscrowStatus>;
export const EscrowObject = z.object({ id: z.string(), kind: z.string(), camera_id: N(z.string()), camera_name: N(z.string()), at: Timestamp, sha256: z.string(), size_bytes: z.number(), locked_until: N(Timestamp), alert_id: N(z.string()) });
export const EscrowObjectPage = z.object({ items: z.array(EscrowObject) });

export const CameraQuality = z.object({
  checked_at: N(Timestamp),
  cameras: z.array(
    z.object({
      camera_id: Uuid,
      site_id: Uuid,
      name: z.string(),
      status: z.enum(['good', 'fair', 'poor', 'unknown']),
      score: N(z.number()),
      previous_score: N(z.number()),
      sharpness: N(z.number()),
      exposure: N(z.number()),
      noise: N(z.number()),
      ir_ok: N(z.boolean()),
      blobs: z.number().int().default(0),
      issues: z.array(z.string()).default([]),
      snapshot_url: N(z.string()),
      ticket_id: N(z.string()),
    }),
  ),
});
export type CameraQuality = z.infer<typeof CameraQuality>;

export const Bandwidth = z.object({
  site_id: Uuid,
  mode: z.enum(['normal', 'saver', 'event_only']),
  month_used_gb: z.number(),
  month_projected_gb: z.number(),
  month_cap_gb: N(z.number()),
  uplink_kbps_now: N(z.number()),
  uplink_mbps_capacity: N(z.number()),
  daily: z.array(z.object({ date: z.string(), gb: z.number() })).default([]),
  last_speed_test: N(z.object({ at: N(Timestamp), up_mbps: N(z.number()), down_mbps: N(z.number()), recommended_mode: N(z.string()) })),
});
export type Bandwidth = z.infer<typeof Bandwidth>;

export const PlacementScore = z.object({
  camera_id: Uuid,
  camera_name: z.string(),
  pack: z.string(),
  result: z.enum(['pass', 'warn', 'fail']),
  reasons: z.array(LocalizedPair).default([]),
  metrics: z.record(z.string(), z.unknown()).default({}),
  override: z.boolean().default(false),
  scored_at: Timestamp,
  scored_by: N(z.string()),
});
export type PlacementScore = z.infer<typeof PlacementScore>;

/* ---------------- account / platform ---------------- */
export const PlatformStatus = z.object({
  status: z.enum(['operational', 'degraded', 'partial_outage', 'major_outage', 'maintenance']),
  updated_at: Timestamp,
  components: z.array(z.object({ key: z.string(), name: LocalizedPair, status: z.string() })).default([]),
  maintenance: z.array(z.object({ id: z.string(), starts_at: Timestamp, ends_at: Timestamp, reason: z.string(), scope: z.enum(['platform', 'tenant', 'site']).catch('platform') })).default([]),
});
export type PlatformStatus = z.infer<typeof PlatformStatus>;

export const InboxItem = z.object({
  id: z.string(),
  kind: z.string(),
  title: N(Localized),
  body: N(Localized),
  link: N(z.string()),
  alert_id: N(z.string()),
  read_at: N(Timestamp),
  created_at: Timestamp,
});
export type InboxItem = z.infer<typeof InboxItem>;
export const InboxPage = z.object({ items: z.array(InboxItem) });

export const SessionRow = z.object({ id: z.string(), current: z.boolean(), device: N(z.string()), user_agent: N(z.string()), city: N(z.string()), ip_masked: N(z.string()), aal: z.enum(['aal1', 'aal2']).catch('aal1'), created_at: Timestamp, last_seen_at: Timestamp });
export type SessionRow = z.infer<typeof SessionRow>;
export const SessionPage = z.object({ items: z.array(SessionRow) });

export const EmergencyConfig = z.object({
  silent_mode: z.boolean(),
  live_link_minutes: z.number().int(),
  police_contact: z.object({ station: N(z.string()), phone: N(z.string()), verified: z.boolean() }),
  panic_inputs: z.array(z.object({ id: z.string(), kind: z.enum(['dvr_alarm_in', 'wireless_button']), label: z.string(), site_id: z.string(), input: N(z.number()), last_tested_at: N(Timestamp) })).default([]),
});
export type EmergencyConfig = z.infer<typeof EmergencyConfig>;

export const Drill = z.object({
  id: z.string(),
  site_id: z.string(),
  status: z.enum(['scheduled', 'running', 'passed', 'failed']),
  scheduled_at: Timestamp,
  completed_at: N(Timestamp),
  next_due_at: N(Timestamp),
  steps: z.array(z.object({ key: z.string(), ok: N(z.boolean()), latency_s: N(z.number()), note: N(z.string()) })).default([]),
});
export type Drill = z.infer<typeof Drill>;
export const DrillPage = z.object({ items: z.array(Drill) });

export const DeterrenceMessage = z.object({ id: z.string(), label: LocalizedPair, language: z.string(), duration_s: N(z.number()) });
export const DeterrenceMessagePage = z.object({ items: z.array(DeterrenceMessage) });
export const DeterrenceTrigger = z.object({ trigger_id: z.string(), output_id: z.string(), status: z.string(), triggered_at: Timestamp, cooldown_until: N(Timestamp), message_id: N(z.string()) });

/** Technician: parts catalogue + job extras (requested contract addition). */
export const Part = z.object({ sku: z.string(), name: z.string(), unit: z.string().default('pc') });
export const PartList = z.object({ items: z.array(Part) });
export type Part = z.infer<typeof Part>;

/* ---------------- staff face enrolment (contracts/schemas/face.enrol.result.json) ---------------- */
export const StaffMember = z.object({ id: Uuid, full_name: N(z.string()), designation: N(z.string()).optional(), employee_code: N(z.string()).optional(), site_id: N(z.string()).optional(), active: N(z.boolean()).optional() });
export type StaffMember = z.infer<typeof StaffMember>;
export const StaffPage = z.object({ items: z.array(StaffMember), next_cursor: z.string().optional() });
/** Single rejection-reason enum shared by vision-worker, gateway, web and mobile. */
export const FACE_REJECTION_REASONS = ['no_face', 'multiple_faces', 'face_too_small', 'low_confidence', 'blurry', 'low_quality', 'too_large', 'unsupported_type', 'photo_missing'] as const;
export const FACE_JOB_ERRORS = ['consent_inactive', 'no_usable_face', 'face_models_unavailable', 'encryption_key_unavailable', 'photo_download_failed'] as const;
export type FaceReason = (typeof FACE_REJECTION_REASONS)[number];
// An unknown reason from a newer server reads as low_quality (the gateway normalises the same way).
const FaceRejected = z.array(z.object({ index: z.number().int(), reason: z.enum(FACE_REJECTION_REASONS).catch('low_quality') })).default([]);
export const FaceEnrolResult = z.object({ staff_id: Uuid, job_id: Uuid, status: z.enum(['queued', 'enrolled', 'failed']), accepted: z.number().int(), rejected: FaceRejected });
export type FaceEnrolResult = z.infer<typeof FaceEnrolResult>;
export const FaceJob = z.object({
  staff_id: Uuid,
  job_id: Uuid,
  status: z.enum(['queued', 'processing', 'enrolled', 'failed']),
  accepted: z.number().int(),
  templates: z.number().int(),
  rejected: FaceRejected,
  error: z.enum(FACE_JOB_ERRORS).nullable().catch(null),
  created_at: Timestamp,
  finished_at: N(Timestamp),
});
export type FaceJob = z.infer<typeof FaceJob>;
