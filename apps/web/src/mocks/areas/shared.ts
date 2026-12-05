/**
 * Mock routes used by several UI v2 areas (orchestrator-owned). Each (method, path) here had more than one area
 * definition; it now has exactly one, written so every area's screens and tests are satisfied. Area files must not
 * redefine these paths (`mergeRouteDefs` throws on duplicates).
 *
 * Rows stay in the area stores that seed them (org, admin, dealer-tech, monitor, configure); the handlers read the
 * union of those stores and write to one designated store, so the order of registration never changes behaviour.
 *
 * | Route | Areas | Writes to |
 * |---|---|---|
 * | GET /attendance, POST /attendance, PATCH /attendance/{id} | monitor, org | monitor store |
 * | POST /legal-holds | monitor (case file), org | org store (+ marks held clips / packs) |
 * | GET /invoice-lines, GET /payments | admin, org | — |
 * | POST /support-tickets | auth-shared, dealer-tech, org | db.tickets |
 * | GET/POST /support-ticket-comments | admin, dealer-tech, org | org store |
 * | GET /site-connectors | configure, dealer-tech | — |
 * | PATCH /cameras/{id} (core override) | configure, dealer-tech | db.cameras |
 */
import type * as T from '@/lib/api/types';
import type { MockDb } from '../fixtures';
import { audit, byQuery, findScoped, invalid, isUuid, mockRoute, newest, notFound, nowIso, paginate, problem, scope, type Ctx, type RouteDef } from '../kit';
import { adminStore } from './admin.fixtures';
import { ifMatch } from './configure';
import { configureStore } from './configure.fixtures';
import { isDealer, jobSites, linkedTenants, techCamera } from './dealer-tech';
import { dealerTechStore } from './dealer-tech.fixtures';
import { MON, monitorId, monitorStore, type Attendance } from './monitor.fixtures';
import { oid, orgStore } from './org.fixtures';

