import type * as T from './types';

/**
 * Typed client for the gateway /api/v1. The browser always calls the same-origin BFF
 * (`/api/v1/*`, see app/api/v1/[...path]/route.ts) which attaches the Supabase JWT
 * server-side and forwards to WM_GATEWAY_URL — so no token or internal URL is exposed
 * to client JavaScript and CSP connect-src stays 'self'.
 */

export const API_BASE = '/api/v1';
const DEFAULT_TIMEOUT_MS = 20_000;

export class ApiError extends Error {
  readonly status: number;
  readonly problem: T.Problem;
  constructor(problem: T.Problem) {
    super(problem.detail ?? problem.title);
    this.name = 'ApiError';
    this.status = problem.status;
    this.problem = problem;
  }
  get isUnauthorized() {
    return this.status === 401;
  }
  get isForbidden() {
    return this.status === 403;
  }
  get isConflict() {
    return this.status === 409;
  }
}

type Query = Record<string, string | number | boolean | undefined | null>;

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  query?: Query;
  body?: unknown;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Override the base (server-side calls use the absolute gateway URL). */
  baseUrl?: string;
  headers?: Record<string, string>;
}

export function buildUrl(path: string, query?: Query, baseUrl = API_BASE): string {
  const qs = new URLSearchParams();
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null || v === '' || v === 'all') continue;
      qs.set(k, String(v));
    }
  }
  const s = qs.toString();
  return `${baseUrl}${path}${s ? `?${s}` : ''}`;
}

function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

async function toProblem(res: Response): Promise<T.Problem> {
  const ct = res.headers.get('content-type') ?? '';
  if (ct.includes('json')) {
    try {
      const body = (await res.json()) as Partial<T.Problem>;
      return { title: body.title ?? res.statusText, status: body.status ?? res.status, ...body } as T.Problem;
    } catch {
      /* fall through to generic problem */
    }
  }
  return { title: res.statusText || 'Request failed', status: res.status };
}

export async function request<R>(path: string, opts: RequestOptions = {}): Promise<R> {
  const method = opts.method ?? 'GET';
  const headers: Record<string, string> = { Accept: 'application/json', ...opts.headers };
  let body: BodyInit | undefined;
  if (opts.body instanceof FormData) {
    body = opts.body;
  } else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  if (method === 'POST' && !headers['Idempotency-Key']) headers['Idempotency-Key'] = newIdempotencyKey();

  const timeout = AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;

  let res: Response;
  try {
    res = await fetch(buildUrl(path, opts.query, opts.baseUrl), {
      method,
      headers,
      body,
      signal,
      credentials: 'same-origin',
      cache: 'no-store',
    });
  } catch (err) {
    const name = (err as { name?: string } | null)?.name;
    const timedOut = timeout.aborted || name === 'TimeoutError';
    if (!timedOut && opts.signal?.aborted) throw err; // caller cancelled: propagate the AbortError untouched
    throw new ApiError({ title: timedOut ? 'timeout' : 'network_error', status: 0, detail: timedOut ? 'The request timed out' : 'Network error' });
  }
  if (!res.ok) throw new ApiError(await toProblem(res));
  if (res.status === 204) return undefined as R;
  return (await res.json()) as R;
}

