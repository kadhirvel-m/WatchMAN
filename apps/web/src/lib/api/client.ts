import type * as T from './types';
import type { BodyOf, Method, QueryOf, ResponseOf, Route, RoutesWith } from './types';

/**
 * Typed client for the gateway /api/v1 (contracts/openapi.yaml → generated.ts).
 *
 * Every call goes through `get/post/put/patch/del`, whose route argument is constrained to the
 * routes the contract declares for that method, and whose query/body/response types are taken
 * from the generated operation — a call that is not in the spec does not compile
 * (src/lib/api/contract.test.ts also checks it against openapi.yaml at test time).
 *
 * The browser always calls the same-origin BFF (`/api/v1/*`, app/api/v1/[...path]/route.ts), which
 * attaches the Supabase JWT, `X-WM-Tenant-Id` and (read-only) `X-WM-View-As` server-side.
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
    return this.status === 409 || this.status === 412;
  }
}

type QueryValue = string | number | boolean | undefined | null;
type Query = Record<string, QueryValue>;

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
      return { ...body, title: body.title ?? res.statusText, status: body.status ?? res.status };
    } catch {
      /* fall through to generic problem */
    }
  }
  return { title: res.statusText || 'Request failed', status: res.status };
}

/** Low-level request. Prefer the typed `get/post/put/patch/del` helpers below. */
export async function request<R>(path: string, opts: RequestOptions = {}): Promise<R> {
  const method = opts.method ?? 'GET';
  const headers: Record<string, string> = { Accept: 'application/json', ...opts.headers };
  let body: BodyInit | undefined;
  if (opts.body instanceof FormData || opts.body instanceof Blob || typeof opts.body === 'string') {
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
  if (res.status === 204 || res.status === 205) return undefined as R;
  const ct = res.headers.get('content-type') ?? '';
  if (!ct.includes('json')) return undefined as R;
  return (await res.json()) as R;
}

// ---------------------------------------------------------------------------
// Contract-typed helpers
// ---------------------------------------------------------------------------
type PathParams = Record<string, string>;
/** Substitutes `{name}` segments; every value is URI-encoded. */
export function fillPath(route: string, params: PathParams = {}): string {
  return route.replace(/\{([^}]+)\}/g, (_, k: string) => {
    const v = params[k];
    if (v === undefined || v === '') throw new Error(`missing path parameter ${k} for ${route}`);
    return encodeURIComponent(v);
  });
}

interface CallOpts<R extends Route, M extends Method> {
  params?: PathParams;
  query?: [QueryOf<R, M>] extends [never] ? never : QueryOf<R, M>;
  signal?: AbortSignal;
  timeoutMs?: number;
  headers?: Record<string, string>;
}
interface BodyOpts<R extends Route, M extends Method> extends CallOpts<R, M> {
  body?: BodyOf<R, M> | FormData | Blob | string;
}

const toQuery = (q: unknown): Query | undefined => (q ? (q as Query) : undefined);

export function get<R extends RoutesWith<'get'>>(route: R, o: CallOpts<R, 'get'> = {}): Promise<ResponseOf<R, 'get'>> {
  return request(fillPath(route, o.params), { method: 'GET', query: toQuery(o.query), signal: o.signal, timeoutMs: o.timeoutMs, headers: o.headers });
}
export function post<R extends RoutesWith<'post'>>(route: R, o: BodyOpts<R, 'post'> = {}): Promise<ResponseOf<R, 'post'>> {
  return request(fillPath(route, o.params), { method: 'POST', query: toQuery(o.query), body: o.body, timeoutMs: o.timeoutMs, headers: o.headers });
}
export function put<R extends RoutesWith<'put'>>(route: R, o: BodyOpts<R, 'put'> = {}): Promise<ResponseOf<R, 'put'>> {
  return request(fillPath(route, o.params), { method: 'PUT', query: toQuery(o.query), body: o.body, timeoutMs: o.timeoutMs, headers: o.headers });
}
export function patch<R extends RoutesWith<'patch'>>(route: R, o: BodyOpts<R, 'patch'> = {}): Promise<ResponseOf<R, 'patch'>> {
  return request(fillPath(route, o.params), { method: 'PATCH', query: toQuery(o.query), body: o.body, timeoutMs: o.timeoutMs, headers: o.headers });
}
export function del<R extends RoutesWith<'delete'>>(route: R, o: BodyOpts<R, 'delete'> = {}): Promise<ResponseOf<R, 'delete'>> {
  return request(fillPath(route, o.params), { method: 'DELETE', query: toQuery(o.query), body: o.body, timeoutMs: o.timeoutMs, headers: o.headers });
}