const istDate = (ms: number) => new Date(ms + 330 * 60_000).toISOString().slice(0, 10);
const uniqueById = <X extends { id?: string | null }>(rows: X[]) => {
  const seen = new Set<string>();
  return rows.filter((r) => {
    const k = r.id ?? '';
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};

// ---------------------------------------------------------------------------------------------------------------
// Attendance: monitor seeds 30 days for Lakshmi, org seeds 14 days for a few staff of both tenants. One row per
// (staff, day): the monitor row wins.
// ---------------------------------------------------------------------------------------------------------------
function attendanceRows(db: MockDb): Attendance[] {
  const mon = monitorStore(db).attendance;
  const key = (r: { staff_id?: string | null; work_date?: string | null }) => `${r.staff_id}|${r.work_date}`;
  const taken = new Set(mon.map(key));
  return [...mon, ...(orgStore(db).attendance as Attendance[]).filter((r) => !taken.has(key(r)))];
}

// ---------------------------------------------------------------------------------------------------------------
// Support tickets: who may see a ticket, and whether the caller is WatchMAN support staff.
// ---------------------------------------------------------------------------------------------------------------
const isSupportStaff = (ctx: Ctx) => ctx.platform || ctx.perms.has('support_ticket:manage');
const ticketVisible = (db: MockDb, ctx: Ctx, t: T.SupportTicket) =>
  ctx.platform && !ctx.readOnly ? true : isDealer(ctx) ? linkedTenants(db, ctx).includes(t.tenant_id ?? '') : t.tenant_id === ctx.tenantId || t.opened_by === ctx.user.id;
const allComments = (db: MockDb): T.Schemas['SupportTicketComments'][] =>
  uniqueById([...orgStore(db).comments, ...adminStore(db).ticketComments, ...dealerTechStore(db).comments]);

export const handlers: RouteDef[] = [
  // ---------------- attendance ----------------
  mockRoute('get', '/attendance', 'attendance:read', ({ ctx, db, query, reply }) => {
    let rows = byQuery(scope(attendanceRows(db), ctx, query), query, ['site_id', 'staff_id']);
    const from = query.get('from');
    const to = query.get('to');
    if (from) rows = rows.filter((r) => (r.work_date ?? '') >= from.slice(0, 10));
    if (to) rows = rows.filter((r) => (r.work_date ?? '') <= to.slice(0, 10));
    return reply(paginate(newest(rows, 'work_date'), query, 200));
  }),
  mockRoute('post', '/attendance', 'attendance:write', async ({ ctx, db, body, reply }) => {
    const b = await body();
    const st = scope(db.staff, ctx).find((x) => x.id === b.staff_id);
    if (!st) return invalid('unknown staff member');
    if (!scope(db.sites, ctx).some((x) => x.id === b.site_id)) return invalid('unknown site');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.work_date ?? ''))) return invalid('work_date must be yyyy-mm-dd');
    if (String(b.work_date) > istDate(Date.now())) return invalid('work_date cannot be in the future');
    if (b.source !== 'manual' && b.source !== 'pin') return invalid('source must be manual or pin');
    if (b.first_in_at && b.last_out_at && Date.parse(b.last_out_at) <= Date.parse(b.first_in_at)) return invalid('last_out_at must be after first_in_at');
    if (attendanceRows(db).some((a) => a.staff_id === st.id && a.work_date === b.work_date)) return problem(409, 'conflict', 'Attendance already marked for that day', 'attendance.duplicate');
    const row: Attendance = {
      id: monitorId(MON.attendance, 5000 + ++db.seq), tenant_id: ctx.tenantId, site_id: b.site_id ?? null, staff_id: st.id, work_date: String(b.work_date), first_in_at: b.first_in_at ?? null, last_out_at: b.last_out_at ?? null,
      source: b.source, confidence: null, camera_id: null, marked_by: ctx.user.id, note: b.note ?? null, created_at: nowIso(), updated_at: nowIso(),
    };
    monitorStore(db).attendance.push(row);
    audit(db, ctx, 'attendance.create', 'attendance', row.id ?? null, { staff_id: st.id, work_date: row.work_date });
    return reply(row, 201);
  }),
  mockRoute('patch', '/attendance/{id}', 'attendance:write', async ({ ctx, db, request, params, body, reply }) => {
    const row = scope(attendanceRows(db), ctx).find((a) => a.id === params.id);
    if (!row) return notFound();
    const ifm = request.headers.get('If-Match');
    if (ifm && ifm !== (row.updated_at ?? '')) return problem(412, 'precondition_failed', 'This record changed since you opened it', 'version_conflict');
    const b = await body();
    const inAt = b.first_in_at !== undefined ? b.first_in_at : row.first_in_at;
    const outAt = b.last_out_at !== undefined ? b.last_out_at : row.last_out_at;
    if (inAt && outAt && Date.parse(outAt) <= Date.parse(inAt)) return invalid('last_out_at must be after first_in_at');
    row.first_in_at = inAt ?? null;
    row.last_out_at = outAt ?? null;
    if (b.note !== undefined) row.note = b.note;
    row.marked_by = ctx.user.id;
    if (row.source === 'face') row.source = 'manual';
    row.updated_at = new Date(Math.max(Date.now(), Date.parse(row.updated_at ?? '') + 1)).toISOString();
    audit(db, ctx, 'attendance.update', 'attendance', row.id ?? null);
    return reply(row);
  }),

  // ---------------- legal holds ----------------
  mockRoute('post', '/legal-holds', 'legal_hold:manage', async ({ ctx, db, body, reply }) => {
    const b = await body();
    if (!['tenant', 'site', 'camera', 'staff', 'records'].includes(String(b.scope ?? ''))) return invalid('scope is invalid');
    if (typeof b.reason !== 'string' || b.reason.trim().length < 5) return invalid('scope and a reason are required');
    if (b.scope === 'site' && !b.site_id) return invalid('site_id is required for a site hold');
    if (b.scope === 'camera' && !b.camera_id) return invalid('camera_id is required for a camera hold');
    if (b.scope === 'staff' && !b.staff_id) return invalid('staff_id is required for a staff hold');
    if (b.scope === 'records' && !(b.record_ids ?? []).length) return invalid('record_ids are required for a records hold');
    const h: T.Schemas['LegalHolds'] = {
      id: oid(8410, 900 + ++db.seq), tenant_id: ctx.tenantId, scope: b.scope!, reason: b.reason.trim(), case_ref: b.case_ref ?? null, site_id: b.site_id ?? null, camera_id: b.camera_id ?? null, staff_id: b.staff_id ?? null,
      record_ids: b.record_ids ?? [], from_ts: b.from_ts ?? null, to_ts: b.to_ts ?? null, created_at: nowIso(), created_by: ctx.user.id, updated_at: nowIso(), released_at: null, released_by: null,
    };
    orgStore(db).legalHolds.unshift(h);
    // Records holds freeze the held clips and evidence packs (monitor case file).
    for (const rid of h.record_ids ?? []) {
      const c = scope(db.clips, ctx).find((x) => x.id === rid);
      if (c) {
        c.legal_hold = true;
        c.expires_at = null;
      }
      const p = scope(db.evidencePacks, ctx).find((x) => x.id === rid);
      if (p) p.legal_hold = true;
    }
    audit(db, ctx, 'legal_hold.place', 'legal_holds', h.id ?? null, { scope: h.scope, case_ref: h.case_ref });
    return reply(h, 201);
  }),

  // ---------------- billing (tenant billing + admin invoicing) ----------------
  // Org seeds lines for the tenant invoices it shows; admin seeds lines for the rest (and stores lines of invoices it
  // creates). One set of lines per invoice: org's when it has any.
  mockRoute('get', '/invoice-lines', ['billing:read', 'plan:manage', 'billing:manage'], ({ ctx, db, query, reply }) => {
    const org = orgStore(db).invoiceLines;
    const orgInvoices = new Set(org.map((l) => l.invoice_id));
    const rows = [...org, ...adminStore(db).invoiceLines.filter((l) => !orgInvoices.has(l.invoice_id))];
    return reply(paginate(byQuery(scope(rows, ctx, query, true), query, ['invoice_id']), query, 200));
  }),
  mockRoute('get', '/payments', ['billing:read', 'billing:manage'], ({ ctx, db, query, reply }) =>
    reply(paginate(newest(byQuery(scope(uniqueById([...db.payments, ...orgStore(db).payments]), ctx, query, true), query, ['invoice_id', 'status']), 'created_at'), query, 200))),

  // ---------------- support tickets ----------------
  // Customers open tickets for their tenant; dealers on behalf of a linked customer (tenant_id required); staff for
  // any tenant (tenant_id optional).
  mockRoute('post', '/support-tickets', ['support_ticket:create', 'support_ticket:manage'], async ({ ctx, db, body, reply }) => {
    const b = await body();
    const subject = typeof b.subject === 'string' ? b.subject.trim() : '';
    if (subject.length < 3 || subject.length > 300) return invalid('subject must be 3–300 characters');
    const dealer = isDealer(ctx);
    const tenantId = dealer || ctx.platform ? (isUuid(b.tenant_id) ? b.tenant_id : null) : ctx.tenantId;
    if (dealer && (!tenantId || !linkedTenants(db, ctx).includes(tenantId))) return invalid('tenant_id must be one of your customers');
    if (b.site_id && !db.sites.some((s) => s.id === b.site_id && (!tenantId || s.tenant_id === tenantId))) return invalid('site_id is not a site of this tenant');
    const priority = b.priority ?? 'p3';
    const slaH = { p1: 4, p2: 8, p3: 24, p4: 72 }[priority] ?? 24;
    const tk: T.SupportTicket = {
      id: oid(8411, 900 + ++db.seq), number: Math.max(1000, ...db.tickets.map((x) => x.number ?? 0)) + 1, tenant_id: tenantId, subject, description: b.description ?? null, category: b.category ?? 'general', priority, status: 'open',
      channel: b.channel ?? 'web', site_id: b.site_id ?? null, related_alert_id: b.related_alert_id ?? null, opened_by: ctx.user.id, assignee_id: null, created_at: nowIso(), updated_at: nowIso(),
      sla_due_at: new Date(Date.now() + slaH * 3_600_000).toISOString(), resolved_at: null,
    };
    db.tickets.unshift(tk);
    audit(db, ctx, 'support_ticket.create', 'support_tickets', tk.id ?? null, { number: tk.number, priority, ...(dealer ? { on_behalf_of: tenantId } : {}) });
    return reply(tk, 201);
  }),
  mockRoute('get', '/support-ticket-comments', ['support_ticket:read', 'support_ticket:manage'], ({ ctx, db, query, reply }) => {
    const ticketId = query.get('ticket_id');
    const visible = new Set(db.tickets.filter((t) => ticketVisible(db, ctx, t)).map((t) => t.id));
    const staff = isSupportStaff(ctx);
    // Internal notes are never shown to customers or dealers.
    const rows = allComments(db).filter((c) => visible.has(c.ticket_id ?? '') && (!ticketId || c.ticket_id === ticketId) && (staff || !c.internal));
    return reply(paginate([...rows].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))), query, 200));
  }),
  mockRoute('post', '/support-ticket-comments', ['support_ticket:create', 'support_ticket:manage', 'support_ticket:read'], async ({ ctx, db, body, reply }) => {
    const b = await body();
    const tk = db.tickets.find((t) => t.id === b.ticket_id && ticketVisible(db, ctx, t));
    if (!tk) return invalid('unknown ticket');
    const text = typeof b.body === 'string' ? b.body.trim() : '';
    if (!text) return invalid('message is empty');
    if (text.length > 5000) return invalid('comment must be at most 5000 characters');
    if (tk.status === 'closed') return problem(409, 'conflict', 'closed tickets cannot be commented on', 'ticket.closed');
    const staff = isSupportStaff(ctx);
    const c: T.Schemas['SupportTicketComments'] = { id: oid(8412, 900 + ++db.seq), ticket_id: tk.id, tenant_id: tk.tenant_id, author_id: ctx.user.id, body: text, internal: staff ? b.internal === true : false, attachment_keys: b.attachment_keys ?? [], created_at: nowIso() };
    orgStore(db).comments.push(c);
    // A reply reopens a ticket waiting on the customer. Only that changes the ticket row (and so its If-Match
    // version); a plain comment does not, so an open ticket screen can still change status without a reload.
    if (!staff && (tk.status === 'pending_customer' || tk.status === 'resolved')) {
      tk.status = 'open';
      tk.updated_at = nowIso();
    }
    audit(db, ctx, c.internal ? 'support_ticket.internal_note' : 'support_ticket.reply', 'support_tickets', tk.id ?? null, { internal: c.internal });
    return reply(c, 201);
  }),

  // ---------------- site connectors ----------------
  // Configure seeds one connector per customer site; dealer-tech adds pending / unassigned ones. One per site:
  // configure's wins. Dealers see their linked customers', technicians the sites of their open jobs.
  mockRoute('get', '/site-connectors', ['connector:read', 'site:read', 'dealer:manage_tenants', 'survey:read'], ({ ctx, db, query, reply }) => {
    const cfg = configureStore(db).siteConnectors;
    const sites = new Set(cfg.map((c) => c.site_id));
    const all = [...cfg, ...dealerTechStore(db).connectors.filter((c) => !c.site_id || !sites.has(c.site_id))];
    const rows = ctx.platform && !ctx.readOnly
      ? scope(all, ctx, query, true)
      : isDealer(ctx) ? all.filter((c) => linkedTenants(db, ctx).includes(c.tenant_id ?? ''))
        : ctx.tenantId ? all.filter((c) => c.tenant_id === ctx.tenantId)
          : all.filter((c) => jobSites(db, ctx).has(c.site_id ?? ''));
    return reply(paginate(byQuery(rows, query, ['site_id', 'tenant_id']), query));
  }),

  // ---------------- cameras ----------------
  // Configure: If-Match + every field; dealer-tech: technicians may edit cameras of the sites of their open jobs.
  mockRoute('patch', '/cameras/{id}', ['camera:write', 'survey:write'], async ({ ctx, db, params, request, body, reply }) => {
    const cam = ctx.perms.has('camera:write') ? findScoped(db.cameras, ctx, params.id!) : techCamera(db, ctx, params.id!);
    if (!cam) return notFound();
    const conflict = ifMatch(request, cam.config_version, 'camera');
    if (conflict) return conflict;
    const b = await body();
    if (b.name !== undefined) {
      if (!b.name.trim()) return invalid('name is required');
      if (db.cameras.some((c) => c !== cam && c.site_id === cam.site_id && c.name?.toLowerCase() === b.name!.trim().toLowerCase())) return problem(409, 'conflict', 'A camera with this name already exists at the site');
      cam.name = b.name.trim();
    }
    if (b.analysis_enabled !== undefined) cam.analysis_enabled = b.analysis_enabled;
    if (b.use_main_stream !== undefined) cam.use_main_stream = b.use_main_stream;
    if (b.kind !== undefined) cam.kind = b.kind;
    if (b.analysis_fps !== undefined) cam.analysis_fps = b.analysis_fps;
    if (b.codec !== undefined) cam.codec = b.codec;
    if (b.channel !== undefined) cam.channel = b.channel;
    if (b.resolution !== undefined) cam.resolution = b.resolution;
    if (b.credentials !== undefined) cam.credentials_updated_at = nowIso();
    cam.updated_at = nowIso();
    cam.config_version = (cam.config_version ?? 0) + 1;
    audit(db, ctx, 'camera.update', 'cameras', cam.id ?? null);
    return reply(cam);
  }, { override: true }),
];
