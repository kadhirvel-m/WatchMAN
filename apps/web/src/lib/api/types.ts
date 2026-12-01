/**
 * WatchMAN gateway /api/v1 domain types.
 *
 * Single source of API types for the web app. When contracts/openapi.yaml lands,
 * run `npm run gen:api` (openapi-typescript -> src/lib/api/generated.ts) and re-point
 * these aliases at `components["schemas"][...]` — every consumer imports from here,
 * so the swap is local to this file.
 *
 * Conventions (contracts/README.md): snake_case, RFC3339 UTC timestamps, money in paise.
 */

export type UUID = string;
export type ISODateTime = string;
export type Paise = number;
export type Locale = 'en' | 'ta';
export type Localized = { en: string; ta: string };

export type Severity = 'info' | 'low' | 'medium' | 'high' | 'critical';
export const SEVERITIES: readonly Severity[] = ['info', 'low', 'medium', 'high', 'critical'];

export type CameraStatus = 'online' | 'degraded' | 'offline' | 'tampered' | 'auth_failed' | 'unreachable';
export const CAMERA_STATUSES: readonly CameraStatus[] = ['online', 'degraded', 'offline', 'tampered', 'auth_failed', 'unreachable'];

export type Vertical = 'jewellery' | 'logistics';

export interface Page<T> {
  items: T[];
  next_cursor: string | null;
}

/** RFC 9457 problem+json */
export interface Problem {
  type?: string;
  title: string;
  status: number;
  detail?: string;
  instance?: string;
  errors?: Record<string, string[]>;
}

// ---------- identity ----------
export interface Membership {
  role: string;
  scope_type: 'global' | 'dealer' | 'tenant' | 'site';
  scope_id: UUID | null;
  scope_name: string | null;
}
export interface TenantRef {
  id: UUID;
  name: string;
  vertical: Vertical;
}
export interface Me {
  user: { id: UUID; email: string | null; phone_last4: string | null; full_name: string; locale: Locale };
  memberships: Membership[];
  roles: string[];
  /** Effective permissions in the active tenant scope (computed by the gateway). */
  permissions: string[];
  tenants: TenantRef[];
  active_tenant_id: UUID | null;
  mfa_required: boolean;
  view_as: { tenant_id: UUID; tenant_name: string; started_at: ISODateTime } | null;
}

// ---------- tenant: sites, cameras, zones ----------
export interface Site {
  id: UUID;
  tenant_id: UUID;
  name: string;
  address: string;
  city: string;
  timezone: string;
  connection: 'connector' | 'port_forward' | 'fibre';
  status: 'online' | 'partial' | 'offline' | 'maintenance';
  cameras_total: number;
  cameras_online: number;
  shadow_mode_until: ISODateTime | null;
  business_hours: { open: string; close: string; days: number[] };
}

export type DvrVendor = 'xmeye' | 'dahua' | 'hikvision' | 'cpplus' | 'onvif' | 'other';
export const DVR_VENDORS: readonly DvrVendor[] = ['xmeye', 'dahua', 'hikvision', 'cpplus', 'onvif', 'other'];

export interface Dvr {
  id: UUID;
  site_id: UUID;
  vendor: DvrVendor;
  host: string;
  port: number;
  channels: number;
  username_set: boolean;
}

export interface Camera {
  id: UUID;
  tenant_id: UUID;
  site_id: UUID;
  site_name: string;
  dvr_id: UUID | null;
  name: string;
  channel: number;
  status: CameraStatus;
  status_reason: string | null;
  last_frame_at: ISODateTime | null;
  fps_in: number;
  bitrate_kbps: number;
  analysis_enabled: boolean;
  stream: 'sub' | 'main';
  /** Relative path under /api/v1 that returns a fresh JPEG. */
  snapshot_path: string;
}

export interface DvrTestRequest {
  site_id: UUID;
  vendor: DvrVendor;
  host: string;
  port: number;
  username: string;
  password: string;
}
export interface DvrTestResult {
  ok: boolean;
  latency_ms: number | null;
  error_code: 'auth_failed' | 'unreachable' | 'timeout' | 'max_connections' | 'unsupported' | null;
  model: string | null;
}
export interface DiscoveredChannel {
  channel: number;
  resolution: string;
  codec: 'h264' | 'h265';
  snapshot_path: string | null;
}
export interface DvrCreateRequest extends DvrTestRequest {
  cameras: { channel: number; name: string; analysis_enabled: boolean }[];
}