/** Follows `next_cursor` until exhausted (bounded) — for small reference lists (sites, cameras, roles…). */
export async function listAll<X>(fetchPage: (cursor: string | undefined) => Promise<T.Page<X>>, maxPages = 20): Promise<X[]> {
  const out: X[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < maxPages; i++) {
    const page = await fetchPage(cursor);
    out.push(...page.items);
    if (!page.next_cursor) break;
    cursor = page.next_cursor;
  }
  return out;
}

const id = (v: string) => ({ id: v });
const LIST = 200;

export const ACK_ROUTE = {
  ack: '/alerts/{id}/ack',
  false_alarm: '/alerts/{id}/false-alarm',
  real_incident: '/alerts/{id}/real-incident',
  escalate: '/alerts/{id}/escalate',
  resolve: '/alerts/{id}/resolve',
} as const satisfies Record<T.AckAction, RoutesWith<'post'>>;

/** Zone-set save = per-zone create / update / delete (the gateway versions each zone in config_versions). */
async function saveCameraZones(camera: Pick<T.Camera, 'id' | 'site_id'>, before: T.EditorZone[], after: T.EditorZone[]): Promise<T.Zone[]> {
  const cameraId = camera.id ?? '';
  const siteId = camera.site_id ?? '';
  const prev = new Map(before.filter((z) => z.persisted).map((z) => [z.id, z]));
  const keep = new Set(after.filter((z) => z.persisted).map((z) => z.id));
  for (const z of before) if (z.persisted && !keep.has(z.id)) await del('/zones/{id}', { params: id(z.id) });
  const out: T.Zone[] = [];
  for (const z of after) {
    const polygon = z.polygon.map(([x, y]) => [x, y]);
    const old = prev.get(z.id);
    if (!z.persisted) {
      out.push(await post('/zones', { body: { camera_id: cameraId, site_id: siteId, name: z.name, kind: z.kind, polygon, shape_type: 'polygon' } }));
    } else if (old && (old.name !== z.name || old.kind !== z.kind || JSON.stringify(old.polygon) !== JSON.stringify(z.polygon))) {
      out.push(await patch('/zones/{id}', { params: id(z.id), body: { name: z.name, kind: z.kind, polygon } }));
    }
  }
  return out;
}

/** Add-recorder wizard: create the recorder, then one camera per selected channel. */
async function createRecorderWithCameras(body: {
  site_id: string;
  name: string;
  vendor: T.RecorderVendor;
  host: string;
  rtsp_port: number;
  channels: number;
  username: string;
  password: string;
  cameras: { channel: number; name: string; analysis_enabled: boolean }[];
}): Promise<{ recorder: T.Recorder; cameras: T.Camera[] }> {
  const recorder = await post('/recorders', {
    body: { site_id: body.site_id, name: body.name, vendor: body.vendor, host: body.host, rtsp_port: body.rtsp_port, channels: body.channels, credentials: { username: body.username, password: body.password } },
  });
  const cameras: T.Camera[] = [];
  for (const c of body.cameras) {
    cameras.push(await post('/cameras', { body: { site_id: body.site_id, recorder_id: recorder.id ?? null, channel: c.channel, name: c.name, analysis_enabled: c.analysis_enabled } }));
  }
  return { recorder, cameras };
}

