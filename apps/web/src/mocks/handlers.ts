/**
 * MSW request handlers emulating the gateway /api/v1 for mock mode (NEXT_PUBLIC_WM_MOCK=1) and tests.
 *
 * Every handler is registered through `route(method, specPath, …)`, whose path is constrained to the
 * routes contracts/openapi.yaml declares for that method (generated types) and whose `reply()` is typed
 * with that operation's response schema. `MOCK_ROUTES` lists every registered route so
 * src/mocks/contract.test.ts can check them against the spec and validate responses with ajv.
 *
 * Authorization mirrors the gateway: gateway permission keys per active tenant (`X-WM-Tenant-Id`),
 * tenant isolation on every row, and read-only support view-as (`X-WM-View-As` token).
 */
import { http, HttpResponse, delay } from 'msw';
import type * as T from '@/lib/api/types';
import type { BodyOf, Method, ResponseOf, RoutesWith } from '@/lib/api/types';
import { asArray, asNumber, asRecord, asString, toJson } from '@/lib/api/json';
import { adaptGatewayMe } from '@/lib/rbac/gateway-adapter';
import { createMockDb, gatewayPermissionsForRole, id as mkId, PERMISSION_CATALOG, type MockDb, type MockImpersonation, type MockUser, type SurveyItem } from './fixtures';

export const MOCK_HEADERS = {
  /** Mock stand-in for the Supabase JWT subject (the BFF sets it from the mock session cookie). */
  user: 'x-wm-mock-user',
  tenant: 'x-wm-tenant-id',
  viewAs: 'x-wm-view-as',
} as const;

const PREFIX = '*/api/v1';
const PLATFORM_ROLES = new Set(['super_admin', 'support_agent', 'ops_engineer']);

function problem(status: number, title: string, detail?: string, code?: string) {
  return HttpResponse.json(
    { type: status === 422 ? 'https://watchman.in/problems/validation' : 'about:blank', title, status, ...(detail ? { detail } : {}), ...(code ? { code } : {}) },
    { status, headers: { 'Content-Type': 'application/problem+json' } },
  );
}

// ---------------------------------------------------------------------------
// Principal (GET /me) — the same computation backs request authorization
// ---------------------------------------------------------------------------
function rolePermissions(db: MockDb, roleKey: string, tenantId: string | null): string[] {
  const custom = db.roles.find((r) => r.key === roleKey && (r.tenant_id === tenantId || r.tenant_id === null));
  if (custom?.permissions) return custom.permissions;
  return gatewayPermissionsForRole(roleKey as Parameters<typeof gatewayPermissionsForRole>[0]);
}

function activeImpersonation(db: MockDb, token: string | null): MockImpersonation | null {
  if (!token) return null;
  const imp = db.impersonations.find((i) => i.token === token);
  return imp && !imp.ended && new Date(imp.expires_at).getTime() > Date.now() ? imp : null;
}

export function gatewayMeFor(db: MockDb, userId: string | null, tenantHeader: string | null, viewAsToken: string | null): T.GatewayMe | null {
  const actor = db.users.find((u) => u.id === userId);
  if (!actor) return null;
  const imp = activeImpersonation(db, viewAsToken);
  const canImpersonate = rolePermissions(db, actor.role, null).includes('platform:impersonate');
  const principal = imp && canImpersonate && imp.actor_id === actor.id ? db.users.find((u) => u.id === imp.user_id) ?? actor : actor;
  const viewing = principal !== actor;
  const now = Date.now();
  const memberships = db.memberships.filter((m) => m.user_id === principal.id && (!m.expires_at || new Date(m.expires_at).getTime() > now) && (!viewing || m.tenant_id === imp!.tenant_id));
  const grants: T.GatewayMe['grants'] = memberships.map((m) => ({
    role: m.role_key,
    scope_type: m.scope_type,
    ...(m.tenant_id ? { tenant_id: m.tenant_id } : {}),
    ...(m.site_id ? { site_id: m.site_id } : {}),
    ...(m.dealer_id ? { dealer_id: m.dealer_id } : {}),
    expires_at: m.expires_at,
    permissions: rolePermissions(db, m.role_key, m.tenant_id),
  }));
  const tenantIds = [...new Set(memberships.map((m) => m.tenant_id).filter((x): x is string => !!x))];
  const tenants = tenantIds.flatMap((tid) => {
    const t = db.tenants.find((x) => x.id === tid);
    if (!t) return [];
    const tg = grants.filter((g) => g.tenant_id === tid);
    return [{ id: tid, tenant_id: tid, name: t.name ?? '', slug: t.slug ?? null, status: t.status ?? 'active', vertical: t.vertical ?? 'jewellery', roles: [...new Set(tg.map((g) => g.role))], permissions: [...new Set(tg.flatMap((g) => g.permissions))].sort() }];
  });
  const active = viewing ? imp!.tenant_id : tenantIds.includes(tenantHeader ?? '') ? tenantHeader : (tenantIds[0] ?? null);
  const globalPerms = grants.filter((g) => g.scope_type === 'global' || g.scope_type === 'dealer').flatMap((g) => g.permissions);
  const permissions = [...new Set([...(tenants.find((t) => t.id === active)?.permissions ?? []), ...globalPerms])].sort();
  return {
    user_id: principal.id,
    auth_method: 'jwt',
    display_name: principal.full_name,
    locale: principal.locale,
    phone_last4: principal.phone.slice(-4),
    grants,
    permissions,
    roles: [...new Set(grants.map((g) => g.role))],
    tenants,
    sites: db.sites.filter((s) => tenantIds.includes(s.tenant_id ?? '')).map((s) => ({ site_id: s.id ?? '', tenant_id: s.tenant_id ?? '', name: s.name ?? '', timezone: s.timezone ?? 'Asia/Kolkata' })),
    verticals: [...new Set(tenants.map((t) => t.vertical))],
    tenant_id: active,
    default_tenant_id: tenantIds[0] ?? null,
    is_platform_staff: PLATFORM_ROLES.has(principal.role),
    mfa_verified: true,
    read_only: viewing,
    impersonated_by: viewing ? actor.id : null,
    profile: { email: principal.email, full_name: principal.full_name, phone_e164: principal.phone, locale: principal.locale, timezone: 'Asia/Kolkata', mfa_required: null, whatsapp_opted_out: false },
  };
}

/** Web `Me` for a mock user — the same adapter as real mode (src/lib/rbac/gateway-adapter.ts). */
export function computeMe(db: MockDb, userId: string | null, tenantId: string | null, viewAsToken: string | null): T.Me | null {
  const raw = gatewayMeFor(db, userId, tenantId, viewAsToken);
  return raw ? adaptGatewayMe(raw, { tenantId }) : null;
}

interface Ctx {
  actor: MockUser;
  user: MockUser;
  me: T.GatewayMe;
  tenantId: string | null;
  perms: Set<string>;
  readOnly: boolean;
  platform: boolean;
}

function ctxOf(db: MockDb, request: Request): Ctx | null {
  const userId = request.headers.get(MOCK_HEADERS.user);
  const me = gatewayMeFor(db, userId, request.headers.get(MOCK_HEADERS.tenant), request.headers.get(MOCK_HEADERS.viewAs));
  const actor = db.users.find((u) => u.id === userId);
  const user = db.users.find((u) => u.id === me?.user_id);
  if (!me || !actor || !user) return null;
  return { actor, user, me, tenantId: me.tenant_id ?? null, perms: new Set(me.permissions), readOnly: Boolean(me.read_only), platform: Boolean(me.is_platform_staff) };
}

// ---------------------------------------------------------------------------
// Route registry
// ---------------------------------------------------------------------------
export interface MockRoute {
  method: Method;
  path: string;
}

interface Args<R extends RoutesWith<M>, M extends Method> {
  request: Request;
  params: Record<string, string>;
  query: URLSearchParams;
  ctx: Ctx;
  db: MockDb;
  /** JSON body (typed from the contract; validated by the resolver). */
  body: () => Promise<Partial<BodyOf<R, M>> & Record<string, unknown>>;
  reply: (data: ResponseOf<R, M>, status?: number) => Response;
}

type Perm = string | string[] | null;

function audit(db: MockDb, ctx: Ctx, action: string, resourceType: string, resourceId: string | null, details: Record<string, unknown> = {}) {
  db.audit.unshift({
    id: mkId(20, ++db.seq), tenant_id: ctx.tenantId, occurred_at: new Date().toISOString(), actor_id: ctx.actor.id, actor_type: 'user', action, resource_type: resourceType,
    resource_id: resourceId, actor_ip: '127.0.0.1', details: toJson({ ...details, ...(ctx.readOnly ? { impersonated_by: ctx.actor.id } : {}) }),
  });
}

function paginate<X>(items: X[], query: URLSearchParams, defaultLimit = 50): T.Page<X> {
  const start = Number.parseInt(query.get('cursor') ?? '0', 10) || 0;
  const limit = Math.min(Math.max(Number.parseInt(query.get('limit') ?? String(defaultLimit), 10) || defaultLimit, 1), 500);
  const slice = items.slice(start, start + limit);
  return start + limit < items.length ? { items: slice, next_cursor: String(start + limit) } : { items: slice };
}

/** Response header naming the contract route that produced a mocked response (used by the contract tests). */
export const MOCK_ROUTE_HEADER = 'x-wm-mock-route';
function tagged(res: Response, route: string): Response {
  res.headers.set(MOCK_ROUTE_HEADER, route);
  return res;
}

const nowIso = () => new Date().toISOString();
const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