export type ZoneKind = 'counter' | 'staff' | 'customer' | 'door' | 'safe' | 'dock' | 'gate' | 'restricted' | 'workshop';
export const ZONE_KINDS: readonly ZoneKind[] = ['counter', 'staff', 'customer', 'door', 'safe', 'dock', 'gate', 'restricted', 'workshop'];

/** Normalised [x, y] in 0..1 relative to the frame (contracts: bbox normalised). */
export type Point = [number, number];
export interface Zone {
  id: UUID;
  camera_id: UUID;
  name: string;
  kind: ZoneKind;
  polygon: Point[];
}
export interface ZoneSet {
  camera_id: UUID;
  version: number;
  updated_at: ISODateTime;
  updated_by: string;
  zones: Zone[];
}
export interface ConfigVersion {
  version: number;
  updated_at: ISODateTime;
  updated_by: string;
  summary: string;
}

// ---------- rules ----------
export interface RuleParamSchema {
  type: 'number' | 'integer' | 'boolean' | 'string';
  title: Localized;
  minimum?: number;
  maximum?: number;
  default: number | boolean | string;
  unit?: 's' | 'min' | 'h' | 'count' | 'pct';
  enum?: string[];
}
export interface RuleDefinition {
  id: string;
  pack: string;
  vertical: Vertical | 'platform';
  name: Localized;
  description: Localized;
  default_severity: Severity;
  params_schema: { type: 'object'; properties: Record<string, RuleParamSchema>; required?: string[] };
  zone_kinds: ZoneKind[];
  phase: 'v1' | 'v1.5' | 'v2';
  requires_verification: boolean;
}
export type ScheduleMode = 'always' | 'business_hours' | 'after_hours' | 'custom';
export interface RuleSchedule {
  mode: ScheduleMode;
  days: number[];
  start: string;
  end: string;
}
export type VerificationPolicy = 'none' | 'ai' | 'ai_required';
export interface RuleConfig {
  id: UUID;
  rule_id: string;
  site_id: UUID;
  camera_ids: UUID[];
  zone_ids: UUID[];
  enabled: boolean;
  severity: Severity;
  params: Record<string, number | boolean | string>;
  schedule: RuleSchedule;
  cooldown_s: number;
  verification: VerificationPolicy;
  version: number;
}

// ---------- alerts & events ----------
export type AlertStatus = 'open' | 'acknowledged' | 'false_alarm' | 'real_incident' | 'escalated' | 'resolved';
export type AckAction = 'ack' | 'false_alarm' | 'real_incident' | 'escalate';
export interface Verification {
  status: 'verified' | 'rejected' | 'skipped' | 'pending' | 'unverified';
  provider: string | null;
  model: string | null;
  score: number | null;
  reason: string | null;
}
export interface AlertDelivery {
  recipient_name: string;
  channel: 'whatsapp' | 'sms' | 'voice' | 'push';
  status: 'queued' | 'sent' | 'delivered' | 'read' | 'failed';
  at: ISODateTime;
}
export interface AlertAck {
  user_name: string;
  action: AckAction;
  via: 'whatsapp' | 'web' | 'mobile';
  at: ISODateTime;
  note: string | null;
}
export interface Alert {
  id: UUID;
  event_id: UUID;
  tenant_id: UUID;
  site_id: UUID;
  site_name: string;
  camera_id: UUID;
  camera_name: string;
  rule_id: string;
  severity: Severity;
  status: AlertStatus;
  title: Localized;
  body: Localized;
  created_at: ISODateTime;
  snapshot_path: string | null;
  clip_path: string | null;
  clip_sha256: string | null;
  verification: Verification;
  deliveries: AlertDelivery[];
  acks: AlertAck[];
}
export interface AlertFilters {
  status?: AlertStatus | 'all';
  severity?: Severity | 'all';
  site_id?: UUID | 'all';
  q?: string;
  cursor?: string;
  limit?: number;
}
export interface DetectedObject {
  track_id: string;
  class: string;
  bbox: [number, number, number, number];
  score: number;
}
export interface WmEvent {
  id: UUID;
  tenant_id: UUID;
  site_id: UUID;
  site_name: string;
  camera_id: UUID;
  camera_name: string;
  rule_id: string;
  pack: string;
  severity: Severity;
  started_at: ISODateTime;
  ended_at: ISODateTime | null;
  confidence: number;
  verification: Verification;
  attributes: Record<string, string | number | boolean | null>;
  objects: DetectedObject[];
  caption: Localized | null;
  snapshot_path: string | null;
  alert_id: UUID | null;
}
export interface EventSearch {
  q?: string;
  from?: string;
  to?: string;
  site_id?: string;
  camera_id?: string;
  plate?: string;
  waybill?: string;
  severity?: Severity | 'all';
  cursor?: string;
}

