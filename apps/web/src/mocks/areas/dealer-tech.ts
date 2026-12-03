/**
 * Mock gateway routes owned by the `dealer-tech` area (docs/ui-rebuild/SCREENS.md).
 *
 * Two kinds of definitions:
 *  1. operations of contracts/openapi.yaml that had no mock yet (support-ticket create + comments, site connectors,
 *     technician connector enrolment and speed-test download, survey create and photo upload);
 *  2. `{ override: true }` replacements of core handlers that keep the core behaviour for every caller that already had
 *     access, and add the access the reference RBAC matrix gives dealers and technicians
 *     (supabase/migrations/20261201001200_reference_rbac.sql) but the mock role map does not:
 *     - a dealer reads tenants, sites, site health and support tickets of the customers linked to it (no video);
 *     - a technician reads and commissions the cameras / recorder of the sites of its assigned jobs (job-scoped).
 * Every response is validated against the contract by src/mocks/contract.test.ts.
 */
import type * as T from '@/lib/api/types';
import { asArray, asNumber, asRecord, asString, toJson } from '@/lib/api/json';
import type { MockDb } from '../fixtures';
import { audit, byQuery, findScoped, invalid, isUuid, mockRoute, newest, notFound, nowIso, paginate, problem, scope, snapshotSvg, type Ctx, type RouteDef } from '../kit';
import { DT_BLOCK, dealerTechStore, did, type DtSurveyItem } from './dealer-tech.fixtures';

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------------------------------------------
// Scope helpers
// ---------------------------------------------------------------------------------------------------------------
const dealerIds = (ctx: Ctx) => ctx.me.grants.filter((g) => g.scope_type === 'dealer').map((g) => g.dealer_id ?? '').filter(Boolean);
/** Tenants linked to the caller's dealership (empty for non-dealers). */
const linkedTenants = (db: MockDb, ctx: Ctx) => {
  const ids = dealerIds(ctx);
  return ids.length ? db.dealerTenants.filter((l) => ids.includes(l.dealer_id)).map((l) => l.tenant_id) : [];
};
const isDealer = (ctx: Ctx) => !ctx.platform && dealerIds(ctx).length > 0;

/** Site surveys (= jobs) assigned to the calling technician. */
const myJobs = (db: MockDb, ctx: Ctx) => db.surveys.filter((s) => s.technician_id === ctx.user.id);
/** Sites the technician may commission now: sites of its open (not cancelled / approved) jobs. */
const jobSites = (db: MockDb, ctx: Ctx) =>
  new Set(myJobs(db, ctx).filter((s) => s.status !== 'approved' && !asRecord(asRecord(s.checklist).cancelled).at).map((s) => s.site_id ?? ''));
const techCamera = (db: MockDb, ctx: Ctx, id: string) => {
  const cam = db.cameras.find((c) => c.id === id);
  return cam && jobSites(db, ctx).has(cam.site_id ?? '') ? cam : undefined;
};

// ---------------------------------------------------------------------------------------------------------------
// Technician jobs (one site survey per job; job meta in the checklist jsonb)
// ---------------------------------------------------------------------------------------------------------------
function jobStatus(s: T.SiteSurvey): T.TechJob['status'] {
  const meta = asRecord(s.checklist);
  if (asRecord(meta.cancelled).at) return 'cancelled';
  if (s.status === 'approved') return 'completed';
  if (s.status === 'submitted') return 'submitted';
  return asArray(meta.items).some((i) => asRecord(i).done === true) ? 'in_progress' : 'assigned';
}
function jobOf(db: MockDb, s: T.SiteSurvey): T.TechJob {
  const site = db.sites.find((x) => x.id === s.site_id);
  const tenant = db.tenants.find((x) => x.id === s.tenant_id);
  const addr = asRecord(site?.address);
  const meta = asRecord(s.checklist);
  const kind = meta.kind === 'install' || meta.kind === 'maintenance' ? meta.kind : 'survey';
  const cancelled = asRecord(meta.cancelled);
  return {
    job_id: s.id ?? '', site_id: s.site_id ?? '', site_name: site?.name ?? '', tenant_id: s.tenant_id ?? undefined, tenant_name: tenant?.name ?? '', vertical: tenant?.vertical === 'logistics' ? 'logistics' : 'jewellery',
    kind, status: jobStatus(s), address: [asString(addr.line1), asString(addr.city)].filter(Boolean).join(', '),
    contact_name: asString(meta.contact_name, 'Site manager'), contact_phone_last4: asString(meta.contact_phone_last4, '3211'),
    notes: asString(cancelled.reason) || s.notes || undefined, scheduled_for: toJson(meta.scheduled_for ?? s.created_at), created_at: s.created_at ?? null, updated_at: s.updated_at ?? null,
  };
}
const scheduled = (j: T.TechJob) => (typeof j.scheduled_for === 'string' ? j.scheduled_for : '');

