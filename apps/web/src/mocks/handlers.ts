/* MSW request handlers emulating the gateway /api/v1 for mock mode and tests. */
import { http, HttpResponse, delay } from 'msw';
import type * as T from '@/lib/api/types';
import { permissionsForRoles, requiresMfa, viewAsPermissions, type Permission } from '@/lib/rbac/permissions';
import { createMockDb, RULE_DEFINITIONS, id as mkId, type MockDb } from './fixtures';

export const MOCK_HEADERS = {
  user: 'x-wm-mock-user',
  tenant: 'x-wm-tenant',
  viewAs: 'x-wm-view-as',
} as const;

const P = '*/api/v1';

function problem(status: number, title: string, detail?: string) {
  return HttpResponse.json({ type: 'about:blank', title, status, detail } satisfies T.Problem, {
    status,
    headers: { 'Content-Type': 'application/problem+json' },
  });
}

interface Ctx {
  me: T.Me;
  tenantId: string | null;
  perms: Set<string>;
  readOnly: boolean;
}

export function computeMe(db: MockDb, userId: string | null, tenantHeader: string | null, viewAs: string | null): T.Me | null {
  const user = db.users.find((u) => u.id === userId);
  if (!user) return null;
  const roles = [user.role];
  let perms: Permission[] = permissionsForRoles(roles);
  const tenants: T.TenantRef[] = user.tenant_id
    ? db.tenants.filter((t) => t.id === user.tenant_id).map((t) => ({ id: t.id, name: t.name, vertical: t.vertical }))
    : [];
  let active = tenants.find((t) => t.id === tenantHeader)?.id ?? tenants[0]?.id ?? null;
  let view: T.Me['view_as'] = null;
  if (viewAs && perms.includes('admin:impersonate')) {
    const t = db.tenants.find((x) => x.id === viewAs);
    if (t) {
      perms = viewAsPermissions(perms);
      view = { tenant_id: t.id, tenant_name: t.name, started_at: new Date(db.now).toISOString() };
      active = t.id;
      tenants.push({ id: t.id, name: t.name, vertical: t.vertical });
    }
  }
  return {
    user: { id: user.id, email: user.email, phone_last4: user.phone.slice(-4), full_name: user.full_name, locale: 'en' },
    memberships: [{ role: user.role, scope_type: user.tenant_id ? 'tenant' : user.dealer_id ? 'dealer' : 'global', scope_id: user.tenant_id ?? user.dealer_id, scope_name: tenants[0]?.name ?? null }],
    roles,
    permissions: perms,
    tenants,
    active_tenant_id: active,
    mfa_required: requiresMfa(roles),
    view_as: view,
  };
}

function ctxOf(db: MockDb, request: Request): Ctx | null {
  const me = computeMe(db, request.headers.get(MOCK_HEADERS.user), request.headers.get(MOCK_HEADERS.tenant), request.headers.get(MOCK_HEADERS.viewAs));
  if (!me) return null;
  return { me, tenantId: me.active_tenant_id, perms: new Set(me.permissions), readOnly: me.view_as !== null };
}

type Resolver = (args: { request: Request; params: Record<string, string | readonly string[] | undefined>; ctx: Ctx; db: MockDb }) => Response | Promise<Response>;

/** Wrap a resolver with authentication + permission checks (mirrors gateway RBAC). */
function guarded(getDb: () => MockDb, perm: Permission | Permission[] | null, fn: Resolver) {
  return async ({ request, params }: { request: Request; params: Record<string, string | readonly string[] | undefined> }) => {
    const db = getDb();
    const ctx = ctxOf(db, request);
    if (!ctx) return problem(401, 'unauthenticated');
    if (ctx.readOnly && request.method !== 'GET') return problem(403, 'read_only_impersonation', 'View-as sessions are read-only');
    const needed = perm === null ? [] : Array.isArray(perm) ? perm : [perm];
    if (needed.length && !needed.some((p) => ctx.perms.has(p))) return problem(403, 'forbidden', `Missing permission ${needed.join(' | ')}`);
    return fn({ request, params, ctx, db });
  };
}

const str = (v: string | readonly string[] | undefined) => (Array.isArray(v) ? v[0] : (v as string | undefined)) ?? '';

function audit(db: MockDb, ctx: Ctx, action: string, resource: string, resourceId: string | null, details: Record<string, unknown> = {}) {
  db.audit.unshift({
    id: mkId(20, ++db.seq), at: new Date().toISOString(), actor_name: ctx.me.user.full_name, actor_role: ctx.me.roles[0] ?? '',
    tenant_name: ctx.me.tenants.find((t) => t.id === ctx.tenantId)?.name ?? null, action, resource, resource_id: resourceId, ip: '127.0.0.1',
    via_impersonation: ctx.readOnly, details,
  });
}

function paginate<X>(items: X[], cursor: string | null, limit: number): T.Page<X> {
  const start = cursor ? Number.parseInt(cursor, 10) || 0 : 0;
  const slice = items.slice(start, start + limit);
  return { items: slice, next_cursor: start + limit < items.length ? String(start + limit) : null };
}