function snapshotSvg(cam: T.Camera | undefined, label?: string): string {
  const time = new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false });
  const name = (label ?? cam?.name ?? 'Camera').replace(/[<>&"']/g, '');
  const dark = cam?.status === 'tampered' || cam?.status === 'offline';
  const seed = cam?.channel ?? 1;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" width="640" height="360">
<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${dark ? '#111' : '#3b4a54'}"/><stop offset="1" stop-color="${dark ? '#000' : '#1d262c'}"/></linearGradient></defs>
<rect width="640" height="360" fill="url(#g)"/>
${dark ? '' : `<rect x="${60 + seed * 8}" y="200" width="520" height="90" fill="#6b5a3e" opacity="0.85"/>
<rect x="${120 + seed * 5}" y="210" width="120" height="40" rx="4" fill="#c9a227" opacity="0.9"/>
<circle cx="${300 + seed * 10}" cy="120" r="26" fill="#9aa5ad"/><rect x="${280 + seed * 10}" y="146" width="40" height="70" rx="10" fill="#9aa5ad"/>`}
<rect x="0" y="0" width="640" height="26" fill="#000" opacity="0.55"/>
<text x="10" y="18" font-family="monospace" font-size="14" fill="#e5e7eb">CH${String(seed).padStart(2, '0')} ${name}</text>
<text x="630" y="18" font-family="monospace" font-size="14" fill="#e5e7eb" text-anchor="end">${time} IST</text>
${dark ? '<text x="320" y="190" font-family="sans-serif" font-size="22" fill="#ef4444" text-anchor="middle">NO VIDEO</text>' : ''}
</svg>`;
}

/** Minimal valid PDF (Helvetica, one page) for mock-mode downloads. */
export function mockPdf(lines: string[]): Uint8Array<ArrayBuffer> {
  const esc = (x: string) => x.replace(/[^\x20-\x7e]/g, '?').replace(/([()\\])/g, '\\$1');
  const content = `BT /F1 12 Tf 50 790 Td 16 TL ${lines.map((l) => `(${esc(l)}) Tj T*`).join(' ')} ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const bytes = new TextEncoder().encode(out);
  const copy = new Uint8Array(new ArrayBuffer(bytes.length));
  copy.set(bytes);
  return copy;
}

const ASSISTANT_ANSWERS: { match: RegExp; en: string; ta: string }[] = [
  { match: /offline|இணைப்பில்|camera|கேமரா/i, en: 'Two cameras need attention: Mylapore "Back office" has been offline for 9 minutes and "Locker" reports a blocked view (tamper). All 6 cameras at T. Nagar are online.', ta: 'இரண்டு கேமராக்களுக்கு கவனம் தேவை: மயிலாப்பூர் "Back office" 9 நிமிடங்களாக இணைப்பில் இல்லை, "Locker" காட்சி மறைக்கப்பட்டுள்ளது. தி. நகரில் உள்ள 6 கேமராக்களும் இயங்குகின்றன.' },
  { match: /tray|தட்டு/i, en: 'Tray-out-too-long fired 4 times in the last 24 hours, all at Counter 2 (T. Nagar). Longest: 14 minutes.', ta: 'கடந்த 24 மணி நேரத்தில் "தட்டு நீண்ட நேரம் வெளியே" 4 முறை, அனைத்தும் கவுண்டர் 2-ல் (தி. நகர்). அதிகபட்சம்: 14 நிமிடங்கள்.' },
];

export function createHandlers(getDb: () => MockDb) {
  const handlers: ReturnType<typeof http.get>[] = [];
  const registered: (MockRoute & { specificity: number; handler: ReturnType<typeof http.get> })[] = [];

  function route<M extends Method, R extends RoutesWith<M>>(method: M, path: R, perm: Perm, fn: (a: Args<R, M>) => Response | Promise<Response>) {
    const pattern = `${PREFIX}${path.replace(/\{([^}]+)\}/g, ':$1')}`;
    const handler = http[method](pattern, async ({ request, params }) => {
      const db = getDb();
      const ctx = ctxOf(db, request);
      const route = `${method} ${path}`;
      if (!ctx) return tagged(problem(401, 'unauthenticated'), route);
      if (ctx.readOnly && method !== 'get') return tagged(problem(403, 'read_only_impersonation', 'View-as sessions are read-only', 'impersonation.read_only'), route);
      const needed = perm === null ? [] : Array.isArray(perm) ? perm : [perm];
      if (needed.length && !needed.some((p) => ctx.perms.has(p))) return tagged(problem(403, 'forbidden', `Missing permission ${needed.join(' | ')}`), route);
      const query = new URL(request.url).searchParams;
      const tq = query.get('tenant_id');
      if (tq && ctx.tenantId && !ctx.platform && tq !== ctx.tenantId) return tagged(problem(422, 'tenant_conflict', 'tenant_id conflicts with X-WM-Tenant-Id'), route);
      const p: Record<string, string> = {};
      for (const [k, v] of Object.entries(params)) p[k] = Array.isArray(v) ? String(v[0] ?? '') : String(v ?? '');
      const res = await fn({
        request, params: p, query, ctx, db,
        body: async () => asRecord(await request.clone().json().catch(() => ({}))) as Partial<BodyOf<R, M>> & Record<string, unknown>,
        reply: (data, status = 200) => (status === 204 ? new HttpResponse(null, { status }) : HttpResponse.json(data as unknown as object, { status })),
      });
      return tagged(res, `${method} ${path}`);
    });
    registered.push({ method, path, specificity: (path.match(/\{/g) ?? []).length, handler });
  }

  /** Rows of the active tenant (platform staff may pass ?tenant_id= or see all on platform lists). */
  const scope = <X extends { tenant_id?: string | null }>(rows: X[], ctx: Ctx, query?: URLSearchParams, platformAll = false): X[] => {
    const tq = query?.get('tenant_id');
    if (ctx.platform && !ctx.readOnly) return tq ? rows.filter((r) => r.tenant_id === tq) : platformAll ? rows : rows.filter((r) => !ctx.tenantId || r.tenant_id === ctx.tenantId);
    return rows.filter((r) => r.tenant_id === ctx.tenantId);
  };
  const byQuery = <X extends Record<string, unknown>>(rows: X[], query: URLSearchParams, keys: string[]) =>
    rows.filter((r) => keys.every((k) => {
      const v = query.get(k);
      if (v === null || v === '') return true;
      const field = r[k];
      if (Array.isArray(field)) return field.includes(v);
      return String(field) === v;
    }));
  const newest = <X extends Record<string, unknown>>(rows: X[], key: string) => [...rows].sort((a, b) => String(b[key] ?? '').localeCompare(String(a[key] ?? '')));
  const notFound = () => problem(404, 'not_found');
  const invalid = (detail: string) => problem(422, 'validation_failed', detail, 'validation');
  const nextId = (db: MockDb, group: number) => mkId(group, ++db.seq);
  const findScoped = <X extends { id?: string | null; tenant_id?: string | null }>(rows: X[], ctx: Ctx, rid: string) => scope(rows, ctx, undefined, true).find((r) => r.id === rid);
  const recordVersion = (db: MockDb, ctx: Ctx, entityType: string, row: { id?: string | null; site_id?: string | null }, op: string) => {
    db.configVersions.push({ id: ++db.seq, tenant_id: ctx.tenantId, site_id: row.site_id ?? null, entity_type: entityType, entity_id: row.id ?? null, operation: op, changed_by: ctx.user.id, created_at: nowIso(), snapshot: toJson(structuredClone(row)) });
  };

  // ---------------- identity ----------------
  route('get', '/me', null, ({ ctx, reply }) => reply(ctx.me));
  route('get', '/me/flags', null, ({ ctx, db, reply }) => {
    const out: ResponseOf<'/me/flags', 'get'> = {};
    for (const f of db.flags) {
      if (f.tenant_id && f.tenant_id !== ctx.tenantId) continue;
      if (!f.tenant_id && out[f.key ?? ''] && db.flags.some((x) => x.key === f.key && x.tenant_id === ctx.tenantId)) continue;
      out[f.key ?? ''] = { enabled: Boolean(f.enabled) && (f.rollout_percent ?? 100) > 0, kill_switch: Boolean(f.is_kill_switch), value: f.value ?? null };
    }
    return reply(out);
  });
  route('get', '/me/notifications', null, ({ ctx, db, query, reply }) => {
    let items = db.inbox.filter((n) => n.user_id === ctx.user.id);
    if (query.get('unread') === 'true') items = items.filter((n) => !n.read_at);
    return reply({ items });
  });
  route('post', '/me/notifications/{id}/read', null, ({ ctx, db, params, reply }) => {
    const n = db.inbox.find((x) => x.id === params.id && x.user_id === ctx.user.id);
    if (!n) return notFound();
    n.read_at = nowIso();
    return reply(undefined, 204);
  });
  route('post', '/auth/revoke-session', null, ({ reply }) => reply(undefined, 204));

  // ---------------- dashboard ----------------
  route('get', '/dashboard', 'alert:read', ({ ctx, db, reply }) => {
    const alerts = scope(db.alerts, ctx);
    const cams = scope(db.cameras, ctx);
    const open = alerts.filter((a) => a.status === 'open');
    const bySev: Record<string, number> = {};
    for (const a of open) bySev[a.severity ?? 'info'] = (bySev[a.severity ?? 'info'] ?? 0) + 1;
    const byStatus: Record<string, number> = {};
    for (const c of cams) byStatus[c.status ?? 'offline'] = (byStatus[c.status ?? 'offline'] ?? 0) + 1;
    const tenant = db.tenants.find((t) => t.id === ctx.tenantId);
    return reply({
      tenant_id: ctx.tenantId ?? '',
      generated_at: nowIso(),
      tenant: tenant ? { id: tenant.id ?? '', name: tenant.name ?? '', status: tenant.status ?? 'active', vertical: tenant.vertical ?? 'jewellery' } : undefined,
      alerts: { open_total: open.length, open_by_severity: bySev, last_24h: alerts.filter((a) => Date.now() - new Date(a.created_at ?? 0).getTime() < 86_400_000).length },
      cameras: { total: cams.length, by_status: byStatus },
      sites: { total: scope(db.sites, ctx).length },
      events_24h: scope(db.events, ctx).filter((e) => Date.now() - new Date(e.started_at ?? 0).getTime() < 86_400_000).length,
      vehicles_on_site: scope(db.vehicles, ctx).filter((v) => !v.exit_at).length,
      active_emergencies: db.emergencies.filter((e) => (e.tenant_id === ctx.tenantId || e.scope.type === 'global') && (e.status === 'active' || e.status === 'calling')).map((e) => ({ id: e.id, action: e.action, reason: e.reason, site_id: e.site_id ?? null, tenant_id: e.tenant_id ?? null, until: e.until ?? null })),
      recent_alerts: newest(alerts, 'created_at').slice(0, 8).map((a) => ({ id: a.id ?? '', rule_id: a.rule_id ?? '', severity: (a.severity ?? 'info') as T.Severity, site_id: a.site_id ?? '', camera_id: a.camera_id ?? null, status: a.status ?? 'open', created_at: a.created_at ?? nowIso(), title: { en: asString(asRecord(a.title).en), ta: asString(asRecord(a.title).ta) }, unverified: Boolean(a.unverified) })),
    });
  });
  route('get', '/reports/summary', 'report:read', ({ ctx, db, query, reply }) => {
    const period = query.get('period') ?? 'day';
    const days = period === 'month' ? 30 : period === 'week' ? 7 : 1;
    const from = new Date(Date.now() - days * 86_400_000);
    const alerts = scope(db.alerts, ctx).filter((a) => new Date(a.created_at ?? 0) >= from);
    const count = (pred: (a: T.Alert) => boolean) => alerts.filter(pred).length;
    const bySev: Record<string, number> = {};
    for (const a of alerts) bySev[a.severity ?? 'info'] = (bySev[a.severity ?? 'info'] ?? 0) + 1;
    const cams = scope(db.cameras, ctx);
    const uptime = cams.length ? Math.round((cams.filter((c) => c.status === 'online').length / cams.length) * 1000) / 10 : null;
    const critical = count((a) => a.severity === 'critical');
    return reply({
      tenant_id: ctx.tenantId ?? '', date: new Date().toISOString().slice(0, 10), period, from: from.toISOString(), to: nowIso(), timezone: 'Asia/Kolkata', site_id: query.get('site_id'),
      stats: { alerts_total: alerts.length, critical, acknowledged: count((a) => a.status !== 'open'), false_alarms: count((a) => a.status === 'false_alarm'), camera_uptime_pct: uptime },
      alerts: { total: alerts.length, by_severity: bySev, false_alarm_rate: alerts.length ? count((a) => a.status === 'false_alarm') / alerts.length : 0, median_ack_seconds: 94 },
      text: { en: `${alerts.length} alerts (${critical} critical); camera uptime ${uptime ?? '—'}%.`, ta: `${alerts.length} எச்சரிக்கைகள் (${critical} மிக முக்கியம்); கேமரா இயக்க நேரம் ${uptime ?? '—'}%.` },
      highlights: newest(alerts.filter((a) => a.severity === 'critical' || a.severity === 'high'), 'created_at').slice(0, 3).map((a) => ({ alert_id: a.id ?? '', at: a.created_at ?? nowIso(), severity: (a.severity ?? 'info') as T.Severity, title: { en: asString(asRecord(a.title).en), ta: asString(asRecord(a.title).ta) } })),
    });
  });

  // ---------------- sites ----------------
  route('get', '/sites', 'site:read', ({ ctx, db, query, reply }) => {
    let rows = byQuery(scope(db.sites, ctx, query), query, ['status']);
    const q = query.get('q')?.toLowerCase();
    if (q) rows = rows.filter((s) => `${s.name} ${s.code}`.toLowerCase().includes(q));
    return reply(paginate(rows, query));
  });
  route('get', '/sites/{id}', 'site:read', ({ ctx, db, params, reply }) => {
    const s = findScoped(db.sites, ctx, params.id!);
    return s ? reply(s) : notFound();
  });
  route('get', '/sites/{id}/health', 'site:read', ({ ctx, db, params, reply }) => {
    const s = findScoped(db.sites, ctx, params.id!);
    if (!s) return notFound();
    const cams = db.cameras.filter((c) => c.site_id === s.id);
    const online = cams.filter((c) => c.status === 'online').length;
    return reply({
      site_id: s.id ?? '', tenant_id: s.tenant_id ?? undefined, name: s.name ?? '', cameras_total: cams.length, cameras_online: online, upload_mbps: s.upload_mbps_tested ?? null, last_heartbeat_at: nowIso(),
      status: online === cams.length ? 'healthy' : online === 0 && cams.length ? 'offline' : 'degraded',
      issues: cams.filter((c) => c.status !== 'online').map((c) => ({ camera_id: c.id ?? null, code: c.status ?? 'offline', message: { en: `${c.name}: ${c.status_reason ?? c.status}` }, since: c.last_frame_at ?? nowIso() })),
    });
  });
  route('post', '/sites', 'site:write', async ({ ctx, db, body, reply }) => {
    const b = await body();
    if (typeof b.name !== 'string' || b.name.trim().length < 2) return invalid('name is required');
    if (typeof b.code !== 'string' || !/^[A-Za-z0-9_-]{2,16}$/.test(b.code)) return invalid('code must be 2–16 letters/digits');
    const s: T.Site = {
      id: nextId(db, 3), tenant_id: ctx.tenantId, name: b.name.trim(), code: b.code, kind: b.kind ?? 'shop', status: 'onboarding', connection_mode: b.connection_mode ?? 'connector', timezone: b.timezone ?? 'Asia/Kolkata',
      address: toJson(b.address ?? {}), business_hours: toJson(b.business_hours ?? { open: '10:00', close: '21:00', days: [1, 2, 3, 4, 5, 6] }), shadow_mode_until: new Date(Date.now() + 14 * 86_400_000).toISOString(),
      upload_mbps_tested: null, config_version: 1, created_at: nowIso(), updated_at: nowIso(),
    };
    db.sites.push(s);
    audit(db, ctx, 'site.create', 'sites', s.id ?? null);
    return reply(s, 201);
  });
  route('patch', '/sites/{id}', 'site:write', async ({ ctx, db, params, body, reply }) => {
    const s = findScoped(db.sites, ctx, params.id!);
    if (!s) return notFound();
    const b = await body();
    Object.assign(s, b.name ? { name: b.name } : {}, b.address ? { address: toJson(b.address) } : {}, b.business_hours ? { business_hours: toJson(b.business_hours) } : {}, b.connection_mode ? { connection_mode: b.connection_mode } : {}, { updated_at: nowIso(), config_version: (s.config_version ?? 0) + 1 });
    audit(db, ctx, 'site.update', 'sites', s.id ?? null);
    return reply(s);
  });

  // ---------------- recorders & cameras ----------------
  route('get', '/recorders', 'camera:read', ({ ctx, db, query, reply }) => reply(paginate(byQuery(scope(db.recorders, ctx, query), query, ['site_id']), query)));
  route('post', '/recorders/test', ['camera:write', 'camera:credentials_write'], async ({ ctx, body, reply }) => {
    const b = await body();
    await delay(300);
    const host = asString(b.host);
    const password = asString(b.password ?? asRecord(b.credentials).password);
    const port = asNumber(b.rtsp_port) ?? 554;
    const base = { tenant_id: ctx.tenantId ?? '', site_id: isUuid(b.site_id) ? b.site_id : null, tested_at: nowIso() };
    if (host.startsWith('192.0.2.')) {
      return reply({ ...base, ok: false, error_code: 'unreachable', message: 'TCP connect timed out', latency_ms: null, channels_detected: null, result: { host, port, reachable: false, latency_ms: 3000, error: 'timeout' } });
    }
    if (password === 'wrong') {
      return reply({ ...base, ok: false, error_code: 'auth_failed', message: 'RTSP 401 Unauthorized', latency_ms: 40, channels_detected: null, result: { host, port, reachable: true, latency_ms: 40, auth_ok: false, auth_scheme: 'digest', rtsp_status: 401 } });
    }
    const model = b.vendor === 'hikvision' || b.vendor === 'prama' ? 'DS-7608NI' : 'XVR5108HS';
    return reply({ ...base, ok: true, error_code: null, message: null, latency_ms: 38, channels_detected: 4, codec: 'h264', resolution: '1920x1080', substream_ok: true, result: { host, port, reachable: true, latency_ms: 38, auth_ok: true, auth_scheme: 'digest', rtsp_status: 200, server: model, vendor_hint: asString(b.vendor) } });
  });
  route('post', '/recorders/discover', 'camera:write', async ({ ctx, body, reply }) => {
    const b = await body();
    if (!isUuid(b.site_id)) return invalid('site_id is required');
    const cidr = asString(b.cidr);
    if (cidr && !/^(10|172\.(1[6-9]|2\d|3[01])|192\.168)\.[\d.]+\/(2[4-9]|3[0-2])$/.test(cidr)) return invalid('cidr must be a private subnet no larger than /24');
    await delay(300);
    const base = cidr ? cidr.split('/')[0]!.split('.').slice(0, 3).join('.') : '10.8.0';
    return reply({ tenant_id: ctx.tenantId ?? '', site_id: b.site_id, scanned: cidr ? 254 : asArray(b.hosts).length, completed_at: nowIso(), found: [
      { host: `${base}.30`, port: 554, reachable: true, latency_ms: 12, auth_ok: false, auth_scheme: 'digest', rtsp_status: 401, vendor_hint: 'hikvision', server: 'Hikvision' },
      { host: `${base}.31`, port: 554, reachable: true, latency_ms: 15, auth_ok: false, auth_scheme: 'basic', rtsp_status: 401, vendor_hint: 'dahua', server: 'Dahua Rtsp Server' },
    ] });
  });
  route('post', '/recorders', ['camera:write', 'camera:credentials_write'], async ({ ctx, db, body, reply }) => {
    const b = await body();
    const site = scope(db.sites, ctx).find((s) => s.id === b.site_id);
    if (!site) return invalid('unknown site');
    if (typeof b.host !== 'string' || !b.host || typeof b.name !== 'string' || !b.name) return invalid('name and host are required');
    const r: T.Recorder = {
      id: nextId(db, 4), tenant_id: site.tenant_id, site_id: site.id, name: b.name, vendor: b.vendor ?? 'generic', host: b.host, rtsp_port: b.rtsp_port ?? 554, http_port: b.http_port ?? 80, channels: b.channels ?? 4,
      model: b.model ?? null, firmware: null, status: 'online', has_credentials: Boolean(b.credentials), auth_failures: 0, clock_offset_ms: null, last_seen_at: nowIso(), config_version: 1, created_at: nowIso(), updated_at: nowIso(),
    };
    db.recorders.push(r);
    audit(db, ctx, 'recorder.create', 'recorders', r.id ?? null);
    return reply(r, 201);
  });
  route('get', '/cameras', 'camera:read', ({ ctx, db, query, reply }) => reply(paginate(byQuery(scope(db.cameras, ctx, query), query, ['site_id', 'status', 'kind']), query)));
  route('get', '/cameras/{id}', 'camera:read', ({ ctx, db, params, reply }) => {
    const c = findScoped(db.cameras, ctx, params.id!);
    return c ? reply(c) : notFound();
  });
  route('post', '/cameras', 'camera:write', async ({ ctx, db, body, reply }) => {
    const b = await body();
    const site = scope(db.sites, ctx).find((s) => s.id === b.site_id);
    if (!site) return invalid('unknown site');
    if (typeof b.name !== 'string' || !b.name.trim()) return invalid('name is required');
    if (db.cameras.some((c) => c.site_id === site.id && c.name?.toLowerCase() === b.name!.trim().toLowerCase())) return problem(409, 'conflict', 'A camera with this name already exists at the site');
    const cam: T.Camera = {
      id: nextId(db, 5), tenant_id: site.tenant_id, site_id: site.id, recorder_id: b.recorder_id ?? null, name: b.name.trim(), channel: b.channel ?? 1, kind: b.kind ?? 'general', status: 'online', status_reason: null,
      last_frame_at: nowIso(), analysis_enabled: b.analysis_enabled ?? true, analysis_fps: 5, codec: 'h264', resolution: '1920x1080', use_main_stream: false, has_credentials: true, config_version: 1, created_at: nowIso(), updated_at: nowIso(),
    };
    db.cameras.push(cam);
    db.cameraHealth.push({ camera_id: cam.id, tenant_id: cam.tenant_id, site_id: cam.site_id, status: 'online', fps_in: 5, bitrate_kbps: 480, last_frame_at: nowIso(), consecutive_failures: 0, reported_at: nowIso(), updated_at: nowIso() });
    audit(db, ctx, 'camera.create', 'cameras', cam.id ?? null);
    return reply(cam, 201);
  });
  route('patch', '/cameras/{id}', 'camera:write', async ({ ctx, db, params, body, reply }) => {
    const cam = findScoped(db.cameras, ctx, params.id!);
    if (!cam) return notFound();
    const b = await body();
    if (b.name !== undefined) cam.name = b.name;
    if (b.analysis_enabled !== undefined) cam.analysis_enabled = b.analysis_enabled;
    if (b.use_main_stream !== undefined) cam.use_main_stream = b.use_main_stream;
    if (b.kind !== undefined) cam.kind = b.kind;
    cam.updated_at = nowIso();
    cam.config_version = (cam.config_version ?? 0) + 1;
    audit(db, ctx, 'camera.update', 'cameras', cam.id ?? null);
    return reply(cam);
  });
  route('get', '/cameras/{id}/snapshot', 'camera:live_view', ({ ctx, db, params, reply }) => {
    const cam = findScoped(db.cameras, ctx, params.id!);
    if (!cam) return notFound();
    if (cam.status === 'offline' || cam.status === 'unreachable') return problem(503, 'camera_unavailable', 'No live frame from the stream-gateway shard');
    audit(db, ctx, 'camera.live_view', 'cameras', cam.id ?? null);
    return reply({ camera_id: cam.id ?? undefined, captured_at: nowIso(), expires_at: new Date(Date.now() + 120_000).toISOString(), storage_key: `${cam.tenant_id}/${cam.site_id}/${cam.id}/live-${Date.now()}.jpg`, url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(snapshotSvg(cam))}` });
  });
  route('get', '/camera-health', 'camera:read', ({ ctx, db, query, reply }) => reply(paginate(byQuery(scope(db.cameraHealth, ctx, query), query, ['site_id', 'status']), query, 200)));

  // ---------------- zones & config versions ----------------
  const ZONE_KINDS = new Set<string>(['entrance', 'door_line', 'counter_staff', 'counter_customer', 'counter_surface', 'safe', 'workshop', 'restricted', 'staff_area', 'gate_lane', 'gate_line', 'dock', 'dock_door_line', 'yard', 'parking', 'walkway', 'perimeter', 'custom']);
  const validPolygon = (p: unknown) => {
    const pts = asArray(p);
    return pts.length >= 3 && pts.length <= 32 && pts.every((pt) => { const a = asArray(pt); return a.length === 2 && a.every((n) => typeof n === 'number' && n >= 0 && n <= 1); });
  };
  route('get', '/zones', 'zone:read', ({ ctx, db, query, reply }) => reply(paginate(byQuery(scope(db.zones, ctx, query), query, ['camera_id', 'site_id', 'kind']), query, 200)));
  route('post', '/zones', 'zone:write', async ({ ctx, db, body, reply }) => {
    const b = await body();
    const cam = scope(db.cameras, ctx).find((c) => c.id === b.camera_id);
    if (!cam || cam.site_id !== b.site_id) return invalid('camera_id / site_id do not match');
    if (typeof b.name !== 'string' || !b.name.trim() || !ZONE_KINDS.has(String(b.kind)) || !validPolygon(b.polygon)) return invalid(`Invalid zone ${String(b.name ?? '')}`);
    if (db.zones.some((z) => z.camera_id === cam.id && z.name?.toLowerCase() === b.name!.trim().toLowerCase())) return problem(409, 'conflict', 'Zone names must be unique per camera');
    const z: T.Zone = { id: nextId(db, 6), tenant_id: cam.tenant_id, site_id: cam.site_id, camera_id: cam.id, name: b.name.trim(), kind: b.kind!, polygon: toJson(b.polygon), shape_type: b.shape_type ?? 'polygon', direction: b.direction ?? null, enabled: true, attributes: toJson(b.attributes ?? {}), version: 1, created_by: ctx.user.id, created_at: nowIso(), updated_at: nowIso() };
    db.zones.push(z);
    recordVersion(db, ctx, 'zones', z, 'INSERT');
    audit(db, ctx, 'zone.create', 'zones', z.id ?? null);
    return reply(z, 201);
  });
  route('get', '/zones/{id}', 'zone:read', ({ ctx, db, params, reply }) => {
    const z = findScoped(db.zones, ctx, params.id!);
    return z ? reply(z) : notFound();
  });
  route('patch', '/zones/{id}', 'zone:write', async ({ ctx, db, params, request, body, reply }) => {
    const z = findScoped(db.zones, ctx, params.id!);
    if (!z) return notFound();
    const ifMatch = request.headers.get('if-match');
    if (ifMatch && ifMatch !== String(z.version)) return problem(412, 'version_conflict', 'The zone was changed by someone else. Reload and try again.');
    const b = await body();
    if (b.polygon !== undefined && !validPolygon(b.polygon)) return invalid(`Invalid polygon for ${z.name}`);
    if (b.kind !== undefined && !ZONE_KINDS.has(String(b.kind))) return invalid('invalid kind');
    if (b.name !== undefined) z.name = b.name;
    if (b.kind !== undefined) z.kind = b.kind;
    if (b.polygon !== undefined) z.polygon = toJson(b.polygon);
    if (b.enabled !== undefined) z.enabled = b.enabled;
    z.version = (z.version ?? 0) + 1;
    z.updated_at = nowIso();
    recordVersion(db, ctx, 'zones', z, 'UPDATE');
    audit(db, ctx, 'zone.update', 'zones', z.id ?? null, { version: z.version });
    return reply(z);
  });
  route('delete', '/zones/{id}', 'zone:write', ({ ctx, db, params, reply }) => {
    const z = findScoped(db.zones, ctx, params.id!);
    if (!z) return notFound();
    db.zones = db.zones.filter((x) => x !== z);
    recordVersion(db, ctx, 'zones', z, 'DELETE');
    audit(db, ctx, 'zone.delete', 'zones', z.id ?? null);
    return reply(undefined, 204);
  });
  route('get', '/config-versions', 'config:read', ({ ctx, db, query, reply }) => reply(paginate(newest(byQuery(scope(db.configVersions, ctx, query), query, ['entity_type', 'entity_id', 'site_id']), 'created_at'), query)));
  route('get', '/config-versions/{id}', 'config:read', ({ ctx, db, params, reply }) => {
    const v = scope(db.configVersions, ctx).find((x) => String(x.id) === params.id);
    return v ? reply(v) : notFound();
  });
  route('post', '/config-versions/{id}/rollback', 'config:rollback', ({ ctx, db, params, reply }) => {
    const v = scope(db.configVersions, ctx).find((x) => String(x.id) === params.id);
    if (!v) return notFound();
    const snap = asRecord(v.snapshot);
    const table = v.entity_type === 'zones' ? db.zones : v.entity_type === 'rule_configs' ? db.ruleConfigs : null;
    if (!table) return invalid('entity type cannot be rolled back');
    let row = (table as { id?: string | null }[]).find((r) => r.id === v.entity_id) as Record<string, unknown> | undefined;
    if (!row) {
      row = { ...snap };
      (table as unknown[]).push(row);
    }
    const version = (asNumber(row.version) ?? 0) + 1;
    Object.assign(row, snap, { version, updated_at: nowIso() });
    recordVersion(db, ctx, v.entity_type ?? '', row as { id?: string; site_id?: string }, 'UPDATE');
    audit(db, ctx, 'config.rollback', v.entity_type ?? '', v.entity_id ?? null, { to_version_id: v.id });
    return reply({ id: v.entity_id ?? '', tenant_id: ctx.tenantId, version, config_version: version, updated_at: nowIso() });
  });

  // ---------------- rules ----------------
  route('get', '/rule-definitions', 'rule:read', ({ db, query, reply }) => reply(paginate(byQuery(db.ruleDefinitions, query, ['pack', 'phase', 'vertical']), query, 200)));
  route('get', '/rule-definitions/{id}', 'rule:read', ({ db, params, reply }) => {
    const d = db.ruleDefinitions.find((x) => x.id === params.id);
    return d ? reply(d) : notFound();
  });
  route('get', '/rule-configs', 'rule:read', ({ ctx, db, query, reply }) => reply(paginate(byQuery(scope(db.ruleConfigs, ctx, query), query, ['site_id', 'camera_id', 'rule_id']), query, 200)));
  route('get', '/rule-configs/{id}', 'rule:read', ({ ctx, db, params, reply }) => {
    const r = findScoped(db.ruleConfigs, ctx, params.id!);
    return r ? reply(r) : notFound();
  });
  const validThresholds = (db: MockDb, ruleId: string, thresholds: unknown): string | null => {
    const def = db.ruleDefinitions.find((d) => d.id === ruleId);
    if (!def) return 'unknown rule';
    const props = asRecord(asRecord(def.threshold_schema).properties);
    for (const [k, v] of Object.entries(asRecord(thresholds))) {
      const p = asRecord(props[k]);
      if (!Object.keys(p).length) continue;
      const min = asNumber(p.minimum);
      const max = asNumber(p.maximum);
      if (typeof v === 'number' && ((min !== null && v < min) || (max !== null && v > max))) return `${k} out of range`;
    }
    return null;
  };
  route('post', '/rule-configs', 'rule:write', async ({ ctx, db, body, reply }) => {
    const b = await body();
    const err = validThresholds(db, String(b.rule_id), b.thresholds);
    if (err) return invalid(err);
    const rc: T.RuleConfig = {
      id: nextId(db, 7), tenant_id: ctx.tenantId, site_id: b.site_id ?? null, camera_id: b.camera_id ?? null, rule_id: b.rule_id ?? '', enabled: b.enabled ?? true, shadow: b.shadow ?? false, severity: b.severity ?? null,
      thresholds: toJson(b.thresholds ?? {}), zone_ids: b.zone_ids ?? [], schedule_id: b.schedule_id ?? null, cooldown_s: b.cooldown_s ?? null, verification_policy: toJson(b.verification_policy ?? null),
      escalation_policy_id: b.escalation_policy_id ?? null, notification_policy_id: null, version: 1, updated_by: ctx.user.id, created_at: nowIso(), updated_at: nowIso(),
    };
    db.ruleConfigs.push(rc);
    recordVersion(db, ctx, 'rule_configs', rc, 'INSERT');
    audit(db, ctx, 'rule_config.create', 'rule_configs', rc.id ?? null);
    return reply(rc, 201);
  });
  route('patch', '/rule-configs/{id}', 'rule:write', async ({ ctx, db, params, request, body, reply }) => {
    const rc = findScoped(db.ruleConfigs, ctx, params.id!);
    if (!rc) return notFound();
    const ifMatch = request.headers.get('if-match');
    if (ifMatch && ifMatch !== String(rc.version)) return problem(412, 'version_conflict', 'This rule was changed by someone else. Reload and try again.');
    const b = await body();
    if (b.thresholds !== undefined) {
      const err = validThresholds(db, rc.rule_id ?? '', b.thresholds);
      if (err) return invalid(err);
      rc.thresholds = toJson(b.thresholds);
    }
    if (b.enabled !== undefined) rc.enabled = b.enabled;
    if (b.severity !== undefined) rc.severity = b.severity;
    if (b.cooldown_s !== undefined) rc.cooldown_s = b.cooldown_s;
    if (b.zone_ids !== undefined) rc.zone_ids = b.zone_ids;
    if (b.verification_policy !== undefined) rc.verification_policy = toJson(b.verification_policy);
    if (b.schedule_id !== undefined) rc.schedule_id = b.schedule_id;
    if (b.shadow !== undefined) rc.shadow = b.shadow;
    rc.version = (rc.version ?? 0) + 1;
    rc.updated_at = nowIso();
    rc.updated_by = ctx.user.id;
    recordVersion(db, ctx, 'rule_configs', rc, 'UPDATE');
    audit(db, ctx, 'rule_config.update', 'rule_configs', rc.id ?? null, { version: rc.version });
    return reply(rc);
  });
  route('get', '/schedules', 'schedule:read', ({ query, reply }) => reply(paginate([] as T.Schedule[], query)));

  // ---------------- alerts ----------------
  route('get', '/alerts', 'alert:read', ({ ctx, db, query, reply }) => {
    let rows = byQuery(scope(db.alerts, ctx, query), query, ['status', 'severity', 'site_id', 'camera_id', 'rule_id', 'event_id']);
    const from = query.get('from');
    const to = query.get('to');
    if (from) rows = rows.filter((a) => (a.created_at ?? '') >= new Date(from).toISOString());
    if (to) rows = rows.filter((a) => (a.created_at ?? '') <= new Date(to).toISOString());
    return reply(paginate(newest(rows, 'created_at'), query, 20));
  });
  route('get', '/alerts/{id}', 'alert:read', ({ ctx, db, params, reply }) => {
    const a = findScoped(db.alerts, ctx, params.id!);
    return a ? reply(a) : notFound();
  });
  const ACK: [RoutesWith<'post'>, string, T.AlertStatus][] = [
    ['/alerts/{id}/ack', 'ack', 'acknowledged'],
    ['/alerts/{id}/false-alarm', 'false_alarm', 'false_alarm'],
    ['/alerts/{id}/real-incident', 'real_incident', 'real_incident'],
    ['/alerts/{id}/escalate', 'escalate', 'escalated'],
    ['/alerts/{id}/resolve', 'resolve', 'resolved'],
  ];
  for (const [path, action, status] of ACK) {
    route('post', path as '/alerts/{id}/ack', 'alert:ack', async ({ ctx, db, params, body, reply }) => {
      const a = findScoped(db.alerts, ctx, params.id!);
      if (!a) return notFound();
      const b = await body();
      if (b.note !== undefined && (typeof b.note !== 'string' || b.note.length > 2000)) return invalid('note must be a string ≤ 2000 chars');
      // Edit conflict: a teammate already gave this exact response (the UI rolls back its optimistic update and reloads).
      if (a.status === status && a.acknowledged_by && a.acknowledged_by !== ctx.user.id) return problem(409, 'alert_already_handled', 'This alert was already handled by someone else. Reload to see the latest.');
      a.status = status;
      a.updated_at = nowIso();
      if (action === 'resolve') {
        a.resolved_at = nowIso();
        a.resolved_by = ctx.user.id;
        a.resolution_note = (b.note as string | undefined) ?? null;
      } else {
        a.acknowledged_at = nowIso();
        a.acknowledged_by = ctx.user.id;
      }
      db.alertAcks.push({ id: nextId(db, 30), alert_id: a.id, tenant_id: a.tenant_id, user_id: ctx.user.id, action, via: 'web', note: (b.note as string | undefined) ?? null, at: nowIso(), created_at: nowIso() });
      audit(db, ctx, `alert.${action}`, 'alerts', a.id ?? null);
      return reply(a);
    });
  }
  route('get', '/alert-deliveries', 'alert:read', ({ ctx, db, query, reply }) => reply(paginate(byQuery(scope(db.alertDeliveries, ctx, query), query, ['alert_id', 'status']), query)));
  route('get', '/alert-acks', 'alert:read', ({ ctx, db, query, reply }) => reply(paginate(byQuery(scope(db.alertAcks, ctx, query), query, ['alert_id']), query)));
  route('get', '/clips/{id}/url', 'clip:read', ({ ctx, db, params }) => {
    const c = findScoped(db.clips, ctx, params.id!);
    if (!c) return notFound();
    audit(db, ctx, 'clip.url', 'clips', c.id ?? null);
    // The mock has no object storage: clips are reported as no longer in the DVR buffer (V10 fallback path).
    return problem(404, 'clip_not_in_buffer', 'Clip not available; showing the event details instead (V10)', 'clip.unavailable');
  });
  route('post', '/evidence-packs', 'evidence:create', async ({ ctx, db, body, reply }) => {
    const b = await body();
    if (typeof b.title !== 'string' || !b.title.trim() || typeof b.reason !== 'string' || b.reason.trim().length < 3) return invalid('title and reason are required');
    const eventIds = (b.event_ids ?? []).filter((e) => scope(db.events, ctx).some((x) => x.id === e));
    const clipIds = (b.clip_ids ?? []).filter((c) => scope(db.clips, ctx).some((x) => x.id === c));
    const manifest = { event_ids: eventIds, clip_ids: clipIds, clips: clipIds.map((c) => ({ id: c, sha256: db.clips.find((x) => x.id === c)?.sha256 })) };
    const digest = Array.from(JSON.stringify(manifest)).reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7).toString(16).padStart(8, '0').repeat(8);
    const pack: T.EvidencePack = {
      id: nextId(db, 42), tenant_id: ctx.tenantId, site_id: b.site_id ?? null, title: b.title.trim(), case_ref: b.case_ref ?? null, event_ids: eventIds, clip_ids: clipIds, legal_hold: b.legal_hold ?? false,
      manifest: toJson(manifest), manifest_sha256: digest, signature: `hmac-sha256:${digest}`, signing_key_id: 'wm-evidence-2026', status: 'sealed', sealed_at: nowIso(), pdf_storage_key: null, created_by: ctx.user.id, created_at: nowIso(), updated_at: nowIso(),
    };
    db.evidencePacks.push(pack);
    audit(db, ctx, 'evidence_pack.create', 'evidence_packs', pack.id ?? null);
    return reply(pack, 201);
  });
  route('get', '/evidence-packs/{id}/verify', 'evidence:read', ({ ctx, db, params, reply }) => {
    const p = findScoped(db.evidencePacks, ctx, params.id!);
    if (!p) return notFound();
    return reply({ valid: true, signature_valid: true, algorithm: 'hmac-sha256', key_id: p.signing_key_id ?? undefined, manifest_sha256: p.manifest_sha256 ?? undefined, clip_hash_mismatches: [] });
  });

  // ---------------- events ----------------
  route('get', '/events', 'event:read', ({ ctx, db, query, reply }) => {
    let rows = byQuery(scope(db.events, ctx, query), query, ['site_id', 'camera_id', 'severity', 'rule_id', 'pack', 'verification_status']);
    const from = query.get('from');
    const to = query.get('to');
    if (from) rows = rows.filter((e) => (e.started_at ?? '') >= new Date(from).toISOString());
    if (to) rows = rows.filter((e) => (e.started_at ?? '') <= new Date(to).toISOString());
    return reply(paginate(newest(rows, 'started_at'), query, 25));
  });
  route('get', '/events/{id}', 'event:read', ({ ctx, db, params, reply }) => {
    const e = findScoped(db.events, ctx, params.id!);
    return e ? reply(e) : notFound();
  });
  route('get', '/vehicles-seen', 'vehicle:read', ({ ctx, db, query, reply }) => {
    let rows = byQuery(scope(db.vehicles, ctx, query), query, ['site_id', 'status']);
    const plate = query.get('plate')?.toUpperCase().replace(/\s/g, '');
    if (plate) rows = rows.filter((v) => (v.plate ?? '').includes(plate));
    if (query.get('expected')) rows = rows.filter((v) => String(v.expected) === query.get('expected'));
    return reply(paginate(newest(rows, 'entry_at'), query));
  });

  // ---------------- assistant ----------------
  route('post', '/assistant/query', 'assistant:use', async ({ ctx, db, request, reply }) => {
    const ct = request.headers.get('content-type') ?? '';
    let text = '';
    let locale: T.Locale = 'en';
    let conversationId = '';
    if (ct.includes('multipart/form-data')) {
      const form = await request.formData();
      const audio = form.get('audio');
      const dur = Number(form.get('audio_duration_s'));
      if (!(audio instanceof Blob) || !Number.isFinite(dur) || dur <= 0 || dur > 120 || audio.size > 5 * 1024 * 1024) return invalid('voice note must be ≤ 2 min and ≤ 5 MB');
      locale = form.get('locale') === 'ta' ? 'ta' : 'en';
      text = 'camera';
    } else {
      const b = asRecord(await request.json().catch(() => ({})));
      text = asString(b.text);
      locale = b.locale === 'ta' ? 'ta' : 'en';
      conversationId = asString(b.conversation_id);
      if (!text.trim() || text.length > 2000) return invalid('text must be 1–2000 characters');
    }
    await delay(400);
    const hit = ASSISTANT_ANSWERS.find((a) => a.match.test(text));
    const answer = hit ? hit[locale] : locale === 'ta' ? 'தேடிய காலத்தில் பொருந்தும் நிகழ்வுகள் எதுவும் இல்லை. வேறு நேரம் அல்லது கேமராவைக் குறிப்பிடவும்.' : 'I found no matching events for that period. Try naming a time range or camera.';
    // Persist the turn like ai-brain does (conversations / chat_messages) so history can be restored.
    let conv = db.conversations.find((c) => c.id === conversationId && c.tenant_id === ctx.tenantId && c.user_id === ctx.user.id);
    if (!conv) {
      conv = { id: nextId(db, 15), tenant_id: ctx.tenantId ?? '', user_id: ctx.user.id, channel: 'web', locale, status: 'open', summary: null, started_at: nowIso(), last_message_at: nowIso(), own: true };
      db.conversations.push(conv);
    }
    conv.last_message_at = nowIso();
    const base = { tenant_id: conv.tenant_id, conversation_id: conv.id, type: 'text', locale, cited_event_ids: [], redacted: false };
    db.chatMessages.push({ ...base, id: nextId(db, 43), role: 'user', content: text, parts: [], created_at: nowIso() });
    db.chatMessages.push({ ...base, id: nextId(db, 43), role: 'assistant', content: answer, parts: [{ type: 'text', text: answer }], created_at: new Date(Date.now() + 1).toISOString() });
    return reply({ answer, conversation_id: conv.id, parts: [{ type: 'text', text: answer }] });
  });

  // ---------------- reports ----------------
  const verticalReport = (ctx: Ctx, db: MockDb, query: URLSearchParams, vertical: 'jewellery' | 'logistics'): ResponseOf<'/reports/jewellery', 'get'> | string => {
    const from = query.get('from');
    const to = query.get('to');
    if (!from || !to || Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to))) return 'from and to are required';
    if (Date.parse(to) - Date.parse(from) > 93 * 86_400_000) return 'range must be ≤ 93 days';
    const inRange = (ts?: string | null) => !!ts && ts >= new Date(from).toISOString() && ts <= new Date(to).toISOString();
    const site = query.get('site_id');
    const events = scope(db.events, ctx).filter((e) => inRange(e.started_at) && (!site || e.site_id === site));
    const alerts = scope(db.alerts, ctx).filter((a) => inRange(a.created_at) && (!site || a.site_id === site));
    const byRule = new Map<string, number>();
    for (const e of events) byRule.set(e.rule_id ?? '', (byRule.get(e.rule_id ?? '') ?? 0) + 1);
    const byStatus: Record<string, number> = {};
    for (const a of alerts) byStatus[a.status ?? 'open'] = (byStatus[a.status ?? 'open'] ?? 0) + 1;
    const vehicles = scope(db.vehicles, ctx).filter((v) => inRange(v.entry_at));
    const dwell = vehicles.map((v) => v.dwell_seconds ?? 0).filter(Boolean).sort((a, b) => a - b);
    return {
      tenant_id: ctx.tenantId ?? '', vertical, from: new Date(from).toISOString(), to: new Date(to).toISOString(), site_ids: site ? [site] : scope(db.sites, ctx).map((s) => s.id ?? ''),
      alerts: { raised: alerts.length, by_status: byStatus, false_alarm_rate: alerts.length ? (byStatus.false_alarm ?? 0) / alerts.length : null },
      events: { total: events.length, by_rule: [...byRule].map(([rule_id, n]) => ({ rule_id, events: n })), confirmed_incidents: byStatus.real_incident ?? 0, by_verification: {} },
      ...(vertical === 'jewellery' ? { footfall: 612 } : {}),
      ...(vertical === 'logistics' ? { gate: { visits: vehicles.length, unique_plates: new Set(vehicles.map((v) => v.plate)).size, unknown_vehicles: vehicles.filter((v) => v.expected === false).length, detention_limit_s: 4 * 3600, detention_exceeded: vehicles.filter((v) => !v.exit_at && Date.now() - new Date(v.entry_at ?? 0).getTime() > 4 * 3_600_000).length, dwell_p50_s: dwell[Math.floor(dwell.length / 2)] ?? null, dwell_p90_s: dwell[Math.floor(dwell.length * 0.9)] ?? null, by_status: {} } } : {}),
    };
  };
  route('get', '/reports/jewellery', 'report:read', ({ ctx, db, query, reply }) => {
    const r = verticalReport(ctx, db, query, 'jewellery');
    return typeof r === 'string' ? invalid(r) : reply(r);
  });
  route('get', '/reports/logistics', 'report:read', ({ ctx, db, query, reply }) => {
    const r = verticalReport(ctx, db, query, 'logistics');
    return typeof r === 'string' ? invalid(r) : reply(r);
  });
  route('get', '/reports/claims', 'report:read', ({ ctx, db, query, reply }) => {
    const from = query.get('from');
    const to = query.get('to');
    return reply({
      tenant_id: ctx.tenantId ?? '', ...(from ? { from: new Date(from).toISOString() } : {}), ...(to ? { to: new Date(to).toISOString() } : {}),
      acknowledged_alerts: scope(db.alerts, ctx).filter((a) => a.status !== 'open').length,
      evidence_packs: scope(db.evidencePacks, ctx).map((p) => ({ id: p.id ?? '', title: p.title ?? null, case_ref: p.case_ref ?? null, status: p.status ?? null, created_at: p.created_at ?? null, sealed_at: p.sealed_at ?? null, manifest_sha256: p.manifest_sha256 ?? null, signature: p.signature ?? null, signing_key_id: p.signing_key_id ?? null, site_id: p.site_id ?? null, event_ids: p.event_ids ?? [], clip_ids: p.clip_ids ?? [] })),
      incidents: scope(db.incidents, ctx).map((i) => ({ id: i.id ?? '', title: i.title ?? null, kind: i.kind ?? null, priority: i.priority ?? null, status: i.status ?? null, started_at: i.started_at ?? null, resolved_at: i.resolved_at ?? null, site_id: i.site_id ?? null, alert_ids: i.alert_ids ?? [] })),
    });
  });

  // ---------------- staff & consent (P10) ----------------
  route('get', '/staff', 'staff:read', ({ ctx, db, query, reply }) => {
    let rows = byQuery(scope(db.staff, ctx, query), query, ['site_id']);
    const q = query.get('q')?.toLowerCase();
    if (q) rows = rows.filter((s) => (s.full_name ?? '').toLowerCase().includes(q));
    return reply(paginate(rows, query, 200));
  });
  route('post', '/staff', 'staff:write', async ({ ctx, db, body, reply }) => {
    const b = await body();
    if (typeof b.full_name !== 'string' || b.full_name.trim().length < 2) return invalid('full_name is required');
    if (b.phone_e164 && !/^\+91[6-9]\d{9}$/.test(b.phone_e164)) return invalid('phone must be an Indian mobile number');
    const s: T.StaffMember = { id: nextId(db, 12), tenant_id: ctx.tenantId, site_id: b.site_id ?? null, full_name: b.full_name.trim(), designation: b.designation ?? null, phone_e164: b.phone_e164 ?? null, employee_code: b.employee_code ?? null, attendance_mode: b.attendance_mode ?? 'manual', active: true, joined_on: b.joined_on ?? null, left_on: null, created_at: nowIso(), updated_at: nowIso() };
    db.staff.push(s);
    audit(db, ctx, 'staff.create', 'staff', s.id ?? null);
    return reply(s, 201);
  });
  route('delete', '/staff/{id}/face-templates', 'face_template:delete', ({ ctx, db, params, reply }) => {
    const s = findScoped(db.staff, ctx, params.id!);
    if (!s) return notFound();
    audit(db, ctx, 'face_templates.delete', 'staff', s.id ?? null);
    return reply({ deleted: 1 });
  });
  route('get', '/staff-consents', 'staff_consent:read', ({ ctx, db, query, reply }) => reply(paginate(byQuery(scope(db.staffConsents, ctx, query), query, ['staff_id', 'status']), query, 200)));
  route('post', '/staff-consents', 'staff_consent:write', async ({ ctx, db, body, reply }) => {
    const b = await body();
    const s = scope(db.staff, ctx).find((x) => x.id === b.staff_id);
    if (!s) return invalid('unknown staff');
    if (!b.notice_version || !b.method || !b.purpose) return invalid('method, purpose and notice_version are required');
    const c: T.StaffConsent = { id: nextId(db, 32), tenant_id: ctx.tenantId, staff_id: s.id, purpose: b.purpose, method: b.method, status: 'granted', notice_version: b.notice_version, notice_locale: b.notice_locale ?? 'ta', evidence_key: b.evidence_key ?? null, granted_at: nowIso(), withdrawn_at: null, withdrawal_reason: null, expires_at: b.expires_at ?? null, recorded_by: ctx.user.id, created_at: nowIso(), updated_at: nowIso() };
    db.staffConsents.push(c);
    audit(db, ctx, 'consent.grant', 'staff_consents', c.id ?? null, { method: b.method });
    return reply(c, 201);
  });
  route('post', '/staff-consents/{id}/withdraw', 'staff_consent:write', async ({ ctx, db, params, body, reply }) => {
    const c = findScoped(db.staffConsents, ctx, params.id!);
    if (!c) return notFound();
    const b = await body();
    if (typeof b.reason !== 'string' || b.reason.trim().length < 3) return invalid('reason is required');
    c.status = 'withdrawn';
    c.withdrawn_at = nowIso();
    c.withdrawal_reason = b.reason.trim();
    c.updated_at = nowIso();
    audit(db, ctx, 'consent.withdraw', 'staff_consents', c.id ?? null);
    return reply(c);
  });

  // ---------------- integrations ----------------
  route('get', '/integrations', 'integration:read', ({ ctx, db, query, reply }) => reply(paginate(byQuery(scope(db.integrations, ctx, query), query, ['kind']), query, 200)));
  route('post', '/integrations', 'integration:write', async ({ ctx, db, body, reply }) => {
    const b = await body();
    if (typeof b.name !== 'string' || !b.name.trim() || !b.kind) return invalid('name and kind are required');
    if (b.kind === 'webhook') {
      const url = asString(asRecord(b.config).url);
      if (!/^https:\/\//.test(url)) return invalid('webhook url must be https');
    }
    const it: T.Integration = { id: nextId(db, 16), tenant_id: ctx.tenantId, kind: b.kind, name: b.name.trim(), provider: b.provider ?? null, status: b.status ?? 'active', has_credentials: Boolean(b.credentials), config: toJson(b.config ?? {}), field_mapping: toJson(b.field_mapping ?? {}), schedule_cron: b.schedule_cron ?? null, site_id: b.site_id ?? null, last_success_at: null, last_error: null, created_by: ctx.user.id, created_at: nowIso(), updated_at: nowIso() };
    db.integrations.push(it);
    audit(db, ctx, 'integration.create', 'integrations', it.id ?? null, { kind: b.kind });
    return reply(it, 201);
  });
  route('patch', '/integrations/{id}', 'integration:write', async ({ ctx, db, params, body, reply }) => {
    const it = findScoped(db.integrations, ctx, params.id!);
    if (!it) return notFound();
    const b = await body();
    if (b.name !== undefined) it.name = b.name;
    if (b.status !== undefined) it.status = b.status;
    if (b.config !== undefined) it.config = toJson(b.config);
    if (b.credentials !== undefined) it.has_credentials = true;
    it.updated_at = nowIso();
    audit(db, ctx, 'integration.update', 'integrations', it.id ?? null);
    return reply(it);
  });
  route('delete', '/integrations/{id}', 'integration:write', ({ ctx, db, params, reply }) => {
    const it = findScoped(db.integrations, ctx, params.id!);
    if (!it) return notFound();
    db.integrations = db.integrations.filter((x) => x !== it);
    audit(db, ctx, 'integration.delete', 'integrations', it.id ?? null);
    return reply(undefined, 204);
  });
  route('post', '/integrations/{id}/upload', ['integration:write', 'integration:run'], async ({ ctx, db, params, request, reply }) => {
    const it = findScoped(db.integrations, ctx, params.id!);
    if (!it) return notFound();
    if (!(request.headers.get('content-type') ?? '').includes('text/csv')) return problem(415, 'unsupported_media_type', 'Send the file as text/csv');
    const text = await request.text();
    const rows = text.split(/\r?\n/).filter(Boolean);
    if (rows.length < 2) return invalid('CSV needs a header and at least one row');
    const errors = rows.slice(1).flatMap((r, i) => (r.split(',').length < 3 ? [{ row: i + 2, message: 'Expected at least 3 columns' }] : []));
    const runId = nextId(db, 38);
    db.integrationRuns.unshift({ id: runId, tenant_id: ctx.tenantId, integration_id: it.id, status: errors.length ? 'partial' : 'succeeded', trigger: 'upload', rows_read: rows.length - 1, rows_upserted: rows.length - 1 - errors.length, rows_rejected: errors.length, errors: toJson(errors), started_at: nowIso(), finished_at: nowIso(), created_at: nowIso() });
    it.last_success_at = nowIso();
    audit(db, ctx, 'integration.upload', 'integrations', it.id ?? null, { rows: rows.length - 1 });
    return reply({ run_id: runId, rows_read: rows.length - 1, rows_upserted: rows.length - 1 - errors.length, rows_rejected: errors.length, errors: errors.map((e) => toJson(e)) as NonNullable<T.CsvUploadResult['errors']> });
  });
  route('get', '/integration-runs', 'integration:read', ({ ctx, db, query, reply }) => reply(paginate(byQuery(scope(db.integrationRuns, ctx, query), query, ['integration_id', 'status']), query)));
  route('get', '/api-keys', ['api_key:manage', 'api_key:read'], ({ ctx, db, query, reply }) => reply(paginate(scope(db.apiKeys, ctx, query), query)));
  route('post', '/api-keys', 'api_key:manage', async ({ ctx, db, body, reply }) => {
    const b = await body();
    if (typeof b.name !== 'string' || b.name.trim().length < 2 || !Array.isArray(b.scopes) || !b.scopes.length) return invalid('name and at least one scope are required');
    const secret = `wm_live_${crypto.randomUUID().replace(/-/g, '')}`;
    const k: T.ApiKey = { id: nextId(db, 17), tenant_id: ctx.tenantId, name: b.name.trim(), prefix: secret.slice(0, 12), scopes: b.scopes, allowed_cidrs: b.allowed_cidrs ?? [], site_ids: b.site_ids ?? [], created_by: ctx.user.id, created_at: nowIso(), updated_at: nowIso(), expires_at: b.expires_in_days ? new Date(Date.now() + b.expires_in_days * 86_400_000).toISOString() : null, last_used_at: null, last_used_ip: null, revoked_at: null, revoked_by: null };
    db.apiKeys.push(k);
    audit(db, ctx, 'api_key.create', 'api_keys', k.id ?? null);
    return reply({ ...k, key: secret }, 201);
  });
  route('post', '/api-keys/{id}/revoke', 'api_key:manage', ({ ctx, db, params, reply }) => {
    const k = findScoped(db.apiKeys, ctx, params.id!);
    if (!k) return notFound();
    k.revoked_at = nowIso();
    k.revoked_by = ctx.user.id;
    audit(db, ctx, 'api_key.revoke', 'api_keys', k.id ?? null);
    return reply(undefined, 204);
  });

  // ---------------- notifications ----------------
  const settingsFor = (ctx: Ctx, db: MockDb): T.NotificationSettings => {
    const tenantPolicy = db.notificationPolicies.find((p) => p.tenant_id === ctx.tenantId && !p.user_id && !p.site_id) ?? null;
    const myPolicy = db.notificationPolicies.find((p) => p.tenant_id === ctx.tenantId && p.user_id === ctx.user.id) ?? null;
    const eff = myPolicy ?? tenantPolicy;
    const qh = asRecord(eff?.quiet_hours);
    const pol = (p: T.NotificationPolicy | null) => (p ? { id: p.id ?? '', user_id: p.user_id ?? null, site_id: p.site_id ?? null, channels: p.channels ?? null, locale: p.locale ?? null, quiet_hours: p.quiet_hours ?? null, quiet_min_severity_passthrough: p.quiet_min_severity_passthrough ?? null, digest_enabled: p.digest_enabled ?? null, digest_time_local: p.digest_time_local ?? null, daily_summary: p.daily_summary ?? null, max_alerts_per_hour: p.max_alerts_per_hour ?? null, updated_at: p.updated_at ?? null } : null);
    const devices = db.pushDevices.filter((d) => d.user_id === ctx.user.id && d.tenant_id === ctx.tenantId && !d.revoked_at);
    return {
      tenant_id: ctx.tenantId ?? '',
      user: { user_id: ctx.user.id, locale: ctx.user.locale, phone_masked: `+91 ••••• •${ctx.user.phone.slice(-4)}`, phone_invalid: false, whatsapp_opted_out: false },
      push_enabled: devices.length > 0 && (eff?.channels ?? []).includes('push'),
      min_push_severity: 'medium',
      quiet_hours: { enabled: Boolean(qh.enabled), start: asString(qh.start, '22:00'), end: asString(qh.end, '07:00'), timezone: asString(qh.timezone, 'Asia/Kolkata') },
      locale: eff?.locale === 'ta' ? 'ta' : 'en',
      channels: eff?.channels ?? ['whatsapp'],
      can_edit_tenant: ctx.perms.has('alert_policy:write'),
      my_policy: pol(myPolicy),
      tenant_policy: pol(tenantPolicy),
      escalation_policies: scope(db.escalationPolicies, ctx).map((p) => ({ id: p.id ?? '', name: p.name ?? '', is_default: p.is_default ?? false, min_severity: p.min_severity ?? 'medium', site_id: p.site_id ?? null, levels: p.levels ?? null })),
      push_devices: devices.map((d) => ({ id: d.id, tenant_id: d.tenant_id, platform: d.platform, token_hint: d.token_hint, device_label: d.device_label ?? null, locale: d.locale, app_version: d.app_version ?? null, last_seen_at: d.last_seen_at ?? null, created_at: d.created_at ?? null, revoked_at: null })),
    };
  };
  route('get', '/notification-settings', ['alert_policy:read', 'alert:read'], ({ ctx, db, reply }) => reply(settingsFor(ctx, db)));
  route('put', '/notification-settings', ['alert_policy:read', 'alert:read'], async ({ ctx, db, body, reply }) => {
    const b = await body();
    const tenantScope = b.scope === 'tenant';
    if (tenantScope && !ctx.perms.has('alert_policy:write')) return problem(403, 'forbidden', 'scope "tenant" needs alert_policy:write');
    if (b.quiet_hours && !Array.isArray(b.quiet_hours)) {
      const q = b.quiet_hours;
      if (!/^\d{2}:\d{2}$/.test(q.start) || !/^\d{2}:\d{2}$/.test(q.end)) return invalid('quiet hours must be HH:MM');
    }
    let p = db.notificationPolicies.find((x) => x.tenant_id === ctx.tenantId && !x.site_id && (tenantScope ? !x.user_id : x.user_id === ctx.user.id));
    if (!p) {
      p = { id: nextId(db, 36), tenant_id: ctx.tenantId, site_id: null, user_id: tenantScope ? null : ctx.user.id, channels: ['whatsapp'], created_at: nowIso() };
      db.notificationPolicies.push(p);
    }
    if (b.channels) p.channels = b.channels;
    if (b.locale) p.locale = b.locale;
    if (b.quiet_hours) p.quiet_hours = toJson(b.quiet_hours);
    if (b.quiet_min_severity_passthrough) p.quiet_min_severity_passthrough = b.quiet_min_severity_passthrough;
    if (b.digest_enabled !== undefined) p.digest_enabled = b.digest_enabled;
    if (b.daily_summary !== undefined) p.daily_summary = b.daily_summary;
    if (b.max_alerts_per_hour !== undefined) p.max_alerts_per_hour = b.max_alerts_per_hour;
    p.updated_at = nowIso();
    audit(db, ctx, 'notification_settings.update', 'notification_policies', p.id ?? null, { scope: tenantScope ? 'tenant' : 'me' });
    return reply(settingsFor(ctx, db));
  });
  route('get', '/escalation-policies', ['alert_policy:read', 'alert:read'], ({ ctx, db, query, reply }) => reply(paginate(scope(db.escalationPolicies, ctx, query), query)));
  route('patch', '/escalation-policies/{id}', 'alert_policy:write', async ({ ctx, db, params, body, reply }) => {
    const p = findScoped(db.escalationPolicies, ctx, params.id!);
    if (!p) return notFound();
    const b = await body();
    if (b.levels !== undefined) {
      const levels = asArray(b.levels).map(asRecord);
      if (!levels.length || levels.some((l, i) => (asNumber(l.after_s) ?? -1) < (i === 0 ? 0 : (asNumber(levels[i - 1]!.after_s) ?? 0) + 1))) return invalid('levels must have increasing delays');
      p.levels = toJson(b.levels);
    }
    if (b.name !== undefined) p.name = b.name;
    if (b.min_severity !== undefined) p.min_severity = b.min_severity;
    p.version = (p.version ?? 0) + 1;
    p.updated_at = nowIso();
    audit(db, ctx, 'escalation_policy.update', 'escalation_policies', p.id ?? null);
    return reply(p);
  });
  route('post', '/push/subscriptions', null, async ({ ctx, db, body, reply }) => {
    const b = await body();
    if (!b.token || !['expo', 'fcm', 'apns', 'webpush'].includes(String(b.platform))) return invalid('platform and token are required');
    if (b.platform === 'webpush' && (!b.keys?.p256dh || !b.keys.auth)) return invalid('webpush needs keys');
    let d = db.pushDevices.find((x) => x.token === b.token && x.platform === b.platform && !x.revoked_at);
    if (!d) {
      d = { id: nextId(db, 39), tenant_id: ctx.tenantId ?? '', user_id: ctx.user.id, token: b.token, platform: b.platform!, token_hint: `…${b.token.slice(-6)}`, device_label: b.device_label ?? null, locale: b.locale ?? ctx.user.locale, app_version: b.app_version ?? null, created_at: nowIso(), last_seen_at: nowIso(), revoked_at: null };
      db.pushDevices.push(d);
    }
    d.last_seen_at = nowIso();
    const { user_id: _u, token: _t, ...out } = d;
    void _u;
    void _t;
    return reply(out, 201);
  });
  route('delete', '/push/subscriptions', null, ({ ctx, db, query, reply }) => {
    const token = query.get('token');
    let revoked = 0;
    for (const d of db.pushDevices) {
      if (d.user_id === ctx.user.id && !d.revoked_at && d.token === token) {
        d.revoked_at = nowIso();
        revoked++;
      }
    }
    return reply({ revoked });
  });

  // ---------------- users & roles ----------------
  const membersOf = (db: MockDb, tenantId: string | null) =>
    db.memberships.filter((m) => m.tenant_id === tenantId).flatMap((m) => {
      const u = db.users.find((x) => x.id === m.user_id);
      return u ? [{ membership_id: m.id, user_id: u.id, full_name: u.full_name, email: u.email, phone_e164: u.phone, locale: u.locale, role_key: m.role_key, scope_type: m.scope_type, site_id: m.site_id, tenant_id: m.tenant_id, expires_at: m.expires_at, phone_invalid: false, whatsapp_opted_out: false }] : [];
    });
  route('get', '/members', ['member:read', 'platform:impersonate'], ({ ctx, db, query, reply }) => {
    const tq = query.get('tenant_id');
    const tenantId = ctx.platform && tq ? tq : ctx.tenantId;
    return reply({ items: membersOf(db, tenantId) });
  });
  route('post', '/invitations', 'member:manage', async ({ ctx, db, body, reply }) => {
    const b = await body();
    if (typeof b.full_name !== 'string' || b.full_name.trim().length < 2) return invalid('full_name is required');
    if (!b.email && !b.phone_e164) return invalid('email or phone is required');
    if (!db.roles.some((r) => r.key === b.role_key)) return invalid('unknown role');
    if (b.scope_type === 'site' && !scope(db.sites, ctx).some((s) => s.id === b.site_id)) return invalid('site scope needs a site of this tenant');
    const user: MockUser = { id: nextId(db, 9), email: b.email ?? '', phone: b.phone_e164 ?? '', full_name: b.full_name.trim(), role: 'viewer', tenant_id: ctx.tenantId, dealer_id: null, locale: b.locale ?? 'en' };
    db.users.push(user);
    const m = { id: nextId(db, 33), user_id: user.id, role_key: b.role_key ?? 'viewer', scope_type: b.scope_type ?? 'tenant', tenant_id: ctx.tenantId, site_id: b.site_id ?? null, dealer_id: null, expires_at: null } as const;
    db.memberships.push({ ...m });
    audit(db, ctx, 'member.invite', 'memberships', m.id, { role: m.role_key });
    return reply({ id: m.id, user_id: user.id, tenant_id: ctx.tenantId, site_id: m.site_id, scope_type: m.scope_type, role_id: db.roles.find((r) => r.key === m.role_key)?.id ?? null, granted_by: ctx.user.id, created_at: nowIso(), updated_at: nowIso(), expires_at: null, revoked_at: null, dealer_id: null }, 201);
  });
  route('post', '/memberships', 'member:manage', async ({ ctx, db, body, reply }) => {
    const b = await body();
    if (!db.users.some((u) => u.id === b.user_id)) return invalid('unknown user');
    const role = db.roles.find((r) => r.key === b.role_key || r.id === b.role_id);
    if (!role || !['tenant', 'site'].includes(String(b.scope_type))) return invalid('role and tenant/site scope are required');
    const m = { id: nextId(db, 33), user_id: b.user_id!, role_key: role.key ?? '', scope_type: b.scope_type as 'tenant' | 'site', tenant_id: ctx.tenantId, site_id: b.site_id ?? null, dealer_id: null, expires_at: b.expires_at ?? null };
    db.memberships.push(m);
    audit(db, ctx, 'member.grant', 'memberships', m.id, { role: m.role_key });
    return reply({ id: m.id, user_id: m.user_id, tenant_id: m.tenant_id, site_id: m.site_id, scope_type: m.scope_type, role_id: role.id ?? null, granted_by: ctx.user.id, created_at: nowIso(), updated_at: nowIso(), expires_at: m.expires_at, revoked_at: null, dealer_id: null }, 201);
  });
  route('delete', '/memberships/{id}', 'member:manage', ({ ctx, db, params, reply }) => {
    const m = db.memberships.find((x) => x.id === params.id && x.tenant_id === ctx.tenantId);
    if (!m) return notFound();
    if (m.user_id === ctx.user.id) return problem(409, 'conflict', 'You cannot revoke your own membership');
    db.memberships = db.memberships.filter((x) => x !== m);
    audit(db, ctx, 'member.revoke', 'memberships', m.id);
    return reply(undefined, 204);
  });
  route('get', '/roles', ['role:read', 'member:read', 'role:manage'], ({ ctx, db, reply }) => reply({ items: db.roles.filter((r) => !r.deleted_at && (r.is_system || r.tenant_id === ctx.tenantId)) }));
  route('get', '/permissions', ['role:read', 'role:manage', 'member:read'], ({ reply }) => reply({ items: PERMISSION_CATALOG }));
  const validRolePerms = (perms: unknown) => Array.isArray(perms) && perms.every((p) => PERMISSION_CATALOG.some((c) => c.Key === p && !c.PlatformOnly));
  route('post', '/roles', 'role:manage', async ({ ctx, db, body, reply }) => {
    const b = await body();
    if (typeof b.name !== 'string' || b.name.trim().length < 2 || typeof b.key !== 'string' || !/^[a-z][a-z0-9_]{1,40}$/.test(b.key)) return invalid('name and key are required');
    if (!validRolePerms(b.permissions)) return invalid('unknown or platform-only permission');
    if (db.roles.some((r) => r.key === b.key && (r.is_system || r.tenant_id === ctx.tenantId))) return problem(409, 'conflict', 'A role with this key already exists');
    const r: T.Role = { id: nextId(db, 13), key: b.key, name: b.name.trim(), description: b.description ?? null, is_system: false, tenant_id: ctx.tenantId, allowed_scopes: b.allowed_scopes ?? ['tenant', 'site'], permissions: b.permissions ?? [], created_at: nowIso(), updated_at: nowIso(), deleted_at: null };
    db.roles.push(r);
    audit(db, ctx, 'role.create', 'roles', r.id ?? null);
    return reply(r, 201);
  });
  route('patch', '/roles/{id}', 'role:manage', async ({ ctx, db, params, body, reply }) => {
    const r = db.roles.find((x) => x.id === params.id && x.tenant_id === ctx.tenantId && !x.deleted_at);
    if (!r) return db.roles.some((x) => x.id === params.id && x.is_system) ? problem(409, 'conflict', 'Built-in roles cannot be changed') : notFound();
    const b = await body();
    if (b.permissions !== undefined && !validRolePerms(b.permissions)) return invalid('unknown or platform-only permission');
    if (b.name !== undefined) r.name = b.name;
    if (b.permissions !== undefined) r.permissions = b.permissions;
    if (b.description !== undefined) r.description = b.description;
    r.updated_at = nowIso();
    audit(db, ctx, 'role.update', 'roles', r.id ?? null);
    return reply(r);
  });
  route('delete', '/roles/{id}', 'role:manage', ({ ctx, db, params, reply }) => {
    const r = db.roles.find((x) => x.id === params.id && x.tenant_id === ctx.tenantId && !x.deleted_at);
    if (!r) return notFound();
    if (db.memberships.some((m) => m.role_key === r.key && m.tenant_id === ctx.tenantId)) return problem(409, 'conflict', 'Role is still assigned to members');
    r.deleted_at = nowIso();
    audit(db, ctx, 'role.delete', 'roles', r.id ?? null);
    return reply(undefined, 204);
  });

  // ---------------- billing ----------------
  route('get', '/subscriptions', ['billing:read', 'billing:manage', 'plan:manage'], ({ ctx, db, query, reply }) => reply(paginate(byQuery(scope(db.subscriptions, ctx, query, true), query, ['status']), query)));
  route('patch', '/subscriptions/{id}', 'billing:manage', async ({ ctx, db, params, body, reply }) => {
    const s = findScoped(db.subscriptions, ctx, params.id!);
    if (!s) return notFound();
    const b = await body();
    if (b.retention_days !== undefined) {
      if (![30, 90, 365].includes(b.retention_days)) return invalid('retention_days must be 30, 90 or 365');
      s.retention_days = b.retention_days;
    }
    if (b.quantity !== undefined) s.quantity = b.quantity;
    if (b.plan_id !== undefined) s.plan_id = b.plan_id;
    s.updated_at = nowIso();
    audit(db, ctx, 'subscription.update', 'subscriptions', s.id ?? null, { retention_days: s.retention_days });
    return reply(s);
  });
  route('get', '/plans', ['billing:read', 'plan:manage', 'dealer:read'], ({ db, query, reply }) => reply(paginate(db.plans, query, 200)));
  route('post', '/plans', 'plan:manage', async ({ ctx, db, body, reply }) => {
    const b = await body();
    if (!b.code || !b.name) return invalid('code and name are required');
    const p: T.Plan = { id: nextId(db, 34), code: b.code, name: toJson(b.name), price_paise: b.price_paise ?? 0, billing_period: 'month', unit: 'camera', retention_days: b.retention_days ?? 30, features: toJson(b.features ?? {}), active: true, gst_rate_bps: 1800, created_at: nowIso(), updated_at: nowIso() };
    db.plans.push(p);
    audit(db, ctx, 'plan.create', 'plans', p.id ?? null);
    return reply(p, 201);
  });
  route('patch', '/plans/{id}', 'plan:manage', async ({ ctx, db, params, body, reply }) => {
    const p = db.plans.find((x) => x.id === params.id);
    if (!p) return notFound();
    const b = await body();
    if (b.price_paise !== undefined) {
      if (!Number.isInteger(b.price_paise) || b.price_paise < 0) return invalid('price_paise must be a non-negative integer');
      p.price_paise = b.price_paise;
    }
    if (b.active !== undefined) p.active = b.active;
    if (b.name !== undefined) p.name = toJson(b.name);
    if (b.features !== undefined) p.features = toJson(b.features);
    if (b.retention_days !== undefined) {
      if (b.retention_days !== null && ![30, 90, 365].includes(b.retention_days)) return invalid('retention_days must be 30, 90 or 365');
      p.retention_days = b.retention_days;
    }
    p.updated_at = nowIso();
    audit(db, ctx, 'plan.update', 'plans', p.id ?? null);
    return reply(p);
  });
  route('get', '/invoices', ['billing:read', 'plan:manage', 'billing:manage'], ({ ctx, db, query, reply }) => reply(paginate(newest(byQuery(scope(db.invoices, ctx, query, true), query, ['status']), 'issue_date'), query)));
  route('post', '/invoices/{id}/issue', 'billing:manage', ({ ctx, db, params, reply }) => {
    const inv = findScoped(db.invoices, ctx, params.id!);
    if (!inv) return notFound();
    if (inv.status !== 'draft') return problem(409, 'conflict', 'Only draft invoices can be issued');
    inv.status = 'issued';
    inv.issue_date = nowIso().slice(0, 10);
    audit(db, ctx, 'invoice.issue', 'invoices', inv.id ?? null);
    return reply(inv);
  });

  // ---------------- privacy ----------------
  route('get', '/data-requests', 'data_request:read', ({ ctx, db, query, reply }) => reply(paginate(newest(byQuery(scope(db.dataRequests, ctx, query), query, ['status', 'request_type']), 'created_at'), query)));
  route('post', '/data-requests', 'data_request:create', async ({ ctx, db, body, reply }) => {
    const b = await body();
    if (!b.request_type || !b.subject_type) return invalid('request_type and subject_type are required');
    if (!b.subject_name && !b.subject_phone_e164 && !b.subject_staff_id) return invalid('identify the data principal');
    if (b.subject_phone_e164 && !/^\+\d{10,15}$/.test(b.subject_phone_e164)) return invalid('phone must be E.164');
    const r: T.DataRequest = { id: nextId(db, 19), tenant_id: ctx.tenantId, request_type: b.request_type, subject_type: b.subject_type, subject_name: b.subject_name ?? null, subject_phone_e164: b.subject_phone_e164 ?? null, subject_staff_id: b.subject_staff_id ?? null, description: b.description ?? null, received_via: b.received_via ?? 'web', status: 'received', requested_by: ctx.user.id, created_at: nowIso(), updated_at: nowIso(), due_at: new Date(Date.now() + 30 * 86_400_000).toISOString() };
    db.dataRequests.push(r);
    audit(db, ctx, 'data_request.create', 'data_requests', r.id ?? null, { type: b.request_type });
    return reply(r, 201);
  });
  route('get', '/retention-policies', 'retention:read', ({ ctx, db, query, reply }) => reply(paginate(scope(db.retentionPolicies, ctx, query), query, 200)));
  route('patch', '/retention-policies/{id}', 'retention:manage', async ({ ctx, db, params, body, reply }) => {
    const r = findScoped(db.retentionPolicies, ctx, params.id!);
    if (!r) return notFound();
    const b = await body();
    if (b.retention_days !== undefined) {
      if (!Number.isInteger(b.retention_days) || b.retention_days < 1 || b.retention_days > 3650) return invalid('retention_days out of range');
      if (r.data_class === 'audit_logs' && b.retention_days < 365) return invalid('audit logs are kept at least 365 days');
      r.retention_days = b.retention_days;
    }
    if (b.enabled !== undefined) r.enabled = b.enabled;
    if (b.action !== undefined) r.action = b.action;
    r.updated_at = nowIso();
    audit(db, ctx, 'retention.update', 'retention_policies', r.id ?? null, { days: r.retention_days });
    return reply(r);
  });

  // ---------------- emergency ----------------
  route('get', '/emergency', 'emergency:read', ({ ctx, db, query, reply }) => {
    const includeEnded = query.get('include_ended') === 'true';
    const visible = db.emergencies.filter((e) => (ctx.platform && !ctx.readOnly) || e.tenant_id === ctx.tenantId || e.scope.type === 'global');
    return reply({ items: newest(visible.filter((e) => includeEnded || e.status === 'active' || e.status === 'calling'), 'created_at') });
  });
  route('post', '/emergency', ['emergency:trigger', 'platform:ops'], async ({ ctx, db, body, reply }) => {
    const b = await body();
    if (!['mute', 'pause_analysis', 'force_escalate', 'lockdown', 'panic'].includes(String(b.action))) return invalid('unknown action');
    if (typeof b.reason !== 'string' || b.reason.trim().length < 5) return invalid('reason must be at least 5 characters');
    if (b.scope === 'global' && !ctx.perms.has('platform:ops')) return problem(403, 'forbidden', 'global scope needs platform:ops');
    if (b.scope === 'site' && !scope(db.sites, ctx).some((s) => s.id === b.site_id)) return invalid('site_id must be a site of this tenant');
    const minutes = b.duration_minutes ?? 60;
    if (minutes < 5 || minutes > 1440) return invalid('duration must be 5–1440 minutes');
    const tenantId = b.scope === 'global' ? null : ctx.tenantId;
    const eid = nextId(db, 43);
    const callees = b.action === 'panic'
      ? db.memberships.filter((m) => m.tenant_id === tenantId && (m.role_key === 'tenant_owner' || m.role_key === 'site_manager')).map((m, i) => {
        const u = db.users.find((x) => x.id === m.user_id)!;
        return { user_id: u.id, name: u.full_name, role: m.role_key, phone_last4: u.phone.slice(-4), channel: i === 0 ? 'voice' as const : 'whatsapp' as const, status: 'queued' as const, escalation_level: 1 };
      })
      : [];
    const e: T.Emergency = {
      id: eid, emergency_id: eid, tenant_id: tenantId, site_id: b.site_id ?? null, action: b.action!, reason: b.reason.trim(), actor_id: ctx.user.id, source: 'web',
      scope: { type: b.scope ?? 'tenant', tenant_id: tenantId, site_id: b.site_id ?? null }, status: b.action === 'panic' ? 'calling' : 'active', callees, clips_requested: b.action === 'panic' ? scope(db.cameras, ctx).filter((c) => !b.site_id || c.site_id === b.site_id).length : 0,
      created_at: nowIso(), started_at: nowIso(), expires_at: new Date(Date.now() + minutes * 60_000).toISOString(), until: new Date(Date.now() + minutes * 60_000).toISOString(), ended_at: null,
    };
    db.emergencies.push(e);
    audit(db, ctx, `emergency.${b.action}`, 'emergency_states', eid, { scope: b.scope, reason: e.reason });
    return reply(e, 201);
  });
  route('delete', '/emergency/{id}', ['emergency:trigger', 'platform:ops'], ({ ctx, db, params, query, reply }) => {
    const e = db.emergencies.find((x) => x.id === params.id && (x.tenant_id === ctx.tenantId || (ctx.perms.has('platform:ops') && !ctx.readOnly)));
    if (!e) return notFound();
    const reason = query.get('reason') ?? '';
    if (reason.trim().length < 5) return invalid('reason must be at least 5 characters');
    e.status = 'ended';
    e.ended_at = nowIso();
    audit(db, ctx, `emergency.end_${e.action}`, 'emergency_states', e.id, { reason });
    return reply(e);
  });

  // ---------------- audit ----------------
  route('get', '/audit-logs', ['audit:read', 'platform:ops'], ({ ctx, db, query, reply }) => {
    let rows = byQuery(scope(db.audit, ctx, query, true), query, ['action', 'actor_id', 'resource_type', 'resource_id', 'site_id']);
    const from = query.get('from');
    const to = query.get('to');
    if (from) rows = rows.filter((a) => (a.occurred_at ?? '') >= new Date(from).toISOString());
    if (to) rows = rows.filter((a) => (a.occurred_at ?? '') <= new Date(to).toISOString());
    return reply(paginate(newest(rows, 'occurred_at'), query));
  });

  // ---------------- platform admin ----------------
  const overview = (db: MockDb) => {
    const count = <X,>(rows: X[], key: (r: X) => string | null | undefined) => rows.reduce<Record<string, number>>((m, r) => { const k = key(r) ?? 'unknown'; m[k] = (m[k] ?? 0) + 1; return m; }, {});
    return {
      at: nowIso(),
      tenants: count(db.tenants, (t) => t.status),
      cameras: count(db.cameras, (c) => c.status),
      open_alerts: count(db.alerts.filter((a) => a.status === 'open'), (a) => a.severity),
      database: { status: 'ok', latency_ms: 3 },
      nats: { connected: true, status: 'ok', streams: { WM_EVENTS: { messages: 12_480, bytes: 9_800_000, consumers: 3 }, WM_ALERTS: { messages: 2_210, bytes: 1_100_000, consumers: 2 }, WM_DLQ: { messages: db.dlq.reduce((s, d) => s + d.count, 0), bytes: 4_096, consumers: 1 } } },
      services: Object.fromEntries(['gateway', 'notifier', 'stream-gateway', 'vision-worker', 'ai-brain'].map((s, i) => [s, { service: s, instance: `${s}-0`, status: i === 3 ? 'degraded' : 'ok', version: '1.0.0', at: nowIso(), stale: false, schema_version: 1 }])),
      active_emergencies: db.emergencies.filter((e) => e.status === 'active' || e.status === 'calling').length,
      failed_deliveries_1h: db.alertDeliveries.filter((d) => d.status === 'failed').length,
      overdue_data_requests: db.dataRequests.filter((r) => r.status !== 'completed' && new Date(r.due_at ?? 0).getTime() < Date.now()).length,
    };
  };
  route('get', '/admin/overview', ['platform:ops', 'tenant:create', 'support_ticket:manage'], ({ db, reply }) => reply({
    ...overview(db),
    alerts_24h: db.alerts.filter((a) => Date.now() - new Date(a.created_at ?? 0).getTime() < 86_400_000).length,
    open_support_tickets: db.tickets.filter((t) => t.status === 'open').length,
    vehicles_on_site: db.vehicles.filter((v) => !v.exit_at).length,
    recent_tenants: newest(db.tenants, 'created_at').slice(0, 5).map((t) => ({ id: t.id ?? '', name: t.name ?? '', status: t.status ?? 'active', vertical: t.vertical ?? 'jewellery', created_at: t.created_at ?? null })),
  }));
  route('get', '/admin/health', 'platform:ops', ({ db, reply }) => reply(overview(db)));
  route('post', '/admin/dlq/replay', 'platform:ops', async ({ ctx, db, body, reply }) => {
    const b = await body();
    if (typeof b.origin_prefix !== 'string' || !/^wm\.[a-z.]+$/.test(b.origin_prefix)) return invalid('origin_prefix must be a wm.* subject prefix');
    const match = db.dlq.filter((d) => d.subject.replace(/^wm\.dlq\./, '').startsWith(b.origin_prefix!));
    const n = match.reduce((s, d) => s + d.count, 0);
    if (!b.dry_run) db.dlq = db.dlq.filter((d) => !match.includes(d));
    audit(db, ctx, 'dlq.replay', 'dlq', null, { origin_prefix: b.origin_prefix, replayed: b.dry_run ? 0 : n });
    return reply({ dry_run: Boolean(b.dry_run), origin_prefix: b.origin_prefix, scanned: n, replayed: b.dry_run ? 0 : n, skipped: 0, errors: [], subjects: match.map((d) => d.subject) });
  });
  route('post', '/admin/impersonations', 'platform:impersonate', async ({ ctx, db, body, reply }) => {
    const b = await body();
    if (!isUuid(b.user_id) || !isUuid(b.tenant_id)) return invalid('user_id and tenant_id are required');
    if (typeof b.reason !== 'string' || b.reason.trim().length < 5) return invalid('reason is required');
    if (b.user_id === ctx.actor.id) return invalid('cannot impersonate yourself');
    const target = db.users.find((u) => u.id === b.user_id);
    if (!target) return notFound();
    if (PLATFORM_ROLES.has(target.role)) return problem(403, 'forbidden', 'platform staff accounts cannot be impersonated');
    if (!db.memberships.some((m) => m.user_id === target.id && m.tenant_id === b.tenant_id)) return invalid('user is not a member of this tenant');
    const minutes = Math.min(Math.max(b.duration_minutes ?? 30, 5), 60);
    const imp: MockImpersonation = { id: nextId(db, 44), token: `va.${crypto.randomUUID().replace(/-/g, '')}`, actor_id: ctx.actor.id, user_id: target.id, tenant_id: b.tenant_id, expires_at: new Date(Date.now() + minutes * 60_000).toISOString(), ended: false };
    db.impersonations.push(imp);
    db.audit.unshift({ id: nextId(db, 20), tenant_id: b.tenant_id, occurred_at: nowIso(), actor_id: ctx.actor.id, actor_type: 'user', action: 'support.impersonation.start', resource_type: 'profiles', resource_id: target.id, actor_ip: '127.0.0.1', details: toJson({ target_user_id: target.id, reason: b.reason.trim(), read_only: true, expires_at: imp.expires_at }) });
    return reply({ id: imp.id, token: imp.token, header: 'X-WM-View-As', user_id: target.id, tenant_id: imp.tenant_id, expires_at: imp.expires_at, read_only: true }, 201);
  });
  route('delete', '/admin/impersonations/{id}', 'platform:impersonate', ({ ctx, db, params, reply }) => {
    const imp = db.impersonations.find((i) => i.id === params.id && i.actor_id === ctx.actor.id);
    if (!imp) return notFound();
    imp.ended = true;
    db.audit.unshift({ id: nextId(db, 20), tenant_id: imp.tenant_id, occurred_at: nowIso(), actor_id: ctx.actor.id, actor_type: 'user', action: 'support.impersonation.end', resource_type: 'profiles', resource_id: imp.user_id, actor_ip: '127.0.0.1', details: toJson({}) });
    return reply(undefined, 204);
  });
  route('post', '/admin/sweeps/billing', 'billing:manage', ({ reply }) => reply({ status: 'ok', processed: '0' }));

  route('get', '/tenants', ['tenant:read', 'tenant:create', 'platform:impersonate', 'dealer:read'], ({ ctx, db, query, reply }) => {
    let rows = db.tenants;
    const dealerIds = ctx.me.grants.filter((g) => g.scope_type === 'dealer').map((g) => g.dealer_id);
    if (!ctx.platform) rows = dealerIds.length ? rows.filter((t) => db.dealerTenants.some((d) => d.tenant_id === t.id && dealerIds.includes(d.dealer_id))) : rows.filter((t) => t.id === ctx.tenantId);
    rows = byQuery(rows, query, ['status', 'vertical']);
    const q = query.get('q')?.toLowerCase();
    if (q) rows = rows.filter((t) => `${t.name} ${t.slug}`.toLowerCase().includes(q));
    return reply(paginate(rows, query, 200));
  });
  route('get', '/tenants/{id}', ['tenant:read', 'tenant:create'], ({ ctx, db, params, reply }) => {
    const t = db.tenants.find((x) => x.id === params.id && (ctx.platform || x.id === ctx.tenantId));
    return t ? reply(t) : notFound();
  });
  route('post', '/tenants', 'tenant:create', async ({ ctx, db, body, reply }) => {
    const b = await body();
    if (typeof b.name !== 'string' || b.name.trim().length < 2 || typeof b.slug !== 'string' || !/^[a-z0-9-]{3,40}$/.test(b.slug)) return invalid('name and slug are required');
    if (!['jewellery', 'logistics', 'both'].includes(String(b.vertical))) return invalid('vertical is required');
    if (db.tenants.some((t) => t.slug === b.slug)) return problem(409, 'conflict', 'slug already taken');
    const dealerGrant = ctx.me.grants.find((g) => g.scope_type === 'dealer');
    const dealerId = b.dealer_id ?? dealerGrant?.dealer_id ?? null;
    const t: T.Tenant = { id: nextId(db, 1), name: b.name.trim(), slug: b.slug, legal_name: b.legal_name ?? null, vertical: b.vertical!, status: 'shadow', shadow_mode_until: new Date(Date.now() + (b.shadow_days ?? 14) * 86_400_000).toISOString(), timezone: b.timezone ?? 'Asia/Kolkata', default_locale: b.default_locale ?? 'ta', gstin: b.gstin ?? null, state_code: b.state_code ?? null, data_region: 'in', settings: toJson({}), created_at: nowIso(), updated_at: nowIso() };
    db.tenants.push(t);
    if (dealerId) db.dealerTenants.push({ dealer_id: dealerId, tenant_id: t.id!, commission_bps: 1500 });
    if (b.owner) {
      const owner: MockUser = { id: nextId(db, 9), email: b.owner.email ?? '', phone: b.owner.phone_e164 ?? '', full_name: b.owner.full_name, role: 'tenant_owner', tenant_id: t.id!, dealer_id: null, locale: 'ta' };
      db.users.push(owner);
      db.memberships.push({ id: nextId(db, 33), user_id: owner.id, role_key: 'tenant_owner', scope_type: 'tenant', tenant_id: t.id!, site_id: null, dealer_id: null, expires_at: null });
    }
    audit(db, ctx, 'tenant.create', 'tenants', t.id ?? null, { dealer_id: dealerId });
    return reply(t, 201);
  });
  route('patch', '/tenants/{id}', ['tenant:write', 'tenant:create'], async ({ ctx, db, params, body, reply }) => {
    const t = db.tenants.find((x) => x.id === params.id && (ctx.platform || x.id === ctx.tenantId));
    if (!t) return notFound();
    const b = await body();
    if (b.name !== undefined) t.name = b.name;
    if (b.legal_name !== undefined) t.legal_name = b.legal_name;
    if (b.gstin !== undefined) t.gstin = b.gstin;
    if (b.default_locale !== undefined) t.default_locale = b.default_locale;
    t.updated_at = nowIso();
    audit(db, ctx, 'tenant.update', 'tenants', t.id ?? null);
    return reply(t);
  });

  route('get', '/dealers', ['dealer:read', 'dealer:write'], ({ ctx, db, reply }) => {
    const dealerIds = ctx.me.grants.filter((g) => g.scope_type === 'dealer').map((g) => g.dealer_id);
    return reply({ items: ctx.platform ? db.dealers : db.dealers.filter((d) => dealerIds.includes(d.id ?? '')) });
  });
  route('post', '/dealers', 'dealer:write', async ({ ctx, db, body, reply }) => {
    const b = await body();
    if (typeof b.name !== 'string' || b.name.trim().length < 2) return invalid('name is required');
    if (b.default_commission_bps !== undefined && (b.default_commission_bps < 0 || b.default_commission_bps > 5000)) return invalid('commission must be 0–50%');
    const d: T.Dealer = { id: nextId(db, 2), name: b.name.trim(), legal_name: b.legal_name ?? null, contact_email: b.contact_email ?? null, contact_phone_e164: b.contact_phone_e164 ?? null, default_commission_bps: b.default_commission_bps ?? 1000, status: b.status ?? 'active', state_code: b.state_code ?? null, gstin: b.gstin ?? null, pan: null, metadata: toJson({}), created_at: nowIso(), updated_at: nowIso(), deleted_at: null };
    db.dealers.push(d);
    audit(db, ctx, 'dealer.create', 'dealers', d.id ?? null);
    return reply(d, 201);
  });
  route('patch', '/dealers/{id}', 'dealer:write', async ({ ctx, db, params, body, reply }) => {
    const d = db.dealers.find((x) => x.id === params.id);
    if (!d) return notFound();
    const b = await body();
    if (b.default_commission_bps !== undefined && (b.default_commission_bps < 0 || b.default_commission_bps > 5000)) return invalid('commission must be 0–50%');
    Object.assign(d, Object.fromEntries(Object.entries(b).filter(([k]) => ['name', 'legal_name', 'contact_email', 'contact_phone_e164', 'default_commission_bps', 'status', 'gstin', 'state_code'].includes(k))), { updated_at: nowIso() });
    audit(db, ctx, 'dealer.update', 'dealers', d.id ?? null);
    return reply(d);
  });
  route('get', '/dealers/{id}/commissions', ['commission:read', 'commission:manage'], ({ ctx, db, params, reply }) => {
    const mine = ctx.me.grants.some((g) => g.scope_type === 'dealer' && g.dealer_id === params.id);
    if (!ctx.platform && !mine) return notFound();
    return reply({ items: newest(db.commissions.filter((c) => c.dealer_id === params.id), 'period_month') });
  });
  route('post', '/dealers/{id}/tenants', ['dealer:manage_tenants', 'tenant:create'], async ({ ctx, db, params, body, reply }) => {
    const b = await body();
    if (!db.tenants.some((t) => t.id === b.tenant_id) || !db.dealers.some((d) => d.id === params.id)) return invalid('unknown dealer or tenant');
    const link = { dealer_id: params.id!, tenant_id: b.tenant_id!, commission_bps: b.commission_bps ?? 1500 };
    db.dealerTenants.push(link);
    audit(db, ctx, 'dealer.link_tenant', 'dealer_tenants', link.tenant_id);
    return reply({ id: nextId(db, 45), ...link, started_at: nowIso(), ended_at: null, created_at: nowIso(), updated_at: nowIso() }, 201);
  });

  route('get', '/feature-flags', ['feature_flag:manage', 'feature_flag:read'], ({ db, query, reply }) => reply(paginate(byQuery(db.flags, query, ['key', 'tenant_id']), query, 200)));
  route('post', '/feature-flags', 'feature_flag:manage', async ({ ctx, db, body, reply }) => {
    const b = await body();
    if (typeof b.key !== 'string' || !/^[a-z0-9_.]{3,64}$/.test(b.key)) return invalid('key must be lowercase dotted');
    if (db.flags.some((f) => f.key === b.key && (f.tenant_id ?? null) === (b.tenant_id ?? null))) return problem(409, 'conflict', 'flag already exists for this scope');
    const f: T.FeatureFlag = { id: nextId(db, 37), key: b.key, description: b.description ?? null, enabled: b.enabled ?? false, rollout_percent: b.rollout_percent ?? 100, tenant_id: b.tenant_id ?? null, site_id: b.site_id ?? null, is_kill_switch: b.is_kill_switch ?? false, value: null, expires_at: b.expires_at ?? null, updated_by: ctx.user.id, created_at: nowIso(), updated_at: nowIso() };
    db.flags.push(f);
    audit(db, ctx, 'feature_flag.create', 'feature_flags', f.id ?? null);
    return reply(f, 201);
  });
  route('patch', '/feature-flags/{id}', 'feature_flag:manage', async ({ ctx, db, params, body, reply }) => {
    const f = db.flags.find((x) => x.id === params.id);
    if (!f) return notFound();
    const b = await body();
    if (b.rollout_percent !== undefined && (!Number.isInteger(b.rollout_percent) || b.rollout_percent < 0 || b.rollout_percent > 100)) return invalid('rollout_percent must be 0–100');
    if (b.enabled !== undefined) f.enabled = b.enabled;
    if (b.rollout_percent !== undefined) f.rollout_percent = b.rollout_percent;
    if (b.description !== undefined) f.description = b.description;
    f.updated_at = nowIso();
    f.updated_by = ctx.user.id;
    audit(db, ctx, 'feature_flag.update', 'feature_flags', f.id ?? null, { enabled: f.enabled, rollout: f.rollout_percent });
    return reply(f);
  });

  route('get', '/ai-provider-configs', ['ai_config:manage', 'ai_config:read'], ({ db, query, reply }) => reply(paginate(byQuery(db.aiConfigs, query, ['task', 'tenant_id']), query, 200)));
  route('patch', '/ai-provider-configs/{id}', 'ai_config:manage', async ({ ctx, db, params, request, body, reply }) => {
    const c = db.aiConfigs.find((x) => x.id === params.id);
    if (!c) return notFound();
    const ifMatch = request.headers.get('if-match');
    if (ifMatch && ifMatch !== String(c.version)) return problem(412, 'version_conflict', 'This policy was changed by someone else. Reload and try again.');
    const b = await body();
    if (b.chain !== undefined) {
      if (!Array.isArray(b.chain) || b.chain.length < 1 || b.chain.length > 5 || new Set(b.chain.map((s) => s.provider)).size !== b.chain.length) return invalid('chain needs 1–5 distinct providers');
      c.chain = toJson(b.chain);
    }
    if (b.daily_budget_paise !== undefined) {
      if (b.daily_budget_paise !== null && (!Number.isInteger(b.daily_budget_paise) || b.daily_budget_paise < 0)) return invalid('budget must be a non-negative integer');
      c.daily_budget_paise = b.daily_budget_paise;
    }
    if (b.enabled !== undefined) c.enabled = b.enabled;
    c.version = (c.version ?? 0) + 1;
    c.updated_at = nowIso();
    c.updated_by = ctx.user.id;
    audit(db, ctx, 'ai_config.update', 'ai_provider_configs', c.id ?? null, { task: c.task });
    return reply(c);
  });
  route('get', '/ai-usage', ['ai_usage:read', 'ai_config:manage'], ({ db, query, reply }) => reply(paginate(byQuery(newest(db.aiUsage, 'at'), query, ['tenant_id']), query, 200)));

  route('get', '/incidents', ['incident:read', 'incident:write'], ({ ctx, db, query, reply }) => reply(paginate(newest(byQuery(scope(db.incidents, ctx, query, true).concat(ctx.platform ? [] : db.incidents.filter((i) => !i.tenant_id && (i.affected_tenant_ids ?? []).includes(ctx.tenantId ?? ''))), query, ['status', 'priority']), 'started_at'), query)));
  route('post', '/incidents', 'incident:write', async ({ ctx, db, body, reply }) => {
    const b = await body();
    if (typeof b.title !== 'string' || b.title.trim().length < 5) return invalid('title must be at least 5 characters');
    const i: T.Incident = { id: nextId(db, 22), kind: b.kind ?? 'platform', title: b.title.trim(), description: b.description ?? null, priority: b.priority ?? 'p3', status: b.status ?? 'investigating', tenant_id: b.tenant_id ?? null, site_id: b.site_id ?? null, affected_services: b.affected_services ?? [], affected_tenant_ids: [], alert_ids: b.alert_ids ?? [], started_at: nowIso(), detected_at: nowIso(), resolved_at: null, created_at: nowIso(), updated_at: nowIso() };
    db.incidents.push(i);
    audit(db, ctx, 'incident.create', 'incidents', i.id ?? null);
    return reply(i, 201);
  });
  route('patch', '/incidents/{id}', 'incident:write', async ({ ctx, db, params, body, reply }) => {
    const i = db.incidents.find((x) => x.id === params.id);
    if (!i) return notFound();
    const b = await body();
    if (b.status !== undefined) {
      i.status = b.status;
      if (b.status === 'resolved' || b.status === 'closed') i.resolved_at = nowIso();
    }
    if (b.priority !== undefined) i.priority = b.priority;
    if (b.title !== undefined) i.title = b.title;
    i.updated_at = nowIso();
    audit(db, ctx, 'incident.update', 'incidents', i.id ?? null, { status: i.status });
    return reply(i);
  });
  route('get', '/incident-timeline', ['incident:read', 'incident:write'], ({ db, query, reply }) => reply(paginate(byQuery(db.incidentTimeline, query, ['incident_id']), query, 100)));
  route('post', '/incident-timeline', 'incident:write', async ({ ctx, db, body, reply }) => {
    const b = await body();
    if (!db.incidents.some((i) => i.id === b.incident_id)) return invalid('unknown incident');
    if (typeof b.body !== 'string' || b.body.trim().length < 3) return invalid('body is required');
    const e: T.IncidentTimelineEntry = { id: ++db.seq, incident_id: b.incident_id, kind: b.kind ?? 'note', body: b.body.trim(), internal: b.internal ?? true, actor_id: ctx.user.id, tenant_id: null, data: toJson(b.data ?? {}), at: nowIso() };
    db.incidentTimeline.push(e);
    return reply(e, 201);
  });
  route('get', '/support-tickets', ['support_ticket:manage', 'support_ticket:read'], ({ ctx, db, query, reply }) => reply(paginate(newest(byQuery(scope(db.tickets, ctx, query, true), query, ['status', 'priority']), 'created_at'), query)));
  route('patch', '/support-tickets/{id}', ['support_ticket:manage'], async ({ ctx, db, params, body, reply }) => {
    const tk = db.tickets.find((x) => x.id === params.id);
    if (!tk) return notFound();
    const b = await body();
    if (b.status !== undefined) {
      tk.status = b.status;
      if (b.status === 'resolved' || b.status === 'closed') tk.resolved_at = nowIso();
    }
    if (b.priority !== undefined) tk.priority = b.priority;
    if (b.assignee_id !== undefined) tk.assignee_id = b.assignee_id;
    tk.updated_at = nowIso();
    audit(db, ctx, 'support_ticket.update', 'support_tickets', tk.id ?? null, { status: tk.status });
    return reply(tk);
  });
  route('get', '/maintenance-windows', ['maintenance:read', 'maintenance:write', 'platform:ops'], ({ ctx, db, query, reply }) => reply(paginate(newest(byQuery(scope(db.maintenance, ctx, query, true), query, ['site_id']), 'starts_at'), query)));
  route('post', '/maintenance-windows', ['maintenance:write', 'platform:ops'], async ({ ctx, db, body, reply }) => {
    const b = await body();
    const tenantId = b.tenant_id ?? ctx.tenantId;
    if (!tenantId) return invalid('tenant_id is required');
    if (!b.starts_at || !b.ends_at || Date.parse(b.ends_at) <= Date.parse(b.starts_at)) return invalid('ends_at must be after starts_at');
    if (Date.parse(b.ends_at) - Date.parse(b.starts_at) > 72 * 3_600_000) return invalid('maintenance windows are limited to 72 hours');
    if (typeof b.reason !== 'string' || b.reason.trim().length < 5) return invalid('reason is required');
    const m: T.MaintenanceWindow = { id: nextId(db, 24), tenant_id: tenantId, site_id: b.site_id ?? null, camera_id: b.camera_id ?? null, starts_at: new Date(b.starts_at).toISOString(), ends_at: new Date(b.ends_at).toISOString(), reason: b.reason.trim(), allow_critical: b.allow_critical ?? true, created_by: ctx.user.id, cancelled_at: null, created_at: nowIso(), updated_at: nowIso() };
    db.maintenance.push(m);
    audit(db, ctx, 'maintenance.create', 'maintenance_windows', m.id ?? null);
    return reply(m, 201);
  });
  route('patch', '/maintenance-windows/{id}', ['maintenance:write', 'platform:ops'], async ({ ctx, db, params, body, reply }) => {
    const m = scope(db.maintenance, ctx, undefined, true).find((x) => x.id === params.id);
    if (!m) return notFound();
    const b = await body();
    if (b.ends_at !== undefined) {
      if (Date.parse(b.ends_at) < Date.parse(m.starts_at ?? '') && Date.parse(b.ends_at) < Date.now() - 60_000) return invalid('ends_at is before the window starts');
      m.ends_at = new Date(b.ends_at).toISOString();
    }
    if (b.reason !== undefined) m.reason = b.reason;
    if (b.allow_critical !== undefined) m.allow_critical = b.allow_critical;
    m.updated_at = nowIso();
    audit(db, ctx, 'maintenance.update', 'maintenance_windows', m.id ?? null);
    return reply(m);
  });

  // ---------------- technician ----------------
  const jobOf = (db: MockDb, s: T.SiteSurvey): T.TechJob => {
    const site = db.sites.find((x) => x.id === s.site_id);
    const tenant = db.tenants.find((x) => x.id === s.tenant_id);
    const addr = asRecord(site?.address);
    return {
      job_id: s.id ?? '', site_id: s.site_id ?? '', site_name: site?.name ?? '', tenant_id: s.tenant_id ?? undefined, tenant_name: tenant?.name ?? '', vertical: tenant?.vertical === 'logistics' ? 'logistics' : 'jewellery',
      kind: 'survey', status: s.status === 'submitted' ? 'submitted' : s.status === 'approved' ? 'completed' : asArray(asRecord(s.checklist).items).some((i) => asRecord(i).done) ? 'in_progress' : 'assigned',
      address: [asString(addr.line1), asString(addr.city)].filter(Boolean).join(', '), contact_name: 'Site manager', contact_phone_last4: '3211', notes: s.notes ?? undefined, scheduled_for: toJson(s.created_at), created_at: s.created_at ?? null, updated_at: s.updated_at ?? null,
    };
  };
  const mySurveys = (ctx: Ctx, db: MockDb) => db.surveys.filter((s) => s.technician_id === ctx.user.id || (ctx.platform && !ctx.readOnly));
  route('get', '/technician/jobs', 'survey:read', ({ ctx, db, reply }) => reply({ items: mySurveys(ctx, db).map((s) => jobOf(db, s)) }));
  route('get', '/technician/jobs/{id}', 'survey:read', ({ ctx, db, params, reply }) => {
    const s = mySurveys(ctx, db).find((x) => x.id === params.id);
    return s ? reply(jobOf(db, s)) : notFound();
  });
  route('get', '/site-surveys', 'survey:read', ({ ctx, db, query, reply }) => reply(paginate(byQuery(ctx.tenantId ? scope(db.surveys, ctx, query) : mySurveys(ctx, db), query, ['site_id']), query)));
  route('get', '/site-surveys/{id}', 'survey:read', ({ ctx, db, params, reply }) => {
    const s = (ctx.tenantId ? scope(db.surveys, ctx) : mySurveys(ctx, db)).find((x) => x.id === params.id);
    return s ? reply(s) : notFound();
  });
  route('patch', '/site-surveys/{id}', 'survey:write', async ({ ctx, db, params, body, reply }) => {
    const s = (ctx.tenantId ? scope(db.surveys, ctx) : mySurveys(ctx, db)).find((x) => x.id === params.id);
    if (!s) return notFound();
    if (s.status === 'approved') return problem(409, 'conflict', 'Approved surveys are locked');
    const b = await body();
    if (b.checklist !== undefined) {
      const items = asArray(asRecord(b.checklist).items) as SurveyItem[];
      if (!items.every((i) => typeof i.id === 'string' && typeof i.done === 'boolean')) return invalid('checklist items need id and done');
      s.checklist = toJson(b.checklist);
    }
    if (b.upload_mbps !== undefined) {
      if (b.upload_mbps < 0 || b.upload_mbps > 10_000) return invalid('upload_mbps out of range');
      s.upload_mbps = b.upload_mbps;
    }
    if (b.jitter_ms !== undefined) s.jitter_ms = b.jitter_ms;
    if (b.notes !== undefined) s.notes = b.notes;
    if (b.status !== undefined) {
      s.status = b.status;
      if (b.status === 'submitted') s.completed_at = nowIso();
    }
    s.updated_at = nowIso();
    audit(db, ctx, 'survey.update', 'site_surveys', s.id ?? null, { status: s.status });
    return reply(s);
  });
  route('post', '/technician/speed-test', 'survey:write', async ({ body, reply }) => {
    const b = await body();
    const bytes = asString(b.payload).length;
    return reply({ received_bytes: bytes, server_duration_ms: 120, server_mbps: Math.round(((bytes * 8) / 0.12 / 1e6) * 100) / 100 });
  });

  // ---------------- panel completion (signed URLs, PDFs, reconnect, history, leads, payments, status, retention, retries, capacity) ----------------
  const signedTtl = 300;
  const signed = (bucket: string, key: string, url: string) => ({ url, bucket, storage_key: key, expires_at: new Date(Date.now() + signedTtl * 1000).toISOString(), ttl_seconds: signedTtl });
  /** Storage RLS mirror (gateway storagePolicy): tenant prefix + per-bucket permission. */
  const bucketPerm: Record<string, (seg: string[]) => string | null> = {
    clips: () => 'clip:read', snapshots: () => 'event:read', surveys: () => 'survey:read', imports: () => 'integration:read',
    evidence: (seg) => (seg[1] === 'consents' ? 'staff_consent:read' : 'evidence:read'),
    exports: (seg) => ({ reports: 'report:read', data_requests: 'data_request:read', invoices: 'billing:read' } as Record<string, string>)[seg[1] ?? ''] ?? null,
  };
  async function documentLink(db: MockDb, ctx: Ctx, bucket: string, prefix: string, filename: string, lines: string[], action: string, resourceType: string, resourceId: string) {
    const bytes = mockPdf(lines);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const sha = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
    const key = `${prefix}/${sha.slice(0, 16)}.pdf`;
    audit(db, ctx, action, resourceType, resourceId, { bucket, storage_key: key, sha256: sha });
    return { ...signed(bucket, key, `data:application/pdf;base64,${btoa(String.fromCharCode(...bytes))}`), sha256: sha, filename, content_type: 'application/pdf' as const, cached: false };
  }
  route('get', '/storage/signed-url', null, ({ ctx, db, query, reply }) => {
    const bucket = query.get('bucket') ?? '';
    const key = query.get('key') ?? '';
    if (!bucket || !key || key.includes('..') || key.startsWith('/') || key.includes('//')) return invalid('bucket and a valid key are required');
    const seg = key.split('/');
    const rule = bucketPerm[bucket];
    if (!rule) return invalid('unknown bucket');
    if (!isUuid(seg[0])) return invalid('storage key must start with the owning tenant id');
    const perm = rule(seg);
    const own = bucket === 'exports' && seg[1] === ctx.user.id;
    if (!own && (!perm || !ctx.perms.has(perm) || (!ctx.platform && seg[0] !== ctx.tenantId))) return problem(403, 'forbidden', 'no access to this object');
    audit(db, ctx, 'storage.signed_url', 'storage_objects', null, { bucket, storage_key: key });
    return reply(signed(bucket, key, `data:image/svg+xml;charset=utf-8,${encodeURIComponent(snapshotSvg(undefined, key.split('/').pop()))}`));
  });
  route('get', '/alerts/{id}/snapshot-url', 'alert:read', ({ ctx, db, params, reply }) => {
    const a = findScoped(db.alerts, ctx, params.id!);
    if (!a) return notFound();
    if (!ctx.perms.has('event:read')) return problem(403, 'forbidden', 'Missing permission event:read');
    if (!a.snapshot_key || !a.snapshot_key.startsWith(`${a.tenant_id}/`)) return notFound();
    audit(db, ctx, 'alert.snapshot_viewed', 'alerts', a.id ?? null);
    return reply(signed('snapshots', a.snapshot_key, `data:image/svg+xml;charset=utf-8,${encodeURIComponent(snapshotSvg(db.cameras.find((c) => c.id === a.camera_id)))}`));
  });
  route('get', '/invoices/{id}/pdf', ['billing:read', 'billing:manage'], async ({ ctx, db, params, reply }) => {
    const inv = findScoped(db.invoices, ctx, params.id!);
    if (!inv) return notFound();
    if (inv.status === 'draft' || inv.status === 'void') return problem(409, 'conflict', 'only issued invoices have a tax invoice PDF', 'invoice.not_issued');
    const tenant = db.tenants.find((t) => t.id === inv.tenant_id);
    const r = await documentLink(db, ctx, 'exports', `${inv.tenant_id}/invoices/${inv.id}`, `invoice-${(inv.number ?? inv.id ?? '').replace(/\//g, '-')}.pdf`,
      ['TAX INVOICE', `Invoice ${inv.number ?? ''}`, `Bill to ${inv.customer_legal_name ?? tenant?.name ?? ''} GSTIN ${tenant?.gstin ?? 'Unregistered'}`, `SAC 998314  Taxable ${(inv.taxable_paise ?? 0) / 100}`, `CGST ${(inv.cgst_paise ?? 0) / 100}  SGST ${(inv.sgst_paise ?? 0) / 100}  IGST ${(inv.igst_paise ?? 0) / 100}`, `Total ${(inv.total_paise ?? 0) / 100}`],
      'invoice.pdf_downloaded', 'invoices', inv.id ?? '');
    return reply(r);
  });
  route('get', '/evidence-packs/{id}/download', 'evidence:read', async ({ ctx, db, params, reply }) => {
    const p = findScoped(db.evidencePacks, ctx, params.id!);
    if (!p) return notFound();
    const r = await documentLink(db, ctx, 'evidence', `${p.tenant_id}/${p.site_id ? `${p.site_id}/` : ''}evidence_packs/${p.id}`, `evidence-pack-${p.id}.pdf`,
      ['EVIDENCE PACK - SEALED', p.title ?? '', `Manifest SHA-256 ${p.manifest_sha256 ?? ''}`, `Signature ${p.signature ?? ''}`, 'Chain of custody: evidence.seal'], 'evidence.downloaded', 'evidence_packs', p.id ?? '');
    return reply(r);
  });
  route('get', '/data-requests/{id}/certificate', 'data_request:read', async ({ ctx, db, params, reply }) => {
    const d = findScoped(db.dataRequests, ctx, params.id!);
    if (!d) return notFound();
    if (d.status !== 'completed' || !d.certificate_sha256) return problem(409, 'conflict', 'the request has no certificate yet', 'data_request.no_certificate');
    const r = await documentLink(db, ctx, 'exports', `${d.tenant_id}/data_requests/${d.id}`, `dpdp-certificate-${d.id}.pdf`,
      ['DPDP CERTIFICATE', `Request ${d.id}`, `Type ${d.request_type}`, `Certificate SHA-256 ${d.certificate_sha256}`], 'data_request.certificate_downloaded', 'data_requests', d.id ?? '');
    return reply(r);
  });
  route('post', '/cameras/{id}/reconnect', 'camera:manage', ({ ctx, db, params, reply }) => {
    const cam = findScoped(db.cameras, ctx, params.id!);
    if (!cam) return notFound();
    const last = db.reconnects[cam.id ?? ''] ?? 0;
    if (Date.now() - last < 30_000) return problem(429, 'rate_limited', 'this camera was reconnected moments ago; wait 30 seconds', 'reconnect_rate_limited');
    db.reconnects[cam.id ?? ''] = Date.now();
    audit(db, ctx, 'camera.reconnect', 'cameras', cam.id ?? null);
    return reply({ camera_id: cam.id ?? '', status: 'reconnecting', shard: (cam.channel ?? 0) % 2, requested_at: nowIso() }, 202);
  });
  route('get', '/assistant/conversations', ['assistant:use', 'conversation:read'], ({ ctx, db, query, reply }) => {
    const all = query.get('scope') === 'tenant';
    if (all && !ctx.perms.has('conversation:read')) return problem(403, 'forbidden', 'Missing permission conversation:read');
    if (!all && !ctx.perms.has('assistant:use')) return problem(403, 'forbidden', 'Missing permission assistant:use');
    const channel = query.get('channel');
    const items = newest(db.conversations.filter((c) => c.tenant_id === ctx.tenantId && (all || c.user_id === ctx.user.id) && (!channel || c.channel === channel)), 'last_message_at')
      .map(({ user_id, ...c }) => ({ ...c, user_id, own: user_id === ctx.user.id }));
    if (all) audit(db, ctx, 'conversation.list_viewed', 'conversations', null, { count: items.length });
    return reply({ items, tenant_id: ctx.tenantId ?? '' });
  });
  route('get', '/assistant/conversations/{id}/messages', ['assistant:use', 'conversation:read'], ({ ctx, db, params, reply }) => {
    const c = db.conversations.find((x) => x.id === params.id && x.tenant_id === ctx.tenantId);
    if (!c) return notFound();
    const own = c.user_id === ctx.user.id;
    if (!own && !ctx.perms.has('conversation:read')) return notFound();
    if (!own) audit(db, ctx, 'conversation.viewed', 'conversations', c.id);
    const items = db.chatMessages.filter((m) => m.conversation_id === c.id).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))).map(({ conversation_id: _c, tenant_id: _t, ...m }) => m);
    return reply({ conversation: { id: c.id, tenant_id: c.tenant_id, user_id: c.user_id, channel: c.channel, status: c.status, started_at: c.started_at, last_message_at: c.last_message_at, own }, items });
  });
  const myDealer = (ctx: Ctx) => ctx.user.dealer_id;
  const leadsFor = (db: MockDb, ctx: Ctx) => db.dealerLeads.filter((l) => !l.deleted_at && (ctx.platform || l.dealer_id === myDealer(ctx)));
  route('get', '/dealer-leads', 'dealer:read', ({ ctx, db, query, reply }) => reply({ items: newest(byQuery(leadsFor(db, ctx), query, ['status', 'dealer_id']), 'created_at') }));
  route('get', '/dealer-leads/{id}', 'dealer:read', ({ ctx, db, params, reply }) => {
    const l = leadsFor(db, ctx).find((x) => x.id === params.id);
    return l ? reply(l) : notFound();
  });
  route('post', '/dealer-leads', ['dealer:write', 'dealer:manage_tenants'], async ({ ctx, db, body, reply }) => {
    const b = await body();
    const dealerId = (b.dealer_id as string | undefined) ?? myDealer(ctx);
    if (!dealerId) return invalid('dealer_id is required');
    if (!ctx.platform && dealerId !== myDealer(ctx)) return problem(403, 'forbidden', 'missing permission dealer:write for dealer');
    if (typeof b.business_name !== 'string' || b.business_name.trim().length < 2) return invalid('business_name is required');
    if (!b.phone_e164 && !b.email) return invalid('a lead needs a phone number or an email');
    const lead: T.DealerLead = {
      id: nextId(db, 44), dealer_id: dealerId, business_name: b.business_name.trim(), contact_name: b.contact_name ?? null, phone_e164: b.phone_e164 ?? null, email: b.email ?? null, city: b.city ?? null,
      state_code: b.state_code ?? null, vertical: b.vertical ?? 'jewellery', est_sites: b.est_sites ?? null, est_cameras: b.est_cameras ?? null, status: b.status ?? 'new', source: b.source ?? 'other',
      notes: b.notes ?? null, lost_reason: b.lost_reason ?? null, next_follow_up_at: b.next_follow_up_at ?? null, converted_tenant_id: null, assigned_to: null, created_by: ctx.user.id,
      created_at: nowIso(), updated_at: nowIso(), deleted_at: null,
    };
    db.dealerLeads.push(lead);
    audit(db, ctx, 'dealer_lead.create', 'dealer_leads', lead.id ?? null);
    return reply(lead, 201);
  });
  route('patch', '/dealer-leads/{id}', ['dealer:write', 'dealer:manage_tenants'], async ({ ctx, db, params, body, reply }) => {
    const l = leadsFor(db, ctx).find((x) => x.id === params.id);
    if (!l) return notFound();
    const b = await body();
    const next = { ...l, ...b } as T.DealerLead;
    if (next.status === 'lost' && !next.lost_reason) return invalid('give a reason when marking a lead lost');
    if (!next.phone_e164 && !next.email) return invalid('a lead needs a phone number or an email');
    Object.assign(l, b, { updated_at: nowIso() });
    audit(db, ctx, 'dealer_lead.update', 'dealer_leads', l.id ?? null, { changed: Object.keys(b) });
    return reply(l);
  });
  route('delete', '/dealer-leads/{id}', ['dealer:write', 'dealer:manage_tenants'], ({ ctx, db, params, reply }) => {
    const l = leadsFor(db, ctx).find((x) => x.id === params.id);
    if (!l) return notFound();
    l.deleted_at = nowIso();
    audit(db, ctx, 'dealer_lead.delete', 'dealer_leads', l.id ?? null);
    return reply(undefined, 204);
  });
  route('post', '/admin/ai-providers/{provider}/test', 'ai_config:manage', async ({ ctx, db, params, body, reply }) => {
    if (!ctx.platform) return problem(403, 'forbidden', 'provider tests are restricted to WatchMAN staff');
    const provider = params.provider ?? '';
    if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(provider)) return invalid('invalid provider name');
    const b = await body();
    await delay(150);
    const down = provider === 'bedrock';
    audit(db, ctx, 'ai_provider.test', 'ai_providers', null, { provider, ok: !down });
    return reply({ provider, ok: !down, tested_at: nowIso(), round_trip_ms: 180, ...(b.capability ? { capability: b.capability as string } : {}), ...(down ? { error: 'auth failed: invalid credentials' } : { latency_ms: 142, model: 'default' }) });
  });
  route('post', '/invoices/{id}/payments', 'billing:manage', async ({ ctx, db, params, body, reply }) => {
    const inv = findScoped(db.invoices, ctx, params.id!);
    if (!inv) return notFound();
    if (!['issued', 'partially_paid', 'overdue'].includes(inv.status ?? '')) return problem(409, 'conflict', `payments can only be recorded against issued invoices (status ${inv.status})`, 'invoice.not_payable');
    const b = await body();
    const amount = asNumber(b.amount_paise) ?? 0;
    const ref = asString(b.reference).trim();
    if (!['cash', 'upi', 'neft', 'rtgs', 'cheque'].includes(asString(b.method)) || !ref || !/^[A-Za-z0-9 ./_#-]{1,100}$/.test(ref) || amount < 1 || !asString(b.paid_at)) return invalid('method, reference, amount_paise and paid_at are required');
    if (Date.parse(asString(b.paid_at)) > Date.now() + 5 * 60_000) return invalid('paid_at is in the future');
    const outstanding = (inv.total_paise ?? 0) - (inv.amount_paid_paise ?? 0);
    if (amount > outstanding) return invalid('amount exceeds the outstanding balance');
    const providerRef = `manual:${asString(b.method)}:${ref.toUpperCase()}`;
    if (db.payments.some((p) => p.provider_payment_id === providerRef)) return problem(409, 'conflict', 'a payment with this reference is already recorded', 'payment.duplicate_reference');
    const pay: T.Payment = { id: nextId(db, 45), tenant_id: inv.tenant_id, invoice_id: inv.id, subscription_id: inv.subscription_id ?? null, provider: 'manual', provider_payment_id: providerRef, method: asString(b.method), amount_paise: amount, refunded_paise: 0, status: 'captured', failure_reason: null, captured_at: asString(b.paid_at), created_at: nowIso(), updated_at: nowIso() };
    db.payments.push(pay);
    inv.amount_paid_paise = (inv.amount_paid_paise ?? 0) + amount;
    inv.status = inv.amount_paid_paise >= (inv.total_paise ?? 0) ? 'paid' : 'partially_paid';
    inv.updated_at = nowIso();
    audit(db, ctx, 'payment.manual_recorded', 'payments', pay.id ?? null, { invoice_id: inv.id, method: b.method, reference: ref, amount_paise: amount });
    return reply({ payment: pay, invoice: inv }, 201);
  });
  const STATUS_MAP: Record<string, string> = { active: 'active', suspended: 'paused', read_only: 'read_only', closed: 'cancelled' };
  route('patch', '/tenants/{id}/status', 'tenant:suspend', async ({ ctx, db, params, body, reply }) => {
    if (!ctx.platform) return problem(403, 'forbidden', 'tenant status changes are restricted to WatchMAN super admins');
    const t = db.tenants.find((x) => x.id === params.id);
    if (!t) return notFound();
    const b = await body();
    const next = STATUS_MAP[asString(b.status)];
    const reason = asString(b.reason).trim();
    if (!next || reason.length < 3 || reason.length > 1000) return invalid('status and a reason (3–1000 characters) are required');
    if (t.status === 'cancelled' && next !== 'active' && next !== 'cancelled') return problem(409, 'conflict', 'a closed tenant can only be reactivated', 'tenant.closed');
    const from = t.status;
    Object.assign(t, { status: next, status_override: next !== 'active', status_reason: reason, status_changed_at: nowIso(), status_changed_by: ctx.user.id, updated_at: nowIso() });
    if (next === 'paused') t.paused_since = nowIso();
    if (next === 'read_only') t.read_only_since = nowIso();
    if (next === 'active') Object.assign(t, { grace_until: null, read_only_since: null, paused_since: null });
    audit(db, ctx, 'tenant.status_changed', 'tenants', t.id ?? null, { from, to: next, reason });
    return reply(t);
  });
  const retentionView = (db: MockDb, ctx: Ctx, tenantId: string) => {
    const subs = db.subscriptions.filter((x) => x.tenant_id === tenantId && x.status !== 'cancelled' && x.status !== 'expired');
    const current = Math.max(30, ...subs.map((x) => x.retention_days ?? 30));
    const max = Math.max(0, ...subs.map((x) => Math.max(30, db.plans.find((p) => p.id === x.plan_id)?.retention_days ?? 30)));
    return { tenant_id: tenantId, retention_days: current, max_retention_days: max, options: [30, 90, 365].filter((d) => d <= max), subscriptions: subs.length, can_change: ctx.perms.has('tenant:write') && subs.length > 0 };
  };
  route('get', '/tenants/{id}/retention', ['retention:read', 'billing:read'], ({ ctx, db, params, reply }) => {
    if (!ctx.platform && params.id !== ctx.tenantId) return problem(403, 'forbidden', 'Missing permission retention:read');
    return reply(retentionView(db, ctx, params.id!));
  });
  route('put', '/tenants/{id}/retention', 'tenant:write', async ({ ctx, db, params, body, reply }) => {
    if (!ctx.platform && params.id !== ctx.tenantId) return problem(403, 'forbidden', 'Missing permission tenant:write');
    const b = await body();
    const want = asNumber(b.retention_days);
    const v = retentionView(db, ctx, params.id!);
    if (want !== 30 && want !== 90 && want !== 365) return invalid('retention_days must be 30, 90 or 365');
    if (!v.subscriptions) return problem(409, 'conflict', 'the tenant has no live subscription', 'retention.no_subscription');
    if (want > v.max_retention_days) return invalid(`the plan allows at most ${v.max_retention_days} days`);
    if (want < v.retention_days && b.confirm_data_loss !== true) return invalid('lowering retention deletes older footage; resend with confirm_data_loss=true');
    for (const x of db.subscriptions) if (x.tenant_id === params.id && x.status !== 'cancelled') x.retention_days = want;
    audit(db, ctx, 'tenant.retention_tier', 'tenants', params.id ?? null, { from: v.retention_days, to: want });
    return reply(retentionView(db, ctx, params.id!));
  });
  route('post', '/integration-runs/{id}/retry', 'integration:run', ({ ctx, db, params, reply }) => {
    const run = findScoped(db.integrationRuns, ctx, params.id!);
    if (!run) return notFound();
    if (!['failed', 'partial', 'cancelled'].includes(run.status ?? '')) return problem(409, 'conflict', `only failed or partial runs can be retried (status ${run.status})`, 'integration_run.not_retryable');
    if (!run.source_file_key) return problem(409, 'conflict', 'the source of this run was not retained; upload the file again', 'integration_run.no_source');
    const read = run.rows_read ?? 0;
    const rejected = Math.max(0, (run.rows_rejected ?? 0) - 1);
    const id = nextId(db, 38);
    db.integrationRuns.unshift({ id, tenant_id: run.tenant_id, integration_id: run.integration_id, status: rejected ? 'partial' : 'succeeded', trigger: 'manual', rows_read: read, rows_upserted: read - rejected, rows_rejected: rejected, errors: toJson([]), started_at: nowIso(), finished_at: nowIso(), created_at: nowIso(), source_file_key: run.source_file_key, retry_of: run.id });
    audit(db, ctx, 'integration.import', 'integrations', run.integration_id ?? null, { trigger: 'manual', retry_of: run.id });
    return reply({ run_id: id, rows_read: read, rows_upserted: read - rejected, rows_rejected: rejected, errors: [] }, 201);
  });
  route('get', '/admin/system/capacity', 'platform:ops', ({ reply }) =>
    reply({
      at: nowIso(), source: 'prometheus', status: 'ok',
      gpus: { status: 'ok', items: [
        { host: 'gpu-node-1', gpu: '0', model: 'NVIDIA L4', util_percent: 63.4, mem_used_mib: 14_336, mem_total_mib: 23_034, temp_c: 61 },
        { host: 'gpu-node-1', gpu: '1', model: 'NVIDIA L4', util_percent: 91.2, mem_used_mib: 20_480, mem_total_mib: 23_034, temp_c: 74 },
      ] },
      queues: { status: 'ok', items: [
        { stream: 'WM_EVENTS', consumer: 'gateway-events', pending: 12, ack_pending: 3 },
        { stream: 'WM_ALERTS', consumer: 'notifier-alerts', pending: 0, ack_pending: 1 },
      ] },
      dlq: { status: 'ok', messages: 2 },
    }));

  // Literal segments before `{param}` ones (e.g. /recorders/test before /recorders/{id}).
  registered.sort((a, b) => a.specificity - b.specificity);
  handlers.push(...registered.map((r) => r.handler));
  MOCK_ROUTES.splice(0, MOCK_ROUTES.length, ...registered.map(({ method, path }) => ({ method, path })));
  // Anything else under /api/v1 is a contract gap in the web app: fail loudly.
  handlers.push(http.all(`${PREFIX}/*`, ({ request }) => tagged(problem(404, 'no_mock_route', `No mock handler for ${request.method} ${new URL(request.url).pathname}`), 'none')));
  return handlers;
}

/** Every (method, contract path) the mock gateway implements — filled by createHandlers(). */
export const MOCK_ROUTES: MockRoute[] = [];

// Process-wide singleton DB for the mock BFF (dev / e2e). Tests create their own.
const store = globalThis as unknown as { __wmMockDb?: MockDb };
export function getMockDb(): MockDb {
  if (!store.__wmMockDb) store.__wmMockDb = createMockDb();
  return store.__wmMockDb;
}
export function resetMockDb(): void {
  store.__wmMockDb = createMockDb();
}
