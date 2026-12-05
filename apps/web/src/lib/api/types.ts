/**
 * WatchMAN gateway /api/v1 types — derived from the generated OpenAPI types.
 *
 * `generated.ts` is produced by `npm run gen:api` (openapi-typescript) from contracts/openapi.yaml
 * and is the only source of API shapes. This file only gives those shapes domain names, extracts
 * request/response types per route, and exposes the enum value lists the UI renders. The few
 * web-only view models (session `Me`, zone-editor polygons) are marked as such and never sent
 * to or parsed from the gateway as-is.
 */
import type { components, paths } from './generated';

export type Schemas = components['schemas'];

// ---------------------------------------------------------------------------
// Route-level helpers (paths are written without the /api/v1 prefix)
// ---------------------------------------------------------------------------
export type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
type ApiPath = Extract<keyof paths, `/api/v1/${string}`>;
export type Route = ApiPath extends `/api/v1${infer R}` ? R : never;
type OpOf<R extends Route, M extends Method> = paths[`/api/v1${R}`][M];
/** Routes that declare method M in the contract. */
export type RoutesWith<M extends Method> = { [R in Route]: [OpOf<R, M>] extends [never] ? never : [OpOf<R, M>] extends [undefined] ? never : R }[Route];

type JsonContent<X> = X extends { content: { 'application/json': infer J } } ? J : X extends { content?: never } ? void : unknown;
type Success<Rs> = 200 extends keyof Rs ? JsonContent<Rs[200]> : 201 extends keyof Rs ? JsonContent<Rs[201]> : 202 extends keyof Rs ? JsonContent<Rs[202]> : void;
/** JSON body of the 2xx response (void for 204). */
export type ResponseOf<R extends Route, M extends Method> = NonNullable<OpOf<R, M>> extends { responses: infer Rs } ? Success<Rs> : never;
/** JSON request body. */
export type BodyOf<R extends Route, M extends Method> =
  NonNullable<OpOf<R, M>> extends { requestBody?: infer B } ? (NonNullable<B> extends { content: { 'application/json': infer J } } ? J : never) : never;
/** Query parameters. */
export type QueryOf<R extends Route, M extends Method> = NonNullable<OpOf<R, M>> extends { parameters: { query?: infer Q } } ? NonNullable<Q> : never;
/** Path parameters. */
export type PathParamsOf<R extends Route, M extends Method> = NonNullable<OpOf<R, M>> extends { parameters: { path?: infer P } } ? NonNullable<P> : never;

// ---------------------------------------------------------------------------
// Common
// ---------------------------------------------------------------------------
export type UUID = string;
export type ISODateTime = string;
export type Locale = 'en' | 'ta';
export type Localized = { en: string; ta?: string };
/** A JSON column as typed by the contract (`jsonb`). Narrow with helpers in ./json. */
export type JsonValue = Schemas['Sites']['address'];
/** RFC 9457 problem+json (the gateway always sets `type`; locally synthesised problems may not). */
export type Problem = Omit<Schemas['Problem'], 'type'> & { type?: string };
export interface Page<T> {
  items: T[];
  next_cursor?: string;
}

// ---------------------------------------------------------------------------
// Table resources (components.schemas)
// ---------------------------------------------------------------------------
export type Tenant = Schemas['Tenants'];
export type Site = Schemas['Sites'];
export type Recorder = Schemas['Recorders'];
export type Camera = Schemas['Cameras'];
export type CameraHealth = Schemas['CameraHealth'];
export type Zone = Schemas['Zones'];
export type ConfigVersion = Schemas['ConfigVersions'];
export type RuleDefinition = Schemas['RuleDefinitions'];
export type RuleConfig = Schemas['RuleConfigs'];
export type Schedule = Schemas['Schedules'];
export type Alert = Schemas['Alerts'];
export type AlertDelivery = Schemas['AlertDeliveries'];
export type AlertAck = Schemas['AlertAcks'];
export type WmEvent = Schemas['Events'];
export type Clip = Schemas['Clips'];
export type EvidencePack = Schemas['EvidencePacks'];
export type StaffMember = Schemas['Staff'];
export type StaffConsent = Schemas['StaffConsents'];
export type Integration = Schemas['Integrations'];
export type IntegrationRun = Schemas['IntegrationRuns'];
export type ApiKey = Schemas['ApiKeys'];
export type EscalationPolicy = Schemas['EscalationPolicies'];
export type NotificationPolicy = Schemas['NotificationPolicies'];
export type Plan = Schemas['Plans'];
export type Subscription = Schemas['Subscriptions'];
export type Invoice = Schemas['Invoices'];
export type Payment = Schemas['Payments'];
export type DataRequest = Schemas['DataRequests'];
export type RetentionPolicy = Schemas['RetentionPolicies'];
export type AuditEntry = Schemas['AuditLogs'];
export type FeatureFlag = Schemas['FeatureFlags'];
export type AiProviderConfig = Schemas['AiProviderConfigs'];
export type AiUsage = Schemas['AiUsage'];
export type Incident = Schemas['Incidents'];
export type IncidentTimelineEntry = Schemas['IncidentTimeline'];
export type SupportTicket = Schemas['SupportTickets'];
export type MaintenanceWindow = Schemas['MaintenanceWindows'];
export type SiteSurvey = Schemas['SiteSurveys'];
export type VehicleSeen = Schemas['VehiclesSeen'];