/** Same-origin path for binary resources (snapshots, clips, PDFs) served through the BFF. */
export function resourceUrl(path: string | null | undefined): string | null {
  if (!path) return null;
  if (/^https?:\/\//i.test(path) || path.startsWith('//')) return null; // never follow absolute URLs from data
  return `${API_BASE}${path.startsWith('/') ? path : `/${path}`}`;
}

const enc = encodeURIComponent;
export const ACK_PATH: Record<T.AckAction, string> = { ack: 'ack', false_alarm: 'false-alarm', real_incident: 'real-incident', escalate: 'escalate' };

export const api = {
  me: () => request<T.Me>('/me'),

  // dashboard
  dashboard: () => request<T.TenantDashboard>('/dashboard'),

  // sites
  sites: () => request<T.Site[]>('/sites'),
  site: (id: string) => request<T.Site>(`/sites/${enc(id)}`),
  createSite: (body: Pick<T.Site, 'name' | 'address' | 'city' | 'connection'>) => request<T.Site>('/sites', { method: 'POST', body }),
  updateSite: (id: string, body: Partial<T.Site>) => request<T.Site>(`/sites/${enc(id)}`, { method: 'PATCH', body }),

  // cameras & DVRs
  cameras: (q: { site_id?: string; status?: string } = {}) => request<T.Camera[]>('/cameras', { query: q }),
  camera: (id: string) => request<T.Camera>(`/cameras/${enc(id)}`),
  updateCamera: (id: string, body: Partial<Pick<T.Camera, 'name' | 'analysis_enabled' | 'stream'>>) =>
    request<T.Camera>(`/cameras/${enc(id)}`, { method: 'PATCH', body }),
  reconnectCamera: (id: string) => request<void>(`/cameras/${enc(id)}/reconnect`, { method: 'POST' }),
  testDvr: (body: T.DvrTestRequest) => request<T.DvrTestResult>('/dvrs/test', { method: 'POST', body, timeoutMs: 45_000 }),
  discoverChannels: (body: T.DvrTestRequest) => request<T.DiscoveredChannel[]>('/dvrs/discover', { method: 'POST', body, timeoutMs: 60_000 }),
  createDvr: (body: T.DvrCreateRequest) => request<{ dvr: T.Dvr; cameras: T.Camera[] }>('/dvrs', { method: 'POST', body }),

  // zones (versioned, P13)
  zones: (cameraId: string) => request<T.ZoneSet>(`/cameras/${enc(cameraId)}/zones`),
  saveZones: (cameraId: string, body: { base_version: number; zones: T.Zone[] }) =>
    request<T.ZoneSet>(`/cameras/${enc(cameraId)}/zones`, { method: 'PUT', body }),
  zoneVersions: (cameraId: string) => request<T.ConfigVersion[]>(`/cameras/${enc(cameraId)}/zones/versions`),
  rollbackZones: (cameraId: string, version: number) =>
    request<T.ZoneSet>(`/cameras/${enc(cameraId)}/zones/rollback`, { method: 'POST', body: { version } }),

  // rules
  ruleDefinitions: () => request<T.RuleDefinition[]>('/rule-definitions'),
  ruleConfigs: (siteId?: string) => request<T.RuleConfig[]>('/rule-configs', { query: { site_id: siteId } }),
  saveRuleConfig: (body: Omit<T.RuleConfig, 'id' | 'version'> & { id?: string; base_version?: number }) =>
    body.id
      ? request<T.RuleConfig>(`/rule-configs/${enc(body.id)}`, { method: 'PUT', body })
      : request<T.RuleConfig>('/rule-configs', { method: 'POST', body }),
  ruleConfigVersions: (id: string) => request<T.ConfigVersion[]>(`/rule-configs/${enc(id)}/versions`),
  rollbackRuleConfig: (id: string, version: number) =>
    request<T.RuleConfig>(`/rule-configs/${enc(id)}/rollback`, { method: 'POST', body: { version } }),

  // alerts
  alerts: (f: T.AlertFilters = {}) => request<T.Page<T.Alert>>('/alerts', { query: { ...f } }),
  alert: (id: string) => request<T.Alert>(`/alerts/${enc(id)}`),
  /** One endpoint per response, as in contracts/openapi.yaml (alert_ack / alert_false_alarm / …). */
  ackAlert: (id: string, body: { action: T.AckAction; note?: string }) =>
    request<T.Alert>(`/alerts/${enc(id)}/${ACK_PATH[body.action]}`, { method: 'POST', body: body.note ? { note: body.note } : {} }),
  evidencePack: (id: string) => request<{ path: string; sha256: string; expires_at: string }>(`/alerts/${enc(id)}/evidence-pack`, { method: 'POST' }),

  // events
  events: (q: T.EventSearch = {}) => request<T.Page<T.WmEvent>>('/events', { query: { ...q } }),

  // assistant (same agent as WhatsApp via ai-brain /v1/assistant/query)
  assistantHistory: () => request<T.AssistantMessage[]>('/assistant/messages'),
  assistantAsk: (text: string, locale: T.Locale) =>
    request<T.AssistantMessage>('/assistant/query', { method: 'POST', body: { text, locale }, timeoutMs: 45_000 }),

  // reports
  jewelleryReport: (q: { from: string; to: string; site_id?: string }) => request<T.JewelleryReport>('/reports/jewellery', { query: q }),
  logisticsReport: (q: { from: string; to: string; site_id?: string }) => request<T.LogisticsReport>('/reports/logistics', { query: q }),
  claimEvidence: (waybill: string) => request<T.ClaimEvidence>('/reports/claims', { query: { waybill } }),

  // staff & consent
  staff: () => request<T.StaffMember[]>('/staff'),
  createStaff: (body: { name: string; designation: string; phone?: string | undefined; site_id: string }) =>
    request<T.StaffMember>('/staff', { method: 'POST', body }),
  recordConsent: (id: string, body: { method: 'paper' | 'digital'; document_ref: string; confirmed: true }) =>
    request<T.StaffMember>(`/staff/${enc(id)}/consent`, { method: 'POST', body }),
  withdrawConsent: (id: string, body: { reason: string }) =>
    request<T.StaffMember>(`/staff/${enc(id)}/consent/withdraw`, { method: 'POST', body }),

  // integrations
  integrations: () => request<T.Integration[]>('/integrations'),
  uploadErpCsv: (form: FormData) => request<T.CsvImportResult>('/integrations/erp/csv', { method: 'POST', body: form, timeoutMs: 120_000 }),
  apiKeys: () => request<T.ApiKey[]>('/api-keys'),
  createApiKey: (body: { name: string; scopes: string[]; expires_in_days: number | null }) =>
    request<T.ApiKeyCreated>('/api-keys', { method: 'POST', body }),
  revokeApiKey: (id: string) => request<void>(`/api-keys/${enc(id)}`, { method: 'DELETE' }),
  webhooks: () => request<T.Webhook[]>('/webhooks'),
  createWebhook: (body: { url: string; events: string[] }) => request<T.Webhook & { secret: string }>('/webhooks', { method: 'POST', body }),
  deleteWebhook: (id: string) => request<void>(`/webhooks/${enc(id)}`, { method: 'DELETE' }),
  saveEwayBill: (body: { gstin: string; provider: string; enabled: boolean }) => request<T.Integration>('/integrations/eway-bill', { method: 'PUT', body }),

  // notifications
  notificationSettings: () => request<T.NotificationSettings>('/notification-settings'),
  saveNotificationSettings: (body: T.NotificationSettings) => request<T.NotificationSettings>('/notification-settings', { method: 'PUT', body }),

  // users & roles
  users: () => request<T.TenantUser[]>('/users'),
  inviteUser: (body: { full_name: string; email?: string | undefined; phone?: string | undefined; role_id: string; site_ids: string[] }) =>
    request<T.TenantUser>('/users/invitations', { method: 'POST', body }),
  updateUser: (id: string, body: { role_id?: string; status?: T.TenantUser['status'] }) =>
    request<T.TenantUser>(`/users/${enc(id)}`, { method: 'PATCH', body }),
  roles: () => request<T.Role[]>('/roles'),
  saveRole: (body: { id?: string; name: string; permissions: string[] }) =>
    body.id ? request<T.Role>(`/roles/${enc(body.id)}`, { method: 'PUT', body }) : request<T.Role>('/roles', { method: 'POST', body }),
  deleteRole: (id: string) => request<void>(`/roles/${enc(id)}`, { method: 'DELETE' }),

  // billing
  subscription: () => request<T.Subscription>('/billing/subscription'),
  changeRetention: (retention_days: number) => request<T.Subscription>('/billing/subscription', { method: 'PATCH', body: { retention_days } }),

  // privacy
  dataRequests: () => request<T.DataRequest[]>('/privacy/requests'),
  createDataRequest: (body: { kind: 'export' | 'delete'; subject: string; subject_contact: string }) =>
    request<T.DataRequest>('/privacy/requests', { method: 'POST', body }),
  retention: () => request<T.RetentionPolicy>('/privacy/retention'),
  saveRetention: (body: Omit<T.RetentionPolicy, 'max_clips_days'>) => request<T.RetentionPolicy>('/privacy/retention', { method: 'PUT', body }),

  // emergency
  emergencyStates: () => request<T.EmergencyState[]>('/emergency'),
  triggerEmergency: (body: T.EmergencyRequest) => request<T.EmergencyState>('/emergency', { method: 'POST', body }),
  clearEmergency: (id: string, reason: string) => request<void>(`/emergency/${enc(id)}/clear`, { method: 'POST', body: { reason } }),

  // audit
  audit: (q: { q?: string; actor?: string; action?: string; from?: string; to?: string; cursor?: string } = {}) =>
    request<T.Page<T.AuditEntry>>('/audit-logs', { query: q }),

  // ---------- super-admin ----------
  admin: {
    overview: () => request<T.AdminOverview>('/admin/overview'),
    tenants: (q: { q?: string; status?: string } = {}) => request<T.AdminTenant[]>('/admin/tenants', { query: q }),
    updateTenantStatus: (id: string, body: { status: T.AdminTenant['status']; reason: string }) =>
      request<T.AdminTenant>(`/admin/tenants/${enc(id)}/status`, { method: 'POST', body }),
    dealers: () => request<T.Dealer[]>('/admin/dealers'),
    saveDealer: (body: { id?: string; name: string; city: string; commission_pct: number }) =>
      body.id ? request<T.Dealer>(`/admin/dealers/${enc(body.id)}`, { method: 'PUT', body }) : request<T.Dealer>('/admin/dealers', { method: 'POST', body }),
    plans: () => request<T.Plan[]>('/admin/plans'),
    savePlan: (body: T.Plan) => request<T.Plan>(`/admin/plans/${enc(body.id)}`, { method: 'PUT', body }),
    invoices: (q: { status?: string } = {}) => request<T.Invoice[]>('/admin/invoices', { query: q }),
    markInvoicePaid: (id: string, body: { reference: string }) => request<T.Invoice>(`/admin/invoices/${enc(id)}/mark-paid`, { method: 'POST', body }),
    flags: () => request<T.FeatureFlag[]>('/admin/feature-flags'),
    saveFlag: (key: string, body: { enabled: boolean; rollout_pct: number }) =>
      request<T.FeatureFlag>(`/admin/feature-flags/${enc(key)}`, { method: 'PATCH', body }),
    aiProviders: () => request<T.AiProvider[]>('/admin/ai/providers'),
    testAiProvider: (id: string) => request<T.AiProviderTestResult>(`/admin/ai/providers/${enc(id)}/test`, { method: 'POST', timeoutMs: 60_000 }),
    aiPolicies: () => request<T.AiPolicy[]>('/admin/ai/policies'),
    saveAiPolicy: (body: Pick<T.AiPolicy, 'id' | 'chain' | 'daily_budget_paise'>) =>
      request<T.AiPolicy>(`/admin/ai/policies/${enc(body.id)}`, { method: 'PUT', body }),
    incidents: () => request<T.Incident[]>('/admin/incidents'),
    createIncident: (body: { title: string; severity: T.Incident['severity'] }) => request<T.Incident>('/admin/incidents', { method: 'POST', body }),
    updateIncident: (id: string, body: { status: T.Incident['status']; note: string }) =>
      request<T.Incident>(`/admin/incidents/${enc(id)}`, { method: 'PATCH', body }),
    tickets: (q: { status?: string } = {}) => request<T.SupportTicket[]>('/admin/support-tickets', { query: q }),
    updateTicket: (id: string, body: { status: T.SupportTicket['status'] }) =>
      request<T.SupportTicket>(`/admin/support-tickets/${enc(id)}`, { method: 'PATCH', body }),
    audit: (q: { q?: string; tenant?: string; cursor?: string } = {}) => request<T.Page<T.AuditEntry>>('/admin/audit-logs', { query: q }),
    health: () => request<T.SystemHealth>('/admin/system-health'),
    replayDlq: (subject: string) => request<{ replayed: number }>('/admin/dlq/replay', { method: 'POST', body: { subject } }),
    maintenance: () => request<T.MaintenanceWindow[]>('/admin/maintenance-windows'),
    createMaintenance: (body: { scope_type: 'global' | 'tenant' | 'site'; scope_id: string | null; starts_at: string; ends_at: string; reason: string; suppress_non_critical: boolean }) =>
      request<T.MaintenanceWindow>('/admin/maintenance-windows', { method: 'POST', body }),
    deleteMaintenance: (id: string) => request<void>(`/admin/maintenance-windows/${enc(id)}`, { method: 'DELETE' }),
    emergencyStates: () => request<T.EmergencyState[]>('/admin/emergency'),
  },

  // ---------- dealer ----------
  dealer: {
    customers: () => request<T.DealerCustomer[]>('/dealer/customers'),
    onboard: (body: T.OnboardCustomerRequest) => request<T.DealerCustomer>('/dealer/customers', { method: 'POST', body }),
    commissions: () => request<T.Commission[]>('/dealer/commissions'),
    leads: () => request<T.Lead[]>('/dealer/leads'),
    updateLead: (id: string, body: { stage: T.Lead['stage'] }) => request<T.Lead>(`/dealer/leads/${enc(id)}`, { method: 'PATCH', body }),
    createLead: (body: { name: string; city: string; vertical: T.Vertical; phone: string }) => request<T.Lead>('/dealer/leads', { method: 'POST', body }),
  },

  // ---------- technician ----------
  tech: {
    surveys: () => request<T.SiteSurvey[]>('/technician/surveys'),
    survey: (id: string) => request<T.SiteSurvey>(`/technician/surveys/${enc(id)}`),
    updateChecklist: (id: string, body: { list: 'checklist' | 'install_steps'; item_id: string; done: boolean; note?: string | null }) =>
      request<T.SiteSurvey>(`/technician/surveys/${enc(id)}/items`, { method: 'PATCH', body }),
    uploadResults: (id: string, body: T.SurveyResultInput) => request<T.SiteSurvey>(`/technician/surveys/${enc(id)}/results`, { method: 'POST', body }),
  },
};

export type Api = typeof api;