// ---------- dashboard ----------
export interface TenantDashboard {
  cameras_total: number;
  cameras_online: number;
  alerts_open: number;
  alerts_today: number;
  false_alarm_rate_7d: number;
  median_ack_s: number | null;
  alerts_by_hour: { hour: string; count: number }[];
  sites: Pick<Site, 'id' | 'name' | 'status' | 'cameras_total' | 'cameras_online'>[];
  emergency: EmergencyState[];
}

// ---------- assistant ----------
export interface AssistantPart {
  type: 'text' | 'image' | 'video' | 'event_ref';
  text?: string;
  path?: string;
  caption?: string;
  event_id?: UUID;
}
export interface AssistantMessage {
  id: UUID;
  role: 'user' | 'assistant';
  created_at: ISODateTime;
  parts: AssistantPart[];
}

// ---------- reports ----------
export interface JewelleryReport {
  period: { from: string; to: string };
  footfall: { day: string; in: number; out: number }[];
  conversion_pct: number | null;
  conversion_by_counter: { counter: string; sessions: number; bills: number }[];
  staff: { name: string; counter_minutes: number; phone_use_events: number }[];
  attendance: { name: string; date: string; in_at: string | null; out_at: string | null; source: 'face' | 'manual' }[];
}
export interface LogisticsReport {
  period: { from: string; to: string };
  gate_log: { plate: string; entry_at: ISODateTime; exit_at: ISODateTime | null; expected: boolean; eway_bill: string | null }[];
  detention: { plate: string; hours: number; threshold_h: number }[];
  dock_turnaround: { dock: string; trucks: number; avg_min: number; idle_min: number }[];
}
export interface ClaimEvidence {
  waybill: string;
  scans: { at: ISODateTime; location: string; camera_name: string; clip_path: string | null }[];
}

// ---------- staff & consent ----------
export interface StaffMember {
  id: UUID;
  name: string;
  designation: string;
  phone_last4: string | null;
  site_id: UUID;
  consent: { status: 'granted' | 'withdrawn' | 'pending'; granted_at: ISODateTime | null; withdrawn_at: ISODateTime | null; method: 'paper' | 'digital' | null };
  face_enrolled: boolean;
  face_delete_due_at: ISODateTime | null;
}

// ---------- integrations ----------
export interface Integration {
  id: UUID;
  kind: 'erp_csv' | 'erp_api' | 'eway_bill' | 'vahan';
  name: string;
  status: 'connected' | 'error' | 'disabled';
  last_run_at: ISODateTime | null;
  last_run_status: 'ok' | 'partial' | 'failed' | null;
  records_last_run: number | null;
}
export interface CsvImportResult {
  run_id: UUID;
  accepted: number;
  rejected: number;
  errors: { row: number; message: string }[];
}
export interface ApiKey {
  id: UUID;
  name: string;
  prefix: string;
  scopes: string[];
  created_at: ISODateTime;
  expires_at: ISODateTime | null;
  last_used_at: ISODateTime | null;
  revoked: boolean;
}
export interface ApiKeyCreated extends ApiKey {
  /** Shown exactly once. */
  secret: string;
}
export interface Webhook {
  id: UUID;
  url: string;
  events: string[];
  active: boolean;
  secret_last4: string;
  last_delivery_status: number | null;
}

// ---------- notifications ----------
export interface Recipient {
  user_id: UUID;
  name: string;
  phone_last4: string | null;
  channels: ('whatsapp' | 'sms' | 'voice' | 'push')[];
  locale: Locale;
  whatsapp_opt_in: boolean;
  opted_out: boolean;
}
export interface EscalationLevel {
  level: number;
  after_s: number;
  user_ids: UUID[];
}
export interface NotificationSettings {
  recipients: Recipient[];
  escalation: EscalationLevel[];
  quiet_hours: { enabled: boolean; start: string; end: string; digest: boolean };
  default_locale: Locale;
  min_severity_whatsapp: Severity;
}