// ---------------------------------------------------------------------------
// Endpoint-specific shapes (inline schemas in the contract)
// ---------------------------------------------------------------------------
export type GatewayMe = ResponseOf<'/me', 'get'>;
export type MyFlags = ResponseOf<'/me/flags', 'get'>;
export type InboxItem = ResponseOf<'/me/notifications', 'get'>['items'][number];
export type TenantDashboard = ResponseOf<'/dashboard', 'get'>;
export type AdminOverview = ResponseOf<'/admin/overview', 'get'>;
export type SystemHealth = ResponseOf<'/admin/health', 'get'>;
export type SiteHealth = ResponseOf<'/sites/{id}/health', 'get'>;
export type CameraSnapshot = ResponseOf<'/cameras/{id}/snapshot', 'get'>;
export type ClipUrl = ResponseOf<'/clips/{id}/url', 'get'>;
export type RecorderTestRequest = BodyOf<'/recorders/test', 'post'>;
export type RecorderTestResult = ResponseOf<'/recorders/test', 'post'>;
export type RecorderDiscoverRequest = BodyOf<'/recorders/discover', 'post'>;
export type RecorderDiscoverResult = ResponseOf<'/recorders/discover', 'post'>;
export type EvidenceVerification = ResponseOf<'/evidence-packs/{id}/verify', 'get'>;
export type AssistantReply = ResponseOf<'/assistant/query', 'post'>;
export type AssistantPart = AssistantReply['parts'][number];
export type VerticalReport = ResponseOf<'/reports/jewellery', 'get'>;
export type ClaimsReport = ResponseOf<'/reports/claims', 'get'>;
export type DailySummary = ResponseOf<'/reports/summary', 'get'>;
export type NotificationSettings = ResponseOf<'/notification-settings', 'get'>;
export type NotificationSettingsUpdate = BodyOf<'/notification-settings', 'put'>;
export type Member = ResponseOf<'/members', 'get'>['items'][number];
export type Invitation = BodyOf<'/invitations', 'post'>;
export type Role = ResponseOf<'/roles', 'get'>['items'][number];
export type PermissionInfo = ResponseOf<'/permissions', 'get'>['items'][number];
export type ApiKeyCreated = ResponseOf<'/api-keys', 'post'>;
export type CsvUploadResult = ResponseOf<'/integrations/{id}/upload', 'post'>;
export type Emergency = ResponseOf<'/emergency', 'get'>['items'][number];
export type EmergencyRequest = BodyOf<'/emergency', 'post'>;
export type Dealer = ResponseOf<'/dealers', 'get'>['items'][number];
export type Commission = ResponseOf<'/dealers/{id}/commissions', 'get'>['items'][number];
export type Impersonation = ResponseOf<'/admin/impersonations', 'post'>;
export type DlqReplayRequest = BodyOf<'/admin/dlq/replay', 'post'>;
export type DlqReplayResult = ResponseOf<'/admin/dlq/replay', 'post'>;
export type PushSubscriptionRequest = BodyOf<'/push/subscriptions', 'post'>;
export type PushDevice = ResponseOf<'/push/subscriptions', 'post'>;
export type TechJob = ResponseOf<'/technician/jobs', 'get'>['items'][number];
/** Signed URL for a stored object (5 min). */
export type SignedObject = ResponseOf<'/storage/signed-url', 'get'>;
/** Generated PDF (invoice / evidence pack / DPDP certificate) with its sha256. */
export type DocumentLink = ResponseOf<'/invoices/{id}/pdf', 'get'>;
export type ReconnectResult = ResponseOf<'/cameras/{id}/reconnect', 'post'>;
export type Conversation = ResponseOf<'/assistant/conversations', 'get'>['items'][number];
export type ConversationMessages = ResponseOf<'/assistant/conversations/{id}/messages', 'get'>;
export type ConversationMessage = ConversationMessages['items'][number];
export type DealerLead = ResponseOf<'/dealer-leads/{id}', 'get'>;
export type DealerLeadCreate = BodyOf<'/dealer-leads', 'post'>;
export type DealerLeadUpdate = BodyOf<'/dealer-leads/{id}', 'patch'>;
export type DealerLeadStatus = Req<DealerLeadUpdate['status']>;
export const DEALER_LEAD_STATUSES = ['new', 'contacted', 'qualified', 'proposal', 'won', 'lost'] as const satisfies readonly DealerLeadStatus[];
export type DealerLeadSource = Req<DealerLeadUpdate['source']>;
export const DEALER_LEAD_SOURCES = ['referral', 'walk_in', 'website', 'event', 'cold_call', 'other'] as const satisfies readonly DealerLeadSource[];
export type ProviderTestResult = ResponseOf<'/admin/ai-providers/{provider}/test', 'post'>;
export type ManualPaymentRequest = BodyOf<'/invoices/{id}/payments', 'post'>;
export type ManualPaymentMethod = ManualPaymentRequest['method'];
export const MANUAL_PAYMENT_METHODS = ['cash', 'upi', 'neft', 'rtgs', 'cheque'] as const satisfies readonly ManualPaymentMethod[];
export type ManualPaymentResult = ResponseOf<'/invoices/{id}/payments', 'post'>;
export type TenantStatusRequest = BodyOf<'/tenants/{id}/status', 'patch'>;
export type TenantStatusChoice = TenantStatusRequest['status'];
export const TENANT_STATUS_CHOICES = ['active', 'suspended', 'read_only', 'closed'] as const satisfies readonly TenantStatusChoice[];
export type RetentionTier = ResponseOf<'/tenants/{id}/retention', 'get'>;
export type RetentionTierRequest = BodyOf<'/tenants/{id}/retention', 'put'>;
export type RetryRunResult = ResponseOf<'/integration-runs/{id}/retry', 'post'>;
export type SystemCapacity = ResponseOf<'/admin/system/capacity', 'get'>;