export const api = {
  // ---------- identity ----------
  me: () => get('/me'),
  myFlags: () => get('/me/flags'),
  myNotifications: (unread?: boolean) => get('/me/notifications', { query: unread ? { unread: 'true' } : {} }),
  readNotification: (nid: string) => post('/me/notifications/{id}/read', { params: id(nid) }),
  revokeSession: () => post('/auth/revoke-session'),

  // ---------- dashboard ----------
  dashboard: () => get('/dashboard'),
  dailySummary: (q: QueryOf<'/reports/summary', 'get'> = {}) => get('/reports/summary', { query: q }),

  // ---------- sites ----------
  sites: (q: QueryOf<'/sites', 'get'> = {}) => get('/sites', { query: { limit: LIST, ...q } }),
  site: (sid: string) => get('/sites/{id}', { params: id(sid) }),
  siteHealth: (sid: string) => get('/sites/{id}/health', { params: id(sid) }),
  createSite: (body: BodyOf<'/sites', 'post'>) => post('/sites', { body }),
  updateSite: (sid: string, body: BodyOf<'/sites/{id}', 'patch'>) => patch('/sites/{id}', { params: id(sid), body }),

  // ---------- recorders & cameras ----------
  recorders: (q: QueryOf<'/recorders', 'get'> = {}) => get('/recorders', { query: { limit: LIST, ...q } }),
  testRecorder: (body: T.RecorderTestRequest) => post('/recorders/test', { body, timeoutMs: 45_000 }),
  discoverRecorders: (body: T.RecorderDiscoverRequest) => post('/recorders/discover', { body, timeoutMs: 90_000 }),
  createRecorderWithCameras,
  cameras: (q: QueryOf<'/cameras', 'get'> = {}) => get('/cameras', { query: { limit: LIST, ...q } }),
  camera: (cid: string) => get('/cameras/{id}', { params: id(cid) }),
  updateCamera: (cid: string, body: BodyOf<'/cameras/{id}', 'patch'>) => patch('/cameras/{id}', { params: id(cid), body }),
  cameraSnapshot: (cid: string, quality: 'sub' | 'main' = 'sub') => get('/cameras/{id}/snapshot', { params: id(cid), query: { quality } }),
  cameraHealth: (q: QueryOf<'/camera-health', 'get'> = {}) => get('/camera-health', { query: q }),
  /** Force the owning stream-gateway shard to re-open the stream (camera:manage, 1 per 30 s, audited). */
  reconnectCamera: (cid: string) => post('/cameras/{id}/reconnect', { params: id(cid), timeoutMs: 30_000 }),

  // ---------- zones (each zone versioned in config_versions, P13) ----------
  zones: (cameraId: string) => get('/zones', { query: { camera_id: cameraId, limit: LIST } }),
  saveCameraZones,
  configVersions: (q: QueryOf<'/config-versions', 'get'>) => get('/config-versions', { query: { limit: 50, ...q } }),
  rollbackConfig: (versionId: number) => post('/config-versions/{id}/rollback', { params: id(String(versionId)) }),

  // ---------- rules ----------
  ruleDefinitions: (q: QueryOf<'/rule-definitions', 'get'> = {}) => get('/rule-definitions', { query: { limit: LIST, ...q } }),
  ruleConfigs: (q: QueryOf<'/rule-configs', 'get'> = {}) => get('/rule-configs', { query: { limit: LIST, ...q } }),
  createRuleConfig: (body: BodyOf<'/rule-configs', 'post'>) => post('/rule-configs', { body }),
  updateRuleConfig: (rid: string, body: BodyOf<'/rule-configs/{id}', 'patch'>, version?: number | null) =>
    patch('/rule-configs/{id}', { params: id(rid), body, ...(version ? { headers: { 'If-Match': String(version) } } : {}) }),
  schedules: (q: QueryOf<'/schedules', 'get'> = {}) => get('/schedules', { query: q }),

  // ---------- alerts ----------
  alerts: (q: QueryOf<'/alerts', 'get'> = {}) => get('/alerts', { query: q }),
  alert: (aid: string) => get('/alerts/{id}', { params: id(aid) }),
  ackAlert: (aid: string, action: T.AckAction, note?: string) => post(ACK_ROUTE[action], { params: id(aid), body: note ? { note } : {} }),
  alertDeliveries: (alertId: string) => get('/alert-deliveries', { query: { alert_id: alertId, limit: 100 } }),
  alertAcks: (alertId: string) => get('/alert-acks', { query: { alert_id: alertId, limit: 100 } }),
  clipUrl: (clipId: string) => get('/clips/{id}/url', { params: id(clipId) }),
  createEvidencePack: (body: BodyOf<'/evidence-packs', 'post'>) => post('/evidence-packs', { body }),
  verifyEvidencePack: (pid: string) => get('/evidence-packs/{id}/verify', { params: id(pid) }),
  /** Evidence pack PDF report (manifest, sha256 list, signature, chain of custody) — signed URL. */
  evidencePackPdf: (pid: string) => get('/evidence-packs/{id}/download', { params: id(pid), timeoutMs: 60_000 }),
  alertSnapshotUrl: (aid: string) => get('/alerts/{id}/snapshot-url', { params: id(aid) }),
  /** Signed URL for any stored object the caller may read (bucket policy + tenant prefix enforced by the gateway). */
  storageUrl: (bucket: string, key: string) => get('/storage/signed-url', { query: { bucket, key } }),

  // ---------- events ----------
  events: (q: QueryOf<'/events', 'get'> = {}) => get('/events', { query: q }),
  event: (eid: string) => get('/events/{id}', { params: id(eid) }),
  vehiclesSeen: (q: QueryOf<'/vehicles-seen', 'get'> = {}) => get('/vehicles-seen', { query: q }),

  // ---------- assistant (same agent as WhatsApp via ai-brain /v1/assistant/query) ----------
  assistantAsk: (body: BodyOf<'/assistant/query', 'post'>) => post('/assistant/query', { body, timeoutMs: 45_000 }),
  assistantAskVoice: (form: FormData) => post('/assistant/query', { body: form, timeoutMs: 90_000 }),
  conversations: (q: QueryOf<'/assistant/conversations', 'get'> = {}) => get('/assistant/conversations', { query: q }),
  conversationMessages: (cid: string) => get('/assistant/conversations/{id}/messages', { params: id(cid), query: { limit: 200 } }),

  // ---------- reports ----------
  jewelleryReport: (q: QueryOf<'/reports/jewellery', 'get'>) => get('/reports/jewellery', { query: q }),
  logisticsReport: (q: QueryOf<'/reports/logistics', 'get'>) => get('/reports/logistics', { query: q }),
  claimsReport: (q: QueryOf<'/reports/claims', 'get'>) => get('/reports/claims', { query: q }),

  // ---------- staff & consent ----------
  staff: (q: QueryOf<'/staff', 'get'> = {}) => get('/staff', { query: { limit: LIST, ...q } }),
  createStaff: (body: BodyOf<'/staff', 'post'>) => post('/staff', { body }),
  staffConsents: (q: QueryOf<'/staff-consents', 'get'> = {}) => get('/staff-consents', { query: { limit: LIST, ...q } }),
  recordConsent: (body: BodyOf<'/staff-consents', 'post'>) => post('/staff-consents', { body }),
  withdrawConsent: (consentId: string, reason: string) => post('/staff-consents/{id}/withdraw', { params: id(consentId), body: { reason } }),
  deleteFaceTemplates: (staffId: string) => del('/staff/{id}/face-templates', { params: id(staffId) }),

  // ---------- integrations ----------
  integrations: (q: QueryOf<'/integrations', 'get'> = {}) => get('/integrations', { query: { limit: LIST, ...q } }),
  createIntegration: (body: BodyOf<'/integrations', 'post'>) => post('/integrations', { body }),
  updateIntegration: (iid: string, body: BodyOf<'/integrations/{id}', 'patch'>) => patch('/integrations/{id}', { params: id(iid), body }),
  deleteIntegration: (iid: string) => del('/integrations/{id}', { params: id(iid) }),
  uploadIntegrationCsv: (iid: string, csv: string) =>
    post('/integrations/{id}/upload', { params: id(iid), body: new Blob([csv], { type: 'text/csv' }), timeoutMs: 120_000 }),
  integrationRuns: (q: QueryOf<'/integration-runs', 'get'> = {}) => get('/integration-runs', { query: q }),
  retryIntegrationRun: (rid: string) => post('/integration-runs/{id}/retry', { params: id(rid), timeoutMs: 120_000 }),
  apiKeys: () => get('/api-keys', { query: { limit: LIST } }),
  createApiKey: (body: BodyOf<'/api-keys', 'post'>) => post('/api-keys', { body }),
  revokeApiKey: (kid: string) => post('/api-keys/{id}/revoke', { params: id(kid) }),

  // ---------- notifications ----------
  notificationSettings: () => get('/notification-settings'),
  saveNotificationSettings: (body: T.NotificationSettingsUpdate) => put('/notification-settings', { body }),
  escalationPolicies: () => get('/escalation-policies', { query: { limit: LIST } }),
  createEscalationPolicy: (body: BodyOf<'/escalation-policies', 'post'>) => post('/escalation-policies', { body }),
  updateEscalationPolicy: (pid: string, body: BodyOf<'/escalation-policies/{id}', 'patch'>) => patch('/escalation-policies/{id}', { params: id(pid), body }),
  subscribePush: (body: T.PushSubscriptionRequest) => post('/push/subscriptions', { body }),
  unsubscribePush: (token: string) => del('/push/subscriptions', { query: { token } }),

  // ---------- users & roles ----------
  members: () => get('/members'),
  invite: (body: T.Invitation) => post('/invitations', { body }),
  grantMembership: (body: BodyOf<'/memberships', 'post'>) => post('/memberships', { body }),
  revokeMembership: (membershipId: string) => del('/memberships/{id}', { params: id(membershipId) }),
  roles: () => get('/roles'),
  permissionCatalog: () => get('/permissions'),
  createRole: (body: BodyOf<'/roles', 'post'>) => post('/roles', { body }),
  updateRole: (rid: string, body: BodyOf<'/roles/{id}', 'patch'>) => patch('/roles/{id}', { params: id(rid), body }),
  deleteRole: (rid: string) => del('/roles/{id}', { params: id(rid) }),

  // ---------- billing ----------
  subscriptions: () => get('/subscriptions', { query: { limit: 10 } }),
  updateSubscription: (sid: string, body: BodyOf<'/subscriptions/{id}', 'patch'>) => patch('/subscriptions/{id}', { params: id(sid), body }),
  plans: (q: QueryOf<'/plans', 'get'> = {}) => get('/plans', { query: { limit: LIST, ...q } }),
  invoices: (q: QueryOf<'/invoices', 'get'> = {}) => get('/invoices', { query: { limit: 100, ...q } }),
  payments: (q: QueryOf<'/payments', 'get'> = {}) => get('/payments', { query: q }),
  /** GST tax invoice PDF (signed URL, sha256 recorded). */
  invoicePdf: (iid: string) => get('/invoices/{id}/pdf', { params: id(iid), timeoutMs: 60_000 }),
  retention: (tid: string) => get('/tenants/{id}/retention', { params: id(tid) }),
  setRetention: (tid: string, body: T.RetentionTierRequest) => put('/tenants/{id}/retention', { params: id(tid), body }),

  // ---------- privacy ----------
  dataRequests: (q: QueryOf<'/data-requests', 'get'> = {}) => get('/data-requests', { query: { limit: 100, ...q } }),
  createDataRequest: (body: BodyOf<'/data-requests', 'post'>) => post('/data-requests', { body }),
  retentionPolicies: () => get('/retention-policies', { query: { limit: LIST } }),
  createRetentionPolicy: (body: BodyOf<'/retention-policies', 'post'>) => post('/retention-policies', { body }),
  updateRetentionPolicy: (rid: string, body: BodyOf<'/retention-policies/{id}', 'patch'>) => patch('/retention-policies/{id}', { params: id(rid), body }),
  legalHolds: () => get('/legal-holds', { query: { limit: 100 } }),
  dataRequestCertificate: (did: string) => get('/data-requests/{id}/certificate', { params: id(did), timeoutMs: 60_000 }),

  // ---------- emergency ----------
  emergencies: (includeEnded = false) => get('/emergency', { query: includeEnded ? { include_ended: 'true' } : {} }),
  triggerEmergency: (body: T.EmergencyRequest) => post('/emergency', { body }),
  endEmergency: (eid: string, reason: string) => del('/emergency/{id}', { params: id(eid), query: { reason } }),

  // ---------- audit ----------
  audit: (q: QueryOf<'/audit-logs', 'get'> = {}) => get('/audit-logs', { query: { limit: 50, ...q } }),

  // ---------- super-admin ----------
  admin: {
    overview: () => get('/admin/overview'),
    health: () => get('/admin/health'),
    tenants: (q: QueryOf<'/tenants', 'get'> = {}) => get('/tenants', { query: { limit: LIST, ...q } }),
    tenant: (tid: string) => get('/tenants/{id}', { params: id(tid) }),
    createTenant: (body: BodyOf<'/tenants', 'post'>) => post('/tenants', { body }),
    updateTenant: (tid: string, body: BodyOf<'/tenants/{id}', 'patch'>) => patch('/tenants/{id}', { params: id(tid), body }),
    tenantSubscriptions: (tenantId: string) => get('/subscriptions', { query: { tenant_id: tenantId, limit: 10 } }),
    tenantMembers: (tenantId: string) => get('/members', { query: { tenant_id: tenantId } }),
    dealers: () => get('/dealers'),
    createDealer: (body: BodyOf<'/dealers', 'post'>) => post('/dealers', { body }),
    updateDealer: (did: string, body: BodyOf<'/dealers/{id}', 'patch'>) => patch('/dealers/{id}', { params: id(did), body }),
    plans: () => get('/plans', { query: { limit: LIST } }),
    createPlan: (body: BodyOf<'/plans', 'post'>) => post('/plans', { body }),
    updatePlan: (pid: string, body: BodyOf<'/plans/{id}', 'patch'>) => patch('/plans/{id}', { params: id(pid), body }),
    invoices: (q: QueryOf<'/invoices', 'get'> = {}) => get('/invoices', { query: { limit: 100, ...q } }),
    issueInvoice: (iid: string) => post('/invoices/{id}/issue', { params: id(iid) }),
    recordPayment: (iid: string, body: T.ManualPaymentRequest) => post('/invoices/{id}/payments', { params: id(iid), body }),
    setTenantStatus: (tid: string, body: T.TenantStatusRequest) => patch('/tenants/{id}/status', { params: id(tid), body }),
    testAiProvider: (provider: string, body: BodyOf<'/admin/ai-providers/{provider}/test', 'post'> = {}) =>
      post('/admin/ai-providers/{provider}/test', { params: { provider }, body, timeoutMs: 45_000 }),
    capacity: () => get('/admin/system/capacity'),
    flags: () => get('/feature-flags', { query: { limit: LIST } }),
    createFlag: (body: BodyOf<'/feature-flags', 'post'>) => post('/feature-flags', { body }),
    updateFlag: (fid: string, body: BodyOf<'/feature-flags/{id}', 'patch'>) => patch('/feature-flags/{id}', { params: id(fid), body }),
    aiConfigs: () => get('/ai-provider-configs', { query: { limit: LIST } }),
    updateAiConfig: (cid: string, body: BodyOf<'/ai-provider-configs/{id}', 'patch'>, version?: number | null) =>
      patch('/ai-provider-configs/{id}', { params: id(cid), body, ...(version ? { headers: { 'If-Match': String(version) } } : {}) }),
    aiUsage: (q: QueryOf<'/ai-usage', 'get'> = {}) => get('/ai-usage', { query: { limit: 200, ...q } }),
    incidents: () => get('/incidents', { query: { limit: 100 } }),
    createIncident: (body: BodyOf<'/incidents', 'post'>) => post('/incidents', { body }),
    updateIncident: (iid: string, body: BodyOf<'/incidents/{id}', 'patch'>) => patch('/incidents/{id}', { params: id(iid), body }),
    incidentTimeline: (incidentId: string) => get('/incident-timeline', { query: { incident_id: incidentId, limit: 100 } }),
    addIncidentNote: (body: BodyOf<'/incident-timeline', 'post'>) => post('/incident-timeline', { body }),
    tickets: (q: QueryOf<'/support-tickets', 'get'> = {}) => get('/support-tickets', { query: { limit: 100, ...q } }),
    updateTicket: (tid: string, body: BodyOf<'/support-tickets/{id}', 'patch'>) => patch('/support-tickets/{id}', { params: id(tid), body }),
    audit: (q: QueryOf<'/audit-logs', 'get'> = {}) => get('/audit-logs', { query: { limit: 50, ...q } }),
    replayDlq: (body: T.DlqReplayRequest) => post('/admin/dlq/replay', { body, timeoutMs: 60_000 }),
    maintenance: () => get('/maintenance-windows', { query: { limit: 100 } }),
    createMaintenance: (body: BodyOf<'/maintenance-windows', 'post'>) => post('/maintenance-windows', { body }),
    updateMaintenance: (mid: string, body: BodyOf<'/maintenance-windows/{id}', 'patch'>) => patch('/maintenance-windows/{id}', { params: id(mid), body }),
    emergencies: () => get('/emergency'),
    runBillingSweep: () => post('/admin/sweeps/billing'),
  },

  // ---------- dealer ----------
  dealer: {
    customers: () => get('/tenants', { query: { limit: LIST } }),
    onboard: (body: BodyOf<'/tenants', 'post'>) => post('/tenants', { body }),
    linkTenant: (dealerId: string, body: BodyOf<'/dealers/{id}/tenants', 'post'>) => post('/dealers/{id}/tenants', { params: id(dealerId), body }),
    commissions: (dealerId: string) => get('/dealers/{id}/commissions', { params: id(dealerId) }),
    leads: (q: QueryOf<'/dealer-leads', 'get'> = {}) => get('/dealer-leads', { query: q }),
    createLead: (body: T.DealerLeadCreate) => post('/dealer-leads', { body }),
    updateLead: (lid: string, body: T.DealerLeadUpdate) => patch('/dealer-leads/{id}', { params: id(lid), body }),
    deleteLead: (lid: string) => del('/dealer-leads/{id}', { params: id(lid) }),
  },

  // ---------- technician ----------
  tech: {
    jobs: () => get('/technician/jobs'),
    job: (jid: string) => get('/technician/jobs/{id}', { params: id(jid) }),
    connectorEnrollment: (jid: string) => get('/technician/jobs/{id}/connector', { params: id(jid) }),
    surveys: (q: QueryOf<'/site-surveys', 'get'> = {}) => get('/site-surveys', { query: q }),
    survey: (sid: string) => get('/site-surveys/{id}', { params: id(sid) }),
    createSurvey: (body: BodyOf<'/site-surveys', 'post'>) => post('/site-surveys', { body }),
    updateSurvey: (sid: string, body: BodyOf<'/site-surveys/{id}', 'patch'>) => patch('/site-surveys/{id}', { params: id(sid), body }),
    uploadPhoto: (form: FormData) => post('/site-surveys/photos', { body: form, timeoutMs: 60_000 }),
    speedTestUpload: (payload: string) => post('/technician/speed-test', { body: { payload }, timeoutMs: 60_000 }),
  },
};

export type Api = typeof api;