/** Strong-ish ETag of a survey row (its updated_at). */
const surveyEtag = (s: T.SiteSurvey) => `"${s.updated_at ?? ''}"`;

export const handlers: RouteDef[] = [
  // ---- technician -------------------------------------------------------------------------------------------
  mockRoute('get', '/technician/jobs', 'survey:read', ({ ctx, db, reply }) => {
    const rows = (ctx.platform && !ctx.readOnly ? db.surveys : myJobs(db, ctx)).map((s) => jobOf(db, s));
    return reply({ items: rows.sort((a, b) => scheduled(a).localeCompare(scheduled(b))) });
  }, { override: true }),
  mockRoute('get', '/technician/jobs/{id}', 'survey:read', ({ ctx, db, params, reply }) => {
    const s = (ctx.platform && !ctx.readOnly ? db.surveys : myJobs(db, ctx)).find((x) => x.id === params.id);
    return s ? reply(jobOf(db, s)) : notFound();
  }, { override: true }),
  mockRoute('get', '/technician/jobs/{id}/connector', ['connector:write', 'survey:write'], ({ ctx, db, params, reply }) => {
    const s = myJobs(db, ctx).find((x) => x.id === params.id) ?? (ctx.platform ? db.surveys.find((x) => x.id === params.id) : undefined);
    if (!s) return notFound();
    if (jobStatus(s) === 'cancelled') return problem(409, 'conflict', 'this job was reassigned; ask the dispatcher for a new code', 'job.reassigned');
    const store = dealerTechStore(db);
    const prev = store.enrolments[s.id ?? ''];
    const fresh = !prev || Date.now() - prev.issued > 30 * 60_000;
    const code = fresh ? `${Math.random().toString(36).slice(2, 6)}-${Math.random().toString(36).slice(2, 6)}`.toUpperCase() : prev.code;
    if (fresh) store.enrolments[s.id ?? ''] = { code, issued: Date.now() };
    const issued = store.enrolments[s.id ?? '']!.issued;
    const conn = store.connectors.find((c) => c.site_id === s.site_id);
    audit(db, ctx, 'connector.enrolment_code', 'site_connectors', conn?.id ?? null, { job_id: s.id });
    return reply({ job_id: s.id ?? '', site_id: s.site_id ?? undefined, enrollment_code: code, enrollment_expires_at: new Date(issued + 30 * 60_000).toISOString(), endpoint_host: 'wg.watchman.in:51820', status: conn?.status === 'online' ? 'online' : conn?.status === 'offline' ? 'offline' : 'pending', device_model_hint: 'WatchMAN WG-1 (GL.iNet MT300N)' });
  }),
  mockRoute('get', '/technician/speed-test', 'survey:write', async ({ query }) => {
    const bytes = Math.min(Math.max(Number.parseInt(query.get('bytes') ?? '1048576', 10) || 1_048_576, 1024), 5 * 1024 * 1024);
    await delay(60);
    return new Response(new Uint8Array(bytes), { status: 200, headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' } });
  }),

  // ---- site surveys: create, photos, If-Match aware update ---------------------------------------------------
  mockRoute('post', '/site-surveys', 'survey:write', async ({ ctx, db, body, reply }) => {
    const b = await body();
    const site = isUuid(b.site_id) ? db.sites.find((x) => x.id === b.site_id && (ctx.platform || x.tenant_id === ctx.tenantId || linkedTenants(db, ctx).includes(x.tenant_id ?? ''))) : undefined;
    if (!site) return invalid('site_id must be a site you can survey');
    const s: T.SiteSurvey = { id: did(DT_BLOCK.surveys, 100 + ++db.seq), tenant_id: site.tenant_id, site_id: site.id, technician_id: null, status: b.status ?? 'draft', upload_mbps: b.upload_mbps ?? null, jitter_ms: b.jitter_ms ?? null, notes: b.notes ?? null, photo_keys: b.photo_keys ?? [], checklist: toJson(b.checklist ?? { items: [] }), completed_at: null, created_at: nowIso(), updated_at: nowIso() };
    db.surveys.push(s);
    audit(db, ctx, 'survey.create', 'site_surveys', s.id ?? null);
    return reply(s, 201);
  }),
  mockRoute('post', '/site-surveys/photos', 'survey:write', async ({ ctx, db, request, reply }) => {
    const form = await request.formData().catch(() => null);
    const photo = form?.get('photo');
    const surveyId = asString(form?.get('survey_id'));
    if (!form || !(photo instanceof Blob)) return invalid('photo is required');
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(photo.type)) return invalid('photo must be JPEG, PNG or WebP');
    if (photo.size > 5 * 1024 * 1024) return invalid('photo must be 5 MB or smaller');
    const s = db.surveys.find((x) => x.id === surveyId && (x.technician_id === ctx.user.id || ctx.platform));
    if (!s) return invalid('survey_id must be one of your jobs');
    const digest = await crypto.subtle.digest('SHA-256', await photo.arrayBuffer());
    const sha = Array.from(new Uint8Array(digest), (x) => x.toString(16).padStart(2, '0')).join('');
    const ext = photo.type === 'image/png' ? 'png' : photo.type === 'image/webp' ? 'webp' : 'jpg';
    const key = `${s.tenant_id}/surveys/${s.id}/${sha.slice(0, 16)}.${ext}`;
    audit(db, ctx, 'survey.photo_uploaded', 'site_surveys', s.id ?? null, { storage_key: key, sha256: sha });
    return reply({ storage_key: key, bucket: 'surveys', survey_id: s.id ?? '', sha256: sha, size_bytes: photo.size, content_type: photo.type }, 201);
  }),
  mockRoute('patch', '/site-surveys/{id}', 'survey:write', async ({ ctx, db, params, body, request, reply }) => {
    const s = (ctx.tenantId ? scope(db.surveys, ctx) : db.surveys.filter((x) => x.technician_id === ctx.user.id || (ctx.platform && !ctx.readOnly))).find((x) => x.id === params.id);
    if (!s) return notFound();
    if (s.status === 'approved') return problem(409, 'conflict', 'Approved surveys are locked');
    const ifMatch = request.headers.get('if-match');
    if (ifMatch && ifMatch !== '*' && ifMatch !== surveyEtag(s)) return problem(412, 'precondition_failed', 'The job was changed on another device', 'survey.version_conflict');
    const b = await body();
    if (b.checklist !== undefined) {
      const items = asArray(asRecord(b.checklist).items) as DtSurveyItem[];
      if (!items.every((i) => typeof i.id === 'string' && typeof i.done === 'boolean')) return invalid('checklist items need id and done');
      s.checklist = toJson(b.checklist);
    }
    if (b.upload_mbps !== undefined) {
      if (b.upload_mbps < 0 || b.upload_mbps > 10_000) return invalid('upload_mbps out of range');
      s.upload_mbps = b.upload_mbps;
    }
    if (b.jitter_ms !== undefined) s.jitter_ms = b.jitter_ms;
    if (b.notes !== undefined) s.notes = b.notes;
    if (b.photo_keys !== undefined) s.photo_keys = b.photo_keys.slice(0, 50);
    if (b.status !== undefined) {
      if (b.status === 'submitted') {
        const missing = asArray(asRecord(s.checklist).items).filter((i) => asRecord(i).required === true && asRecord(i).done !== true);
        if (missing.length) return invalid(`${missing.length} required checklist item(s) are not done`);
        s.completed_at = nowIso();
      }
      s.status = b.status;
    }
    s.updated_at = new Date(Math.max(Date.now(), Date.parse(s.updated_at ?? '') + 1)).toISOString();
    audit(db, ctx, 'survey.update', 'site_surveys', s.id ?? null, { status: s.status });
    return reply(s);
  }, { override: true }),

  // ---- job-scoped camera access for technicians --------------------------------------------------------------
  mockRoute('get', '/cameras', ['camera:read', 'survey:read'], ({ ctx, db, query, reply }) => {
    const rows = ctx.perms.has('camera:read') ? scope(db.cameras, ctx, query) : db.cameras.filter((c) => jobSites(db, ctx).has(c.site_id ?? ''));
    return reply(paginate(byQuery(rows, query, ['site_id', 'status', 'kind']), query));
  }, { override: true }),
  mockRoute('get', '/recorders', ['camera:read', 'survey:read'], ({ ctx, db, query, reply }) => {
    const rows = ctx.perms.has('camera:read') ? scope(db.recorders, ctx, query) : db.recorders.filter((r) => jobSites(db, ctx).has(r.site_id ?? ''));
    return reply(paginate(byQuery(rows, query, ['site_id']), query));
  }, { override: true }),
  mockRoute('get', '/cameras/{id}/snapshot', ['camera:live_view', 'survey:write'], ({ ctx, db, params, reply }) => {
    const cam = ctx.perms.has('camera:live_view') ? findScoped(db.cameras, ctx, params.id!) : techCamera(db, ctx, params.id!);
    if (!cam) return notFound();
    if (cam.status === 'offline' || cam.status === 'unreachable') return problem(503, 'camera_unavailable', 'No live frame from the stream-gateway shard');
    audit(db, ctx, 'camera.live_view', 'cameras', cam.id ?? null);
    return reply({ camera_id: cam.id ?? undefined, captured_at: nowIso(), expires_at: new Date(Date.now() + 120_000).toISOString(), storage_key: `${cam.tenant_id}/${cam.site_id}/${cam.id}/live-${Date.now()}.jpg`, url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(snapshotSvg(cam))}` });
  }, { override: true }),
  mockRoute('post', '/cameras/{id}/reconnect', ['camera:manage', 'survey:write'], ({ ctx, db, params, reply }) => {
    const cam = ctx.perms.has('camera:manage') ? findScoped(db.cameras, ctx, params.id!) : techCamera(db, ctx, params.id!);
    if (!cam) return notFound();
    const last = db.reconnects[cam.id ?? ''] ?? 0;
    if (Date.now() - last < 30_000) return problem(429, 'rate_limited', 'this camera was reconnected moments ago; wait 30 seconds', 'reconnect_rate_limited');
    db.reconnects[cam.id ?? ''] = Date.now();
    audit(db, ctx, 'camera.reconnect', 'cameras', cam.id ?? null);
    return reply({ camera_id: cam.id ?? '', status: 'reconnecting', shard: (cam.channel ?? 0) % 2, requested_at: nowIso() }, 202);
  }, { override: true }),
  mockRoute('patch', '/cameras/{id}', ['camera:write', 'survey:write'], async ({ ctx, db, params, body, reply }) => {
    const cam = ctx.perms.has('camera:write') ? findScoped(db.cameras, ctx, params.id!) : techCamera(db, ctx, params.id!);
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
  }, { override: true }),
  mockRoute('post', '/recorders/test', ['camera:write', 'camera:credentials_write', 'survey:write'], async ({ ctx, db, body, reply }) => {
    const b = await body();
    if (!ctx.perms.has('camera:write') && !ctx.perms.has('camera:credentials_write') && !(isUuid(b.site_id) && jobSites(db, ctx).has(b.site_id))) return problem(403, 'forbidden', 'site is not on one of your open jobs');
    await delay(300);
    const host = asString(b.host);
    const password = asString(b.password ?? asRecord(b.credentials).password);
    const port = asNumber(b.rtsp_port) ?? 554;
    const site = isUuid(b.site_id) ? db.sites.find((s) => s.id === b.site_id) : undefined;
    const base = { tenant_id: ctx.tenantId ?? site?.tenant_id ?? '', site_id: isUuid(b.site_id) ? b.site_id : null, tested_at: nowIso() };
    if (host.startsWith('192.0.2.')) return reply({ ...base, ok: false, error_code: 'unreachable', message: 'TCP connect timed out', latency_ms: null, channels_detected: null, result: { host, port, reachable: false, latency_ms: 3000, error: 'timeout' } });
    if (password === 'wrong') return reply({ ...base, ok: false, error_code: 'auth_failed', message: 'RTSP 401 Unauthorized', latency_ms: 40, channels_detected: null, result: { host, port, reachable: true, latency_ms: 40, auth_ok: false, auth_scheme: 'digest', rtsp_status: 401 } });
    const model = b.vendor === 'hikvision' || b.vendor === 'prama' ? 'DS-7608NI' : b.vendor === 'cpplus' ? 'CP-UVR-0801' : 'XVR5108HS';
    return reply({ ...base, ok: true, error_code: null, message: null, latency_ms: 38, channels_detected: 8, codec: 'h264', resolution: '1920x1080', substream_ok: true, result: { host, port, reachable: true, latency_ms: 38, auth_ok: true, auth_scheme: 'digest', rtsp_status: 200, server: model, vendor_hint: asString(b.vendor) } });
  }, { override: true }),
  mockRoute('post', '/recorders/discover', ['camera:write', 'survey:write'], async ({ ctx, db, body, reply }) => {
    const b = await body();
    if (!isUuid(b.site_id)) return invalid('site_id is required');
    if (!ctx.perms.has('camera:write') && !jobSites(db, ctx).has(b.site_id)) return problem(403, 'forbidden', 'site is not on one of your open jobs');
    const cidr = asString(b.cidr);
    if (cidr && !/^(10|172\.(1[6-9]|2\d|3[01])|192\.168)\.[\d.]+\/(2[4-9]|3[0-2])$/.test(cidr)) return invalid('cidr must be a private subnet no larger than /24');
    await delay(300);
    const net = cidr ? cidr.split('/')[0]!.split('.').slice(0, 3).join('.') : '10.8.0';
    const site = db.sites.find((s) => s.id === b.site_id);
    return reply({ tenant_id: ctx.tenantId ?? site?.tenant_id ?? '', site_id: b.site_id, scanned: cidr ? 254 : asArray(b.hosts).length, completed_at: nowIso(), found: [
      { host: `${net}.30`, port: 554, reachable: true, latency_ms: 12, auth_ok: false, auth_scheme: 'digest', rtsp_status: 401, vendor_hint: 'hikvision', server: 'Hikvision' },
      { host: `${net}.31`, port: 554, reachable: true, latency_ms: 15, auth_ok: false, auth_scheme: 'basic', rtsp_status: 401, vendor_hint: 'dahua', server: 'Dahua Rtsp Server' },
    ] });
  }, { override: true }),

  // ---- dealer scope: linked customers (no video) --------------------------------------------------------------
  mockRoute('get', '/tenants/{id}', ['tenant:read', 'tenant:create'], ({ ctx, db, params, reply }) => {
    const t = db.tenants.find((x) => x.id === params.id && (ctx.platform || x.id === ctx.tenantId || linkedTenants(db, ctx).includes(x.id ?? '')));
    return t ? reply(t) : notFound();
  }, { override: true }),
  mockRoute('get', '/sites', ['site:read', 'dealer:manage_tenants'], ({ ctx, db, query, reply }) => {
    let rows: T.Site[];
    if (ctx.perms.has('site:read')) rows = scope(db.sites, ctx, query);
    else {
      const linked = linkedTenants(db, ctx);
      const tq = query.get('tenant_id');
      rows = db.sites.filter((s) => linked.includes(s.tenant_id ?? '') && (!tq || s.tenant_id === tq));
    }
    rows = byQuery(rows, query, ['status']);
    const q = query.get('q')?.toLowerCase();
    if (q) rows = rows.filter((s) => `${s.name} ${s.code}`.toLowerCase().includes(q));
    return reply(paginate(rows, query));
  }, { override: true }),
  mockRoute('get', '/sites/{id}/health', ['site:read', 'dealer:manage_tenants'], ({ ctx, db, params, reply }) => {
    const s = ctx.perms.has('site:read') ? findScoped(db.sites, ctx, params.id!) : db.sites.find((x) => x.id === params.id && linkedTenants(db, ctx).includes(x.tenant_id ?? ''));
    if (!s) return notFound();
    const cams = db.cameras.filter((c) => c.site_id === s.id);
    const online = cams.filter((c) => c.status === 'online').length;
    return reply({
      site_id: s.id ?? '', tenant_id: s.tenant_id ?? undefined, name: s.name ?? '', cameras_total: cams.length, cameras_online: online, upload_mbps: s.upload_mbps_tested ?? null, last_heartbeat_at: nowIso(),
      status: online === cams.length ? 'healthy' : online === 0 && cams.length ? 'offline' : 'degraded',
      issues: cams.filter((c) => c.status !== 'online').map((c) => ({ camera_id: c.id ?? null, code: c.status ?? 'offline', message: { en: `${c.name}: ${c.status_reason ?? c.status}` }, since: c.last_frame_at ?? nowIso() })),
    });
  }, { override: true }),
  mockRoute('get', '/site-connectors', ['connector:read', 'site:read', 'dealer:manage_tenants', 'survey:read'], ({ ctx, db, query, reply }) => {
    const all = dealerTechStore(db).connectors;
    const rows = ctx.platform ? all : isDealer(ctx) ? all.filter((c) => linkedTenants(db, ctx).includes(c.tenant_id ?? '')) : ctx.tenantId ? all.filter((c) => c.tenant_id === ctx.tenantId) : all.filter((c) => jobSites(db, ctx).has(c.site_id ?? ''));
    return reply(paginate(byQuery(rows, query, ['site_id', 'tenant_id']), query));
  }),

  // ---- support tickets (dealers act on behalf of linked customers) ----------------------------------------------
  mockRoute('get', '/support-tickets', ['support_ticket:manage', 'support_ticket:read'], ({ ctx, db, query, reply }) => {
    const rows = isDealer(ctx)
      ? db.tickets.filter((t) => linkedTenants(db, ctx).includes(t.tenant_id ?? '') && (!query.get('tenant_id') || t.tenant_id === query.get('tenant_id')))
      : !ctx.platform && !ctx.tenantId
        ? db.tickets.filter((t) => t.opened_by === ctx.user.id)
        : scope(db.tickets, ctx, query, true);
    return reply(paginate(newest(byQuery(rows, query, ['status', 'priority']), 'created_at'), query));
  }, { override: true }),
  mockRoute('post', '/support-tickets', 'support_ticket:create', async ({ ctx, db, body, reply }) => {
    const b = await body();
    if (typeof b.subject !== 'string' || b.subject.trim().length < 3) return invalid('subject is required (3–300 characters)');
    const tenantId = isDealer(ctx) ? (isUuid(b.tenant_id) ? b.tenant_id : null) : ctx.platform ? (isUuid(b.tenant_id) ? b.tenant_id : null) : ctx.tenantId;
    if (isDealer(ctx) && (!tenantId || !linkedTenants(db, ctx).includes(tenantId))) return invalid('tenant_id must be one of your customers');
    const priority = b.priority ?? 'p3';
    const slaH = { p1: 4, p2: 24, p3: 72, p4: 120 }[priority] ?? 72;
    const number = Math.max(1000, ...db.tickets.map((t) => t.number ?? 0)) + 1;
    const tk: T.SupportTicket = { id: did(DT_BLOCK.tickets, 100 + ++db.seq), number, tenant_id: tenantId, site_id: isUuid(b.site_id) ? b.site_id : null, subject: b.subject.trim(), category: b.category ?? 'general', priority, status: 'open', assignee_id: null, channel: b.channel ?? 'web', opened_by: ctx.user.id, related_alert_id: null, created_at: nowIso(), updated_at: nowIso(), sla_due_at: new Date(Date.now() + slaH * 3_600_000).toISOString(), resolved_at: null };
    db.tickets.unshift(tk);
    audit(db, ctx, 'support_ticket.create', 'support_tickets', tk.id ?? null, { on_behalf_of: isDealer(ctx) ? tenantId : null });
    return reply(tk, 201);
  }),
  mockRoute('get', '/support-ticket-comments', ['support_ticket:read', 'support_ticket:manage'], ({ ctx, db, query, reply }) => {
    const ticketId = query.get('ticket_id');
    const visible = new Set((isDealer(ctx) ? db.tickets.filter((t) => linkedTenants(db, ctx).includes(t.tenant_id ?? '')) : ctx.platform ? db.tickets : db.tickets.filter((t) => t.tenant_id === ctx.tenantId || t.opened_by === ctx.user.id)).map((t) => t.id));
    const rows = dealerTechStore(db).comments.filter((c) => visible.has(c.ticket_id ?? '') && (!ticketId || c.ticket_id === ticketId) && (ctx.platform || !c.internal));
    return reply(paginate([...rows].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))), query));
  }),
  mockRoute('post', '/support-ticket-comments', ['support_ticket:create', 'support_ticket:manage'], async ({ ctx, db, body, reply }) => {
    const b = await body();
    const tk = db.tickets.find((t) => t.id === b.ticket_id && (ctx.platform || t.tenant_id === ctx.tenantId || linkedTenants(db, ctx).includes(t.tenant_id ?? '') || t.opened_by === ctx.user.id));
    if (!tk) return invalid('ticket_id must be a ticket you can see');
    if (typeof b.body !== 'string' || !b.body.trim()) return invalid('body is required');
    if (tk.status === 'closed') return problem(409, 'conflict', 'closed tickets cannot be commented on', 'ticket.closed');
    const c = { id: did(DT_BLOCK.comments, 100 + ++db.seq), ticket_id: tk.id ?? null, tenant_id: tk.tenant_id ?? null, author_id: ctx.user.id, body: b.body.trim(), internal: ctx.platform ? (b.internal ?? false) : false, attachment_keys: b.attachment_keys ?? [], created_at: nowIso() };
    dealerTechStore(db).comments.push(c);
    tk.updated_at = nowIso();
    if (tk.status === 'pending_customer') tk.status = 'open';
    return reply(c, 201);
  }),
];