// ---------- users & roles ----------
export interface TenantUser {
  id: UUID;
  full_name: string;
  email: string | null;
  phone_last4: string | null;
  role_id: string;
  role_name: string;
  site_ids: UUID[];
  status: 'active' | 'invited' | 'disabled';
  mfa_enabled: boolean;
  last_seen_at: ISODateTime | null;
}
export interface Role {
  id: string;
  name: string;
  builtin: boolean;
  permissions: string[];
  users: number;
}

// ---------- billing ----------
export interface Plan {
  id: string;
  name: string;
  price_paise_per_camera_month: Paise;
  retention_days: number;
  features: string[];
  active: boolean;
}
export interface Invoice {
  id: UUID;
  number: string;
  tenant_name?: string;
  period: string;
  amount_paise: Paise;
  gst_paise: Paise;
  status: 'paid' | 'due' | 'overdue' | 'void';
  issued_at: ISODateTime;
  pdf_path: string | null;
}
export interface Subscription {
  plan: Plan;
  cameras: number;
  retention_days: number;
  status: 'active' | 'grace' | 'read_only' | 'paused';
  grace_until: ISODateTime | null;
  autopay: { status: 'active' | 'pending' | 'failed' | 'none'; vpa_masked: string | null; next_debit_at: ISODateTime | null; max_amount_paise: Paise | null };
  invoices: Invoice[];
}

// ---------- privacy ----------
export interface DataRequest {
  id: UUID;
  kind: 'export' | 'delete';
  subject: string;
  status: 'received' | 'verifying' | 'in_progress' | 'completed' | 'rejected' | 'legal_hold';
  created_at: ISODateTime;
  due_at: ISODateTime;
  certificate_path: string | null;
}
export interface RetentionPolicy {
  clips_days: number;
  events_days: number;
  snapshots_days: number;
  audit_days: number;
  max_clips_days: number;
}

// ---------- emergency ----------
export type EmergencyAction = 'mute' | 'pause_analysis' | 'force_escalate' | 'lockdown' | 'panic';
export const EMERGENCY_ACTIONS: readonly EmergencyAction[] = ['mute', 'pause_analysis', 'force_escalate', 'lockdown', 'panic'];
export interface EmergencyState {
  id: UUID;
  action: EmergencyAction;
  scope: { type: 'global' | 'tenant' | 'site'; id: UUID | null; name: string };
  reason: string;
  actor_name: string;
  created_at: ISODateTime;
  expires_at: ISODateTime;
}
export interface EmergencyRequest {
  action: EmergencyAction;
  scope_type: 'global' | 'tenant' | 'site';
  scope_id: UUID | null;
  reason: string;
  duration_min: number;
}

// ---------- audit ----------
export interface AuditEntry {
  id: UUID;
  at: ISODateTime;
  actor_name: string;
  actor_role: string;
  tenant_name: string | null;
  action: string;
  resource: string;
  resource_id: string | null;
  ip: string | null;
  via_impersonation: boolean;
  details: Record<string, unknown>;
}