// ---------------------------------------------------------------------------
// Enumerations (value lists taken from the contract's request-body enums)
// ---------------------------------------------------------------------------
type Req<X> = NonNullable<X>;
export type Severity = Req<Req<BodyOf<'/rule-configs', 'post'>['severity']>>;
export const SEVERITIES = ['info', 'low', 'medium', 'high', 'critical'] as const satisfies readonly Severity[];

/** camera_health.status / health.camera (contracts §1). The Cameras schema types it as a free string. */
export type CameraStatus = 'online' | 'degraded' | 'offline' | 'tampered' | 'auth_failed' | 'unreachable';
export const CAMERA_STATUSES: readonly CameraStatus[] = ['online', 'degraded', 'offline', 'tampered', 'auth_failed', 'unreachable'];

export type Vertical = Req<BodyOf<'/tenants', 'post'>['vertical']>;
export type RecorderVendor = BodyOf<'/recorders', 'post'>['vendor'];
export const RECORDER_VENDORS = ['xmeye', 'dahua', 'hikvision', 'cpplus', 'prama', 'uniview', 'onvif', 'generic'] as const satisfies readonly RecorderVendor[];
export type CameraKind = Req<BodyOf<'/cameras', 'post'>['kind']>;
export type ZoneKind = BodyOf<'/zones', 'post'>['kind'];
export const ZONE_KINDS = [
  'entrance', 'door_line', 'counter_staff', 'counter_customer', 'counter_surface', 'safe', 'workshop', 'restricted', 'staff_area',
  'gate_lane', 'gate_line', 'dock', 'dock_door_line', 'yard', 'parking', 'walkway', 'perimeter', 'custom',
] as const satisfies readonly ZoneKind[];
export type SiteConnection = Req<BodyOf<'/sites', 'post'>['connection_mode']>;
export const SITE_CONNECTIONS = ['connector', 'port_forward', 'direct_fibre'] as const satisfies readonly SiteConnection[];
export type SiteKind = Req<BodyOf<'/sites', 'post'>['kind']>;
export type SiteStatus = Req<BodyOf<'/sites', 'post'>['status']>;