function snapshotSvg(cam: T.Camera | undefined): string {
  const t = new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false });
  const name = (cam?.name ?? 'Camera').replace(/[<>&"']/g, '');
  const dark = cam?.status === 'tampered' || cam?.status === 'offline';
  const seed = cam ? cam.channel : 1;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" width="640" height="360">
<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${dark ? '#111' : '#3b4a54'}"/><stop offset="1" stop-color="${dark ? '#000' : '#1d262c'}"/></linearGradient></defs>
<rect width="640" height="360" fill="url(#g)"/>
${dark ? '' : `<rect x="${60 + seed * 8}" y="200" width="520" height="90" fill="#6b5a3e" opacity="0.85"/>
<rect x="${120 + seed * 5}" y="210" width="120" height="40" rx="4" fill="#c9a227" opacity="0.9"/>
<circle cx="${300 + seed * 10}" cy="120" r="26" fill="#9aa5ad"/><rect x="${280 + seed * 10}" y="146" width="40" height="70" rx="10" fill="#9aa5ad"/>`}
<rect x="0" y="0" width="640" height="26" fill="#000" opacity="0.55"/>
<text x="10" y="18" font-family="monospace" font-size="14" fill="#e5e7eb">CH${String(seed).padStart(2, '0')} ${name}</text>
<text x="630" y="18" font-family="monospace" font-size="14" fill="#e5e7eb" text-anchor="end">${t} IST</text>
${dark ? '<text x="320" y="190" font-family="sans-serif" font-size="22" fill="#ef4444" text-anchor="middle">NO VIDEO</text>' : ''}
</svg>`;
}

const ASSISTANT_ANSWERS: { match: RegExp; en: string; ta: string }[] = [
  { match: /offline|இணைப்பில்|camera|கேமரா/i, en: 'Two cameras need attention: Mylapore "Back office" has been offline for 9 minutes and "Locker" reports a blocked view (tamper). All 6 cameras at T. Nagar are online.', ta: 'இரண்டு கேமராக்களுக்கு கவனம் தேவை: மயிலாப்பூர் "Back office" 9 நிமிடங்களாக இணைப்பில் இல்லை, "Locker" காட்சி மறைக்கப்பட்டுள்ளது. தி. நகரில் உள்ள 6 கேமராக்களும் இயங்குகின்றன.' },
  { match: /tray|தட்டு/i, en: 'Tray-out-too-long fired 4 times in the last 24 hours, all at Counter 2 (T. Nagar). Longest: 14 minutes. Event IDs are linked below.', ta: 'கடந்த 24 மணி நேரத்தில் "தட்டு நீண்ட நேரம் வெளியே" 4 முறை, அனைத்தும் கவுண்டர் 2-ல் (தி. நகர்). அதிகபட்சம்: 14 நிமிடங்கள்.' },
];

export function createHandlers(getDb: () => MockDb) {
  const g = (perm: Permission | Permission[] | null, fn: Resolver) => guarded(getDb, perm, fn);
  const tenantOnly = <X extends { tenant_id: string }>(xs: X[], ctx: Ctx) => xs.filter((x) => x.tenant_id === ctx.tenantId);

  return [
    http.get(`${P}/me`, g(null, ({ ctx }) => HttpResponse.json(ctx.me))),

    // ---- dashboard
    http.get(`${P}/dashboard`, g('dashboard:view', ({ ctx, db }) => {
      const cams = tenantOnly(db.cameras, ctx);
      const alerts = tenantOnly(db.alerts, ctx);
      const sites = tenantOnly(db.sites, ctx);
      const hours = Array.from({ length: 24 }, (_, i) => {
        const h = new Date(db.now - (23 - i) * 3_600_000);
        const count = alerts.filter((a) => Math.abs(new Date(a.created_at).getTime() - h.getTime()) < 1_800_000).length;
        return { hour: h.toISOString(), count };
      });
      const body: T.TenantDashboard = {
        cameras_total: cams.length, cameras_online: cams.filter((c) => c.status === 'online').length,
        alerts_open: alerts.filter((a) => a.status === 'open').length,
        alerts_today: alerts.filter((a) => db.now - new Date(a.created_at).getTime() < 86_400_000).length,
        false_alarm_rate_7d: 0.12, median_ack_s: 94, alerts_by_hour: hours,
        sites: sites.map((s) => ({ id: s.id, name: s.name, status: s.status, cameras_total: s.cameras_total, cameras_online: s.cameras_online })),
        emergency: db.emergency.filter((e) => new Date(e.expires_at).getTime() > Date.now()),
      };
      return HttpResponse.json(body);
    })),

    // ---- sites
    http.get(`${P}/sites`, g('sites:read', ({ ctx, db }) => HttpResponse.json(tenantOnly(db.sites, ctx)))),
    http.get(`${P}/sites/:id`, g('sites:read', ({ ctx, db, params }) => {
      const s = tenantOnly(db.sites, ctx).find((x) => x.id === str(params.id));
      return s ? HttpResponse.json(s) : problem(404, 'not_found');
    })),
    http.post(`${P}/sites`, g('sites:write', async ({ ctx, db, request }) => {
      const b = (await request.json()) as Pick<T.Site, 'name' | 'address' | 'city' | 'connection'>;
      if (!b.name?.trim()) return problem(422, 'validation_failed', 'name is required');
      const site: T.Site = { id: mkId(3, ++db.seq), tenant_id: ctx.tenantId!, name: b.name, address: b.address, city: b.city, connection: b.connection, timezone: 'Asia/Kolkata', status: 'offline', cameras_total: 0, cameras_online: 0, shadow_mode_until: new Date(Date.now() + 14 * 86_400_000).toISOString(), business_hours: { open: '10:00', close: '21:00', days: [1, 2, 3, 4, 5, 6] } };
      db.sites.push(site);
      audit(db, ctx, 'site.create', 'site', site.id);
      return HttpResponse.json(site, { status: 201 });
    })),

    // ---- cameras
    http.get(`${P}/cameras`, g('cameras:read', ({ ctx, db, request }) => {
      const u = new URL(request.url);
      let cams = tenantOnly(db.cameras, ctx);
      const site = u.searchParams.get('site_id');
      const status = u.searchParams.get('status');
      if (site) cams = cams.filter((c) => c.site_id === site);
      if (status) cams = cams.filter((c) => c.status === status);
      return HttpResponse.json(cams);
    })),
    http.get(`${P}/cameras/:id/snapshot.jpg`, g(['cameras:live', 'cameras:read'], ({ ctx, db, params }) => {
      const cam = tenantOnly(db.cameras, ctx).find((c) => c.id === str(params.id));
      if (!cam) return problem(404, 'not_found');
      return new HttpResponse(snapshotSvg(cam), { headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' } });
    })),
    http.get(`${P}/dvrs/preview/:channel`, g('cameras:write', ({ params }) =>
      new HttpResponse(snapshotSvg({ name: `Channel ${str(params.channel)}`, channel: Number(str(params.channel)), status: 'online' } as T.Camera), { headers: { 'Content-Type': 'image/svg+xml' } }))),
    http.get(`${P}/cameras/:id`, g('cameras:read', ({ ctx, db, params }) => {
      const cam = tenantOnly(db.cameras, ctx).find((c) => c.id === str(params.id));
      return cam ? HttpResponse.json(cam) : problem(404, 'not_found');
    })),
    http.patch(`${P}/cameras/:id`, g('cameras:write', async ({ ctx, db, params, request }) => {
      const cam = tenantOnly(db.cameras, ctx).find((c) => c.id === str(params.id));
      if (!cam) return problem(404, 'not_found');
      Object.assign(cam, (await request.json()) as Partial<T.Camera>);
      audit(db, ctx, 'camera.update', 'camera', cam.id);
      return HttpResponse.json(cam);
    })),
    http.post(`${P}/cameras/:id/reconnect`, g('cameras:write', ({ ctx, db, params }) => {
      audit(db, ctx, 'camera.reconnect', 'camera', str(params.id));
      return new HttpResponse(null, { status: 204 });
    })),
    http.post(`${P}/dvrs/test`, g('cameras:write', async ({ request }) => {
      const b = (await request.json()) as T.DvrTestRequest;
      await delay(300);
      if (b.password === 'wrong') return HttpResponse.json({ ok: false, latency_ms: 40, error_code: 'auth_failed', model: null } satisfies T.DvrTestResult);
      if (b.host.startsWith('192.0.2.')) return HttpResponse.json({ ok: false, latency_ms: null, error_code: 'unreachable', model: null } satisfies T.DvrTestResult);
      return HttpResponse.json({ ok: true, latency_ms: 38, error_code: null, model: b.vendor === 'hikvision' ? 'DS-7608NI' : 'XVR5108HS' } satisfies T.DvrTestResult);
    })),
    http.post(`${P}/dvrs/discover`, g('cameras:write', async () => {
      await delay(300);
      const chans: T.DiscoveredChannel[] = Array.from({ length: 4 }, (_, i) => ({ channel: i + 1, resolution: i === 0 ? '1920x1080' : '704x576', codec: i % 2 ? 'h265' : 'h264', snapshot_path: `/dvrs/preview/${i + 1}` }));
      return HttpResponse.json(chans);
    })),
    http.post(`${P}/dvrs`, g('cameras:write', async ({ ctx, db, request }) => {
      const b = (await request.json()) as T.DvrCreateRequest;
      const site = tenantOnly(db.sites, ctx).find((s) => s.id === b.site_id);
      if (!site) return problem(422, 'validation_failed', 'unknown site');
      const dvr: T.Dvr = { id: mkId(4, ++db.seq), site_id: site.id, vendor: b.vendor, host: b.host, port: b.port, channels: b.cameras.length, username_set: true };
      db.dvrs.push(dvr);
      const cams = b.cameras.map((c) => {
        const cid = mkId(5, ++db.seq);
        const cam: T.Camera = { id: cid, tenant_id: site.tenant_id, site_id: site.id, site_name: site.name, dvr_id: dvr.id, name: c.name, channel: c.channel, status: 'online', status_reason: null, last_frame_at: new Date().toISOString(), fps_in: 5, bitrate_kbps: 480, analysis_enabled: c.analysis_enabled, stream: 'sub', snapshot_path: `/cameras/${cid}/snapshot.jpg` };
        db.cameras.push(cam);
        return cam;
      });
      site.cameras_total += cams.length;
      site.cameras_online += cams.length;
      audit(db, ctx, 'dvr.create', 'dvr', dvr.id, { cameras: cams.length });
      return HttpResponse.json({ dvr, cameras: cams }, { status: 201 });
    })),

    // ---- zones (versioned)
    http.get(`${P}/cameras/:id/zones/versions`, g('zones:read', ({ db, params }) => {
      const hist = db.zoneHistory.get(str(params.id)) ?? [];
      return HttpResponse.json(hist.map((z) => ({ version: z.version, updated_at: z.updated_at, updated_by: z.updated_by, summary: `${z.zones.length} zone(s)` })).reverse());
    })),
    http.get(`${P}/cameras/:id/zones`, g('zones:read', ({ db, params }) => {
      const cid = str(params.id);
      return HttpResponse.json(db.zones.get(cid) ?? { camera_id: cid, version: 0, updated_at: new Date(db.now).toISOString(), updated_by: '', zones: [] });
    })),
    http.put(`${P}/cameras/:id/zones`, g('zones:write', async ({ ctx, db, params, request }) => {
      const cid = str(params.id);
      const b = (await request.json()) as { base_version: number; zones: T.Zone[] };
      const cur = db.zones.get(cid);
      if ((cur?.version ?? 0) !== b.base_version) return problem(409, 'version_conflict', 'Zones were changed by someone else. Reload and try again.');
      for (const z of b.zones) {
        if (z.polygon.length < 3 || z.polygon.some(([x, y]) => x < 0 || x > 1 || y < 0 || y > 1)) return problem(422, 'validation_failed', `Invalid polygon for ${z.name}`);
      }
      const next: T.ZoneSet = { camera_id: cid, version: (cur?.version ?? 0) + 1, updated_at: new Date().toISOString(), updated_by: ctx.me.user.full_name, zones: b.zones.map((z) => ({ ...z, camera_id: cid })) };
      db.zones.set(cid, next);
      db.zoneHistory.set(cid, [...(db.zoneHistory.get(cid) ?? []), next]);
      audit(db, ctx, 'zones.update', 'camera', cid, { version: next.version });
      return HttpResponse.json(next);
    })),
    http.post(`${P}/cameras/:id/zones/rollback`, g('zones:write', async ({ ctx, db, params, request }) => {
      const cid = str(params.id);
      const { version } = (await request.json()) as { version: number };
      const target = (db.zoneHistory.get(cid) ?? []).find((z) => z.version === version);
      if (!target) return problem(404, 'version_not_found');
      const cur = db.zones.get(cid);
      const next: T.ZoneSet = { ...target, version: (cur?.version ?? 0) + 1, updated_at: new Date().toISOString(), updated_by: ctx.me.user.full_name };
      db.zones.set(cid, next);
      db.zoneHistory.set(cid, [...(db.zoneHistory.get(cid) ?? []), next]);
      audit(db, ctx, 'zones.rollback', 'camera', cid, { to_version: version });
      return HttpResponse.json(next);
    })),

    // ---- rules
    http.get(`${P}/rule-definitions`, g('rules:read', () => HttpResponse.json(RULE_DEFINITIONS))),
    http.get(`${P}/rule-configs/:id/versions`, g('rules:read', ({ db, params }) => {
      const hist = db.ruleHistory.get(str(params.id)) ?? [];
      return HttpResponse.json(hist.map((r) => ({ version: r.version, updated_at: new Date(db.now - (3 - r.version) * 86_400_000).toISOString(), updated_by: 'Lakshmi Narayanan', summary: JSON.stringify(r.params) })).reverse());
    })),
    http.get(`${P}/rule-configs`, g('rules:read', ({ ctx, db, request }) => {
      const site = new URL(request.url).searchParams.get('site_id');
      const siteIds = new Set(tenantOnly(db.sites, ctx).map((s) => s.id));
      return HttpResponse.json(db.ruleConfigs.filter((r) => siteIds.has(r.site_id) && (!site || r.site_id === site)));
    })),
    http.post(`${P}/rule-configs`, g('rules:write', async ({ ctx, db, request }) => {
      const b = (await request.json()) as T.RuleConfig;
      if (!RULE_DEFINITIONS.some((d) => d.id === b.rule_id)) return problem(422, 'validation_failed', 'unknown rule');
      const rc: T.RuleConfig = { ...b, id: mkId(7, ++db.seq), version: 1 };
      db.ruleConfigs.push(rc);
      db.ruleHistory.set(rc.id, [rc]);
      audit(db, ctx, 'rule_config.create', 'rule_config', rc.id);
      return HttpResponse.json(rc, { status: 201 });
    })),
    http.put(`${P}/rule-configs/:id`, g('rules:write', async ({ ctx, db, params, request }) => {
      const b = (await request.json()) as T.RuleConfig & { base_version?: number };
      const idx = db.ruleConfigs.findIndex((r) => r.id === str(params.id));
      if (idx < 0) return problem(404, 'not_found');
      const cur = db.ruleConfigs[idx]!;
      if (b.base_version !== undefined && b.base_version !== cur.version) return problem(409, 'version_conflict');
      const next: T.RuleConfig = { ...cur, ...b, id: cur.id, version: cur.version + 1 };
      delete (next as Partial<typeof b>).base_version;
      db.ruleConfigs[idx] = next;
      db.ruleHistory.set(cur.id, [...(db.ruleHistory.get(cur.id) ?? []), next]);
      audit(db, ctx, 'rule_config.update', 'rule_config', cur.id, { version: next.version });
      return HttpResponse.json(next);
    })),
    http.post(`${P}/rule-configs/:id/rollback`, g('rules:write', async ({ ctx, db, params, request }) => {
      const { version } = (await request.json()) as { version: number };
      const idx = db.ruleConfigs.findIndex((r) => r.id === str(params.id));
      const target = (db.ruleHistory.get(str(params.id)) ?? []).find((r) => r.version === version);
      if (idx < 0 || !target) return problem(404, 'not_found');
      const next = { ...target, version: db.ruleConfigs[idx]!.version + 1 };
      db.ruleConfigs[idx] = next;
      db.ruleHistory.set(next.id, [...(db.ruleHistory.get(next.id) ?? []), next]);
      audit(db, ctx, 'rule_config.rollback', 'rule_config', next.id, { to_version: version });
      return HttpResponse.json(next);
    })),

    // ---- alerts
    http.get(`${P}/alerts/:id`, g('alerts:read', ({ ctx, db, params }) => {
      const a = tenantOnly(db.alerts, ctx).find((x) => x.id === str(params.id));
      return a ? HttpResponse.json(a) : problem(404, 'not_found');
    })),
    http.get(`${P}/alerts`, g('alerts:read', ({ ctx, db, request }) => {
      const u = new URL(request.url).searchParams;
      let xs = tenantOnly(db.alerts, ctx);
      const status = u.get('status');
      const sev = u.get('severity');
      const site = u.get('site_id');
      const q = u.get('q')?.toLowerCase();
      if (status) xs = xs.filter((a) => a.status === status);
      if (sev) xs = xs.filter((a) => a.severity === sev);
      if (site) xs = xs.filter((a) => a.site_id === site);
      if (q) xs = xs.filter((a) => `${a.title.en} ${a.title.ta} ${a.camera_name} ${a.site_name}`.toLowerCase().includes(q));
      xs = [...xs].sort((a, b) => b.created_at.localeCompare(a.created_at));
      return HttpResponse.json(paginate(xs, u.get('cursor'), Number(u.get('limit') ?? 20)));
    })),
    ...(['ack', 'false-alarm', 'real-incident', 'escalate'] as const).map((seg) =>
      http.post(`${P}/alerts/:id/${seg}`, g('alerts:ack', async ({ ctx, db, params, request }) => {
        const a = tenantOnly(db.alerts, ctx).find((x) => x.id === str(params.id));
        if (!a) return problem(404, 'not_found');
        const b = ((await request.json().catch(() => ({}))) ?? {}) as { note?: unknown };
        if (b.note !== undefined && (typeof b.note !== 'string' || b.note.length > 2000)) return problem(422, 'validation_failed', 'note must be a string ≤ 2000 chars');
        const action = ({ ack: 'ack', 'false-alarm': 'false_alarm', 'real-incident': 'real_incident', escalate: 'escalate' } as const)[seg];
        const map: Record<T.AckAction, T.AlertStatus> = { ack: 'acknowledged', false_alarm: 'false_alarm', real_incident: 'real_incident', escalate: 'escalated' };
        a.status = map[action];
        a.acks.push({ user_name: ctx.me.user.full_name, action, via: 'web', at: new Date().toISOString(), note: (b.note as string | undefined) ?? null });
        audit(db, ctx, `alert.${action}`, 'alert', a.id);
        return HttpResponse.json(a);
      })),
    ),
    http.post(`${P}/alerts/:id/evidence-pack`, g('evidence:export', ({ ctx, db, params }) => {
      audit(db, ctx, 'evidence_pack.create', 'alert', str(params.id));
      return HttpResponse.json({ path: `/evidence/${str(params.id)}.json`, sha256: 'b5d4045c3f466fa91fe2cc6abe79232a1a57cdf104f7a26e716e0a1e2789df78', expires_at: new Date(Date.now() + 3_600_000).toISOString() });
    })),
    http.get(`${P}/evidence/:file`, g('evidence:export', ({ ctx, db, params }) => {
      const alertId = str(params.file).replace(/\.json$/, '');
      const a = tenantOnly(db.alerts, ctx).find((x) => x.id === alertId);
      if (!a) return problem(404, 'not_found');
      const manifest = { alert_id: a.id, event_id: a.event_id, site: a.site_name, camera: a.camera_name, created_at: a.created_at, clip_sha256: a.clip_sha256, generated_by: ctx.me.user.full_name, signature: 'ed25519:mock-signature' };
      return new HttpResponse(JSON.stringify(manifest, null, 2), { headers: { 'Content-Type': 'application/json', 'Content-Disposition': `attachment; filename="evidence-${a.id}.json"` } });
    })),
    http.get(`${P}/clips/:file`, g('clips:view', () => problem(404, 'clip_not_in_buffer', 'Clip not available; showing snapshot (V10)'))),

    // ---- events
    http.get(`${P}/events`, g('events:read', ({ ctx, db, request }) => {
      const u = new URL(request.url).searchParams;
      let xs = tenantOnly(db.events, ctx);
      const q = u.get('q')?.toLowerCase();
      const plate = u.get('plate')?.toUpperCase().replace(/\s/g, '');
      const waybill = u.get('waybill');
      const sev = u.get('severity');
      const cam = u.get('camera_id');
      const site = u.get('site_id');
      const from = u.get('from');
      const to = u.get('to');
      if (q) xs = xs.filter((e) => `${e.caption?.en ?? ''} ${e.caption?.ta ?? ''} ${e.rule_id} ${e.camera_name}`.toLowerCase().includes(q));
      if (plate) xs = xs.filter((e) => String(e.attributes.plate ?? '').includes(plate));
      if (waybill) xs = xs.filter((e) => e.attributes.waybill === waybill);
      if (sev) xs = xs.filter((e) => e.severity === sev);
      if (cam) xs = xs.filter((e) => e.camera_id === cam);
      if (site) xs = xs.filter((e) => e.site_id === site);
      if (from) xs = xs.filter((e) => e.started_at >= new Date(from).toISOString());
      if (to) xs = xs.filter((e) => e.started_at <= new Date(to).toISOString());
      xs = [...xs].sort((a, b) => b.started_at.localeCompare(a.started_at));
      return HttpResponse.json(paginate(xs, u.get('cursor'), 25));
    })),

    // ---- assistant
    http.get(`${P}/assistant/messages`, g('assistant:use', ({ db }) => HttpResponse.json(db.assistant))),
    http.post(`${P}/assistant/query`, g('assistant:use', async ({ db, request }) => {
      const b = (await request.json()) as { text: string; locale: T.Locale };
      if (!b.text?.trim() || b.text.length > 2000) return problem(422, 'validation_failed');
      await delay(400);
      db.assistant.push({ id: mkId(15, ++db.seq), role: 'user', created_at: new Date().toISOString(), parts: [{ type: 'text', text: b.text }] });
      const hit = ASSISTANT_ANSWERS.find((a) => a.match.test(b.text));
      const text = hit ? hit[b.locale] : b.locale === 'ta' ? 'தேடிய காலத்தில் பொருந்தும் நிகழ்வுகள் எதுவும் இல்லை. வேறு நேரம் அல்லது கேமராவைக் குறிப்பிடவும்.' : 'I found no matching events for that period. Try naming a time range or camera.';
      const reply: T.AssistantMessage = { id: mkId(15, ++db.seq), role: 'assistant', created_at: new Date().toISOString(), parts: [{ type: 'text', text }, ...(hit ? [{ type: 'event_ref' as const, event_id: mkId(10, 1), caption: 'T. Nagar — Counter 2' }] : [])] };
      db.assistant.push(reply);
      return HttpResponse.json(reply);
    })),

    // ---- reports
    http.get(`${P}/reports/jewellery`, g('reports:read', ({ request }) => {
      const u = new URL(request.url).searchParams;
      const days = Array.from({ length: 7 }, (_, i) => new Date(Date.now() - (6 - i) * 86_400_000).toISOString().slice(0, 10));
      const r: T.JewelleryReport = {
        period: { from: u.get('from') ?? days[0]!, to: u.get('to') ?? days[6]! },
        footfall: days.map((d, i) => ({ day: d, in: 80 + ((i * 37) % 60), out: 76 + ((i * 31) % 58) })),
        conversion_pct: 31.4,
        conversion_by_counter: [{ counter: 'Counter 1 — Gold', sessions: 212, bills: 71 }, { counter: 'Counter 2 — Diamond', sessions: 96, bills: 22 }, { counter: 'Counter 3 — Silver', sessions: 140, bills: 58 }],
        staff: [{ name: 'Meena K', counter_minutes: 2310, phone_use_events: 2 }, { name: 'Suresh P', counter_minutes: 2105, phone_use_events: 6 }, { name: 'Anitha R', counter_minutes: 1980, phone_use_events: 0 }],
        attendance: days.slice(-3).flatMap((d) => [{ name: 'Meena K', date: d, in_at: '09:52', out_at: '21:04', source: 'face' as const }, { name: 'Suresh P', date: d, in_at: '10:07', out_at: '20:58', source: 'face' as const }, { name: 'Vignesh S', date: d, in_at: '09:30', out_at: null, source: 'manual' as const }]),
      };
      return HttpResponse.json(r);
    })),
    http.get(`${P}/reports/logistics`, g('reports:read', ({ request }) => {
      const u = new URL(request.url).searchParams;
      const now = Date.now();
      const r: T.LogisticsReport = {
        period: { from: u.get('from') ?? '', to: u.get('to') ?? '' },
        gate_log: [
          { plate: 'TN37CK4521', entry_at: new Date(now - 5.2 * 3_600_000).toISOString(), exit_at: null, expected: true, eway_bill: '331009876543' },
          { plate: 'TN38BZ9902', entry_at: new Date(now - 3 * 3_600_000).toISOString(), exit_at: new Date(now - 1.5 * 3_600_000).toISOString(), expected: true, eway_bill: '331009876544' },
          { plate: 'KA01AB1234', entry_at: new Date(now - 2 * 3_600_000).toISOString(), exit_at: null, expected: false, eway_bill: null },
        ],
        detention: [{ plate: 'TN37CK4521', hours: 5.2, threshold_h: 4 }],
        dock_turnaround: [{ dock: 'Dock 1', trucks: 9, avg_min: 46, idle_min: 35 }, { dock: 'Dock 2', trucks: 6, avg_min: 71, idle_min: 88 }],
      };
      return HttpResponse.json(r);
    })),
    http.get(`${P}/reports/claims`, g('reports:read', ({ request }) => {
      const wb = new URL(request.url).searchParams.get('waybill') ?? '';
      if (!/^[A-Za-z0-9-]{4,32}$/.test(wb)) return problem(422, 'validation_failed', 'invalid waybill');
      const now = Date.now();
      return HttpResponse.json({ waybill: wb, scans: [
        { at: new Date(now - 26 * 3_600_000).toISOString(), location: 'Inbound — Dock 1', camera_name: 'Dock 1', clip_path: `/clips/${wb}-in.mp4` },
        { at: new Date(now - 20 * 3_600_000).toISOString(), location: 'Outbound — Dock 2', camera_name: 'Dock 2', clip_path: `/clips/${wb}-out.mp4` },
      ] } satisfies T.ClaimEvidence);
    })),

    // ---- staff & consent (P10)
    http.get(`${P}/staff`, g('staff:read', ({ db }) => HttpResponse.json(db.staff))),
    http.post(`${P}/staff`, g('staff:write', async ({ ctx, db, request }) => {
      const b = (await request.json()) as { name: string; designation: string; phone?: string; site_id: string };
      const s: T.StaffMember = { id: mkId(12, ++db.seq), name: b.name, designation: b.designation, phone_last4: b.phone ? b.phone.slice(-4) : null, site_id: b.site_id, consent: { status: 'pending', granted_at: null, withdrawn_at: null, method: null }, face_enrolled: false, face_delete_due_at: null };
      db.staff.push(s);
      audit(db, ctx, 'staff.create', 'staff', s.id);
      return HttpResponse.json(s, { status: 201 });
    })),
    http.post(`${P}/staff/:id/consent`, g('consent:manage', async ({ ctx, db, params, request }) => {
      const s = db.staff.find((x) => x.id === str(params.id));
      if (!s) return problem(404, 'not_found');
      const b = (await request.json()) as { method: 'paper' | 'digital'; document_ref: string; confirmed: boolean };
      if (!b.confirmed || !b.document_ref) return problem(422, 'validation_failed', 'consent must be confirmed with a document reference');
      s.consent = { status: 'granted', granted_at: new Date().toISOString(), withdrawn_at: null, method: b.method };
      s.face_delete_due_at = null;
      audit(db, ctx, 'consent.grant', 'staff', s.id, { method: b.method });
      return HttpResponse.json(s);
    })),
    http.post(`${P}/staff/:id/consent/withdraw`, g('consent:manage', ({ ctx, db, params }) => {
      const s = db.staff.find((x) => x.id === str(params.id));
      if (!s) return problem(404, 'not_found');
      s.consent = { ...s.consent, status: 'withdrawn', withdrawn_at: new Date().toISOString() };
      s.face_delete_due_at = s.face_enrolled ? new Date(Date.now() + 24 * 3_600_000).toISOString() : null;
      audit(db, ctx, 'consent.withdraw', 'staff', s.id);
      return HttpResponse.json(s);
    })),

    // ---- integrations
    http.get(`${P}/integrations`, g('integrations:read', ({ db }) => HttpResponse.json(db.integrations))),
    http.post(`${P}/integrations/erp/csv`, g('integrations:write', async ({ ctx, db, request }) => {
      const form = await request.formData();
      const file = form.get('file');
      if (!(file instanceof Blob)) return problem(422, 'validation_failed', 'file is required');
      const text = await file.text();
      const rows = text.split(/\r?\n/).filter(Boolean);
      const errors = rows.slice(1).flatMap((r, i) => (r.split(',').length < 3 ? [{ row: i + 2, message: 'Expected at least 3 columns' }] : []));
      audit(db, ctx, 'integration.erp_csv.upload', 'integration', null, { rows: rows.length - 1 });
      return HttpResponse.json({ run_id: mkId(16, ++db.seq), accepted: Math.max(0, rows.length - 1 - errors.length), rejected: errors.length, errors } satisfies T.CsvImportResult);
    })),
    http.put(`${P}/integrations/eway-bill`, g('integrations:write', async ({ ctx, db, request }) => {
      const b = (await request.json()) as { enabled: boolean };
      const it = db.integrations.find((i) => i.kind === 'eway_bill')!;
      it.status = b.enabled ? 'connected' : 'disabled';
      audit(db, ctx, 'integration.eway_bill.update', 'integration', it.id);
      return HttpResponse.json(it);
    })),
    http.get(`${P}/api-keys`, g('api_keys:manage', ({ db }) => HttpResponse.json(db.apiKeys))),
    http.post(`${P}/api-keys`, g('api_keys:manage', async ({ ctx, db, request }) => {
      const b = (await request.json()) as { name: string; scopes: string[]; expires_in_days: number | null };
      const secretTail = Math.random().toString(36).slice(2, 14);
      const k: T.ApiKeyCreated = { id: mkId(17, ++db.seq), name: b.name, prefix: `wm_live_${secretTail.slice(0, 4)}`, scopes: b.scopes, created_at: new Date().toISOString(), expires_at: b.expires_in_days ? new Date(Date.now() + b.expires_in_days * 86_400_000).toISOString() : null, last_used_at: null, revoked: false, secret: `wm_live_${secretTail}${Math.random().toString(36).slice(2, 22)}` };
      const { secret: _secret, ...stored } = k;
      db.apiKeys.push(stored);
      audit(db, ctx, 'api_key.create', 'api_key', k.id);
      return HttpResponse.json(k, { status: 201 });
    })),
    http.delete(`${P}/api-keys/:id`, g('api_keys:manage', ({ ctx, db, params }) => {
      const k = db.apiKeys.find((x) => x.id === str(params.id));
      if (!k) return problem(404, 'not_found');
      k.revoked = true;
      audit(db, ctx, 'api_key.revoke', 'api_key', k.id);
      return new HttpResponse(null, { status: 204 });
    })),
    http.get(`${P}/webhooks`, g('webhooks:manage', ({ db }) => HttpResponse.json(db.webhooks))),
    http.post(`${P}/webhooks`, g('webhooks:manage', async ({ ctx, db, request }) => {
      const b = (await request.json()) as { url: string; events: string[] };
      if (!/^https:\/\//.test(b.url)) return problem(422, 'validation_failed', 'https URL required');
      const secret = `whsec_${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
      const w: T.Webhook = { id: mkId(18, ++db.seq), url: b.url, events: b.events, active: true, secret_last4: secret.slice(-4), last_delivery_status: null };
      db.webhooks.push(w);
      audit(db, ctx, 'webhook.create', 'webhook', w.id);
      return HttpResponse.json({ ...w, secret }, { status: 201 });
    })),
    http.delete(`${P}/webhooks/:id`, g('webhooks:manage', ({ ctx, db, params }) => {
      db.webhooks = db.webhooks.filter((w) => w.id !== str(params.id));
      audit(db, ctx, 'webhook.delete', 'webhook', str(params.id));
      return new HttpResponse(null, { status: 204 });
    })),

    // ---- notifications
    http.get(`${P}/notification-settings`, g('notifications:read', ({ db }) => HttpResponse.json(db.notifications))),
    http.put(`${P}/notification-settings`, g('notifications:write', async ({ ctx, db, request }) => {
      db.notifications = (await request.json()) as T.NotificationSettings;
      audit(db, ctx, 'notification_settings.update', 'tenant', ctx.tenantId);
      return HttpResponse.json(db.notifications);
    })),

    // ---- users & roles
    http.get(`${P}/users`, g('users:read', ({ db }) => HttpResponse.json(db.tenantUsers))),
    http.post(`${P}/users/invitations`, g('users:write', async ({ ctx, db, request }) => {
      const b = (await request.json()) as { full_name: string; email?: string; phone?: string; role_id: string; site_ids: string[] };
      if (db.tenantUsers.some((u) => b.email && u.email === b.email)) return problem(409, 'already_member', 'A user with this email already exists');
      const role = db.roles.find((r) => r.id === b.role_id);
      if (!role) return problem(422, 'validation_failed', 'unknown role');
      const u: T.TenantUser = { id: mkId(9, ++db.seq), full_name: b.full_name, email: b.email ?? null, phone_last4: b.phone?.slice(-4) ?? null, role_id: role.id, role_name: role.name, site_ids: b.site_ids, status: 'invited', mfa_enabled: false, last_seen_at: null };
      db.tenantUsers.push(u);
      audit(db, ctx, 'user.invite', 'user', u.id, { role: role.id });
      return HttpResponse.json(u, { status: 201 });
    })),
    http.patch(`${P}/users/:id`, g('users:write', async ({ ctx, db, params, request }) => {
      const u = db.tenantUsers.find((x) => x.id === str(params.id));
      if (!u) return problem(404, 'not_found');
      const b = (await request.json()) as { role_id?: string; status?: T.TenantUser['status'] };
      if (u.id === ctx.me.user.id && b.status === 'disabled') return problem(422, 'cannot_disable_self');
      if (b.role_id) {
        const role = db.roles.find((r) => r.id === b.role_id);
        if (!role) return problem(422, 'validation_failed', 'unknown role');
        u.role_id = role.id;
        u.role_name = role.name;
      }
      if (b.status) u.status = b.status;
      audit(db, ctx, 'user.update', 'user', u.id, b);
      return HttpResponse.json(u);
    })),
    http.get(`${P}/roles`, g('users:read', ({ db }) => HttpResponse.json(db.roles))),
    http.post(`${P}/roles`, g('roles:manage', async ({ ctx, db, request }) => {
      const b = (await request.json()) as { name: string; permissions: string[] };
      const r: T.Role = { id: mkId(13, ++db.seq), name: b.name, builtin: false, permissions: b.permissions.filter((p) => !p.startsWith('admin:')), users: 0 };
      db.roles.push(r);
      audit(db, ctx, 'role.create', 'role', r.id);
      return HttpResponse.json(r, { status: 201 });
    })),
    http.put(`${P}/roles/:id`, g('roles:manage', async ({ ctx, db, params, request }) => {
      const r = db.roles.find((x) => x.id === str(params.id));
      if (!r) return problem(404, 'not_found');
      if (r.builtin) return problem(422, 'builtin_role_immutable');
      const b = (await request.json()) as { name: string; permissions: string[] };
      r.name = b.name;
      r.permissions = b.permissions.filter((p) => !p.startsWith('admin:'));
      audit(db, ctx, 'role.update', 'role', r.id);
      return HttpResponse.json(r);
    })),
    http.delete(`${P}/roles/:id`, g('roles:manage', ({ ctx, db, params }) => {
      const r = db.roles.find((x) => x.id === str(params.id));
      if (!r) return problem(404, 'not_found');
      if (r.builtin || r.users > 0) return problem(409, 'role_in_use');
      db.roles = db.roles.filter((x) => x !== r);
      audit(db, ctx, 'role.delete', 'role', r.id);
      return new HttpResponse(null, { status: 204 });
    })),

    // ---- billing
    http.get(`${P}/billing/subscription`, g('billing:read', ({ db }) => HttpResponse.json(db.subscription))),
    http.patch(`${P}/billing/subscription`, g('billing:manage', async ({ ctx, db, request }) => {
      const b = (await request.json()) as { retention_days: number };
      if (![7, 30, 90].includes(b.retention_days)) return problem(422, 'validation_failed');
      db.subscription.retention_days = b.retention_days;
      audit(db, ctx, 'subscription.retention', 'tenant', ctx.tenantId, b);
      return HttpResponse.json(db.subscription);
    })),
    http.get(`${P}/billing/invoices/:file`, g('billing:read', ({ params }) =>
      new HttpResponse(`%PDF-1.4\n% mock invoice ${str(params.file)}\n`, { headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${str(params.file)}"` } }))),

    // ---- privacy (P09)
    http.get(`${P}/privacy/requests`, g('privacy:read', ({ db }) => HttpResponse.json(db.dataRequests))),
    http.post(`${P}/privacy/requests`, g('privacy:manage', async ({ ctx, db, request }) => {
      const b = (await request.json()) as { kind: 'export' | 'delete'; subject: string };
      const r: T.DataRequest = { id: mkId(19, ++db.seq), kind: b.kind, subject: b.subject, status: 'verifying', created_at: new Date().toISOString(), due_at: new Date(Date.now() + 30 * 86_400_000).toISOString(), certificate_path: null };
      db.dataRequests.unshift(r);
      audit(db, ctx, `privacy.${b.kind}_request`, 'data_request', r.id);
      return HttpResponse.json(r, { status: 201 });
    })),
    http.get(`${P}/privacy/retention`, g('privacy:read', ({ db }) => HttpResponse.json(db.retention))),
    http.put(`${P}/privacy/retention`, g('privacy:manage', async ({ ctx, db, request }) => {
      const b = (await request.json()) as Omit<T.RetentionPolicy, 'max_clips_days'>;
      if (b.clips_days > db.retention.max_clips_days) return problem(422, 'exceeds_plan', 'Clip retention exceeds your plan');
      db.retention = { ...db.retention, ...b };
      audit(db, ctx, 'retention.update', 'tenant', ctx.tenantId, b);
      return HttpResponse.json(db.retention);
    })),

    // ---- emergency
    http.get(`${P}/emergency`, g('emergency:read', ({ ctx, db }) =>
      HttpResponse.json(db.emergency.filter((e) => (e.scope.type === 'global' || e.scope.id === ctx.tenantId || tenantOnly(db.sites, ctx).some((s) => s.id === e.scope.id)) && new Date(e.expires_at).getTime() > Date.now())))),
    http.post(`${P}/emergency`, g(['emergency:trigger', 'admin:emergency'], async ({ ctx, db, request }) => {
      const b = (await request.json()) as T.EmergencyRequest;
      if (!b.reason || b.reason.trim().length < 5) return problem(422, 'validation_failed', 'reason is required');
      if (b.duration_min < 5 || b.duration_min > 24 * 60) return problem(422, 'validation_failed', 'duration out of range');
      if (b.scope_type === 'global' && !ctx.perms.has('admin:emergency')) return problem(403, 'forbidden');
      const scopeName = b.scope_type === 'global' ? 'All tenants' : b.scope_type === 'tenant' ? (db.tenants.find((t) => t.id === (b.scope_id ?? ctx.tenantId))?.name ?? '') : (db.sites.find((s) => s.id === b.scope_id)?.name ?? '');
      const e: T.EmergencyState = { id: mkId(28, ++db.seq), action: b.action, scope: { type: b.scope_type, id: b.scope_type === 'tenant' ? (b.scope_id ?? ctx.tenantId) : b.scope_id, name: scopeName }, reason: b.reason, actor_name: ctx.me.user.full_name, created_at: new Date().toISOString(), expires_at: new Date(Date.now() + b.duration_min * 60_000).toISOString() };
      db.emergency.unshift(e);
      audit(db, ctx, `emergency.${b.action}`, 'emergency', e.id, { reason: b.reason, duration_min: b.duration_min });
      return HttpResponse.json(e, { status: 201 });
    })),
    http.post(`${P}/emergency/:id/clear`, g(['emergency:trigger', 'admin:emergency'], async ({ ctx, db, params, request }) => {
      const b = (await request.json()) as { reason: string };
      const e = db.emergency.find((x) => x.id === str(params.id));
      if (!e) return problem(404, 'not_found');
      e.expires_at = new Date().toISOString();
      audit(db, ctx, `emergency.${e.action}.clear`, 'emergency', e.id, { reason: b.reason });
      return new HttpResponse(null, { status: 204 });
    })),

    // ---- audit
    http.get(`${P}/audit-logs`, g('audit:read', ({ ctx, db, request }) => {
      const u = new URL(request.url).searchParams;
      const tname = ctx.me.tenants.find((t) => t.id === ctx.tenantId)?.name;
      let xs = db.audit.filter((a) => a.tenant_name === tname);
      const q = u.get('q')?.toLowerCase();
      if (q) xs = xs.filter((a) => `${a.action} ${a.actor_name} ${a.resource}`.toLowerCase().includes(q));
      return HttpResponse.json(paginate(xs, u.get('cursor'), 50));
    })),

    // ---- super-admin
    http.get(`${P}/admin/overview`, g('admin:overview', ({ db }) => {
      const cams = db.tenants.reduce((s, t) => s + t.cameras, 0);
      const online = db.tenants.reduce((s, t) => s + t.cameras_online, 0);
      const body: T.AdminOverview = {
        tenants: db.tenants.length, tenants_active: db.tenants.filter((t) => t.status === 'active').length, sites: db.sites.length, cameras: cams,
        cameras_online_pct: Math.round((online / cams) * 1000) / 10,
        alerts_per_hour: Array.from({ length: 24 }, (_, i) => ({ hour: new Date(db.now - (23 - i) * 3_600_000).toISOString(), count: 4 + ((i * 7) % 11) })),
        slos: [
          { key: 'event_to_whatsapp_p95', target: '≤ 30 s', current: '22 s', ok: true },
          { key: 'stream_availability', target: '≥ 99.0%', current: '99.3%', ok: true },
          { key: 'api_availability', target: '99.9%', current: '99.95%', ok: true },
          { key: 'false_alerts_per_camera_day', target: '≤ 2', current: '1.4', ok: true },
          { key: 'assistant_p95', target: '≤ 15 s', current: '17 s', ok: false },
        ],
        ai_cost_today_paise: db.aiProviders.reduce((s, p) => s + p.cost_today_paise, 0), ai_cost_month_paise: 6_120_000, ai_budget_month_paise: 15_000_000,
        open_incidents: db.incidents.filter((i) => i.status !== 'resolved').length, dlq_depth: db.health.dlq.reduce((s, d) => s + d.count, 0),
      };
      return HttpResponse.json(body);
    })),
    http.get(`${P}/admin/tenants`, g('admin:tenants', ({ db, request }) => {
      const u = new URL(request.url).searchParams;
      const q = u.get('q')?.toLowerCase();
      const st = u.get('status');
      return HttpResponse.json(db.tenants.filter((t) => (!q || `${t.name} ${t.city}`.toLowerCase().includes(q)) && (!st || t.status === st)));
    })),
    http.post(`${P}/admin/tenants/:id/status`, g('admin:tenants', async ({ ctx, db, params, request }) => {
      const t = db.tenants.find((x) => x.id === str(params.id));
      if (!t) return problem(404, 'not_found');
      const b = (await request.json()) as { status: T.AdminTenant['status']; reason: string };
      t.status = b.status;
      audit(db, ctx, 'tenant.status', 'tenant', t.id, b);
      return HttpResponse.json(t);
    })),
    http.get(`${P}/admin/dealers`, g('admin:dealers', ({ db }) => HttpResponse.json(db.dealers))),
    http.post(`${P}/admin/dealers`, g('admin:dealers', async ({ ctx, db, request }) => {
      const b = (await request.json()) as { name: string; city: string; commission_pct: number };
      const d: T.Dealer = { id: mkId(2, ++db.seq), name: b.name, city: b.city, commission_pct: b.commission_pct, tenants: 0, status: 'active', contact_phone_last4: null };
      db.dealers.push(d);
      audit(db, ctx, 'dealer.create', 'dealer', d.id);
      return HttpResponse.json(d, { status: 201 });
    })),
    http.put(`${P}/admin/dealers/:id`, g('admin:dealers', async ({ ctx, db, params, request }) => {
      const d = db.dealers.find((x) => x.id === str(params.id));
      if (!d) return problem(404, 'not_found');
      Object.assign(d, (await request.json()) as Partial<T.Dealer>);
      audit(db, ctx, 'dealer.update', 'dealer', d.id);
      return HttpResponse.json(d);
    })),
    http.get(`${P}/admin/plans`, g('admin:plans', ({ db }) => HttpResponse.json(db.plans))),
    http.put(`${P}/admin/plans/:id`, g('admin:plans', async ({ ctx, db, params, request }) => {
      const idx = db.plans.findIndex((p) => p.id === str(params.id));
      if (idx < 0) return problem(404, 'not_found');
      db.plans[idx] = (await request.json()) as T.Plan;
      audit(db, ctx, 'plan.update', 'plan', str(params.id));
      return HttpResponse.json(db.plans[idx]);
    })),
    http.get(`${P}/admin/invoices`, g('admin:billing', ({ db, request }) => {
      const st = new URL(request.url).searchParams.get('status');
      return HttpResponse.json(db.invoices.filter((i) => !st || i.status === st));
    })),
    http.post(`${P}/admin/invoices/:id/mark-paid`, g('admin:billing', async ({ ctx, db, params, request }) => {
      const inv = db.invoices.find((i) => i.id === str(params.id));
      if (!inv) return problem(404, 'not_found');
      const b = (await request.json()) as { reference: string };
      inv.status = 'paid';
      audit(db, ctx, 'invoice.mark_paid', 'invoice', inv.id, b);
      return HttpResponse.json(inv);
    })),
    http.get(`${P}/admin/feature-flags`, g('admin:flags', ({ db }) => HttpResponse.json(db.flags))),
    http.patch(`${P}/admin/feature-flags/:key`, g('admin:flags', async ({ ctx, db, params, request }) => {
      const f = db.flags.find((x) => x.key === str(params.key));
      if (!f) return problem(404, 'not_found');
      Object.assign(f, (await request.json()) as Partial<T.FeatureFlag>, { updated_at: new Date().toISOString() });
      audit(db, ctx, 'feature_flag.update', 'feature_flag', f.key, { enabled: f.enabled, rollout_pct: f.rollout_pct });
      return HttpResponse.json(f);
    })),
    http.get(`${P}/admin/ai/providers`, g('admin:ai', ({ db }) => HttpResponse.json(db.aiProviders))),
    http.post(`${P}/admin/ai/providers/:id/test`, g('admin:ai', async ({ ctx, db, params }) => {
      const p = db.aiProviders.find((x) => x.id === str(params.id));
      if (!p) return problem(404, 'not_found');
      await delay(250);
      audit(db, ctx, 'ai_provider.test', 'ai_provider', p.id);
      const ok = p.status !== 'down' && p.status !== 'disabled';
      return HttpResponse.json({ provider_id: p.id, ok, latency_ms: ok ? (p.p95_ms ?? 1000) - 200 : 0, error: ok ? null : 'Provider disabled' } satisfies T.AiProviderTestResult);
    })),
    http.get(`${P}/admin/ai/policies`, g('admin:ai', ({ db }) => HttpResponse.json(db.aiPolicies))),
    http.put(`${P}/admin/ai/policies/:id`, g('admin:ai', async ({ ctx, db, params, request }) => {
      const pol = db.aiPolicies.find((x) => x.id === str(params.id));
      if (!pol) return problem(404, 'not_found');
      const b = (await request.json()) as Pick<T.AiPolicy, 'chain' | 'daily_budget_paise'>;
      if (!b.chain.length || b.chain.some((c) => !db.aiProviders.some((p) => p.id === c))) return problem(422, 'validation_failed', 'invalid provider chain');
      pol.chain = b.chain;
      pol.daily_budget_paise = b.daily_budget_paise;
      audit(db, ctx, 'ai_policy.update', 'ai_policy', pol.id, { chain: b.chain, budget: b.daily_budget_paise });
      return HttpResponse.json(pol);
    })),
    http.get(`${P}/admin/incidents`, g('admin:incidents', ({ db }) => HttpResponse.json(db.incidents))),
    http.post(`${P}/admin/incidents`, g('admin:incidents', async ({ ctx, db, request }) => {
      const b = (await request.json()) as { title: string; severity: T.Incident['severity'] };
      const inc: T.Incident = { id: mkId(22, ++db.seq), title: b.title, severity: b.severity, status: 'investigating', started_at: new Date().toISOString(), resolved_at: null, affected_tenants: 0, timeline: [{ at: new Date().toISOString(), author: ctx.me.user.full_name, note: 'Incident opened' }] };
      db.incidents.unshift(inc);
      audit(db, ctx, 'incident.create', 'incident', inc.id);
      return HttpResponse.json(inc, { status: 201 });
    })),
    http.patch(`${P}/admin/incidents/:id`, g('admin:incidents', async ({ ctx, db, params, request }) => {
      const inc = db.incidents.find((x) => x.id === str(params.id));
      if (!inc) return problem(404, 'not_found');
      const b = (await request.json()) as { status: T.Incident['status']; note: string };
      inc.status = b.status;
      if (b.status === 'resolved') inc.resolved_at = new Date().toISOString();
      inc.timeline.push({ at: new Date().toISOString(), author: ctx.me.user.full_name, note: b.note });
      audit(db, ctx, 'incident.update', 'incident', inc.id, { status: b.status });
      return HttpResponse.json(inc);
    })),
    http.get(`${P}/admin/support-tickets`, g('admin:support', ({ db, request }) => {
      const st = new URL(request.url).searchParams.get('status');
      return HttpResponse.json(db.tickets.filter((t) => !st || t.status === st));
    })),
    http.patch(`${P}/admin/support-tickets/:id`, g('admin:support', async ({ ctx, db, params, request }) => {
      const t = db.tickets.find((x) => x.id === str(params.id));
      if (!t) return problem(404, 'not_found');
      t.status = ((await request.json()) as { status: T.SupportTicket['status'] }).status;
      audit(db, ctx, 'ticket.update', 'ticket', t.id, { status: t.status });
      return HttpResponse.json(t);
    })),
    http.get(`${P}/admin/audit-logs`, g('admin:audit', ({ db, request }) => {
      const u = new URL(request.url).searchParams;
      const q = u.get('q')?.toLowerCase();
      const tenant = u.get('tenant')?.toLowerCase();
      const xs = db.audit.filter((a) => (!q || `${a.action} ${a.actor_name} ${a.resource}`.toLowerCase().includes(q)) && (!tenant || (a.tenant_name ?? '').toLowerCase().includes(tenant)));
      return HttpResponse.json(paginate(xs, u.get('cursor'), 50));
    })),
    http.get(`${P}/admin/system-health`, g('admin:health', ({ db }) => HttpResponse.json(db.health))),
    http.post(`${P}/admin/dlq/replay`, g('admin:health', async ({ ctx, db, request }) => {
      const b = (await request.json()) as { subject: string };
      const d = db.health.dlq.find((x) => x.subject === b.subject);
      if (!d) return problem(404, 'not_found');
      const n = d.count;
      d.count = 0;
      audit(db, ctx, 'dlq.replay', 'dlq', d.subject, { replayed: n });
      return HttpResponse.json({ replayed: n });
    })),
    http.get(`${P}/admin/maintenance-windows`, g('admin:maintenance', ({ db }) => HttpResponse.json(db.maintenance))),
    http.post(`${P}/admin/maintenance-windows`, g('admin:maintenance', async ({ ctx, db, request }) => {
      const b = (await request.json()) as { scope_type: 'global' | 'tenant' | 'site'; scope_id: string | null; starts_at: string; ends_at: string; reason: string; suppress_non_critical: boolean };
      if (new Date(b.ends_at) <= new Date(b.starts_at)) return problem(422, 'validation_failed', 'end must be after start');
      const name = b.scope_type === 'global' ? 'All tenants' : (db.tenants.find((t) => t.id === b.scope_id)?.name ?? db.sites.find((s) => s.id === b.scope_id)?.name ?? '');
      const m: T.MaintenanceWindow = { id: mkId(24, ++db.seq), scope: { type: b.scope_type, id: b.scope_id, name }, starts_at: b.starts_at, ends_at: b.ends_at, reason: b.reason, suppress_non_critical: b.suppress_non_critical };
      db.maintenance.push(m);
      audit(db, ctx, 'maintenance.create', 'maintenance_window', m.id);
      return HttpResponse.json(m, { status: 201 });
    })),
    http.delete(`${P}/admin/maintenance-windows/:id`, g('admin:maintenance', ({ ctx, db, params }) => {
      db.maintenance = db.maintenance.filter((m) => m.id !== str(params.id));
      audit(db, ctx, 'maintenance.delete', 'maintenance_window', str(params.id));
      return new HttpResponse(null, { status: 204 });
    })),
    http.get(`${P}/admin/emergency`, g('admin:emergency', ({ db }) => HttpResponse.json(db.emergency.filter((e) => new Date(e.expires_at).getTime() > Date.now())))),

    // ---- dealer
    http.get(`${P}/dealer/customers`, g('dealer:customers', ({ db }) => HttpResponse.json(db.dealerCustomers))),
    http.post(`${P}/dealer/customers`, g('dealer:onboard', async ({ ctx, db, request }) => {
      const b = (await request.json()) as T.OnboardCustomerRequest;
      if (!/^\+91[6-9]\d{9}$/.test(b.owner_phone)) return problem(422, 'validation_failed', 'owner_phone must be an Indian mobile in E.164');
      const c: T.DealerCustomer = { tenant_id: mkId(1, ++db.seq), name: b.business_name, vertical: b.vertical, city: b.city, cameras: b.cameras, status: 'shadow', mrr_paise: 0, onboarded_at: new Date().toISOString() };
      db.dealerCustomers.unshift(c);
      audit(db, ctx, 'dealer.onboard_customer', 'tenant', c.tenant_id);
      return HttpResponse.json(c, { status: 201 });
    })),
    http.get(`${P}/dealer/commissions`, g('dealer:commissions', ({ db }) => HttpResponse.json(db.commissions))),
    http.get(`${P}/dealer/leads`, g('dealer:leads', ({ db }) => HttpResponse.json(db.leads))),
    http.post(`${P}/dealer/leads`, g('dealer:leads', async ({ db, request }) => {
      const b = (await request.json()) as { name: string; city: string; vertical: T.Vertical; phone: string };
      const l: T.Lead = { id: mkId(26, ++db.seq), name: b.name, city: b.city, vertical: b.vertical, phone_last4: b.phone.slice(-4), stage: 'new', created_at: new Date().toISOString() };
      db.leads.unshift(l);
      return HttpResponse.json(l, { status: 201 });
    })),
    http.patch(`${P}/dealer/leads/:id`, g('dealer:leads', async ({ db, params, request }) => {
      const l = db.leads.find((x) => x.id === str(params.id));
      if (!l) return problem(404, 'not_found');
      l.stage = ((await request.json()) as { stage: T.Lead['stage'] }).stage;
      return HttpResponse.json(l);
    })),

    // ---- technician
    http.get(`${P}/technician/surveys`, g('tech:surveys', ({ db }) => HttpResponse.json(db.surveys))),
    http.get(`${P}/technician/surveys/:id`, g('tech:surveys', ({ db, params }) => {
      const s = db.surveys.find((x) => x.id === str(params.id));
      return s ? HttpResponse.json(s) : problem(404, 'not_found');
    })),
    http.patch(`${P}/technician/surveys/:id/items`, g('tech:checklist', async ({ db, params, request }) => {
      const s = db.surveys.find((x) => x.id === str(params.id));
      if (!s) return problem(404, 'not_found');
      const b = (await request.json()) as { list: 'checklist' | 'install_steps'; item_id: string; done: boolean; note?: string | null };
      const item = s[b.list].find((i) => i.id === b.item_id);
      if (!item) return problem(404, 'not_found');
      item.done = b.done;
      if (b.note !== undefined) item.note = b.note;
      if (s.status === 'scheduled') s.status = 'in_progress';
      return HttpResponse.json(s);
    })),
    http.post(`${P}/technician/surveys/:id/results`, g('tech:upload', async ({ ctx, db, params, request }) => {
      const s = db.surveys.find((x) => x.id === str(params.id));
      if (!s) return problem(404, 'not_found');
      const b = (await request.json()) as T.SurveyResultInput;
      s.results = { ...b, uploaded_at: new Date().toISOString() };
      s.status = 'completed';
      audit(db, ctx, 'survey.results', 'survey', s.id);
      return HttpResponse.json(s);
    })),

    // ---- fallthrough
    http.all(`${P}/*`, () => problem(404, 'not_found', 'No mock handler for this route')),
  ];
}

// Process-wide singleton DB for the mock BFF (dev / e2e). Tests create their own.
const store = globalThis as unknown as { __wmMockDb?: MockDb };
export function getMockDb(): MockDb {
  if (!store.__wmMockDb) store.__wmMockDb = createMockDb();
  return store.__wmMockDb;
}
export function resetMockDb(): void {
  store.__wmMockDb = createMockDb();
}