// ---------- super-admin ----------
export interface AdminOverview {
  tenants: number;
  tenants_active: number;
  sites: number;
  cameras: number;
  cameras_online_pct: number;
  alerts_per_hour: { hour: string; count: number }[];
  slos: { key: string; target: string; current: string; ok: boolean }[];
  ai_cost_today_paise: Paise;
  ai_cost_month_paise: Paise;
  ai_budget_month_paise: Paise;
  open_incidents: number;
  dlq_depth: number;
}
export interface AdminTenant {
  id: UUID;
  name: string;
  vertical: Vertical;
  city: string;
  dealer_name: string | null;
  plan_id: string;
  status: 'active' | 'shadow' | 'grace' | 'read_only' | 'paused';
  sites: number;
  cameras: number;
  cameras_online: number;
  mrr_paise: Paise;
  created_at: ISODateTime;
}
export interface Dealer {
  id: UUID;
  name: string;
  city: string;
  tenants: number;
  commission_pct: number;
  status: 'active' | 'suspended';
  contact_phone_last4: string | null;
}
export interface FeatureFlag {
  key: string;
  description: string;
  enabled: boolean;
  rollout_pct: number;
  tenant_overrides: { tenant_id: UUID; tenant_name: string; enabled: boolean }[];
  updated_at: ISODateTime;
}
export type AiTask = 'verify' | 'assistant' | 'caption' | 'embed' | 'summary' | 'voice';
export const AI_TASKS: readonly AiTask[] = ['verify', 'assistant', 'caption', 'embed', 'summary', 'voice'];
export interface AiProvider {
  id: string;
  name: string;
  kind: 'cloud' | 'self_hosted';
  status: 'healthy' | 'degraded' | 'down' | 'disabled';
  circuit: 'closed' | 'open' | 'half_open';
  p95_ms: number | null;
  error_rate: number;
  cost_today_paise: Paise;
}
export interface AiPolicy {
  id: UUID;
  tenant_id: UUID | null;
  tenant_name: string | null;
  task: AiTask;
  chain: string[];
  daily_budget_paise: Paise;
  spent_today_paise: Paise;
}
export interface AiProviderTestResult {
  provider_id: string;
  ok: boolean;
  latency_ms: number;
  error: string | null;
}
export interface Incident {
  id: UUID;
  title: string;
  severity: 'sev1' | 'sev2' | 'sev3';
  status: 'investigating' | 'identified' | 'monitoring' | 'resolved';
  started_at: ISODateTime;
  resolved_at: ISODateTime | null;
  affected_tenants: number;
  timeline: { at: ISODateTime; author: string; note: string }[];
}
export interface SupportTicket {
  id: UUID;
  number: string;
  tenant_name: string;
  subject: string;
  priority: 'low' | 'normal' | 'high' | 'urgent';
  status: 'open' | 'pending' | 'resolved' | 'closed';
  assignee: string | null;
  created_at: ISODateTime;
}
export interface SystemHealth {
  services: { name: string; status: 'up' | 'degraded' | 'down'; version: string; replicas: string; p95_ms: number | null }[];
  queues: { stream: string; pending: number; consumers: number; redeliveries_1h: number }[];
  dlq: { subject: string; count: number; oldest_at: ISODateTime | null }[];
  gpus: { node: string; util_pct: number; mem_used_gb: number; mem_total_gb: number; temp_c: number; cameras: number }[];
}
export interface MaintenanceWindow {
  id: UUID;
  scope: { type: 'global' | 'tenant' | 'site'; id: UUID | null; name: string };
  starts_at: ISODateTime;
  ends_at: ISODateTime;
  reason: string;
  suppress_non_critical: boolean;
}

// ---------- dealer ----------
export interface DealerCustomer {
  tenant_id: UUID;
  name: string;
  vertical: Vertical;
  city: string;
  cameras: number;
  status: AdminTenant['status'];
  mrr_paise: Paise;
  onboarded_at: ISODateTime;
}
export interface Commission {
  id: UUID;
  period: string;
  customers: number;
  amount_paise: Paise;
  status: 'accrued' | 'approved' | 'paid';
}
export interface Lead {
  id: UUID;
  name: string;
  city: string;
  vertical: Vertical;
  phone_last4: string | null;
  stage: 'new' | 'contacted' | 'demo' | 'won' | 'lost';
  created_at: ISODateTime;
}
export interface OnboardCustomerRequest {
  business_name: string;
  vertical: Vertical;
  city: string;
  owner_name: string;
  owner_phone: string;
  owner_email?: string | undefined;
  cameras: number;
  plan_id: string;
}

// ---------- technician ----------
export interface ChecklistItem {
  id: string;
  label: Localized;
  done: boolean;
  note: string | null;
}
export interface SiteSurvey {
  id: UUID;
  tenant_name: string;
  site_name: string;
  address: string;
  scheduled_at: ISODateTime;
  status: 'scheduled' | 'in_progress' | 'completed';
  connection: Site['connection'];
  checklist: ChecklistItem[];
  install_steps: ChecklistItem[];
  results: { uploaded_at: ISODateTime; upload_mbps: number; jitter_ms: number; cameras_ok: number; notes: string } | null;
}
export interface SurveyResultInput {
  upload_mbps: number;
  jitter_ms: number;
  cameras_ok: number;
  notes: string;
}
