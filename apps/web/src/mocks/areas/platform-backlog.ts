/**
 * Mocks of the competitor-backlog contract additions (docs/research/07-backlog.json; BL-xx ids in
 * docs/ui-rebuild/SCREENS.md): evidence escrow, recorder health, suppressions & snoozes, incident threads,
 * checklists, certificates, privacy kit, prompt rules, deterrence, appearance search, billing exceptions,
 * image quality, bandwidth, patrol, logistics proof, analytics, live shares, robbery mode, synopsis,
 * watch-list, crime network, operator console, access events, edge boxes, placement and SSO.
 * The gateway answers these with 501 until implemented. Owned by the orchestrator; area builders refine
 * behaviour in their own area file with `{ override: true }`.
 */
import type * as T from '@/lib/api/types';
import type { ResponseOf } from '@/lib/api/types';
import { asArray, asNumber, asRecord, asString } from '@/lib/api/json';
import type { MockDb } from '../fixtures';
import { audit, findScoped, invalid, isUuid, mockRoute, notFound, nowIso, paginate, problem, type Ctx, type RouteDef } from '../kit';
import { areaStore } from './store';
import { isDealer, jobSites, linkedTenants } from './dealer-tech';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (ms: number) => new Date(ms).toISOString();
const isoDate = (ms: number) => new Date(ms + 330 * 60_000).toISOString().slice(0, 10);
/** Deterministic id in the platform-backlog group (8071). */
const bid = (kind: number, n: number) => `00000000-0000-4000-8071-${String(kind * 100_000 + n).padStart(12, '0')}`;
const hash = (s: string) => {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
};
/** Token in a live share URL (the public /share/{token} page opens it via /public/live-shares/{token}/session). */
export const liveShareToken = (id: string) => sha(id).slice(0, 24);
const sha = (s: string) => Array.from({ length: 8 }, (_, i) => hash(`${s}:${i}`).toString(16).padStart(8, '0')).join('');
const rnd = (seed: string, min: number, max: number) => min + (hash(seed) % 10_000) / 10_000 * (max - min);
const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
const svg = (label: string) =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><rect width="320" height="180" fill="#27313a"/><text x="160" y="95" font-family="sans-serif" font-size="14" fill="#e5e7eb" text-anchor="middle">${label.replace(/[<>&"']/g, '')}</text></svg>`)}`;

type Res<P extends T.Route, M extends T.Method> = ResponseOf<P, M>;
type Suppression = Res<'/suppressions', 'post'>;
type Thread = Res<'/alert-threads/{id}', 'get'>;
type LiveShare = Res<'/live-shares', 'post'>;
type Drill = Res<'/emergency/drills', 'post'>;
type WatchEntry = Res<'/watchlist', 'post'>;
type CrimeAlert = Res<'/crime-alerts', 'post'>;
type Exception = Res<'/billing-exceptions/{id}', 'get'>;
type Certificate = Res<'/certificates', 'post'>;
type OperatorItem = Res<'/admin/operator/queue/{id}/disposition', 'post'>;

/** Mutable state of the backlog mocks. */
export function backlogStore(db: MockDb) {
  return areaStore(db, 'platform-backlog', () => ({
    suppressions: null as Suppression[] | null,
    cancelledSnoozes: [] as string[],
    threadAcks: {} as Record<string, { at: string; by: string }>,
    escrowConfig: {} as Record<string, Res<'/sites/{id}/escrow-config', 'get'>>,
    checklists: {} as Record<string, Res<'/sites/{id}/checklists', 'get'>>,
    masks: {} as Record<string, Res<'/cameras/{id}/privacy-masks', 'get'>>,
    bandwidth: {} as Record<string, { mode: 'normal' | 'saver' | 'event_only'; month_cap_gb: number | null; cap_alert_pct: number; auto_step_down: boolean }>,
    patrol: {} as Record<string, Res<'/sites/{id}/patrol-config', 'get'>>,
    exceptions: {} as Record<string, Partial<Exception>>,
    exceptionRules: {} as Record<string, Res<'/billing-exception-rules', 'get'>>,
    packing: {} as Record<string, Res<'/packing-stations', 'get'>>,
    certificates: [] as Certificate[],
    shares: [] as LiveShare[],
    drills: [] as Drill[],
    emergencyConfig: {} as Record<string, Res<'/emergency/config', 'get'>>,
    watchlist: [] as WatchEntry[],
    crime: null as CrimeAlert[] | null,
    operator: {} as Record<string, Partial<OperatorItem>>,
    sso: {} as Record<string, Res<'/sso/config', 'get'>>,
    shipmentShares: {} as Record<string, Res<'/shipments/{id}', 'get'>['shares']>,
    armState: {} as Record<string, Res<'/sites/{id}/arm-state', 'get'>>,
  }));
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------
/** Active tenant: the caller's, or ?tenant_id= / the first tenant for platform staff. */
const tenantOf = (db: MockDb, ctx: Ctx, query?: URLSearchParams) => (ctx.platform && !ctx.readOnly ? query?.get('tenant_id') || ctx.tenantId || db.tenants[0]?.id || '' : ctx.tenantId ?? '');
/** IST night hours (21:00–09:30) count as armed when a site follows its schedule. */
const scheduleArmed = () => {
  const ist = new Date(Date.now() + 330 * 60_000);
  const m = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return m >= 21 * 60 || m < 9 * 60 + 30;
};
const armStateOf = (db: MockDb, site: T.Site): Res<'/sites/{id}/arm-state', 'get'> =>
  backlogStore(db).armState[site.id ?? ''] ?? { site_id: site.id ?? '', tenant_id: site.tenant_id ?? '', state: 'schedule', armed: scheduleArmed(), armed_at: null, armed_by: null, armed_until: null, mode: null, reason: null, source: 'schedule', version: 1 };
const sitesOf = (db: MockDb, ctx: Ctx, query: URLSearchParams) => {
  const t = tenantOf(db, ctx, query);
  const sid = query.get('site_id');
  return db.sites.filter((s) => s.tenant_id === t && (!sid || s.id === sid));
};
const camerasOf = (db: MockDb, siteIds: string[]) => db.cameras.filter((c) => siteIds.includes(c.site_id ?? ''));
const siteFor = (db: MockDb, ctx: Ctx, id: string) => findScoped(db.sites, ctx, id) ?? null;
function rangeOf(query: URLSearchParams, defDays: number, maxDays = 93): { from: number; to: number } | Response {
  const to = query.get('to') ? Date.parse(query.get('to')!) : Date.now();
  const from = query.get('from') ? Date.parse(query.get('from')!) : to - defDays * DAY;
  if (Number.isNaN(from) || Number.isNaN(to) || from >= to) return invalid('from / to must be RFC 3339 timestamps with from before to');
  if (to - from > maxDays * DAY) return invalid(`the range may span at most ${maxDays} days`);
  return { from, to };
}
const nights = (r: { from: number; to: number }, max = 14) => {
  const out: number[] = [];
  for (let d = Math.floor((r.to - 6 * HOUR) / DAY) * DAY; d >= r.from - DAY && out.length < max; d -= DAY) out.push(d);
  return out;
};
const i18n = (en: string, ta: string) => ({ en, ta });
const zonesOf = (db: MockDb, siteIds: string[], kinds?: string[]) => db.zones.filter((z) => siteIds.includes(z.site_id ?? '') && (!kinds || kinds.includes(String(z.kind ?? ''))));
const anaHead = (db: MockDb, ctx: Ctx, query: URLSearchParams, r: { from: number; to: number }) => ({ tenant_id: tenantOf(db, ctx, query), from: iso(r.from), to: iso(r.to), timezone: 'Asia/Kolkata' });
const titleOf = (a: T.Alert) => {
  const t = asRecord(a.title);
  return { en: asString(t.en) || 'Alert', ta: asString(t.ta) || undefined };
};

function defaultSuppressions(db: MockDb): Suppression[] {
  return db.cameras.slice(0, 6).map((c, i) => ({
    id: bid(1, i + 1), tenant_id: c.tenant_id ?? '', camera_id: c.id ?? '', rule_id: i % 2 ? 'security.intrusion' : 'security.loitering',
    class: i % 3 === 0 ? 'person' : i % 3 === 1 ? 'dog' : 'vehicle', region: [[0.62, 0.1], [0.95, 0.1], [0.95, 0.45], [0.62, 0.45]],
    has_embedding: i % 2 === 0, source: i === 0 ? 'tuner' : 'alert_feedback', alert_id: db.alerts.find((a) => a.camera_id === c.id)?.id ?? null,
    created_by: db.users[3]?.id ?? null, created_at: iso(db.now - (i + 2) * DAY), expires_at: iso(db.now + (28 - i * 6) * DAY),
    suppressed_count: 3 + i * 4, status: i === 5 ? 'expired' : 'active',
  }));
}
function threadsOf(db: MockDb, tenantId: string): Thread[] {
  const store = backlogStore(db);
  const alerts = db.alerts.filter((a) => a.tenant_id === tenantId && !a.is_shadow).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  const groups: T.Alert[][] = [];
  for (const a of alerts) {
    const g = groups.find((x) => x[0]!.site_id === a.site_id && Date.parse(a.created_at ?? '') - Date.parse(x[x.length - 1]!.created_at ?? '') <= 3 * 60_000 && String(x[0]!.rule_id).split('.')[0] === String(a.rule_id).split('.')[0]);
    if (g) g.push(a);
    else groups.push([a]);
  }
  const sevRank = ['info', 'low', 'medium', 'high', 'critical'];
  return groups.map((g): Thread => {
    const first = g[0]!;
    const id = bid(2, hash(first.id ?? '') % 99_999);
    const ack = store.threadAcks[id];
    const top = g.reduce<T.Severity>((m, a) => (sevRank.indexOf(a.severity ?? 'info') > sevRank.indexOf(m) ? ((a.severity ?? 'info') as T.Severity) : m), 'info');
    const allAcked = g.every((a) => a.status !== 'open');
    return {
      id, tenant_id: tenantId, site_id: first.site_id ?? '', status: ack || allAcked ? (g.every((a) => a.status === 'resolved') ? 'resolved' : 'acknowledged') : 'open',
      severity: top, title: titleOf(first), rule_family: String(first.rule_id ?? 'security').split('.')[0] ?? 'security', alert_ids: g.map((a) => a.id ?? ''), alert_count: g.length,
      first_alert_at: first.created_at ?? nowIso(), last_alert_at: g[g.length - 1]!.created_at ?? nowIso(), acknowledged_at: ack?.at ?? first.acknowledged_at ?? null,
      acknowledged_by: ack?.by ?? first.acknowledged_by ?? null, whatsapp_messages: Math.min(g.length, 4),
    };
  }).reverse();
}
function exceptionsOf(db: MockDb, tenantId: string): Exception[] {
  const store = backlogStore(db);
  const sites = db.sites.filter((s) => s.tenant_id === tenantId);
  if (!sites.length) return [];
  const kinds = ['discount_over', 'void', 'return', 'manual_price', 'amount_over'];
  const staff = ['Priya S', 'Karthik R', 'Meena V', 'Arun K'];
  return Array.from({ length: 9 }, (_, i) => {
    const site = sites[i % sites.length]!;
    const cam = db.cameras.find((c) => c.site_id === site.id) ?? null;
    const at = db.now - (i * 7 + 3) * HOUR;
    const id = bid(3, i + 1 + sites.indexOf(site) * 100 + (hash(tenantId) % 50) * 1000);
    const base: Exception = {
      id, tenant_id: tenantId, site_id: site.id ?? '', rule_key: kinds[i % kinds.length]!, erp_record_id: `ERP-${24000 + i}`, bill_no: `TN/${2026}/${8800 + i * 13}`, bill_at: iso(at),
      amount_paise: Math.round(rnd(`${id}a`, 8_000, 450_000)) * 100, discount_pct: i % kinds.length === 0 ? round(rnd(`${id}d`, 8, 22)) : null, staff_name: staff[i % staff.length]!,
      counter: `Counter ${(i % 4) + 1}`, camera_id: cam?.id ?? null, clip_id: null, clip_from: iso(at - 120_000), clip_to: iso(at + 120_000), clock_offset_s: i % 3 === 0 ? 42 : 0,
      status: i < 4 ? 'new' : i < 7 ? 'reviewed' : 'flagged', reviewed_by: null, reviewed_at: null, note: null, created_at: iso(at + 5 * 60_000),
    };
    return { ...base, ...store.exceptions[id] };
  });
}
export function shipmentsOf(db: MockDb, tenantId: string): Res<'/shipments/{id}', 'get'>[] {
  const store = backlogStore(db);
  const sites = db.sites.filter((s) => s.tenant_id === tenantId);
  const vehicles = db.vehicles.filter((v) => v.tenant_id === tenantId);
  if (!sites.length) return [];
  const clients = ['Saravana Stores', 'Amazon FC MAA4', 'Flipkart Hosur', 'TVS Logistics'];
  return Array.from({ length: Math.max(4, Math.min(vehicles.length, 10)) }, (_, i) => {
    const v = vehicles[i % Math.max(vehicles.length, 1)];
    const site = sites.find((s) => s.id === v?.site_id) ?? sites[0]!;
    const start = db.now - (i * 5 + 2) * HOUR;
    const id = bid(4, i + 1 + (hash(tenantId) % 50) * 1000);
    const done = i > 0;
    return {
      id, tenant_id: tenantId, site_id: site.id ?? '', lr_number: i % 4 === 3 ? null : `LR-${51200 + i * 7}`, client_name: clients[i % clients.length]!, dock: `Dock ${(i % 6) + 1}`,
      direction: i % 2 ? 'unload' : 'load', vehicle_plate: v?.plate ?? `TN 23 AB ${4100 + i}`, started_at: iso(start), ended_at: done ? iso(start + 47 * 60_000) : null,
      matched_by: i % 4 === 3 ? 'none' : i % 3 === 0 ? 'manual' : 'erp', proof_status: !done ? 'pending' : i % 4 === 3 ? 'failed' : (store.shipmentShares[id]?.length ?? (i % 2)) ? 'sent' : 'ready',
      summary_clip_id: done ? db.clips.find((c) => c.tenant_id === tenantId)?.id ?? null : null, stills: done ? 6 : 0, case_count: done ? 40 + i * 3 : null, auto_send: i % 3 === 1,
      shares: store.shipmentShares[id] ?? (i % 2 && done ? [{ link_id: bid(5, i), contact_name: 'Logistics desk', created_at: iso(start + HOUR), expires_at: iso(start + 73 * HOUR), opened_at: iso(start + 2 * HOUR), opens: 2 }] : []),
    };
  });
}
function operatorQueue(db: MockDb): OperatorItem[] {
  const store = backlogStore(db);
  const open = db.alerts.filter((a) => (a.severity === 'critical' || a.severity === 'high') && !a.is_shadow).slice(0, 8);
  return open.map((a, i) => {
    const site = db.sites.find((s) => s.id === a.site_id);
    const tenant = db.tenants.find((t) => t.id === a.tenant_id);
    const id = bid(6, i + 1);
    return {
      id, alert_id: a.id ?? '', tenant_id: a.tenant_id ?? '', tenant_name: tenant?.name ?? '', site_id: a.site_id ?? '', site_name: site?.name ?? '', severity: (a.severity ?? 'high') as T.Severity,
      title: titleOf(a), priority: a.severity === 'critical' ? 1 : 2, created_at: a.created_at ?? nowIso(), sla_due_at: iso(Date.parse(a.created_at ?? nowIso()) + (a.severity === 'critical' ? 60_000 : 180_000)),
      claimed_by: null, status: a.status === 'open' ? 'waiting' : 'done', disposition: null,
      sop: i18n('Open live view, confirm intrusion, call owner, then police if confirmed. Use talk-down if a person is inside.', 'நேரலைக் காட்சியைத் திறந்து ஊடுருவலை உறுதிசெய்து உரிமையாளரை அழைக்கவும்; உறுதியானால் காவல்துறையை அழைக்கவும்.'),
      ...store.operator[id],
    };
  });
}
function defaultCrime(db: MockDb): CrimeAlert[] {
  return [
    { id: bid(7, 1), tenant_id: db.tenants[1]?.id ?? null, author_masked: 'Member · Mylapore', title: 'Two men on a black Pulsar doing recce near jewellery shops', body: 'Seen circling North Mada Street twice between 18:40 and 19:10, helmets on, no plate on the rear.', plates: [], district: 'Chennai', occurred_at: iso(db.now - 26 * HOUR), stills: [svg('Redacted still')], status: 'published', created_at: iso(db.now - 25 * HOUR), expires_at: iso(db.now + 29 * DAY) },
    { id: bid(7, 2), tenant_id: db.tenants[0]?.id ?? null, author_masked: 'Member · T. Nagar', title: 'Fake gold exchange attempt', body: 'Woman tried to exchange plated bangles with a forged hallmark card. Left in an autorickshaw.', plates: ['TN 09 AK 2231'], district: 'Chennai', occurred_at: iso(db.now - 5 * HOUR), stills: [], status: 'pending', created_at: iso(db.now - 4 * HOUR), expires_at: iso(db.now + 30 * DAY) },
  ];
}
const qualityStatus = (score: number) => (score >= 75 ? 'good' : score >= 55 ? 'fair' : 'poor');

// ---------------------------------------------------------------------------
// routes
// ---------------------------------------------------------------------------
/** BL-20 nightly image-quality report for the cameras of `sites`. */
function qualityReport(db: MockDb, tenantId: string, sites: T.Site[]): Res<'/analytics/cameras/quality', 'get'> {
  const now = Date.now();
  return {
    tenant_id: tenantId, from: iso(now - DAY), to: iso(now), timezone: 'Asia/Kolkata', checked_at: iso(Math.floor(now / DAY) * DAY - 330 * 60_000 + 2 * HOUR),
    cameras: camerasOf(db, sites.map((s) => s.id ?? '')).map((c) => {
      if (c.status === 'offline') return { camera_id: c.id ?? '', site_id: c.site_id ?? '', name: c.name ?? '', score: null, previous_score: null, sharpness: null, exposure: null, ir_ok: null, noise: null, blobs: 0, status: 'unknown' as const, issues: ['offline'], ticket_id: null, snapshot_url: null };
      const score = Math.round(rnd(`${c.id}q`, 38, 96));
      const issues = [score < 55 ? 'blur' : null, score < 65 && c.channel === 3 ? 'ir_off' : null, score < 50 ? 'near_lens_blob' : null].filter((x): x is string => !!x);
      return { camera_id: c.id ?? '', site_id: c.site_id ?? '', name: c.name ?? '', score, previous_score: Math.min(100, score + Math.round(rnd(`${c.id}p`, -3, 18))), sharpness: round(score / 100, 2), exposure: round(rnd(`${c.id}e`, 0.4, 0.9), 2), ir_ok: !issues.includes('ir_off'), noise: round(rnd(`${c.id}n`, 0.05, 0.3), 2), blobs: issues.includes('near_lens_blob') ? 2 : 0, status: qualityStatus(score), issues, ticket_id: score < 55 ? bid(14, (c.channel ?? 0) + 1) : null, snapshot_url: svg(c.name ?? 'Camera') };
    }),
  };
}

export const handlers: RouteDef[] = [
  // ---- BL-01 escrow -----------------------------------------------------------------------
  mockRoute('get', '/escrow', 'clip:read', ({ ctx, db, query, reply }) => {
    const store = backlogStore(db);
    return reply({
      items: sitesOf(db, ctx, query).map((s, i) => {
        const cams = camerasOf(db, [s.id ?? '']);
        const cfg = store.escrowConfig[s.id ?? ''];
        const enabled = cfg ? cfg.enabled : i !== 2;
        const escrowed = cfg ? cfg.camera_ids.length : Math.max(1, Math.ceil(cams.length / 2));
        const recorderOnline = !cams.every((c) => c.status === 'offline');
        return {
          site_id: s.id ?? '', site_name: s.name ?? '', status: !enabled ? 'disabled' : !recorderOnline ? 'recorder_offline' : cams.some((c) => c.status !== 'online') ? 'degraded' : 'ok',
          armed: new Date(Date.now() + 330 * 60_000).getUTCHours() >= 21 || new Date(Date.now() + 330 * 60_000).getUTCHours() < 10, buffer_hours: cfg?.buffer_hours ?? 72,
          cameras_escrowed: enabled ? escrowed : 0, cameras_total: cams.length, last_keyframe_at: enabled ? iso(Date.now() - 7_000) : null, objects_24h: enabled ? 140 + i * 37 : 0,
          bytes_month: enabled ? Math.round(escrowed * 1.9e9) : 0, cost_month_paise: enabled ? escrowed * 4_500 : 0, recorder_online: recorderOnline,
        };
      }),
    });
  }),
  mockRoute('get', '/escrow/objects', 'clip:read', ({ ctx, db, query, reply }) => {
    const sites = sitesOf(db, ctx, query).map((s) => s.id ?? '');
    const crit = db.alerts.filter((a) => sites.includes(a.site_id ?? '') && (a.severity === 'critical' || a.severity === 'high'));
    const rows: Res<'/escrow/objects', 'get'>['items'] = crit.flatMap((a, i) => {
      const at = Date.parse(a.created_at ?? nowIso());
      const incident = db.incidents.find((x) => asArray(x.alert_ids).includes(a.id ?? ''));
      return [
        { id: bid(8, i * 2 + 1), tenant_id: a.tenant_id ?? '', site_id: a.site_id ?? '', camera_id: a.camera_id ?? '', kind: 'clip', trigger: 'critical_alert', alert_id: a.id ?? null, incident_id: incident?.id ?? null, started_at: iso(at - 30_000), ended_at: iso(at + 60_000), bytes: 9_400_000 + i * 1000, sha256: sha(`${a.id}clip`), object_lock_until: iso(at + 90 * DAY), url: null, created_at: iso(at + 70_000) },
        { id: bid(8, i * 2 + 2), tenant_id: a.tenant_id ?? '', site_id: a.site_id ?? '', camera_id: a.camera_id ?? '', kind: 'keyframe', trigger: 'armed_buffer', alert_id: null, incident_id: null, started_at: iso(at - 10_000), ended_at: null, bytes: 182_000, sha256: sha(`${a.id}kf`), object_lock_until: iso(at + 3 * DAY), url: null, created_at: iso(at - 9_000) },
      ];
    });
    const filtered = rows.filter((r) => ['camera_id', 'alert_id', 'incident_id', 'kind'].every((k) => !query.get(k) || String(r[k as keyof typeof r]) === query.get(k)));
    return reply(paginate(filtered.sort((a, b) => b.started_at.localeCompare(a.started_at)), query));
  }),
  mockRoute('get', '/sites/{id}/escrow-config', 'site:read', ({ ctx, db, params, reply }) => {
    const site = siteFor(db, ctx, params.id!);
    if (!site) return notFound();
    const cams = camerasOf(db, [site.id ?? '']);
    const cfg = backlogStore(db).escrowConfig[site.id ?? ''];
    const ids = cams.slice(0, Math.max(1, Math.ceil(cams.length / 2))).map((c) => c.id ?? '');
    return reply(cfg ?? { site_id: site.id ?? '', enabled: true, buffer_hours: 72, keyframe_interval_s: 10, camera_ids: ids, pre_seconds: 30, post_seconds: 60, estimated_month_bytes: Math.round(ids.length * 1.9e9), estimated_month_cost_paise: ids.length * 4_500, updated_at: null });
  }),
  mockRoute('put', '/sites/{id}/escrow-config', 'site:write', async ({ ctx, db, params, body, reply }) => {
    const site = siteFor(db, ctx, params.id!);
    if (!site) return notFound();
    const b = await body();
    if (typeof b.enabled !== 'boolean') return invalid('enabled is required');
    const cams = camerasOf(db, [site.id ?? '']).map((c) => c.id ?? '');
    const ids = asArray(b.camera_ids).filter(isUuid);
    if (ids.some((id) => !cams.includes(id))) return invalid('camera_ids must belong to this site');
    const buffer = asNumber(b.buffer_hours) ?? 72;
    const interval = asNumber(b.keyframe_interval_s) ?? 10;
    if (buffer < 1 || buffer > 168) return invalid('buffer_hours must be 1–168');
    const n = ids.length || cams.length;
    const cfg = { site_id: site.id ?? '', enabled: b.enabled, buffer_hours: buffer, keyframe_interval_s: interval, camera_ids: ids.length ? ids : cams, pre_seconds: 30, post_seconds: 60, estimated_month_bytes: Math.round(n * 1.9e9 * (10 / interval)), estimated_month_cost_paise: Math.round(n * 4_500 * (10 / interval)), updated_at: nowIso() };
    backlogStore(db).escrowConfig[site.id ?? ''] = cfg;
    audit(db, ctx, 'escrow.config', 'sites', site.id ?? null, { enabled: cfg.enabled, cameras: n });
    return reply(cfg);
  }),

  // ---- BL-02 recorder health ---------------------------------------------------------------
  // camera:read at the target scope: tenant users, plus (reference RBAC) dealers for linked customers and technicians
  // for the sites of their open jobs.
  mockRoute('get', '/recorders/{id}/health', ['camera:read', 'dealer:manage_tenants', 'survey:read'], ({ ctx, db, params, reply }) => {
    const rec = ctx.perms.has('camera:read') ? findScoped(db.recorders, ctx, params.id!)
      : db.recorders.find((r) => r.id === params.id && (isDealer(ctx) ? linkedTenants(db, ctx).includes(r.tenant_id ?? '') : jobSites(db, ctx).has(r.site_id ?? '')));
    if (!rec) return notFound();
    const cams = db.cameras.filter((c) => c.recorder_id === rec.id);
    const drift = Math.round(Number(rec.clock_offset_ms ?? 0) / 1000);
    const vendor = String(rec.vendor ?? '').toLowerCase();
    const family = vendor.includes('hik') ? 'hikvision' : vendor.includes('dahua') ? 'dahua' : vendor.includes('xm') ? 'xm' : vendor ? 'onvif' : 'unknown';
    const offline = rec.status === 'offline' || rec.status === 'unreachable';
    const issues: Res<'/recorders/{id}/health', 'get'>['issues'] = [];
    if (Math.abs(drift) > 120) issues.push({ code: 'clock_drift', severity: 'medium', since: iso(db.now - 3 * DAY), fix: i18n('Enable NTP on the DVR (Configuration → System → Time) and point it to time.google.com.', 'DVR-இல் NTP-ஐ இயக்கி time.google.com-ஐ அமைக்கவும்.'), ticket_id: null });
    const stopped = cams.find((c) => c.status === 'offline');
    if (stopped) issues.push({ code: 'recording_stopped', severity: 'high', since: iso(db.now - 5 * HOUR), fix: i18n(`Channel ${stopped.channel} is not recording: check the record schedule and the camera cable.`, `சேனல் ${stopped.channel} பதிவு செய்யவில்லை: பதிவு அட்டவணையும் கேபிளும் சரிபார்க்கவும்.`), ticket_id: null });
    return reply({
      recorder_id: rec.id ?? '', status: offline ? 'unknown' : issues.some((x) => x.severity === 'high') ? 'critical' : issues.length ? 'warning' : 'ok', brand_family: family,
      checked_at: offline ? null : iso(Date.now() - 4 * 60_000), clock_drift_s: offline ? null : drift,
      hdds: [{ slot: 1, status: 'ok', capacity_gb: 1863, free_gb: round(rnd(`${rec.id}hdd`, 40, 300)) }],
      channels: cams.map((c) => {
        const rec24 = c.status === 'offline' ? 61.5 : c.status === 'online' ? 99.6 : 92.1;
        return { channel: c.channel ?? 0, camera_id: c.id ?? null, recording: c.status !== 'offline', coverage_pct_24h: rec24, gaps: rec24 < 99 ? [{ start: iso(db.now - 5 * HOUR), end: iso(db.now - 5 * HOUR + Math.round((100 - rec24) * 864_000)) }] : [] };
      }),
      issues,
    });
  }),

  // ---- BL-05 suppressions, BL-04 snoozes -------------------------------------------------------
  mockRoute('get', '/suppressions', 'rule:read', ({ ctx, db, query, reply }) => {
    const store = backlogStore(db);
    store.suppressions ??= defaultSuppressions(db);
    const t = tenantOf(db, ctx, query);
    return reply({ items: store.suppressions.filter((s) => s.tenant_id === t && ['camera_id', 'rule_id', 'status'].every((k) => !query.get(k) || String(s[k as keyof Suppression]) === query.get(k))) });
  }),
  mockRoute('post', '/suppressions', 'rule:write', async ({ ctx, db, body, reply }) => {
    const store = backlogStore(db);
    store.suppressions ??= defaultSuppressions(db);
    const b = await body();
    const cam = isUuid(b.camera_id) ? findScoped(db.cameras, ctx, b.camera_id) : undefined;
    if (!cam) return invalid('camera_id must be a camera of this tenant');
    const cls = asString(b.class);
    if (!cls || !asString(b.rule_id)) return invalid('rule_id and class are required');
    if (['fire', 'smoke'].includes(cls) || /fire|smoke/.test(asString(b.rule_id))) return problem(409, 'conflict', 'Safety classes (fire, smoke) can never be suppressed', 'suppression.safety_class');
    const region = asArray(b.region).map((p) => asArray(p).map((v) => asNumber(v) ?? -1));
    if (region.length < 3 || region.some((p) => p.length !== 2 || p.some((v) => v < 0 || v > 1))) return invalid('region must be a polygon of ≥ 3 normalised [x, y] points');
    const days = asNumber(b.expires_days) ?? 30;
    const row: Suppression = { id: crypto.randomUUID(), tenant_id: cam.tenant_id ?? '', camera_id: cam.id ?? '', rule_id: asString(b.rule_id), class: cls, region, has_embedding: b.include_embedding === true, source: isUuid(b.alert_id) ? 'alert_feedback' : 'manual', alert_id: isUuid(b.alert_id) ? b.alert_id : null, created_by: ctx.user.id, created_at: nowIso(), expires_at: iso(Date.now() + days * DAY), suppressed_count: 0, status: 'active' };
    store.suppressions.unshift(row);
    audit(db, ctx, 'suppression.create', 'suppressions', row.id, { camera_id: row.camera_id, class: cls });
    return reply(row, 201);
  }),
  mockRoute('delete', '/suppressions/{id}', 'rule:write', ({ ctx, db, params, reply }) => {
    const store = backlogStore(db);
    store.suppressions ??= defaultSuppressions(db);
    const row = store.suppressions.find((s) => s.id === params.id && (ctx.platform || s.tenant_id === ctx.tenantId));
    if (!row) return notFound();
    row.status = 'revoked';
    audit(db, ctx, 'suppression.revoke', 'suppressions', row.id, {});
    return reply(undefined, 204);
  }),
  mockRoute('get', '/snoozes', 'alert:read', ({ ctx, db, query, reply }) => {
    const store = backlogStore(db);
    const t = tenantOf(db, ctx, query);
    const cams = db.cameras.filter((c) => c.tenant_id === t).slice(0, 3);
    const rows: Res<'/snoozes', 'get'>['items'] = cams.map((c, i) => ({
      id: bid(9, i + 1 + (hash(t) % 50) * 100), tenant_id: t, camera_id: i === 1 ? null : c.id ?? null, rule_id: i === 0 ? null : 'security.loitering', scope: i === 0 ? 'camera' : i === 1 ? 'rule' : 'camera_rule',
      set_by: db.users[3]?.id ?? null, set_by_name: i === 2 ? 'Store manager' : 'Owner', channel: i === 2 ? 'web' : 'whatsapp', created_at: iso(Date.now() - (i + 1) * 20 * 60_000), expires_at: iso(Date.now() + (i + 1) * 40 * 60_000),
    }));
    return reply({ items: rows.filter((r) => !store.cancelledSnoozes.includes(r.id) && (!query.get('camera_id') || r.camera_id === query.get('camera_id')) && (!query.get('rule_id') || r.rule_id === query.get('rule_id'))) });
  }),
  mockRoute('delete', '/snoozes/{id}', 'alert:ack', ({ ctx, db, params, reply }) => {
    if (!isUuid(params.id)) return notFound();
    backlogStore(db).cancelledSnoozes.push(params.id!);
    audit(db, ctx, 'snooze.cancel', 'snoozes', params.id ?? null, {});
    return reply(undefined, 204);
  }),

  // ---- BL-06 threads ---------------------------------------------------------------------------
  mockRoute('get', '/alert-threads', 'alert:read', ({ ctx, db, query, reply }) => {
    const rows = threadsOf(db, tenantOf(db, ctx, query)).filter((t) => (!query.get('status') || t.status === query.get('status')) && (!query.get('site_id') || t.site_id === query.get('site_id')));
    return reply(paginate(rows, query));
  }),
  mockRoute('get', '/alert-threads/{id}', 'alert:read', ({ ctx, db, params, query, reply }) => {
    const t = threadsOf(db, tenantOf(db, ctx, query)).find((x) => x.id === params.id);
    return t ? reply(t) : notFound();
  }),
  mockRoute('post', '/alert-threads/{id}/ack', 'alert:ack', ({ ctx, db, params, query, reply }) => {
    const t = threadsOf(db, tenantOf(db, ctx, query)).find((x) => x.id === params.id);
    if (!t) return notFound();
    const at = nowIso();
    backlogStore(db).threadAcks[t.id] = { at, by: ctx.user.id };
    for (const a of db.alerts) if (t.alert_ids.includes(a.id ?? '') && a.status === 'open') Object.assign(a, { status: 'acknowledged', acknowledged_at: at, acknowledged_by: ctx.user.id });
    audit(db, ctx, 'alert_thread.ack', 'alerts', t.id, { alerts: t.alert_count });
    return reply(threadsOf(db, t.tenant_id).find((x) => x.id === t.id) ?? t);
  }),

  // ---- BL-07 checklists --------------------------------------------------------------------------
  mockRoute('get', '/checklist-runs', 'event:read', ({ ctx, db, query, reply }) => {
    const r = rangeOf(query, 7);
    if (r instanceof Response) return r;
    const kind = query.get('kind');
    const items: Res<'/checklist-runs', 'get'>['items'] = sitesOf(db, ctx, query).flatMap((s, si) =>
      nights(r, 7).flatMap((d, di) => (['opening', 'closing'] as const).filter((k) => !kind || k === kind).map((k) => {
        const failed = k === 'closing' && (si + di) % 4 === 1;
        const start = d + (k === 'opening' ? 4.6 : 15.8) * HOUR;
        return {
          id: bid(10, si * 1000 + di * 2 + (k === 'opening' ? 0 : 1)), tenant_id: s.tenant_id ?? '', site_id: s.id ?? '', kind: k, status: failed ? 'failed' : 'passed',
          shutter_state: k === 'closing' ? (failed ? 'partly_open' : 'closed') : 'open', started_at: iso(start), completed_at: iso(start + 6 * 60_000), by_name: k === 'opening' ? 'Ravi (manager)' : null,
          items: k === 'opening' ? [{ key: 'shutter_open', label: i18n('Shutter opened', 'ஷட்டர் திறக்கப்பட்டது'), result: 'pass', snapshot_url: null, note: null }] : [
            { key: 'trays_off', label: i18n('Trays off counters', 'கவுண்டரில் தட்டுகள் இல்லை'), result: failed ? 'fail' : 'pass', snapshot_url: failed ? svg('Tray on counter 2') : null, note: failed ? 'Counter 2 tray still out' : null },
            { key: 'safe_closed', label: i18n('Safe door closed', 'பாதுகாப்புப் பெட்டி மூடப்பட்டது'), result: 'pass', snapshot_url: null, note: null },
            { key: 'lights', label: i18n('Lights off except night lamp', 'இரவு விளக்கு தவிர விளக்குகள் அணைக்கப்பட்டன'), result: (si + di) % 5 === 0 ? 'unknown' : 'pass', snapshot_url: null, note: null },
          ],
        };
      })),
    );
    return reply({ items: items.sort((a, b) => b.started_at.localeCompare(a.started_at)) });
  }),
  mockRoute('get', '/sites/{id}/checklists', 'site:read', ({ ctx, db, params, reply }) => {
    const site = siteFor(db, ctx, params.id!);
    if (!site) return notFound();
    const entrance = camerasOf(db, [site.id ?? '']).slice(0, 1).map((c) => c.id ?? '');
    return reply(backlogStore(db).checklists[site.id ?? ''] ?? {
      site_id: site.id ?? '', auto_arm: false, auto_arm_after_hours: 9, shutter_camera_ids: entrance, shutter_open_grace_min: 30, opening_report: true,
      closing_items: [
        { key: 'trays_off', label: i18n('Trays off counters', 'கவுண்டரில் தட்டுகள் இல்லை'), camera_id: null, enabled: true },
        { key: 'safe_closed', label: i18n('Safe door closed', 'பாதுகாப்புப் பெட்டி மூடப்பட்டது'), camera_id: null, enabled: true },
        { key: 'lights', label: i18n('Lights off except night lamp', 'இரவு விளக்கு தவிர விளக்குகள் அணைக்கப்பட்டன'), camera_id: null, enabled: false },
      ], updated_at: null,
    });
  }),
  mockRoute('put', '/sites/{id}/checklists', 'site:write', async ({ ctx, db, params, body, reply }) => {
    const site = siteFor(db, ctx, params.id!);
    if (!site) return notFound();
    const b = await body();
    const items = asArray(b.closing_items).map(asRecord);
    if (items.some((i) => !asString(i.key) || !asString(asRecord(i.label).en))) return invalid('closing_items need key and label.en');
    const cfg: Res<'/sites/{id}/checklists', 'get'> = {
      site_id: site.id ?? '', auto_arm: b.auto_arm === true, auto_arm_after_hours: asNumber(b.auto_arm_after_hours) ?? null, shutter_camera_ids: asArray(b.shutter_camera_ids).filter(isUuid),
      shutter_open_grace_min: asNumber(b.shutter_open_grace_min) ?? 30, opening_report: b.opening_report !== false,
      closing_items: items.map((i) => ({ key: asString(i.key), label: { en: asString(asRecord(i.label).en), ta: asString(asRecord(i.label).ta) || undefined }, camera_id: isUuid(i.camera_id) ? i.camera_id : null, enabled: i.enabled !== false })),
      updated_at: nowIso(),
    };
    backlogStore(db).checklists[site.id ?? ''] = cfg;
    return reply(cfg);
  }),

  // ---- BL-07 site arm state (version doubles as the ETag; If-Match → 412) ---------------------------------
  mockRoute('get', '/sites/{id}/arm-state', 'site:read', ({ ctx, db, params, reply }) => {
    const site = siteFor(db, ctx, params.id!);
    if (!site) return notFound();
    const st = armStateOf(db, site);
    const res = reply(st);
    res.headers.set('ETag', `"${st.version}"`);
    return res;
  }),
  mockRoute('put', '/sites/{id}/arm-state', 'schedule:write', async ({ ctx, db, params, request, body, reply }) => {
    const site = siteFor(db, ctx, params.id!);
    if (!site) return notFound();
    const cur = armStateOf(db, site);
    const ifMatch = request.headers.get('if-match');
    if (ifMatch && ifMatch.replace(/^W\//, '').replace(/"/g, '') !== String(cur.version)) return problem(412, 'precondition_failed', 'The arm state changed since you loaded it', 'arm_state.version_mismatch');
    const b = await body();
    const action = asString(b.action);
    if (!['arm', 'disarm', 'extend', 'schedule'].includes(action)) return invalid('action must be arm, disarm, extend or schedule');
    const until = asString(b.until);
    if (until && !(Date.parse(until) > Date.now())) return invalid('until must be in the future');
    if (action === 'extend' && cur.state !== 'armed') return problem(409, 'conflict', 'Only an armed site can be extended', 'arm_state.not_armed');
    if (action === 'extend' && !until) return invalid('until is required to extend');
    const now = nowIso();
    const next: Res<'/sites/{id}/arm-state', 'get'> = action === 'schedule'
      ? { ...cur, state: 'schedule', armed: scheduleArmed(), armed_at: null, armed_by: null, armed_until: null, mode: null, reason: asString(b.reason) || null, source: asString(b.source) || 'web', version: cur.version + 1 }
      : action === 'extend'
        ? { ...cur, armed_until: until, reason: asString(b.reason) || cur.reason, source: asString(b.source) || 'web', version: cur.version + 1 }
        : { ...cur, state: action === 'arm' ? 'armed' : 'disarmed', armed: action === 'arm', armed_at: now, armed_by: ctx.user.id, armed_until: until || null, mode: action === 'arm' ? (asString(b.mode) || 'manual') : null, reason: asString(b.reason) || null, source: asString(b.source) || 'web', version: cur.version + 1 };
    backlogStore(db).armState[site.id ?? ''] = next;
    audit(db, ctx, `site.${action === 'schedule' ? 'arm_schedule' : action}`, 'sites', site.id ?? null, { until: next.armed_until, mode: next.mode });
    const res = reply(next);
    res.headers.set('ETag', `"${next.version}"`);
    return res;
  }),

  // ---- BL-08 / BL-32 certificates -----------------------------------------------------------------
  mockRoute('post', '/evidence-packs/{id}/certificate', 'evidence:create', async ({ ctx, db, params, body, reply }) => {
    const pack = findScoped(db.evidencePacks, ctx, params.id!);
    if (!pack) return notFound();
    if (!pack.sealed_at) return problem(409, 'conflict', 'Seal the evidence pack before generating a certificate', 'evidence.not_sealed');
    const b = await body();
    const variant = b.variant === 'insurer' ? 'insurer' : b.variant === 'court_bsa63' ? 'court_bsa63' : null;
    if (!variant || asString(b.signer_name).length < 2) return invalid('variant and signer_name are required');
    const id = crypto.randomUUID();
    pack.legal_hold = true;
    audit(db, ctx, 'evidence.certificate', 'evidence_packs', pack.id ?? null, { variant });
    return reply({ evidence_pack_id: pack.id ?? '', certificate_id: id, variant, status: 'ready', pdf_url: `https://files.mock.watchman.in/certificates/${id}.pdf?token=mock`, sha256: sha(id), verify_url: `https://watchman.in/verify?h=${sha(id)}`, legal_hold_id: crypto.randomUUID(), generated_at: nowIso() }, 201);
  }),
  mockRoute('get', '/certificates', 'report:read', ({ ctx, db, query, reply }) => {
    const store = backlogStore(db);
    const t = tenantOf(db, ctx, query);
    const months = [1, 2, 3].map((m) => {
      const d = new Date(db.now);
      d.setUTCMonth(d.getUTCMonth() - m);
      return d.toISOString().slice(0, 7);
    });
    const base: Certificate[] = months.map((period, i) => ({
      id: bid(11, i + 1 + (hash(t) % 50) * 10), tenant_id: t, kind: 'monthly_insurer', period, site_id: null, status: 'ready', pdf_url: `https://files.mock.watchman.in/certificates/${period}.pdf?token=mock`,
      sha256: sha(`${t}${period}`), verify_url: `https://watchman.in/verify?h=${sha(`${t}${period}`)}`, generated_at: iso(db.now - ((i + 1) * 30 - 1) * DAY),
      metrics: { uptime_pct: round(rnd(`${t}${period}u`, 96, 99.8)), armed_coverage_pct: round(rnd(`${t}${period}c`, 93, 99.5)), alerts: 40 + i * 9, real_incidents: i === 1 ? 1 : 0, p50_ack_seconds: 70 + i * 11, false_alarm_rate: round(rnd(`${t}${period}f`, 0.05, 0.2), 3) },
    }));
    const rows = [...store.certificates.filter((c) => c.tenant_id === t), ...base];
    return reply({ items: rows.filter((c) => (!query.get('kind') || c.kind === query.get('kind')) && (!query.get('site_id') || c.site_id === query.get('site_id'))) });
  }),
  mockRoute('post', '/certificates', 'report:read', async ({ ctx, db, query, body, reply }) => {
    const b = await body();
    const period = asString(b.period);
    if (!/^\d{4}-\d{2}$/.test(period) || (b.kind !== 'monthly_insurer' && b.kind !== 'roi')) return invalid('kind and period (YYYY-MM) are required');
    const row: Certificate = { id: crypto.randomUUID(), tenant_id: tenantOf(db, ctx, query), kind: b.kind, period, site_id: isUuid(b.site_id) ? b.site_id : null, status: 'generating', pdf_url: null, sha256: null, verify_url: null, generated_at: null, metrics: { uptime_pct: null, armed_coverage_pct: null, alerts: 0, real_incidents: 0, p50_ack_seconds: null, false_alarm_rate: null } };
    backlogStore(db).certificates.unshift(row);
    return reply(row, 202);
  }),

  // ---- BL-09 privacy kit -------------------------------------------------------------------------------
  mockRoute('post', '/privacy/signage', 'retention:read', async ({ ctx, db, body, reply }) => {
    const b = await body();
    const site = isUuid(b.site_id) ? siteFor(db, ctx, b.site_id) : null;
    if (!site) return invalid('site_id must be a site of this tenant');
    const size = b.size === 'A3' ? 'A3' : b.size === 'A4' ? 'A4' : null;
    if (!size) return invalid('size must be A4 or A3');
    const code = `${String(site.code ?? 'SITE').toUpperCase()}-${sha(site.id ?? '').slice(0, 6)}`;
    return reply({ site_id: site.id ?? '', size, pdf_url: `https://files.mock.watchman.in/signage/${code}-${size}.pdf?token=mock`, qr_url: `https://watchman.in/privacy-request/${code}`, intake_code: code, generated_at: nowIso() }, 201);
  }),
  mockRoute('get', '/privacy/register', 'retention:read', ({ ctx, db, query, reply }) => {
    const sites = sitesOf(db, ctx, query);
    const masks = backlogStore(db).masks;
    return reply({
      items: camerasOf(db, sites.map((s) => s.id ?? '')).map((c, i) => ({
        camera_id: c.id ?? '', camera_name: c.name ?? '', site_id: c.site_id ?? '', site_name: sites.find((s) => s.id === c.site_id)?.name ?? '',
        purpose: i % 3 === 0 ? i18n('Security of premises and stock', 'வளாகம் மற்றும் சரக்கு பாதுகாப்பு') : i18n('Theft prevention at counters', 'கவுண்டர்களில் திருட்டுத் தடுப்பு'),
        lawful_basis: 'Legitimate use (DPDP s.7)', retention_days: 30, masks: masks[c.id ?? '']?.masks.length ?? (i === 0 ? 1 : 0), face_blur_exports: masks[c.id ?? '']?.face_blur_exports ?? i % 2 === 0, audio: false,
        signage_at: i % 4 === 3 ? null : iso(db.now - 40 * DAY),
      })),
    });
  }),
  mockRoute('get', '/cameras/{id}/privacy-masks', 'zone:read', ({ ctx, db, params, reply }) => {
    const cam = findScoped(db.cameras, ctx, params.id!);
    if (!cam) return notFound();
    return reply(backlogStore(db).masks[cam.id ?? ''] ?? { camera_id: cam.id ?? '', version: 1, face_blur_exports: false, masks: cam.channel === 1 ? [{ id: 'neighbour-window', label: "Neighbour's window", polygon: [[0.78, 0.05], [0.98, 0.05], [0.98, 0.32], [0.78, 0.32]] }] : [], updated_at: null });
  }),
  mockRoute('put', '/cameras/{id}/privacy-masks', 'zone:write', async ({ ctx, db, params, body, reply }) => {
    const cam = findScoped(db.cameras, ctx, params.id!);
    if (!cam) return notFound();
    const b = await body();
    const masks = asArray(b.masks).map(asRecord);
    if (!Array.isArray(b.masks)) return invalid('masks is required');
    const parsed = masks.map((m) => ({ id: asString(m.id), label: asString(m.label) || null, polygon: asArray(m.polygon).map((p) => asArray(p).map((v) => asNumber(v) ?? -1)) }));
    if (parsed.some((m) => !m.id || m.polygon.length < 3 || m.polygon.some((p) => p.length !== 2 || p.some((v) => v < 0 || v > 1)))) return invalid('each mask needs an id and a polygon of ≥ 3 normalised points');
    const store = backlogStore(db);
    const row = { camera_id: cam.id ?? '', version: (store.masks[cam.id ?? '']?.version ?? 1) + 1, face_blur_exports: b.face_blur_exports === true, masks: parsed, updated_at: nowIso() };
    store.masks[cam.id ?? ''] = row;
    audit(db, ctx, 'camera.privacy_masks', 'cameras', cam.id ?? null, { masks: parsed.length });
    return reply(row);
  }),

  // ---- BL-11 prompt rules ---------------------------------------------------------------------------------
  mockRoute('post', '/rules/compile', 'rule:write', async ({ body, reply }) => {
    const b = await body();
    const prompt = asString(b.prompt).trim();
    if (prompt.length < 5) return invalid('prompt must be at least 5 characters');
    const p = prompt.toLowerCase();
    const vehicle = /truck|lorry|car|bike|vehicle|வண்டி|லாரி/.test(p);
    const armed = /night|after|closing|இரவு|மூடிய/.test(p);
    const minutes = Number(/(\d+)\s*(min|நிமிட)/.exec(p)?.[1] ?? 0);
    return reply({
      rule: {
        name: { en: prompt.slice(0, 60), ta: prompt.slice(0, 60) }, severity: armed ? 'high' : 'medium', cooldown_s: 300,
        vlm_question: { en: `Does this frame show: ${prompt}? Answer yes or no.`, ta: `இந்தக் காட்சியில் இது உள்ளதா: ${prompt}? ஆம் அல்லது இல்லை.` },
        trigger: { detector: 'yolo_person_vehicle', classes: vehicle ? ['truck', 'car', 'motorcycle'] : ['person'], zone_kind: /door|gate|வாசல்|கேட்/.test(p) ? 'entrance' : null, min_duration_s: minutes ? minutes * 60 : null },
        schedule: { kind: armed ? 'armed' : 'always', windows: armed ? ['21:00-09:30'] : [] },
      },
      explanation: i18n(`Runs the ${vehicle ? 'vehicle' : 'person'} detector${minutes ? ` for ${minutes} min` : ''}${armed ? ' during armed hours' : ''}, then asks the vision model to confirm.`, `${vehicle ? 'வாகன' : 'நபர்'} கண்டறிதலை இயக்கி பின்னர் AI மூலம் உறுதிசெய்கிறது.`),
      warnings: minutes > 30 ? [i18n('Long durations may miss short events.', 'நீண்ட நேர வரம்பு குறுகிய நிகழ்வுகளைத் தவறவிடலாம்.')] : [],
      estimated_daily_cost_paise: vehicle ? 1_800 : 1_200, shadow_hours: 48,
    });
  }),

  // ---- BL-13 deterrence ------------------------------------------------------------------------------------
  mockRoute('get', '/deterrence/outputs', 'camera:read', ({ ctx, db, query, reply }) => {
    return reply({
      items: sitesOf(db, ctx, query).flatMap((s, i) => {
        const rec = db.recorders.find((r) => r.site_id === s.id);
        return [
          { id: bid(12, i * 10 + 1), tenant_id: s.tenant_id ?? '', site_id: s.id ?? '', name: 'Front siren (DVR alarm out 1)', kind: 'dvr_alarm_out' as const, recorder_id: rec?.id ?? null, channel: 1, status: rec?.status === 'offline' ? 'offline' as const : 'ok' as const, cooldown_s: 120, auto_trigger: i === 0, last_triggered_at: i === 0 ? iso(db.now - 3 * DAY) : null },
          { id: bid(12, i * 10 + 2), tenant_id: s.tenant_id ?? '', site_id: s.id ?? '', name: 'Shopfront IP speaker', kind: 'ip_speaker' as const, recorder_id: null, channel: null, status: i === 1 ? 'unknown' as const : 'ok' as const, cooldown_s: 60, auto_trigger: false, last_triggered_at: null },
        ];
      }),
    });
  }),
  mockRoute('post', '/deterrence/outputs/{id}/trigger', 'emergency:trigger', async ({ ctx, db, params, body, reply }) => {
    const id = params.id ?? '';
    const sites = db.sites.filter((s) => ctx.platform || s.tenant_id === ctx.tenantId);
    const idx = sites.findIndex((_, i) => id === bid(12, i * 10 + 1) || id === bid(12, i * 10 + 2));
    if (idx < 0) return notFound();
    const b = await body();
    audit(db, ctx, 'deterrence.trigger', 'deterrence_outputs', id, { message_id: b.message_id ?? null, alert_id: b.alert_id ?? null });
    const now = Date.now();
    return reply({ output_id: id, trigger_id: crypto.randomUUID(), status: 'sent', message_id: isUuid(b.message_id) ? b.message_id : null, triggered_at: iso(now), cooldown_until: iso(now + 120_000) }, 202);
  }),
  mockRoute('get', '/deterrence/messages', 'camera:read', ({ db, query, reply }) => {
    const rows: Res<'/deterrence/messages', 'get'>['items'] = [
      { id: bid(13, 1), tenant_id: null, name: i18n('You are being recorded. Leave now.', 'நீங்கள் பதிவு செய்யப்படுகிறீர்கள். உடனே வெளியேறுங்கள்.'), language: 'en', duration_s: 4.2, builtin: true, audio_url: 'https://files.mock.watchman.in/audio/leave-en.mp3', created_at: iso(db.now - 90 * DAY) },
      { id: bid(13, 2), tenant_id: null, name: i18n('நீங்கள் பதிவு செய்யப்படுகிறீர்கள். உடனே வெளியேறுங்கள்.', 'நீங்கள் பதிவு செய்யப்படுகிறீர்கள். உடனே வெளியேறுங்கள்.'), language: 'ta', duration_s: 5.1, builtin: true, audio_url: 'https://files.mock.watchman.in/audio/leave-ta.mp3', created_at: iso(db.now - 90 * DAY) },
      { id: bid(13, 3), tenant_id: null, name: i18n('Police have been informed.', 'காவல்துறைக்குத் தெரிவிக்கப்பட்டுள்ளது.'), language: 'en', duration_s: 2.8, builtin: true, audio_url: 'https://files.mock.watchman.in/audio/police-en.mp3', created_at: iso(db.now - 90 * DAY) },
    ];
    return reply({ items: rows.filter((r) => !query.get('language') || r.language === query.get('language')) });
  }),

  // ---- BL-15 appearance search ------------------------------------------------------------------------------
  mockRoute('post', '/search/appearance', 'event:read', async ({ ctx, db, query, body, reply }) => {
    const b = await body();
    const kind = b.kind === 'vehicle' ? 'vehicle' : b.kind === 'person' ? 'person' : null;
    if (!kind) return invalid('kind must be person or vehicle');
    const t = tenantOf(db, ctx, query);
    const sid = isUuid(b.site_id) ? b.site_id : null;
    const camIds = asArray(b.camera_ids).filter(isUuid);
    const attrs = asRecord(b.attributes);
    const events = db.events.filter((e) => e.tenant_id === t && (!sid || e.site_id === sid) && (!camIds.length || camIds.includes(e.camera_id ?? ''))).slice(0, Math.min(asNumber(b.limit) ?? 20, 100));
    const seed = asString(b.track_id) || asString(b.event_id) || 'q';
    return reply({
      query_id: crypto.randomUUID(), kind, took_ms: 380 + events.length * 9,
      results: events.map((e, i) => ({
        track_id: `trk-${sha(`${e.id}`).slice(0, 8)}`, camera_id: e.camera_id ?? '', site_id: e.site_id ?? '', event_id: e.id ?? null, at: e.started_at ?? e.detected_at ?? nowIso(),
        score: round(0.97 - i * 0.035 - rnd(`${seed}${e.id}`, 0, 0.02), 3), snapshot_url: svg(kind === 'person' ? 'Person crop' : 'Vehicle crop'),
        attributes: (kind === 'person' ? { upper_color: asString(attrs.upper_color) || (i % 2 ? 'blue' : 'white'), lower_color: asString(attrs.lower_color) || 'black', bag: i % 3 === 0 ? 'yes' : 'no' } : { vehicle_type: asString(attrs.vehicle_type) || 'motorcycle', vehicle_color: asString(attrs.vehicle_color) || 'black' }) as Record<string, string>,
      })).filter((r) => r.score > 0.4),
    });
  }),

  // ---- BL-16 billing exceptions ---------------------------------------------------------------------------------
  mockRoute('get', '/billing-exceptions', 'report:read', ({ ctx, db, query, reply }) => {
    const rows = exceptionsOf(db, tenantOf(db, ctx, query)).filter((e) => ['status', 'rule_key', 'site_id'].every((k) => !query.get(k) || String(e[k as keyof Exception]) === query.get(k)));
    return reply(paginate(rows, query));
  }),
  mockRoute('get', '/billing-exceptions/{id}', 'report:read', ({ ctx, db, params, query, reply }) => {
    const e = exceptionsOf(db, tenantOf(db, ctx, query)).find((x) => x.id === params.id);
    return e ? reply(e) : notFound();
  }),
  mockRoute('patch', '/billing-exceptions/{id}', 'incident:write', async ({ ctx, db, params, query, body, reply }) => {
    const e = exceptionsOf(db, tenantOf(db, ctx, query)).find((x) => x.id === params.id);
    if (!e) return notFound();
    const b = await body();
    if (!['reviewed', 'flagged', 'dismissed'].includes(asString(b.status))) return invalid('status must be reviewed, flagged or dismissed');
    const patch = { status: asString(b.status) as Exception['status'], note: asString(b.note) || null, reviewed_by: ctx.user.id, reviewed_at: nowIso() };
    backlogStore(db).exceptions[e.id] = patch;
    audit(db, ctx, 'billing_exception.review', 'billing_exceptions', e.id, { status: patch.status });
    return reply({ ...e, ...patch });
  }),
  mockRoute('get', '/billing-exception-rules', 'integration:read', ({ ctx, db, query, reply }) => {
    const t = tenantOf(db, ctx, query);
    return reply(backlogStore(db).exceptionRules[t] ?? {
      rules: [
        { key: 'discount_over_15', kind: 'discount_over', threshold: 15, enabled: true },
        { key: 'voids', kind: 'void', threshold: null, enabled: true },
        { key: 'returns', kind: 'return', threshold: null, enabled: true },
        { key: 'manual_price', kind: 'manual_price', threshold: null, enabled: false },
        { key: 'high_value', kind: 'amount_over', threshold: 500_000, enabled: true },
      ], digest_whatsapp: true, updated_at: null,
    });
  }),
  mockRoute('put', '/billing-exception-rules', 'integration:write', async ({ ctx, db, query, body, reply }) => {
    const b = await body();
    if (!Array.isArray(b.rules)) return invalid('rules is required');
    const kinds = ['void', 'return', 'discount_over', 'amount_over', 'manual_price', 'staff_self_bill'];
    const rules = asArray(b.rules).map(asRecord).map((r) => ({ key: asString(r.key), kind: asString(r.kind) as (typeof kinds)[number] & Res<'/billing-exception-rules', 'get'>['rules'][number]['kind'], threshold: asNumber(r.threshold) ?? null, enabled: r.enabled === true }));
    if (rules.some((r) => !r.key || !kinds.includes(r.kind))) return invalid('each rule needs a key and a known kind');
    const cfg = { rules, digest_whatsapp: b.digest_whatsapp !== false, updated_at: nowIso() };
    backlogStore(db).exceptionRules[tenantOf(db, ctx, query)] = cfg;
    return reply(cfg);
  }),

  // ---- BL-20 image quality, BL-21 bandwidth -------------------------------------------------------------------------
  // Dealers (reference RBAC: camera:read over linked customers) pass ?tenant_id= of a linked customer.
  mockRoute('get', '/analytics/cameras/quality', ['camera:read', 'dealer:manage_tenants'], ({ ctx, db, query, reply }) => {
    if (!ctx.perms.has('camera:read')) {
      const t = query.get('tenant_id');
      if (!t || !linkedTenants(db, ctx).includes(t)) return problem(403, 'forbidden', 'tenant_id must be one of your customers');
      const sid = query.get('site_id');
      const sites = db.sites.filter((s) => s.tenant_id === t && (!sid || s.id === sid));
      return reply(qualityReport(db, t, sites));
    }
    return reply(qualityReport(db, tenantOf(db, ctx, query), sitesOf(db, ctx, query)));
  }),
  mockRoute('get', '/sites/{id}/bandwidth', 'site:read', ({ ctx, db, params, reply }) => {
    const site = siteFor(db, ctx, params.id!);
    if (!site) return notFound();
    return reply(bandwidthOf(db, site));
  }),
  mockRoute('put', '/sites/{id}/bandwidth-mode', 'site:write', async ({ ctx, db, params, body, reply }) => {
    const site = siteFor(db, ctx, params.id!);
    if (!site) return notFound();
    const b = await body();
    if (!['normal', 'saver', 'event_only'].includes(asString(b.mode))) return invalid('mode must be normal, saver or event_only');
    backlogStore(db).bandwidth[site.id ?? ''] = { mode: b.mode as 'normal', month_cap_gb: asNumber(b.month_cap_gb) ?? null, cap_alert_pct: asNumber(b.cap_alert_pct) ?? 80, auto_step_down: b.auto_step_down !== false };
    audit(db, ctx, 'site.bandwidth_mode', 'sites', site.id ?? null, { mode: b.mode });
    return reply(bandwidthOf(db, site));
  }),

  // ---- BL-22 patrol -----------------------------------------------------------------------------------------------
  mockRoute('get', '/patrol/rounds', 'event:read', ({ ctx, db, query, reply }) => {
    const r = rangeOf(query, 7);
    if (r instanceof Response) return r;
    const store = backlogStore(db);
    return reply({
      items: sitesOf(db, ctx, query).flatMap((s, si) => nights(r, 7).map((d, di) => {
        const cfg = store.patrol[s.id ?? ''] ?? patrolDefault(db, s);
        const expected = Math.floor((12.5 * 60) / cfg.round_interval_min);
        const cps = cfg.checkpoints.map((c, ci) => {
          const missed = (si + di + ci) % 3 === 0 ? 2 : 0;
          return { zone_id: c.zone_id, name: c.name, expected, visited: expected - missed, missed_windows: missed ? [{ start: iso(d + 21 * HOUR - 330 * 60_000 + 4 * HOUR), end: iso(d + 21 * HOUR - 330 * 60_000 + 5 * HOUR) }] : [] };
        });
        const tot = cps.reduce((a, c) => a + c.expected, 0);
        return {
          id: bid(15, si * 100 + di), tenant_id: s.tenant_id ?? '', site_id: s.id ?? '', night: isoDate(d), armed_from: iso(d + 15.5 * HOUR), armed_to: iso(d + 28 * HOUR),
          compliance_pct: tot ? round((cps.reduce((a, c) => a + c.visited, 0) / tot) * 100) : null, checkpoints: cps, guard_post_empty_minutes: (si + di) % 4 === 0 ? 34 : 0, sleeping_alerts: (si + di) % 5 === 2 ? 1 : 0, alert_ids: [],
        };
      })),
    });
  }),
  mockRoute('get', '/sites/{id}/patrol-config', 'site:read', ({ ctx, db, params, reply }) => {
    const site = siteFor(db, ctx, params.id!);
    if (!site) return notFound();
    return reply(backlogStore(db).patrol[site.id ?? ''] ?? patrolDefault(db, site));
  }),
  mockRoute('put', '/sites/{id}/patrol-config', 'site:write', async ({ ctx, db, params, body, reply }) => {
    const site = siteFor(db, ctx, params.id!);
    if (!site) return notFound();
    const b = await body();
    if (typeof b.enabled !== 'boolean') return invalid('enabled is required');
    const zones = zonesOf(db, [site.id ?? '']).map((z) => z.id ?? '');
    const cps = asArray(b.checkpoints).map(asRecord).map((c) => ({ zone_id: asString(c.zone_id), name: asString(c.name) }));
    if (cps.some((c) => !zones.includes(c.zone_id) || !c.name)) return invalid('checkpoints must be zones of this site with a name');
    const interval = asNumber(b.round_interval_min) ?? 60;
    if (interval < 15 || interval > 240) return invalid('round_interval_min must be 15–240');
    const cfg = { site_id: site.id ?? '', enabled: b.enabled, round_interval_min: interval, checkpoints: cps, guard_zone_id: isUuid(b.guard_zone_id) ? b.guard_zone_id : null, post_empty_min: asNumber(b.post_empty_min) ?? 20, sleeping_min: asNumber(b.sleeping_min) ?? 20, updated_at: nowIso() };
    backlogStore(db).patrol[site.id ?? ''] = cfg;
    return reply(cfg);
  }),

  // ---- logistics ---------------------------------------------------------------------------------------------------
  mockRoute('get', '/shipments', 'vehicle:read', ({ ctx, db, query, reply }) => {
    const rows = shipmentsOf(db, tenantOf(db, ctx, query)).filter((s) => ['proof_status', 'direction', 'site_id'].every((k) => !query.get(k) || String(s[k as keyof typeof s]) === query.get(k)) && (!query.get('client') || (s.client_name ?? '').toLowerCase().includes(query.get('client')!.toLowerCase())));
    return reply(paginate(rows, query));
  }),
  mockRoute('get', '/shipments/{id}', 'vehicle:read', ({ ctx, db, params, query, reply }) => {
    const s = shipmentsOf(db, tenantOf(db, ctx, query)).find((x) => x.id === params.id);
    return s ? reply(s) : notFound();
  }),
  mockRoute('post', '/shipments/{id}/share', 'clip:export', async ({ ctx, db, params, query, body, reply }) => {
    const s = shipmentsOf(db, tenantOf(db, ctx, query)).find((x) => x.id === params.id);
    if (!s) return notFound();
    if (s.proof_status === 'pending' || s.proof_status === 'failed') return problem(409, 'conflict', 'The proof is not ready yet', 'shipment.proof_not_ready');
    const b = await body();
    const name = asString(b.contact_name);
    if (!name) return invalid('contact_name is required');
    const hours = asNumber(b.expires_hours) ?? 72;
    const link = crypto.randomUUID();
    const expires = iso(Date.now() + hours * HOUR);
    const store = backlogStore(db);
    store.shipmentShares[s.id] = [...s.shares, { link_id: link, contact_name: name, created_at: nowIso(), expires_at: expires, opened_at: null, opens: 0 }];
    audit(db, ctx, 'shipment.share', 'shipments', s.id, { contact: name });
    // channel: link (copy the URL) or whatsapp (send to `phone`); older clients that omit it get whatsapp when a phone is given.
    const channel = b.channel === 'whatsapp' || b.channel === 'link' ? b.channel : asString(b.phone) ? 'whatsapp' : asString(b.email) ? 'email' : 'link';
    if (channel === 'whatsapp' && !asString(b.phone)) return invalid('phone is required to share on WhatsApp');
    const whatsapp = channel === 'whatsapp' ? (asString(b.phone).endsWith('0000') ? { status: 'failed' as const, message_id: null, error: 'recipient_not_on_whatsapp' } : { status: 'sent' as const, message_id: `wamid.${link.slice(0, 12)}`, error: null }) : null;
    return reply({ shipment_id: s.id, link_id: link, url: `https://watchman.in/proof/${link}`, channel, expires_at: expires, whatsapp }, 201);
  }),
  mockRoute('get', '/packing-clips', 'clip:read', ({ ctx, db, query, reply }) => {
    const t = tenantOf(db, ctx, query);
    const stations = packingOf(db, t).stations;
    const order = query.get('order_id')?.trim().toUpperCase();
    const rows: Res<'/packing-clips', 'get'>['items'] = stations.length ? Array.from({ length: 12 }, (_, i) => {
      const st = stations[i % stations.length]!;
      const at = db.now - i * 37 * 60_000;
      return { id: bid(16, i + 1 + (hash(t) % 50) * 100), tenant_id: t, order_id: `OD${4021_5500 + i * 17}`, station_id: st.id, station_name: st.name, camera_id: st.camera_id, scanned_at: iso(at), clip_from: iso(at - st.pre_s * 1000), clip_to: iso(at + st.post_s * 1000), clip_id: null, status: i === 0 ? 'pending' : i > 10 ? 'expired' : 'ready', source: i % 4 === 0 ? 'erp_webhook' : 'scanner' };
    }) : [];
    return reply(paginate(rows.filter((r) => (!order || r.order_id.includes(order)) && (!query.get('station_id') || r.station_id === query.get('station_id'))), query));
  }),
  mockRoute('get', '/packing-stations', 'camera:read', ({ ctx, db, query, reply }) => reply(packingOf(db, tenantOf(db, ctx, query)))),
  mockRoute('put', '/packing-stations', 'camera:write', async ({ ctx, db, query, body, reply }) => {
    const t = tenantOf(db, ctx, query);
    const b = await body();
    if (!Array.isArray(b.stations)) return invalid('stations is required');
    const cams = db.cameras.filter((c) => c.tenant_id === t);
    const stations = asArray(b.stations).map(asRecord).map((s) => ({ id: asString(s.id), name: asString(s.name), camera_id: asString(s.camera_id), site_id: asString(s.site_id), pre_s: asNumber(s.pre_s) ?? 10, post_s: asNumber(s.post_s) ?? 120, scanner_agent_status: 'unknown' as const }));
    if (stations.some((s) => !s.id || !s.name || !cams.some((c) => c.id === s.camera_id && c.site_id === s.site_id))) return invalid('each station needs id, name and a camera of this tenant on that site');
    const cfg = { stations, updated_at: nowIso() };
    backlogStore(db).packing[t] = cfg;
    return reply(cfg);
  }),
  mockRoute('get', '/weighbridge-tickets', 'vehicle:read', ({ ctx, db, query, reply }) => {
    const t = tenantOf(db, ctx, query);
    const vehicles = db.vehicles.filter((v) => v.tenant_id === t);
    const matches = ['matched', 'matched', 'plate_mismatch', 'matched', 'double_weigh', 'no_vehicle'] as const;
    const rows: Res<'/weighbridge-tickets', 'get'>['items'] = vehicles.slice(0, 10).map((v, i) => {
      const m = matches[i % matches.length]!;
      const gross = Math.round(rnd(`${v.id}g`, 14_000, 32_000));
      const tare = Math.round(rnd(`${v.id}t`, 6_500, 9_500));
      return { id: bid(17, i + 1), tenant_id: t, site_id: v.site_id ?? '', ticket_no: `WB-${7700 + i}`, plate: m === 'plate_mismatch' ? String(v.plate ?? '').replace(/\d$/, '8') : String(v.plate ?? ''), weighed_at: iso(Date.parse(v.entry_at ?? nowIso()) + 9 * 60_000), gross_kg: gross, tare_kg: tare, net_kg: gross - tare, vehicle_seen_id: m === 'no_vehicle' ? null : v.id ?? null, match: m, alert_id: m === 'matched' ? null : db.alerts.find((a) => a.tenant_id === t)?.id ?? null, source: i % 3 ? 'csv' : 'api' };
    });
    return reply(paginate(rows.filter((r) => !query.get('match') || r.match === query.get('match')), query));
  }),
  mockRoute('get', '/vehicles-seen/{id}/photos', 'vehicle:read', ({ ctx, db, params, reply }) => {
    const v = findScoped(db.vehicles, ctx, params.id!);
    if (!v) return notFound();
    const gateCams = db.cameras.filter((c) => c.site_id === v.site_id).slice(0, 3);
    const at = v.entry_at ?? nowIso();
    const kinds = ['front', 'rear', 'side'] as const;
    const mismatch = hash(v.id ?? '') % 5 === 0;
    return reply({
      vehicle_seen_id: v.id ?? '', plate: v.plate ?? null, damage_notes: hash(v.id ?? '') % 4 === 0 ? 'Tarpaulin torn on the left side' : null,
      frames: [...gateCams.map((c, i) => ({ camera_id: c.id ?? '', camera_name: c.name ?? '', at, url: svg(`${v.plate ?? 'Vehicle'} · ${kinds[i]}`), kind: kinds[i]!, quality: round(rnd(`${v.id}${i}`, 0.6, 0.95), 2) })),
        ...(gateCams[0] ? [{ camera_id: gateCams[0].id ?? '', camera_name: gateCams[0].name ?? '', at, url: svg('Seal close-up'), kind: 'seal' as const, quality: 0.71 }] : [])],
      seal: { ocr: gateCams.length ? `SL${String(hash(v.id ?? '') % 900_000).padStart(6, '0')}` : null, erp: v.erp_record_id ? (mismatch ? 'SL000000' : `SL${String(hash(v.id ?? '') % 900_000).padStart(6, '0')}`) : null, match: !v.erp_record_id ? 'unknown' : mismatch ? 'mismatch' : 'match' },
    });
  }),

  // ---- analytics ------------------------------------------------------------------------------------------------------
  mockRoute('get', '/analytics/queues', 'report:read', ({ ctx, db, query, reply }) => {
    const r = rangeOf(query, 1);
    if (r instanceof Response) return r;
    const sites = sitesOf(db, ctx, query).map((s) => s.id ?? '');
    const zones = zonesOf(db, sites).slice(0, 2).map((z) => ({ zone_id: z.id ?? '', name: z.name ?? 'Queue zone', site_id: z.site_id ?? '', threshold: 4 }));
    const starts = hourStarts(r);
    const buckets = zones.flatMap((z) => starts.map((s) => {
      const h = new Date(s + 330 * 60_000).getUTCHours();
      const busy = h >= 9 && h <= 19;
      const max = busy ? Math.round(rnd(`${z.zone_id}${s}`, 1, 8)) : 0;
      return { start: iso(s), zone_id: z.zone_id, max_count: max, avg_count: round(max * 0.6), avg_wait_s: max ? Math.round(max * 95) : null, alerts: max >= 7 ? 1 : 0 };
    }));
    const waits = buckets.map((b) => b.avg_wait_s).filter((x): x is number => x !== null).sort((a, b) => a - b);
    return reply({ ...anaHead(db, ctx, query, r), zones: zones.map(({ zone_id, name, site_id }) => ({ zone_id, name, site_id })), buckets, totals: { alerts: buckets.reduce((a, b) => a + b.alerts, 0), avg_wait_s: waits.length ? Math.round(waits.reduce((a, b) => a + b, 0) / waits.length) : null, p90_wait_s: waits.length ? waits[Math.floor(waits.length * 0.9)]! : null } });
  }),
  mockRoute('get', '/analytics/occupancy', 'report:read', ({ ctx, db, query, reply }) => {
    const r = rangeOf(query, 1);
    if (r instanceof Response) return r;
    const zones = zonesOf(db, sitesOf(db, ctx, query).map((s) => s.id ?? '')).slice(0, 3).map((z) => ({ zone_id: z.id ?? '', name: z.name ?? 'Zone', site_id: z.site_id ?? '' }));
    const starts = hourStarts(r);
    const buckets = zones.flatMap((z) => starts.map((s) => {
      const h = new Date(s + 330 * 60_000).getUTCHours();
      const peak = h >= 8 && h <= 20 ? Math.round(rnd(`${z.zone_id}${s}o`, 4, 26)) : Math.round(rnd(`${z.zone_id}${s}n`, 0, 3));
      return { start: iso(s), zone_id: z.zone_id, peak, avg: round(peak * 0.7) };
    }));
    const shifts = zones.flatMap((z) => nights(r, 3).flatMap((d) => (['A (06–14)', 'B (14–22)'] as const).map((shift, i) => ({ date: isoDate(d + DAY), shift, zone_id: z.zone_id, peak: 18 + i * 3, avg: 14 + i * 2, claimed: i ? 24 : 20 }))));
    return reply({ ...anaHead(db, ctx, query, r), zones, buckets, shifts });
  }),
  mockRoute('get', '/analytics/service-times', 'report:read', ({ ctx, db, query, reply }) => {
    const r = rangeOf(query, 7);
    if (r instanceof Response) return r;
    const counters = zonesOf(db, sitesOf(db, ctx, query).map((s) => s.id ?? '')).slice(0, 4).map((z, i) => {
      const visits = Math.round(rnd(`${z.id}v`, 60, 240));
      return { zone_id: z.id ?? '', name: z.name ?? `Counter ${i + 1}`, site_id: z.site_id ?? '', threshold_s: 90, visits, median_greet_s: Math.round(rnd(`${z.id}m`, 25, 80)), p90_greet_s: Math.round(rnd(`${z.id}p`, 90, 240)), abandoned: Math.round(visits * rnd(`${z.id}a`, 0.02, 0.09)), alerts: i === 1 ? 3 : 0 };
    });
    return reply({ ...anaHead(db, ctx, query, r), counters });
  }),
  mockRoute('get', '/analytics/branches', 'report:read', ({ ctx, db, query, reply }) => {
    const r = rangeOf(query, 30);
    if (r instanceof Response) return r;
    const rows = sitesOf(db, ctx, query).map((s) => {
      const alerts = db.alerts.filter((a) => a.site_id === s.id && Date.parse(a.created_at ?? '') >= r.from);
      const fa = alerts.filter((a) => a.status === 'false_alarm').length;
      const uptime = round(rnd(`${s.id}up`, 94, 99.9));
      const score = round(uptime * 0.5 + (100 - fa * 5) * 0.3 + rnd(`${s.id}sc`, 10, 20), 1);
      return { site_id: s.id ?? '', name: s.name ?? '', rank: 0, score, uptime_pct: uptime, armed_coverage_pct: round(rnd(`${s.id}ac`, 90, 99.5)), alerts: alerts.length, real_incidents: db.incidents.filter((x) => x.site_id === s.id).length, false_alarm_rate: alerts.length ? round(fa / alerts.length, 3) : null, p50_ack_seconds: alerts.length ? Math.round(rnd(`${s.id}ack`, 45, 160)) : null, trend: Array.from({ length: 8 }, (_, i) => round(score - 4 + rnd(`${s.id}t${i}`, 0, 8))) };
    }).sort((a, b) => b.score - a.score).map((x, i) => ({ ...x, rank: i + 1 }));
    return reply({ ...anaHead(db, ctx, query, r), sites: rows });
  }),

  // ---- BL-35 live shares -------------------------------------------------------------------------------------------------
  mockRoute('get', '/live-shares', 'camera:live_view', ({ ctx, db, query, reply }) => {
    const t = tenantOf(db, ctx, query);
    const now = Date.now();
    const rows = backlogStore(db).shares.filter((s) => s.tenant_id === t).map((s) => ({ ...s, url: null, status: s.revoked_at ? 'revoked' as const : Date.parse(s.expires_at) < now ? 'expired' as const : 'active' as const }));
    return reply({ items: rows.filter((s) => !query.get('status') || s.status === query.get('status')) });
  }),
  mockRoute('post', '/live-shares', 'camera:live_view', async ({ ctx, db, query, body, reply }) => {
    const b = await body();
    const ids = asArray(b.camera_ids).filter(isUuid);
    const mins = asNumber(b.expires_minutes) ?? 0;
    if (!ids.length || ids.length > 16) return invalid('camera_ids must list 1–16 cameras');
    if (mins < 5 || mins > 120) return invalid('expires_minutes must be 5–120');
    if (ids.some((id) => !findScoped(db.cameras, ctx, id))) return invalid('camera_ids must be cameras of this tenant');
    const id = crypto.randomUUID();
    const row: LiveShare = { id, tenant_id: tenantOf(db, ctx, query), camera_ids: ids, label: asString(b.label) || null, created_by: ctx.user.id, created_at: nowIso(), expires_at: iso(Date.now() + mins * 60_000), revoked_at: null, views: 0, last_viewer_ip_masked: null, status: 'active', url: null };
    backlogStore(db).shares.unshift(row);
    audit(db, ctx, 'live_share.create', 'live_shares', id, { cameras: ids.length, minutes: mins });
    return reply({ ...row, url: `https://watchman.in/share/${liveShareToken(id)}` }, 201);
  }),
  mockRoute('delete', '/live-shares/{id}', 'camera:live_view', ({ ctx, db, params, reply }) => {
    const row = backlogStore(db).shares.find((s) => s.id === params.id && (ctx.platform || s.tenant_id === ctx.tenantId));
    if (!row) return notFound();
    row.revoked_at = nowIso();
    row.status = 'revoked';
    audit(db, ctx, 'live_share.revoke', 'live_shares', row.id, {});
    return reply(undefined, 204);
  }),

  // ---- BL-10 robbery mode ---------------------------------------------------------------------------------------------------
  mockRoute('get', '/emergency/config', 'emergency:read', ({ ctx, db, query, reply }) => reply(emergencyConfigOf(db, tenantOf(db, ctx, query)))),
  mockRoute('put', '/emergency/config', 'emergency:trigger', async ({ ctx, db, query, body, reply }) => {
    const t = tenantOf(db, ctx, query);
    const cur = emergencyConfigOf(db, t);
    const b = await body();
    const sites = db.sites.filter((s) => s.tenant_id === t).map((s) => s.id ?? '');
    const inputs = b.panic_inputs === undefined ? cur.panic_inputs : asArray(b.panic_inputs).map(asRecord).map((p, i) => ({ id: asString(p.id) || `panic-${i + 1}`, kind: p.kind === 'wireless_button' ? 'wireless_button' as const : 'dvr_alarm_in' as const, recorder_id: isUuid(p.recorder_id) ? p.recorder_id : null, input: asNumber(p.input) ?? null, site_id: asString(p.site_id), label: asString(p.label), last_tested_at: null }));
    if (inputs.some((p) => !sites.includes(p.site_id) || !p.label)) return invalid('panic inputs need a label and a site of this tenant');
    const police = asRecord(b.police_contact);
    const cfg = { ...cur, silent_mode: typeof b.silent_mode === 'boolean' ? b.silent_mode : cur.silent_mode, live_link_minutes: asNumber(b.live_link_minutes) ?? cur.live_link_minutes, panic_inputs: inputs, police_contact: b.police_contact ? { station: asString(police.station) || null, phone: asString(police.phone) || null, verified: false } : cur.police_contact, updated_at: nowIso() };
    backlogStore(db).emergencyConfig[t] = cfg;
    audit(db, ctx, 'emergency.config', 'emergency', null, { silent: cfg.silent_mode });
    return reply(cfg);
  }),
  mockRoute('get', '/emergency/drills', 'emergency:read', ({ ctx, db, query, reply }) => {
    const t = tenantOf(db, ctx, query);
    const site = db.sites.find((s) => s.tenant_id === t && (!query.get('site_id') || s.id === query.get('site_id')));
    const past: Drill[] = site ? [{ id: bid(18, 1 + (hash(t) % 50)), tenant_id: t, site_id: site.id ?? '', status: 'passed', scheduled_at: iso(db.now - 26 * DAY), completed_at: iso(db.now - 26 * DAY + 4 * 60_000), steps: [{ key: 'panic_input', ok: true, latency_s: 1.2, note: null }, { key: 'owner_call', ok: true, latency_s: 18, note: null }, { key: 'police_contact', ok: true, latency_s: null, note: 'Dry run — not dialled' }], next_due_at: iso(db.now + 4 * DAY) }] : [];
    const rows = [...backlogStore(db).drills.filter((d) => d.tenant_id === t), ...past];
    return reply({ items: rows.filter((d) => !query.get('site_id') || d.site_id === query.get('site_id')) });
  }),
  mockRoute('post', '/emergency/drills', 'emergency:trigger', async ({ ctx, db, query, body, reply }) => {
    const b = await body();
    const site = isUuid(b.site_id) ? siteFor(db, ctx, b.site_id) : null;
    if (!site) return invalid('site_id must be a site of this tenant');
    const at = asString(b.scheduled_at) || nowIso();
    const row: Drill = { id: crypto.randomUUID(), tenant_id: tenantOf(db, ctx, query) || site.tenant_id || '', site_id: site.id ?? '', status: Date.parse(at) > Date.now() + 60_000 ? 'scheduled' : 'running', scheduled_at: at, completed_at: null, steps: [{ key: 'panic_input', ok: null, latency_s: null, note: null }, { key: 'owner_call', ok: null, latency_s: null, note: null }], next_due_at: null };
    backlogStore(db).drills.unshift(row);
    audit(db, ctx, 'emergency.drill', 'emergency', row.id, { site_id: row.site_id });
    return reply(row, 201);
  }),

  // ---- BL-14 synopsis ------------------------------------------------------------------------------------------------------------
  mockRoute('get', '/synopsis-reels', 'clip:read', ({ ctx, db, query, reply }) => {
    const r = rangeOf(query, 7);
    if (r instanceof Response) return r;
    return reply({
      items: sitesOf(db, ctx, query).flatMap((s, si) => nights(r, 7).map((d, di) => {
        const cams = camerasOf(db, [s.id ?? '']);
        const n = (si + di) % 3 === 0 ? 0 : 1 + ((si + di) % 4);
        const from = d + 15.7 * HOUR;
        const to = d + 28.4 * HOUR;
        return {
          id: bid(19, si * 100 + di), tenant_id: s.tenant_id ?? '', site_id: s.id ?? '', night: isoDate(d), armed_from: iso(from), armed_to: iso(to), status: n ? 'ready' as const : 'empty' as const, objects: n, duration_s: n ? 12 + n * 6 : null,
          video_url: n ? `https://files.mock.watchman.in/synopsis/${s.id}/${isoDate(d)}.mp4?token=mock` : null, thumbnail_url: n ? svg('Synopsis') : null,
          summary: n ? i18n(`${n} object${n > 1 ? 's' : ''} seen during armed hours.`, `பாதுகாப்பு நேரத்தில் ${n} பொருள்கள் காணப்பட்டன.`) : i18n('Nothing detected during armed hours ✅', 'பாதுகாப்பு நேரத்தில் எதுவும் கண்டறியப்படவில்லை ✅'),
          items: Array.from({ length: n }, (_, k) => ({ at: iso(from + (k + 1) * 2.3 * HOUR), camera_id: cams[k % Math.max(cams.length, 1)]?.id ?? '', class: k % 2 ? 'dog' : 'person', clip_id: null })).filter((x) => x.camera_id),
        };
      })),
    });
  }),

  // ---- BL-38 watch-list ----------------------------------------------------------------------------------------------------------
  mockRoute('get', '/watchlist', 'incident:read', ({ ctx, db, query, reply }) => {
    const t = tenantOf(db, ctx, query);
    return reply({ items: backlogStore(db).watchlist.filter((w) => w.tenant_id === t && (!query.get('status') || w.status === query.get('status'))) });
  }),
  mockRoute('post', '/watchlist', 'incident:write', async ({ ctx, db, query, body, reply }) => {
    const t = tenantOf(db, ctx, query);
    const tenant = db.tenants.find((x) => x.id === t);
    if (!asRecord(tenant?.settings).face_watchlist_enabled) return problem(409, 'conflict', 'The face watch-list is off for this tenant. It needs a DPIA and a signed undertaking first.', 'watchlist.disabled');
    const b = await body();
    const inc = isUuid(b.incident_id) ? findScoped(db.incidents, ctx, b.incident_id) : undefined;
    if (!inc) return invalid('incident_id must reference an incident of this tenant');
    if (asString(b.label).length < 1 || asString(b.reason).length < 5) return invalid('label and reason are required');
    const row: WatchEntry = { id: crypto.randomUUID(), tenant_id: t, label: asString(b.label), incident_id: inc.id ?? '', reason: asString(b.reason), photo_count: 0, status: 'active', created_by: ctx.user.id, created_at: nowIso(), expires_at: iso(Date.now() + (asNumber(b.expires_days) ?? 90) * DAY), matches: 0 };
    backlogStore(db).watchlist.unshift(row);
    audit(db, ctx, 'watchlist.create', 'watchlist', row.id, { incident_id: row.incident_id });
    return reply(row, 201);
  }),
  mockRoute('get', '/watchlist/matches', 'incident:read', ({ reply }) => reply({ items: [] })),

  // ---- BL-43 crime network ----------------------------------------------------------------------------------------------------------
  mockRoute('get', '/crime-alerts', 'alert:read', ({ db, query, reply }) => {
    const store = backlogStore(db);
    store.crime ??= defaultCrime(db);
    return reply({ items: store.crime.filter((c) => c.status === 'published' && (!query.get('district') || c.district === query.get('district'))) });
  }),
  mockRoute('post', '/crime-alerts', 'incident:write', async ({ ctx, db, body, reply }) => {
    const store = backlogStore(db);
    store.crime ??= defaultCrime(db);
    const b = await body();
    if (asString(b.title).length < 5 || asString(b.body).length < 10) return invalid('title (≥ 5) and body (≥ 10 characters) are required');
    const site = db.sites.find((s) => s.tenant_id === ctx.tenantId);
    const row: CrimeAlert = { id: crypto.randomUUID(), tenant_id: ctx.tenantId, author_masked: `Member · ${site?.name?.split(' ')[0] ?? 'Chennai'}`, title: asString(b.title), body: asString(b.body), plates: asArray(b.plates).map((x) => asString(x)).filter(Boolean), district: asString(b.district) || null, occurred_at: asString(b.occurred_at) || null, stills: asArray(b.still_ids).filter(isUuid).map(() => svg('Redacted still')), status: 'pending', created_at: nowIso(), expires_at: iso(Date.now() + 30 * DAY) };
    store.crime.unshift(row);
    return reply(row, 201);
  }),
  mockRoute('get', '/admin/crime-alerts', 'platform:ops', ({ db, query, reply }) => {
    const store = backlogStore(db);
    store.crime ??= defaultCrime(db);
    return reply({ items: store.crime.filter((c) => !query.get('status') || c.status === query.get('status')) });
  }),
  mockRoute('patch', '/admin/crime-alerts/{id}', 'platform:ops', async ({ ctx, db, params, body, reply }) => {
    const store = backlogStore(db);
    store.crime ??= defaultCrime(db);
    const row = store.crime.find((c) => c.id === params.id);
    if (!row) return notFound();
    const b = await body();
    if (!['published', 'rejected', 'expired'].includes(asString(b.status))) return invalid('status must be published, rejected or expired');
    row.status = b.status as CrimeAlert['status'];
    audit(db, ctx, 'crime_alert.moderate', 'crime_alerts', row.id, { status: row.status, note: b.note ?? null });
    return reply(row);
  }),

  // ---- BL-42 operator console -------------------------------------------------------------------------------------------------------------
  mockRoute('get', '/admin/operator/queue', 'support_ticket:manage', ({ db, query, reply }) =>
    reply({ items: operatorQueue(db).filter((q) => !query.get('status') || q.status === query.get('status')) })),
  mockRoute('post', '/admin/operator/queue/{id}/disposition', 'support_ticket:manage', async ({ ctx, db, params, body, reply }) => {
    const item = operatorQueue(db).find((q) => q.id === params.id);
    if (!item) return notFound();
    const b = await body();
    const codes = ['false_alarm', 'real_police_called', 'real_owner_handled', 'test', 'no_response', 'other'];
    if (!codes.includes(asString(b.code))) return invalid('code is required');
    const patch = { status: 'done' as const, claimed_by: ctx.user.id, disposition: asString(b.code) as OperatorItem['disposition'] };
    backlogStore(db).operator[item.id] = patch;
    audit(db, ctx, 'operator.disposition', 'alerts', item.alert_id, { code: b.code, talk_down: b.talk_down === true });
    return reply({ ...item, ...patch });
  }),

  // ---- BL-41 access events, BL-40 edge, BL-36 placement, BL-46 SSO ------------------------------------------------------------------------
  mockRoute('get', '/access-events', 'event:read', ({ ctx, db, query, reply }) => {
    const sites = sitesOf(db, ctx, query);
    const kinds = ['door_open', 'punch', 'door_open', 'door_held', 'arm', 'disarm', 'door_forced'] as const;
    const rows: Res<'/access-events', 'get'>['items'] = sites.flatMap((s, si) => Array.from({ length: 7 }, (_, i) => {
      const k = kinds[i]!;
      const cam = db.cameras.find((c) => c.site_id === s.id);
      return { id: bid(20, si * 100 + i), tenant_id: s.tenant_id ?? '', site_id: s.id ?? '', source: k === 'punch' ? 'biometric' as const : k === 'arm' || k === 'disarm' ? 'alarm_panel' as const : 'access_control' as const, vendor: k === 'punch' ? 'eSSL' : k === 'arm' || k === 'disarm' ? 'Honeywell' : 'Matrix COSEC', kind: k, door: k.startsWith('door') ? 'Strongroom' : null, person_ref: k === 'punch' || k === 'door_open' ? `EMP-${110 + i}` : null, at: iso(db.now - (i * 2 + si) * HOUR), camera_id: cam?.id ?? null, clip_id: null, alert_id: k === 'door_forced' ? db.alerts.find((a) => a.site_id === s.id)?.id ?? null : null };
    }));
    return reply(paginate(rows.filter((r) => (!query.get('source') || r.source === query.get('source')) && (!query.get('kind') || r.kind === query.get('kind'))).sort((a, b) => b.at.localeCompare(a.at)), query));
  }),
  mockRoute('get', '/edge-boxes', 'site:read', ({ ctx, db, query, reply }) => {
    const sites = sitesOf(db, ctx, query);
    return reply({ items: sites.slice(0, 1).map((s) => ({ id: bid(21, 1 + (hash(s.id ?? '') % 1000)), tenant_id: s.tenant_id ?? '', site_id: s.id ?? '', serial: 'WM-EDGE-0042', model: 'Jetson Orin Nano 8GB', status: 'online' as const, version: '0.9.3', last_seen_at: iso(Date.now() - 40_000), queue_events: 0, queue_bytes: 0, sms_fallback: true, gpu_util_pct: 37.5 })) });
  }),
  mockRoute('get', '/sites/{id}/placement-scores', 'site:read', ({ ctx, db, params, reply }) => {
    const site = siteFor(db, ctx, params.id!);
    if (!site) return notFound();
    return reply({ items: camerasOf(db, [site.id ?? '']).map((c, i) => placement(c, i % 2 ? 'jewellery.counter' : 'security.intrusion', false, db.now - 20 * DAY)) });
  }),
  mockRoute('post', '/placement-scores', 'survey:write', async ({ db, body, reply }) => {
    const b = await body();
    const cam = isUuid(b.camera_id) ? db.cameras.find((c) => c.id === b.camera_id) : undefined;
    if (!cam) return invalid('camera_id must be a camera on one of your jobs');
    const pack = asString(b.pack);
    if (pack.length < 2) return invalid('pack is required');
    return reply(placement(cam, pack, asString(b.override_reason).length > 0, Date.now()), 201);
  }),
  mockRoute('get', '/sso/config', 'role:manage', ({ ctx, db, query, reply }) => {
    const t = tenantOf(db, ctx, query);
    return reply(backlogStore(db).sso[t] ?? { tenant_id: t, enabled: false, protocol: null, issuer: null, client_id: null, metadata_url: null, domains: [], enforced: false, scim_enabled: false, updated_at: null });
  }),
  mockRoute('put', '/sso/config', 'role:manage', async ({ ctx, db, query, body, reply }) => {
    const t = tenantOf(db, ctx, query);
    const b = await body();
    if (typeof b.enabled !== 'boolean') return invalid('enabled is required');
    const protocol: 'oidc' | 'saml' | null = b.protocol === 'saml' ? 'saml' : b.protocol === 'oidc' ? 'oidc' : null;
    if (b.enabled && !protocol) return invalid('protocol is required when SSO is enabled');
    if (b.enabled && protocol === 'oidc' && (!asString(b.issuer) || !asString(b.client_id))) return invalid('OIDC needs issuer and client_id');
    if (b.enabled && protocol === 'saml' && !asString(b.metadata_url)) return invalid('SAML needs metadata_url');
    const cfg = { tenant_id: t, enabled: b.enabled, protocol, issuer: asString(b.issuer) || null, client_id: asString(b.client_id) || null, metadata_url: asString(b.metadata_url) || null, domains: asArray(b.domains).map((x) => asString(x)).filter(Boolean), enforced: b.enforced === true, scim_enabled: b.scim_enabled === true, updated_at: nowIso() };
    backlogStore(db).sso[t] = cfg;
    audit(db, ctx, 'sso.config', 'tenants', t, { enabled: cfg.enabled, protocol, enforced: cfg.enforced });
    return reply(cfg);
  }),
];

// ---------------------------------------------------------------------------
// builders used above
// ---------------------------------------------------------------------------
function hourStarts(r: { from: number; to: number }) {
  const out: number[] = [];
  for (let s = Math.floor(r.from / HOUR) * HOUR; s < r.to && out.length < 24 * 14; s += HOUR) out.push(s);
  return out;
}
function bandwidthOf(db: MockDb, site: T.Site): Res<'/sites/{id}/bandwidth', 'get'> {
  const cfg = backlogStore(db).bandwidth[site.id ?? ''];
  const mode = cfg?.mode ?? 'normal';
  const factor = mode === 'normal' ? 1 : mode === 'saver' ? 0.55 : 0.2;
  const daily = Array.from({ length: 14 }, (_, i) => ({ date: isoDate(db.now - (13 - i) * DAY), gb: round(rnd(`${site.id}d${i}`, 6, 11) * factor) }));
  const dom = new Date(db.now + 330 * 60_000).getUTCDate();
  const used = round(daily.slice(-Math.min(dom, 14)).reduce((a, d) => a + d.gb, 0) * (dom / Math.min(dom, 14)));
  const up = Number(site.upload_mbps_tested ?? 0) || null;
  return {
    site_id: site.id ?? '', mode, uplink_kbps_now: Math.round(rnd(`${site.id}now${Math.floor(Date.now() / 60_000)}`, 900, 2600) * factor), uplink_mbps_capacity: up, month_used_gb: used, month_projected_gb: round((used / dom) * 30),
    month_cap_gb: cfg?.month_cap_gb ?? 300, cap_alert_pct: cfg?.cap_alert_pct ?? 80, auto_step_down: cfg?.auto_step_down ?? true,
    last_speed_test: { at: up ? iso(db.now - 30 * DAY) : null, down_mbps: up ? up * 4 : null, up_mbps: up, recommended_mode: up === null ? null : up >= 8 ? 'normal' : up >= 3 ? 'saver' : 'event_only' },
    daily,
  };
}
function patrolDefault(db: MockDb, site: T.Site): Res<'/sites/{id}/patrol-config', 'get'> {
  const zones = zonesOf(db, [site.id ?? '']).slice(0, 3);
  return { site_id: site.id ?? '', enabled: zones.length > 0, round_interval_min: 60, checkpoints: zones.map((z) => ({ zone_id: z.id ?? '', name: z.name ?? 'Checkpoint' })), guard_zone_id: zones[0]?.id ?? null, post_empty_min: 20, sleeping_min: 20, updated_at: null };
}
function packingOf(db: MockDb, tenantId: string): Res<'/packing-stations', 'get'> {
  const stored = backlogStore(db).packing[tenantId];
  if (stored) return stored;
  const tenant = db.tenants.find((t) => t.id === tenantId);
  if (tenant?.vertical !== 'logistics') return { stations: [], updated_at: null };
  const cams = db.cameras.filter((c) => c.tenant_id === tenantId).slice(0, 3);
  return { stations: cams.map((c, i) => ({ id: `PK-${i + 1}`, name: `Packing table ${i + 1}`, camera_id: c.id ?? '', site_id: c.site_id ?? '', pre_s: 10, post_s: 150, scanner_agent_status: i === 2 ? 'offline' as const : 'online' as const })), updated_at: null };
}
function emergencyConfigOf(db: MockDb, tenantId: string): Res<'/emergency/config', 'get'> {
  const stored = backlogStore(db).emergencyConfig[tenantId];
  if (stored) return stored;
  const site = db.sites.find((s) => s.tenant_id === tenantId);
  const rec = db.recorders.find((r) => r.site_id === site?.id);
  return {
    tenant_id: tenantId, silent_mode: true, live_link_minutes: 30, updated_at: null,
    panic_inputs: site ? [{ id: 'panic-1', kind: 'dvr_alarm_in', recorder_id: rec?.id ?? null, input: 1, site_id: site.id ?? '', label: 'Under-counter button (cash desk)', last_tested_at: iso(db.now - 26 * DAY) }] : [],
    police_contact: { station: site ? 'T. Nagar Police Station (R-1)' : null, phone: site ? '+914424340056' : null, verified: !!site },
  };
}
function placement(c: T.Camera, pack: string, override: boolean, at: number): Res<'/placement-scores', 'post'> {
  const s = rnd(`${c.id}${pack}`, 0, 1);
  const result = s > 0.55 ? 'pass' : s > 0.25 ? 'warn' : 'fail';
  const reasons = result === 'pass' ? [] : result === 'warn' ? [i18n('Counter is only 80% visible; tilt down slightly.', 'கவுண்டர் 80% மட்டுமே தெரிகிறது; சற்று கீழே சாய்க்கவும்.')] : [i18n('Faces at the door are under 40 px; move the camera closer or zoom in.', 'வாசலில் முகங்கள் 40 px-க்கும் குறைவு; கேமராவை அருகில் நகர்த்தவும்.')];
  return { camera_id: c.id ?? '', camera_name: c.name ?? '', pack, result, reasons, metrics: { face_px: Math.round(30 + s * 60), counter_visible_pct: Math.round(60 + s * 40), backlight: round(1 - s, 2) }, override, scored_at: iso(at), scored_by: 'Technician' };
}
