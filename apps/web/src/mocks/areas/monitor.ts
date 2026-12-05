/**
 * Mock handlers owned by the `monitor` area: the contract operations the monitor screens use that the core
 * handlers do not cover (clips, evidence-pack reads, case files, attendance, reports, ERP + reconciliation,
 * legal holds), plus overrides that add tenant scoping, If-Match (412) and idempotency to the incident writes.
 * GET-by-id routes are not mocked yet: src/mocks/contract.test.ts has no sample parameters for them, so the screens
 * resolve details from the list operations (see the report: shared-file patch).
 * Rows live in the shared tables (db.clips, db.incidents, …) and in `monitorStore(db)`.
 */
import type * as T from '@/lib/api/types';
import { toJson } from '@/lib/api/json';
import type { MockDb } from '../fixtures';
import { audit, byQuery, invalid, isUuid, mockRoute, newest, notFound, nowIso, paginate, problem, scope, type Ctx, type RouteDef } from '../kit';
import { MON, monitorId, monitorStore, sha256Of, type Report } from './monitor.fixtures';

const DAY = 86_400_000;
const istDate = (ms: number) => new Date(ms + 330 * 60_000).toISOString().slice(0, 10);
const inRange = (at: string | null | undefined, query: URLSearchParams) => {
  const from = query.get('from');
  const to = query.get('to');
  if (!at) return !from && !to;
  if (from && at < new Date(from).toISOString()) return false;
  if (to && at > new Date(to).toISOString()) return false;
  return true;
};
const seqOf = (db: MockDb) => ++db.seq;

/** Incidents the caller may see: own tenant rows, plus platform incidents that affect the tenant. */
const visibleIncident = (db: MockDb, ctx: Ctx, id: string) =>
  db.incidents.find((i) => i.id === id && ((ctx.platform && !ctx.readOnly) || i.tenant_id === ctx.tenantId || (!i.tenant_id && (i.affected_tenant_ids ?? []).includes(ctx.tenantId ?? ''))));

const PRIORITIES = ['p1', 'p2', 'p3', 'p4'];
const STATUSES = ['open', 'investigating', 'identified', 'monitoring', 'resolved', 'closed'];

