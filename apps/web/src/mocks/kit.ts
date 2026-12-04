/**
 * Shared toolkit of the MSW mock gateway (src/mocks): principal / authorization helpers that mirror the
 * gateway, row scoping, problem+json, pagination, audit, plus the typed route definition used by the
 * core handlers (./handlers.ts) and by every UI v2 area file (./areas/<area>.ts).
 *
 * Area files never register MSW handlers themselves: they export `RouteDef[]` built with `mockRoute()`,
 * and `createHandlers()` registers them through the same machinery (auth, view-as read-only, permission,
 * tenant-conflict checks, contract route tag), so src/mocks/contract.test.ts validates them against
 * contracts/openapi.yaml exactly like the core handlers.
 */
import { http, HttpResponse } from 'msw';
import type * as T from '@/lib/api/types';
import type { BodyOf, Method, ResponseOf, RoutesWith } from '@/lib/api/types';
import { asRecord, toJson } from '@/lib/api/json';
import { adaptGatewayMe } from '@/lib/rbac/gateway-adapter';
import { gatewayPermissionsForRole, id as mkId, type MockDb, type MockImpersonation, type MockUser } from './fixtures';

export const MOCK_HEADERS = {
  /** Mock stand-in for the Supabase JWT subject (the BFF sets it from the mock session cookie). */
  user: 'x-wm-mock-user',
  tenant: 'x-wm-tenant-id',
  viewAs: 'x-wm-view-as',
} as const;

export const PREFIX = '*/api/v1';
export const PLATFORM_ROLES = new Set(['super_admin', 'support_agent', 'ops_engineer']);

export function problem(status: number, title: string, detail?: string, code?: string) {
  return HttpResponse.json(
    { type: status === 422 ? 'https://watchman.in/problems/validation' : 'about:blank', title, status, ...(detail ? { detail } : {}), ...(code ? { code } : {}) },
    { status, headers: { 'Content-Type': 'application/problem+json' } },
  );
}

// ---------------------------------------------------------------------------
// Principal (GET /me) — the same computation backs request authorization
// ---------------------------------------------------------------------------
export function rolePermissions(db: MockDb, roleKey: string, tenantId: string | null): string[] {
  const custom = db.roles.find((r) => r.key === roleKey && (r.tenant_id === tenantId || r.tenant_id === null));
  if (custom?.permissions) return custom.permissions;
  return gatewayPermissionsForRole(roleKey as Parameters<typeof gatewayPermissionsForRole>[0]);
}

export function activeImpersonation(db: MockDb, token: string | null): MockImpersonation | null {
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
    return [{ id: tid, tenant_id: tid, name: t.name ?? '', slug: t.slug ?? null, status: t.status ?? 'active', vertical: t.vertical ?? 'jewellery', roles: [...new Set(tg.map((g) => g.role))], permissions: [...new Set(tg.flatMap((g) => g.permissions))].sort(), ...billingOf(db, t) }];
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
    ...(active ? shellStateOf(db, active, tenants.find((t) => t.id === active)?.billing_state) : {}),
  };
}

/**
 * Non-payment state of a tenant, as the gateway reports it on GET /me: an explicit tenant status (grace / read_only /
 * paused, set by dunning or an admin), else a past-due subscription still inside its grace period.
 */
export function billingOf(db: MockDb, t: T.Tenant): Pick<T.GatewayMe['tenants'][number], 'billing_state' | 'grace_until' | 'read_only_since' | 'paused_since'> {
  const sub = db.subscriptions.find((x) => x.tenant_id === t.id);
  const status = t.status ?? 'active';
  const state = status === 'grace' || status === 'read_only' || status === 'paused'
    ? status
    : sub?.status === 'past_due' && sub.grace_until && Date.parse(sub.grace_until) > Date.now() ? 'grace' : 'active';
  return { billing_state: state, grace_until: t.grace_until ?? sub?.grace_until ?? null, read_only_since: t.read_only_since ?? null, paused_since: t.paused_since ?? null };
}