/** alerts.status (DB enum alert_status). */
export type AlertStatus = 'open' | 'acknowledged' | 'escalated' | 'resolved' | 'false_alarm' | 'real_incident' | 'suppressed';
/** One POST endpoint per response (alert_ack / alert_false_alarm / alert_real_incident / alert_escalate / resolve_alert). */
export type AckAction = 'ack' | 'false_alarm' | 'real_incident' | 'escalate' | 'resolve';
export type VerificationMode = Req<Req<BodyOf<'/rule-configs', 'post'>['verification_policy']>['mode']>;

export type EmergencyAction = EmergencyRequest['action'];
export const EMERGENCY_ACTIONS = ['mute', 'pause_analysis', 'force_escalate', 'lockdown', 'panic'] as const satisfies readonly EmergencyAction[];
export type EmergencyScope = EmergencyRequest['scope'];

export type ConsentMethod = BodyOf<'/staff-consents', 'post'>['method'];
export type ConsentPurpose = BodyOf<'/staff-consents', 'post'>['purpose'];
export type DataRequestType = BodyOf<'/data-requests', 'post'>['request_type'];
export type DataSubjectType = BodyOf<'/data-requests', 'post'>['subject_type'];
export type RetentionDataClass = BodyOf<'/retention-policies', 'post'>['data_class'];
export type IntegrationKind = BodyOf<'/integrations', 'post'>['kind'];
export type AiTask = BodyOf<'/ai-provider-configs', 'post'>['task'];
export const AI_TASKS = ['verify', 'assistant', 'caption', 'embed', 'summary', 'transcribe', 'translate', 'tts'] as const satisfies readonly AiTask[];
export type AiChainStep = BodyOf<'/ai-provider-configs', 'post'>['chain'][number];
export type AiProviderId = AiChainStep['provider'];
export const AI_PROVIDERS = ['vertex_gemini', 'anthropic', 'openai', 'azure_openai', 'bedrock', 'vllm', 'ollama', 'sarvam'] as const satisfies readonly AiProviderId[];
export type IncidentPriority = Req<BodyOf<'/incidents', 'post'>['priority']>;
export type IncidentStatus = Req<BodyOf<'/incidents', 'post'>['status']>;
export type TicketStatus = Req<BodyOf<'/support-tickets/{id}', 'patch'>['status']>;
export type DealerStatus = Req<BodyOf<'/dealers', 'post'>['status']>;
export type ChannelKind = Req<NotificationSettingsUpdate['channels']>[number];

// ---------------------------------------------------------------------------
// Web-only view models (never sent to the gateway as-is)
// ---------------------------------------------------------------------------
/** Session principal for the UI, built from `GatewayMe` by src/lib/rbac/gateway-adapter.ts. */
export interface Me {
  user: { id: UUID; email: string | null; phone_last4: string | null; full_name: string; locale: Locale };
  memberships: { role: string; scope_type: string; scope_id: UUID | null; scope_name: string | null }[];
  roles: string[];
  /** UI permission vocabulary (src/lib/rbac/permissions.ts), scoped to the active tenant. */
  permissions: string[];
  tenants: { id: UUID; name: string; vertical: string }[];
  sites: GatewayMe['sites'];
  active_tenant_id: UUID | null;
  mfa_required: boolean;
  /** Read-only support session (X-WM-View-As). */
  view_as: { tenant_id: UUID; tenant_name: string; impersonated_by: UUID | null } | null;
  /** Billing state of the active tenant (GET /me billing_state); drives the shell's non-payment banner. */
  billing?: MeBilling | null;
  /** Maintenance windows active now for the active tenant (GET /me active_maintenance). */
  active_maintenance?: GatewayMeMaintenance[];
  /** Emergencies active now for the active tenant (GET /me active_emergencies). */
  active_emergencies?: GatewayMeEmergency[];
}

export type GatewayMeMaintenance = NonNullable<GatewayMe['active_maintenance']>[number];
export type GatewayMeEmergency = NonNullable<GatewayMe['active_emergencies']>[number];
export interface MeBilling {
  state: NonNullable<GatewayMe['billing_state']>;
  grace_until: string | null;
  read_only_since: string | null;
  paused_since: string | null;
}

/** Normalised [x, y] in 0..1 relative to the frame (contracts: bbox normalised). */
export type Point = [number, number];
/** Zone as edited on the canvas; persisted as `Zones` rows (polygon = number[][]). */
export interface EditorZone {
  id: UUID;
  name: string;
  kind: ZoneKind;
  polygon: Point[];
  /** false until the zone exists on the gateway. */
  persisted: boolean;
}