export const handlers: RouteDef[] = [
  // ---------------- clips ----------------
  mockRoute('get', '/clips', 'clip:read', ({ ctx, db, query, reply }) => {
    const rows = byQuery(scope(db.clips, ctx, query), query, ['site_id', 'camera_id', 'event_id', 'status']);
    return reply(paginate(newest(rows, 'created_at'), query, 50));
  }),
  mockRoute('post', '/clips', ['clip:request', 'clip:export'], async ({ ctx, db, body, reply }) => {
    const b = await body();
    if (!isUuid(b.camera_id)) return invalid('camera_id is required');
    const cam = scope(db.cameras, ctx).find((c) => c.id === b.camera_id);
    if (!cam) return notFound();
    const from = Date.parse(String(b.from ?? ''));
    const to = Date.parse(String(b.to ?? ''));
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return invalid('to must be after from');
    if (to - from > 30 * 60_000) return invalid('clips are limited to 30 minutes');
    if (from > Date.now()) return invalid('from must be in the past');
    if (Date.now() - from > 30 * DAY) return problem(422, 'outside_retention', 'That time is outside the recording retention window', 'clip.outside_retention');
    const id = monitorId(MON.clip, 500 + seqOf(db));
    const durS = Math.round((to - from) / 1000);
    const offline = cam.status === 'offline';
    const clip: T.Clip = {
      id, tenant_id: cam.tenant_id, site_id: cam.site_id, camera_id: cam.id, event_id: typeof b.event_id === 'string' ? b.event_id : null, status: offline ? 'failed' : 'ready', quality: b.quality ?? 'main', reason: 'manual',
      from_ts: new Date(from).toISOString(), to_ts: new Date(to).toISOString(), duration_s: durS, size_bytes: offline ? null : durS * 95_000, storage_bucket: 'clips', storage_key: offline ? null : `${cam.tenant_id}/${cam.site_id}/${id}.mp4`,
      sha256: offline ? null : sha256Of(id), error: offline ? 'recorder_unreachable' : null, requested_by: ctx.user.id, created_at: nowIso(), ready_at: offline ? null : nowIso(),
      expires_at: new Date(Date.now() + 30 * DAY).toISOString(), legal_hold: false, updated_at: nowIso(),
    };
    db.clips.push(clip);
    audit(db, ctx, 'clip.request', 'clips', id, { camera_id: cam.id });
    return reply(clip, 202);
  }),

  // ---------------- evidence packs ----------------
  mockRoute('get', '/evidence-packs', 'evidence:read', ({ ctx, db, query, reply }) => {
    let rows = byQuery(scope(db.evidencePacks, ctx, query), query, ['site_id', 'status']);
    const ref = query.get('case_ref');
    if (ref) rows = rows.filter((p) => (p.case_ref ?? '').toLowerCase().includes(ref.toLowerCase()));
    return reply(paginate(newest(rows, 'created_at'), query));
  }),

  // ---------------- legal holds ----------------

  // ---------------- security case files (incidents) ----------------
  mockRoute(
    'post',
    '/incidents',
    'incident:write',
    async ({ ctx, db, request, body, reply }) => {
      const store = monitorStore(db);
      const key = request.headers.get('Idempotency-Key');
      if (key && store.idempotency[key]) {
        const prior = db.incidents.find((i) => i.id === store.idempotency[key]);
        if (prior) return reply(prior, 201);
      }
      const b = await body();
      if (typeof b.title !== 'string' || b.title.trim().length < 5) return invalid('title must be at least 5 characters');
      if (b.priority !== undefined && !PRIORITIES.includes(String(b.priority))) return invalid('priority is invalid');
      const isCase = ctx.platform && !ctx.readOnly ? b.kind === 'security_case' : true;
      const siteId = typeof b.site_id === 'string' ? b.site_id : null;
      if (siteId && !scope(db.sites, ctx, undefined, true).some((s) => s.id === siteId)) return invalid('unknown site');
      const alertIds = (b.alert_ids ?? []).filter((a) => scope(db.alerts, ctx, undefined, true).some((x) => x.id === a));
      const i: T.Incident = {
        id: isCase ? monitorId(MON.incident, 100 + seqOf(db)) : monitorId(MON.incident, 900 + seqOf(db)), kind: isCase ? 'security_case' : (b.kind ?? 'platform'), title: b.title.trim(), description: b.description ?? null,
        priority: b.priority ?? 'p3', status: b.status ?? 'open', tenant_id: isCase ? (ctx.tenantId ?? b.tenant_id ?? null) : (b.tenant_id ?? null), site_id: siteId, affected_services: b.affected_services ?? [], affected_tenant_ids: [],
        alert_ids: alertIds, legal_hold: false, commander_id: ctx.user.id, started_at: nowIso(), detected_at: nowIso(), resolved_at: null, created_at: nowIso(), updated_at: nowIso(),
      };
      db.incidents.push(i);
      if (key) store.idempotency[key] = i.id ?? '';
      db.incidentTimeline.push({ id: seqOf(db), incident_id: i.id, tenant_id: i.tenant_id, kind: 'status_change', body: 'Case opened', internal: false, actor_id: ctx.user.id, data: toJson({ to: i.status }), at: nowIso() });
      audit(db, ctx, 'incident.create', 'incidents', i.id ?? null, { kind: i.kind });
      return reply(i, 201);
    },
    { override: true },
  ),
  mockRoute(
    'patch',
    '/incidents/{id}',
    'incident:write',
    async ({ ctx, db, request, params, body, reply }) => {
      const i = visibleIncident(db, ctx, params.id!);
      if (!i) return notFound();
      if (!ctx.platform && i.tenant_id !== ctx.tenantId) return problem(403, 'forbidden', 'Platform incidents are read-only for tenants');
      const ifMatch = request.headers.get('If-Match');
      if (ifMatch && ifMatch !== (i.updated_at ?? '')) return problem(412, 'precondition_failed', 'The case changed since you opened it', 'version_conflict');
      const b = await body();
      if (b.priority !== undefined && !PRIORITIES.includes(String(b.priority))) return invalid('priority is invalid');
      if (b.status !== undefined && !STATUSES.includes(String(b.status))) return invalid('status is invalid');
      if (b.title !== undefined && (typeof b.title !== 'string' || b.title.trim().length < 5)) return invalid('title must be at least 5 characters');
      const before = { status: i.status, priority: i.priority, commander_id: i.commander_id, legal_hold: i.legal_hold };
      if (b.status !== undefined) {
        i.status = b.status;
        i.resolved_at = b.status === 'resolved' || b.status === 'closed' ? nowIso() : null;
      }
      if (b.priority !== undefined) i.priority = b.priority;
      if (b.title !== undefined) i.title = b.title.trim();
      if (b.description !== undefined) i.description = b.description;
      if (b.legal_hold !== undefined) i.legal_hold = Boolean(b.legal_hold);
      if (b.commander_id !== undefined) i.commander_id = b.commander_id;
      if (b.site_id !== undefined) i.site_id = b.site_id;
      if (b.alert_ids !== undefined) i.alert_ids = (b.alert_ids ?? []).filter((a) => scope(db.alerts, ctx, undefined, true).some((x) => x.id === a));
      i.updated_at = new Date(Math.max(Date.now(), Date.parse(i.updated_at ?? '') + 1)).toISOString();
      const changes: string[] = [];
      if (before.status !== i.status) changes.push(`Status changed to ${i.status}`);
      if (before.priority !== i.priority) changes.push(`Priority changed to ${String(i.priority).toUpperCase()}`);
      if (before.commander_id !== i.commander_id) changes.push('Case owner changed');
      if (before.legal_hold !== i.legal_hold) changes.push(i.legal_hold ? 'Legal hold placed' : 'Legal hold released');
      if (changes.length)
        db.incidentTimeline.push({ id: seqOf(db), incident_id: i.id, tenant_id: i.tenant_id, kind: 'status_change', body: changes.join('; '), internal: false, actor_id: ctx.user.id, data: toJson({ from: before, to: { status: i.status, priority: i.priority } }), at: nowIso() });
      audit(db, ctx, 'incident.update', 'incidents', i.id ?? null, { status: i.status });
      return reply(i);
    },
    { override: true },
  ),
  mockRoute(
    'get',
    '/incident-timeline',
    ['incident:read', 'incident:write'],
    ({ ctx, db, query, reply }) => {
      const rows = db.incidentTimeline.filter((e) => (ctx.platform && !ctx.readOnly) || (e.incident_id ? Boolean(visibleIncident(db, ctx, e.incident_id)) : false));
      return reply(paginate(byQuery(rows, query, ['incident_id']), query, 100));
    },
    { override: true },
  ),
  mockRoute(
    'post',
    '/incident-timeline',
    'incident:write',
    async ({ ctx, db, body, reply }) => {
      const b = await body();
      const inc = typeof b.incident_id === 'string' ? visibleIncident(db, ctx, b.incident_id) : undefined;
      if (!inc) return invalid('unknown incident');
      if (typeof b.body !== 'string' || b.body.trim().length < 3) return invalid('body is required');
      if (b.body.length > 4000) return invalid('body is too long');
      const e: T.IncidentTimelineEntry = {
        id: seqOf(db), incident_id: inc.id, kind: b.kind ?? 'note', body: b.body.trim(), internal: b.internal ?? !inc.tenant_id, actor_id: ctx.user.id, tenant_id: inc.tenant_id ?? null, data: toJson(b.data ?? {}), at: nowIso(),
      };
      db.incidentTimeline.push(e);
      inc.updated_at = new Date(Math.max(Date.now(), Date.parse(inc.updated_at ?? '') + 1)).toISOString();
      audit(db, ctx, 'incident.note', 'incidents', inc.id ?? null, { kind: e.kind });
      return reply(e, 201);
    },
    { override: true },
  ),

  // ---------------- attendance ----------------

  // ---------------- vehicles / ERP ----------------
  mockRoute('get', '/erp-records', ['integration:read', 'vehicle:read', 'report:read'], ({ ctx, db, query, reply }) => {
    let rows = byQuery(scope(monitorStore(db).erp, ctx, query), query, ['site_id', 'record_type', 'external_id', 'document_number']);
    const plate = query.get('vehicle_number')?.toUpperCase().replace(/\s/g, '');
    if (plate) rows = rows.filter((r) => (r.vehicle_number ?? '').replace(/\s/g, '') === plate);
    rows = rows.filter((r) => inRange(r.occurred_at, query));
    return reply(paginate(newest(rows, 'occurred_at'), query, 100));
  }),
  mockRoute('post', '/integrations/reconcile', ['integration:run', 'integration:write', 'vehicle:read'], ({ ctx, db, query, reply }) => {
    const sid = query.get('site_id');
    const seen = scope(db.vehicles, ctx, query).filter((v) => (!sid || v.site_id === sid) && inRange(v.entry_at, query));
    const erp = scope(monitorStore(db).erp, ctx, query).filter((r) => r.vehicle_number && (!sid || r.site_id === sid) && inRange(r.occurred_at, query));
    const expected = new Set(erp.map((r) => (r.vehicle_number ?? '').replace(/\s/g, '')));
    const seenPlates = new Set(seen.map((v) => (v.plate ?? '').replace(/\s/g, '')));
    const matched = [...seenPlates].filter((p) => expected.has(p)).length;
    audit(db, ctx, 'integration.reconcile', 'vehicles_seen', null, { site_id: sid });
    return reply({
      matched, vehicles_seen: seen.length, unknown_vehicles: [...seenPlates].filter((p) => p && !expected.has(p)),
      expected_not_seen: erp.filter((r) => !seenPlates.has((r.vehicle_number ?? '').replace(/\s/g, ''))).map((r) => ({ vehicle_number: r.vehicle_number, document_number: r.document_number, scheduled_at: r.scheduled_at })),
    });
  }),

  // ---------------- generated reports ----------------
  mockRoute('get', '/reports', 'report:read', ({ ctx, db, query, reply }) => reply(paginate(newest(byQuery(scope(monitorStore(db).reports, ctx, query), query, ['kind', 'site_id']), 'created_at'), query))),
  mockRoute('post', '/reports/generate', 'report:read', async ({ ctx, db, body, reply }) => {
    const b = await body();
    if (!['daily_summary', 'weekly', 'monthly'].includes(String(b.kind))) return invalid('kind is invalid');
    const tenant = ctx.platform && !ctx.readOnly ? (b.tenant_id ?? ctx.tenantId) : ctx.tenantId;
    if (!tenant) return invalid('tenant_id is required');
    const date = typeof b.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.date) ? b.date : istDate(Date.now() - DAY);
    const span = b.kind === 'monthly' ? 30 : b.kind === 'weekly' ? 7 : 1;
    const end = Date.parse(`${date}T23:59:59+05:30`);
    const alerts = db.alerts.filter((a) => a.tenant_id === tenant && Date.parse(a.created_at ?? '') > end - span * DAY && Date.parse(a.created_at ?? '') <= end);
    const row: Report = {
      id: monitorId(MON.report, 100 + seqOf(db)), tenant_id: tenant, site_id: b.site_id ?? null, kind: String(b.kind), locale: b.locale ?? 'en', status: 'ready', period_start: new Date(Date.parse(`${date}T00:00:00+05:30`) - (span - 1) * DAY).toISOString(), period_end: new Date(end).toISOString(),
      storage_key: `${tenant}/reports/generated.pdf`, summary: toJson({ alerts: alerts.length, critical: alerts.filter((a) => a.severity === 'critical').length, false_alarm_rate: alerts.length ? alerts.filter((a) => a.status === 'false_alarm').length / alerts.length : 0 }),
      created_at: nowIso(), updated_at: nowIso(),
    };
    monitorStore(db).reports.push(row);
    audit(db, ctx, 'report.generate', 'reports', row.id ?? null, { kind: row.kind });
    return reply(row, 201);
  }),
];