/** Shell banners on GET /me: billing state, maintenance windows and emergencies active now for the tenant. */
function shellStateOf(db: MockDb, tenantId: string, billing: T.GatewayMe['billing_state']): Pick<T.GatewayMe, 'billing_state' | 'active_maintenance' | 'active_emergencies'> {
  const now = Date.now();
  const maintenance = db.maintenance
    .filter((w) => !w.cancelled_at && (!w.tenant_id || w.tenant_id === tenantId) && Date.parse(w.starts_at ?? '') <= now && Date.parse(w.ends_at ?? '') > now)
    .map((w) => ({ id: w.id ?? '', tenant_id: w.tenant_id ?? tenantId, site_id: w.site_id ?? null, camera_id: w.camera_id ?? null, scope: w.camera_id ? 'camera' : w.site_id ? 'site' : w.tenant_id ? 'tenant' : 'platform', starts_at: w.starts_at ?? '', ends_at: w.ends_at ?? '', ...(w.reason ? { reason: w.reason } : {}) }));
  const emergencies = db.emergencies
    .filter((e) => e.tenant_id === tenantId && (e.status === 'active' || e.status === 'calling'))
    .map((e) => ({ id: e.id ?? '', tenant_id: e.tenant_id ?? tenantId, action: e.action ?? 'panic', scope: e.scope?.type ?? 'tenant', site_id: e.scope?.site_id ?? null, camera_id: null, is_drill: false, started_at: e.started_at ?? e.created_at ?? '', expires_at: e.expires_at ?? null }));
  return { billing_state: billing ?? 'active', active_maintenance: maintenance, active_emergencies: emergencies };
}

/** Web `Me` for a mock user — the same adapter as real mode (src/lib/rbac/gateway-adapter.ts). */
export function computeMe(db: MockDb, userId: string | null, tenantId: string | null, viewAsToken: string | null): T.Me | null {
  const raw = gatewayMeFor(db, userId, tenantId, viewAsToken);
  return raw ? adaptGatewayMe(raw, { tenantId }) : null;
}

export interface Ctx {
  actor: MockUser;
  user: MockUser;
  me: T.GatewayMe;
  tenantId: string | null;
  perms: Set<string>;
  readOnly: boolean;
  platform: boolean;
}

export function ctxOf(db: MockDb, request: Request): Ctx | null {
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

export interface Args<R extends RoutesWith<M>, M extends Method> {
  request: Request;
  params: Record<string, string>;
  query: URLSearchParams;
  ctx: Ctx;
  db: MockDb;
  /** JSON body (typed from the contract; validated by the resolver). */
  body: () => Promise<Partial<BodyOf<R, M>> & Record<string, unknown>>;
  reply: (data: ResponseOf<R, M>, status?: number) => Response;
}

export type Perm = string | string[] | null;

export function audit(db: MockDb, ctx: Ctx, action: string, resourceType: string, resourceId: string | null, details: Record<string, unknown> = {}) {
  db.audit.unshift({
    id: mkId(20, ++db.seq), tenant_id: ctx.tenantId, occurred_at: new Date().toISOString(), actor_id: ctx.actor.id, actor_type: 'user', action, resource_type: resourceType,
    resource_id: resourceId, actor_ip: '127.0.0.1', details: toJson({ ...details, ...(ctx.readOnly ? { impersonated_by: ctx.actor.id } : {}) }),
  });
}

export function paginate<X>(items: X[], query: URLSearchParams, defaultLimit = 50): T.Page<X> {
  const start = Number.parseInt(query.get('cursor') ?? '0', 10) || 0;
  const limit = Math.min(Math.max(Number.parseInt(query.get('limit') ?? String(defaultLimit), 10) || defaultLimit, 1), 500);
  const slice = items.slice(start, start + limit);
  return start + limit < items.length ? { items: slice, next_cursor: String(start + limit) } : { items: slice };
}

/** Response header naming the contract route that produced a mocked response (used by the contract tests). */
export const MOCK_ROUTE_HEADER = 'x-wm-mock-route';
export function tagged(res: Response, route: string): Response {
  res.headers.set(MOCK_ROUTE_HEADER, route);
  return res;
}

export const nowIso = () => new Date().toISOString();
export const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

export function snapshotSvg(cam: T.Camera | undefined, label?: string): string {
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


// ---------------------------------------------------------------------------
// Route definitions (core handlers + area files)
// ---------------------------------------------------------------------------
/** A mock gateway route, typed against the contract (path ∈ spec paths for `method`; reply() typed by the response schema). */
export interface RouteDef {
  method: Method;
  path: string;
  perm: Perm;
  /** Area that owns the definition ('core' for ./handlers.ts). */
  area: string;
  /** Set on an area definition that deliberately replaces a core handler for the same method + path. */
  override?: boolean;
  fn: (a: Args<never, never>) => Response | Promise<Response>;
}

/**
 * Defines a typed mock route. Use in area files:
 *
 *   export const handlers: RouteDef[] = [
 *     mockRoute('get', '/analytics/footfall', 'report:read', ({ ctx, db, query, reply }) => reply({ ... })),
 *   ];
 */
export function mockRoute<M extends Method, R extends RoutesWith<M>>(
  method: M,
  path: R,
  perm: Perm,
  fn: (a: Args<R, M>) => Response | Promise<Response>,
  opts: { override?: boolean } = {},
): RouteDef {
  return { method, path, perm, area: '', fn: fn as unknown as RouteDef['fn'], ...(opts.override ? { override: true } : {}) };
}

/** Number of `{param}` segments: literal routes (e.g. /recorders/test) must be registered before /recorders/{id}. */
export const specificity = (path: string) => (path.match(/\{/g) ?? []).length;

/** Builds the MSW handler for a route definition (auth → view-as read-only → permission → tenant conflict → fn). */
export function buildHandler(def: RouteDef, getDb: () => MockDb) {
  const { method, path, perm } = def;
  const pattern = `${PREFIX}${path.replace(/\{([^}]+)\}/g, ':$1')}`;
  const route = `${method} ${path}`;
  return http[method](pattern, async ({ request, params }) => {
    const db = getDb();
    const ctx = ctxOf(db, request);
    if (!ctx) return tagged(problem(401, 'unauthenticated'), route);
    if (ctx.readOnly && method !== 'get') return tagged(problem(403, 'read_only_impersonation', 'View-as sessions are read-only', 'impersonation.read_only'), route);
    const needed = perm === null ? [] : Array.isArray(perm) ? perm : [perm];
    if (needed.length && !needed.some((p) => ctx.perms.has(p))) return tagged(problem(403, 'forbidden', `Missing permission ${needed.join(' | ')}`), route);
    const query = new URL(request.url).searchParams;
    const tq = query.get('tenant_id');
    if (tq && ctx.tenantId && !ctx.platform && tq !== ctx.tenantId) return tagged(problem(422, 'tenant_conflict', 'tenant_id conflicts with X-WM-Tenant-Id'), route);
    const p: Record<string, string> = {};
    for (const [k, v] of Object.entries(params)) p[k] = Array.isArray(v) ? String(v[0] ?? '') : String(v ?? '');
    const res = await def.fn({
      request, params: p, query, ctx, db,
      body: async () => asRecord(await request.clone().json().catch(() => ({}))),
      reply: (data: unknown, status = 200) => (status === 204 ? new HttpResponse(null, { status }) : HttpResponse.json(data as object, { status })),
    } as unknown as Args<never, never>);
    return tagged(res, route);
  });
}

// ---------------------------------------------------------------------------
// Row helpers
// ---------------------------------------------------------------------------
/** Rows of the active tenant (platform staff may pass ?tenant_id= or see all on platform lists). */
export const scope = <X extends { tenant_id?: string | null }>(rows: X[], ctx: Ctx, query?: URLSearchParams, platformAll = false): X[] => {
  const tq = query?.get('tenant_id');
  if (ctx.platform && !ctx.readOnly) return tq ? rows.filter((r) => r.tenant_id === tq) : platformAll ? rows : rows.filter((r) => !ctx.tenantId || r.tenant_id === ctx.tenantId);
  return rows.filter((r) => r.tenant_id === ctx.tenantId);
};
export const byQuery = <X extends Record<string, unknown>>(rows: X[], query: URLSearchParams, keys: string[]) =>
  rows.filter((r) => keys.every((k) => {
    const v = query.get(k);
    if (v === null || v === '') return true;
    const field = r[k];
    if (Array.isArray(field)) return field.includes(v);
    return String(field) === v;
  }));
export const newest = <X extends Record<string, unknown>>(rows: X[], key: string) => [...rows].sort((a, b) => String(b[key] ?? '').localeCompare(String(a[key] ?? '')));
export const notFound = () => problem(404, 'not_found');
export const invalid = (detail: string) => problem(422, 'validation_failed', detail, 'validation');
export const nextId = (db: MockDb, group: number) => mkId(group, ++db.seq);
export const findScoped = <X extends { id?: string | null; tenant_id?: string | null }>(rows: X[], ctx: Ctx, rid: string) => scope(rows, ctx, undefined, true).find((r) => r.id === rid);
export const recordVersion = (db: MockDb, ctx: Ctx, entityType: string, row: { id?: string | null; site_id?: string | null }, op: string) => {
  db.configVersions.push({ id: ++db.seq, tenant_id: ctx.tenantId, site_id: row.site_id ?? null, entity_type: entityType, entity_id: row.id ?? null, operation: op, changed_by: ctx.user.id, created_at: nowIso(), snapshot: toJson(structuredClone(row)) });
};

