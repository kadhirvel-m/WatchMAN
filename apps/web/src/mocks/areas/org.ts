/**
 * Mock gateway routes owned by the `org` area (docs/ui-rebuild/SCREENS.md).
 *
 * Add handlers here with `mockRoute(method, specPath, permission, fn)`; the path must be an operation of
 * contracts/openapi.yaml (typed), and src/mocks/contract.test.ts validates every response against it.
 * Do not edit src/mocks/handlers.ts or another area's file. To replace a core handler, pass
 * `{ override: true }` as the 5th argument. Helpers (scope, paginate, audit, problem…) come from ../kit.
 */
import type * as T from '@/lib/api/types';
import { audit, byQuery, findScoped, invalid, newest, notFound, nowIso, paginate, problem, scope, mockRoute, type RouteDef } from '../kit';
import { PERMISSION_CATALOG } from '../fixtures';
import { oid, orgStore } from './org.fixtures';

const etag = (row: { updated_at?: string | null }) => row.updated_at ?? '';
/** `If-Match` check: the client sends the `updated_at` it last read (412 when someone saved in between). */
const stale = (request: Request, row: { updated_at?: string | null }) => {
  const want = request.headers.get('if-match');
  return Boolean(want) && want !== etag(row);
};

export const handlers: RouteDef[] = [
  // ---------------- staff ----------------
  mockRoute('get', '/staff/{id}', 'staff:read', ({ ctx, db, params, reply }) => {
    const s = findScoped(db.staff, ctx, params.id!);
    return s ? reply(s) : notFound();
  }),
  mockRoute('patch', '/staff/{id}', 'staff:write', async ({ ctx, db, params, request, body, reply }) => {
    const s = findScoped(db.staff, ctx, params.id!);
    if (!s) return notFound();
    if (stale(request, s)) return problem(412, 'precondition_failed', 'This staff record was changed by someone else', 'staff.version_mismatch');
    const b = await body();
    if (b.full_name !== undefined && (typeof b.full_name !== 'string' || b.full_name.trim().length < 2)) return invalid('full_name is too short');
    if (b.phone_e164 && !/^\+91[6-9]\d{9}$/.test(b.phone_e164)) return invalid('phone must be an Indian mobile number');
    if (b.employee_code && scope(db.staff, ctx).some((x) => x.id !== s.id && x.employee_code === b.employee_code)) return problem(409, 'conflict', 'employee code already used', 'staff.employee_code_taken');
    for (const k of ['full_name', 'designation', 'employee_code', 'phone_e164', 'site_id', 'attendance_mode', 'active', 'joined_on', 'left_on', 'erp_salesperson_ref'] as const) {
      if (b[k] !== undefined) (s as Record<string, unknown>)[k] = b[k];
    }
    s.updated_at = nowIso();
    audit(db, ctx, 'staff.update', 'staff', s.id ?? null, { fields: Object.keys(b) });
    return reply(s);
  }),
  mockRoute('delete', '/staff/{id}', 'staff:write', ({ ctx, db, params, reply }) => {
    const s = findScoped(db.staff, ctx, params.id!);
    if (!s) return notFound();
    const store = orgStore(db);
    const templates = store.faceTemplates[s.id ?? ''] ?? 0;
    delete store.faceTemplates[s.id ?? ''];
    db.staff = db.staff.filter((x) => x !== s);
    audit(db, ctx, 'staff.delete', 'staff', s.id ?? null, { face_templates_deleted: templates });
    return reply(undefined, 204);
  }),
  // Overrides the core stub so the deleted count reflects the enrolled templates.
  mockRoute('delete', '/staff/{id}/face-templates', 'face_template:delete', ({ ctx, db, params, reply }) => {
    const s = findScoped(db.staff, ctx, params.id!);
    if (!s) return notFound();
    const store = orgStore(db);
    const n = store.faceTemplates[s.id ?? ''] ?? 0;
    delete store.faceTemplates[s.id ?? ''];
    audit(db, ctx, 'face_template.delete', 'staff', s.id ?? null, { templates: n });
    return reply({ deleted: n });
  }, { override: true }),
  // SHARED: monitor also lists attendance. If the monitor area defines GET /attendance, keep one definition.
  mockRoute('get', '/attendance', 'attendance:read', ({ ctx, db, query, reply }) => {
    let rows = byQuery(scope(orgStore(db).attendance, ctx, query), query, ['site_id', 'staff_id']);
    const from = query.get('from');
    const to = query.get('to');
    if (from) rows = rows.filter((r) => (r.work_date ?? '') >= from.slice(0, 10));
    if (to) rows = rows.filter((r) => (r.work_date ?? '') <= to.slice(0, 10));
    return reply(paginate(newest(rows, 'work_date'), query, 100));
  }),

  // ---------------- billing ----------------
  // SHARED with admin invoicing (GET /invoices/{id}, GET /invoice-lines, GET /payments).
  mockRoute('get', '/invoices/{id}', ['billing:read', 'plan:manage', 'billing:manage'], ({ ctx, db, params, reply }) => {
    const inv = findScoped(db.invoices, ctx, params.id!);
    return inv ? reply(inv) : notFound();
  }),
  mockRoute('get', '/invoice-lines', ['billing:read', 'plan:manage', 'billing:manage'], ({ ctx, db, query, reply }) =>
    reply(paginate(byQuery(scope(orgStore(db).invoiceLines, ctx, query, true), query, ['invoice_id']), query, 200))),
  mockRoute('get', '/payments', ['billing:read', 'billing:manage'], ({ ctx, db, query, reply }) =>
    reply(paginate(newest(byQuery(scope([...db.payments, ...orgStore(db).payments], ctx, query, true), query, ['invoice_id', 'status']), 'created_at'), query, 100))),

  // ---------------- privacy (P09) ----------------
  mockRoute('get', '/data-requests/{id}', 'data_request:read', ({ ctx, db, params, reply }) => {
    const d = findScoped(db.dataRequests, ctx, params.id!);
    return d ? reply(d) : notFound();
  }),
  mockRoute('post', '/data-requests/{id}/verify', 'data_request:create', async ({ ctx, db, params, body, reply }) => {
    const d = findScoped(db.dataRequests, ctx, params.id!);
    if (!d) return notFound();
    if (d.status !== 'received') return problem(409, 'conflict', `request is ${d.status}`, 'data_request.state');
    const b = await body();
    if (typeof b.method !== 'string' || b.method.trim().length < 3) return invalid('describe how identity was verified');
    Object.assign(d, { status: 'verified', verified_at: nowIso(), verified_by: ctx.user.id, verification_method: b.method.trim(), updated_at: nowIso() });
    audit(db, ctx, 'data_request.verify', 'data_requests', d.id ?? null, { method: d.verification_method });
    return reply(d);
  }),
  mockRoute('post', '/data-requests/{id}/execute', 'data_request:create', ({ ctx, db, params, reply }) => {
    const d = findScoped(db.dataRequests, ctx, params.id!);
    if (!d) return notFound();
    if (d.status !== 'verified') return problem(409, 'conflict', 'verify the requester before executing', 'data_request.not_verified');
    const holds = orgStore(db).legalHolds.filter((h) => h.tenant_id === d.tenant_id && !h.released_at && (h.scope === 'tenant' || (h.scope === 'staff' && h.staff_id && h.staff_id === d.subject_staff_id)));
    if (d.request_type === 'erasure' && holds.length) {
      return problem(409, 'conflict', `An active legal hold (${holds.map((h) => h.case_ref ?? h.id).join(', ')}) blocks erasure of this person's data (P09)`, 'data_request.legal_hold');
    }
    const digest = Array.from({ length: 64 }, (_, i) => '0123456789abcdef'[((d.id ?? '').charCodeAt(i % 36) + i * 5) % 16]).join('');
    const result = d.request_type === 'erasure' ? { events_anonymised: 42, clips_deleted: 6, face_templates_deleted: 3, attendance_rows_anonymised: 118 } : { rows_exported: 164, files: 3 };
    Object.assign(d, { status: 'completed', completed_at: nowIso(), certificate_sha256: digest, result, updated_at: nowIso(), export_storage_key: d.request_type === 'erasure' ? null : `${d.tenant_id}/data_requests/${d.id}/export.zip` });
    if (d.request_type === 'erasure' && d.subject_staff_id) delete orgStore(db).faceTemplates[d.subject_staff_id];
    audit(db, ctx, 'data_request.execute', 'data_requests', d.id ?? null, { type: d.request_type, ...result });
    return reply(d);
  }),
  mockRoute('post', '/data-requests/{id}/reject', 'data_request:create', async ({ ctx, db, params, body, reply }) => {
    const d = findScoped(db.dataRequests, ctx, params.id!);
    if (!d) return notFound();
    if (d.status === 'completed' || d.status === 'rejected') return problem(409, 'conflict', `request is ${d.status}`, 'data_request.state');
    const b = await body();
    if (typeof b.reason !== 'string' || b.reason.trim().length < 5) return invalid('give a reason of at least 5 characters');
    Object.assign(d, { status: 'rejected', rejection_reason: b.reason.trim(), completed_at: nowIso(), updated_at: nowIso() });
    audit(db, ctx, 'data_request.reject', 'data_requests', d.id ?? null, { reason: d.rejection_reason });
    return reply(d);
  }),

  // ---------------- legal holds ----------------
  mockRoute('get', '/legal-holds', 'legal_hold:read', ({ ctx, db, query, reply }) =>
    reply(paginate(newest(byQuery(scope(orgStore(db).legalHolds, ctx, query), query, ['scope']), 'created_at'), query, 100))),
  // SHARED: monitor's incident case file can also place holds.
  mockRoute('post', '/legal-holds', 'legal_hold:manage', async ({ ctx, db, body, reply }) => {
    const b = await body();
    if (!b.scope || typeof b.reason !== 'string' || b.reason.trim().length < 5) return invalid('scope and a reason are required');
    if (b.scope === 'site' && !b.site_id) return invalid('site_id is required for a site hold');
    if (b.scope === 'camera' && !b.camera_id) return invalid('camera_id is required for a camera hold');
    if (b.scope === 'staff' && !b.staff_id) return invalid('staff_id is required for a staff hold');
    if (b.scope === 'records' && !(b.record_ids ?? []).length) return invalid('record_ids are required for a records hold');
    const h: T.Schemas['LegalHolds'] = {
      id: oid(8410, 900 + ++db.seq), tenant_id: ctx.tenantId, scope: b.scope, reason: b.reason.trim(), case_ref: b.case_ref ?? null, site_id: b.site_id ?? null, camera_id: b.camera_id ?? null, staff_id: b.staff_id ?? null,
      record_ids: b.record_ids ?? [], from_ts: b.from_ts ?? null, to_ts: b.to_ts ?? null, created_at: nowIso(), created_by: ctx.user.id, updated_at: nowIso(), released_at: null, released_by: null,
    };
    orgStore(db).legalHolds.unshift(h);
    audit(db, ctx, 'legal_hold.place', 'legal_holds', h.id ?? null, { scope: h.scope, case_ref: h.case_ref });
    return reply(h, 201);
  }),
  mockRoute('get', '/legal-holds/{id}', 'legal_hold:read', ({ ctx, db, params, reply }) => {
    const h = findScoped(orgStore(db).legalHolds, ctx, params.id!);
    return h ? reply(h) : notFound();
  }),
  mockRoute('patch', '/legal-holds/{id}', 'legal_hold:manage', async ({ ctx, db, params, request, body, reply }) => {
    const h = findScoped(orgStore(db).legalHolds, ctx, params.id!);
    if (!h) return notFound();
    if (stale(request, h)) return problem(412, 'precondition_failed', 'This legal hold was changed by someone else', 'legal_hold.version_mismatch');
    if (h.released_at) return problem(409, 'conflict', 'hold already released', 'legal_hold.released');
    const b = await body();
    if (b.case_ref !== undefined) h.case_ref = b.case_ref;
    if (b.reason !== undefined) h.reason = b.reason;
    if (b.released) {
      h.released_at = nowIso();
      h.released_by = ctx.user.id;
    }
    h.updated_at = nowIso();
    audit(db, ctx, b.released ? 'legal_hold.release' : 'legal_hold.update', 'legal_holds', h.id ?? null, { case_ref: h.case_ref, ...(typeof b.released === 'string' ? { reason: b.released } : {}) });
    return reply(h);
  }),

  // ---------------- support ----------------
  mockRoute('post', '/support-tickets', ['support_ticket:create', 'support_ticket:manage'], async ({ ctx, db, body, reply }) => {
    const b = await body();
    if (typeof b.subject !== 'string' || b.subject.trim().length < 5) return invalid('subject is too short');
    const number = Math.max(1000, ...db.tickets.map((x) => x.number ?? 0)) + 1;
    const pr = b.priority ?? 'p3';
    const slaH = { p1: 4, p2: 8, p3: 24, p4: 72 }[pr] ?? 24;
    const tk: T.SupportTicket = {
      id: oid(8411, 900 + ++db.seq), number, tenant_id: ctx.tenantId, subject: b.subject.trim(), description: b.description ?? null, category: b.category ?? 'general', priority: pr, status: 'open', channel: b.channel ?? 'web',
      site_id: b.site_id ?? null, related_alert_id: b.related_alert_id ?? null, opened_by: ctx.user.id, assignee_id: null, created_at: nowIso(), updated_at: nowIso(), sla_due_at: new Date(Date.now() + slaH * 3_600_000).toISOString(), resolved_at: null,
    };
    db.tickets.unshift(tk);
    audit(db, ctx, 'support_ticket.create', 'support_tickets', tk.id ?? null, { number, priority: pr });
    return reply(tk, 201);
  }),
  mockRoute('get', '/support-tickets/{id}', ['support_ticket:read', 'support_ticket:manage'], ({ ctx, db, params, reply }) => {
    const tk = findScoped(db.tickets, ctx, params.id!);
    return tk ? reply(tk) : notFound();
  }),
  // Customers may reopen / close their own tickets and change priority (support_ticket:create); staff keep full control.
  mockRoute('patch', '/support-tickets/{id}', ['support_ticket:manage', 'support_ticket:create'], async ({ ctx, db, params, request, body, reply }) => {
    const tk = findScoped(db.tickets, ctx, params.id!);
    if (!tk) return notFound();
    if (stale(request, tk)) return problem(412, 'precondition_failed', 'This ticket was updated in the meantime', 'ticket.version_mismatch');
    const b = await body();
    const staff = ctx.perms.has('support_ticket:manage');
    if (!staff && (b.assignee_id !== undefined || (b.status && !['open', 'closed', 'resolved'].includes(b.status)))) return problem(403, 'forbidden', 'Only WatchMAN support can assign or set internal states');
    if (b.status !== undefined) {
      tk.status = b.status;
      tk.resolved_at = b.status === 'resolved' || b.status === 'closed' ? nowIso() : null;
    }
    if (b.priority !== undefined) tk.priority = b.priority;
    if (b.category !== undefined) tk.category = b.category;
    if (b.assignee_id !== undefined) tk.assignee_id = b.assignee_id;
    tk.updated_at = nowIso();
    audit(db, ctx, 'support_ticket.update', 'support_tickets', tk.id ?? null, { status: tk.status, priority: tk.priority });
    return reply(tk);
  }, { override: true }),
  mockRoute('get', '/support-ticket-comments', ['support_ticket:read', 'support_ticket:manage'], ({ ctx, db, query, reply }) => {
    const ticketId = query.get('ticket_id');
    let rows = scope(orgStore(db).comments, ctx, query, true).filter((c) => !ticketId || c.ticket_id === ticketId);
    // Internal notes are never shown to customers.
    if (!ctx.perms.has('support_ticket:manage')) rows = rows.filter((c) => !c.internal);
    return reply(paginate([...rows].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))), query, 200));
  }),
  mockRoute('post', '/support-ticket-comments', ['support_ticket:create', 'support_ticket:manage'], async ({ ctx, db, body, reply }) => {
    const b = await body();
    const tk = findScoped(db.tickets, ctx, String(b.ticket_id ?? ''));
    if (!tk) return invalid('unknown ticket');
    if (typeof b.body !== 'string' || !b.body.trim()) return invalid('message is empty');
    const staff = ctx.perms.has('support_ticket:manage');
    const c: T.Schemas['SupportTicketComments'] = { id: oid(8412, 900 + ++db.seq), ticket_id: tk.id, tenant_id: tk.tenant_id, author_id: ctx.user.id, body: b.body.trim(), internal: staff ? Boolean(b.internal) : false, attachment_keys: b.attachment_keys ?? [], created_at: nowIso() };
    orgStore(db).comments.push(c);
    if (!staff && (tk.status === 'pending_customer' || tk.status === 'resolved')) tk.status = 'open';
    tk.updated_at = nowIso();
    audit(db, ctx, 'support_ticket.comment', 'support_tickets', tk.id ?? null, { internal: c.internal });
    return reply(c, 201);
  }),

  // ---------------- roles & organisation profile (core overrides: If-Match + guards) ----------------
  mockRoute('patch', '/roles/{id}', 'role:manage', async ({ ctx, db, params, request, body, reply }) => {
    const r = db.roles.find((x) => x.id === params.id && x.tenant_id === ctx.tenantId && !x.deleted_at);
    if (!r) return db.roles.some((x) => x.id === params.id && x.is_system) ? problem(409, 'conflict', 'Built-in roles cannot be changed', 'role.system') : notFound();
    if (stale(request, r)) return problem(412, 'precondition_failed', 'This role was changed by someone else', 'role.version_mismatch');
    const b = await body();
    if (b.permissions !== undefined) {
      if (!Array.isArray(b.permissions) || !b.permissions.every((p) => PERMISSION_CATALOG.some((c) => c.Key === p && !c.PlatformOnly))) return invalid('unknown or platform-only permission');
      // Never let an administrator remove their own ability to manage access.
      const mine = db.memberships.filter((m) => m.user_id === ctx.user.id && m.tenant_id === ctx.tenantId).map((m) => m.role_key);
      if (mine.includes(r.key ?? '') && (r.permissions ?? []).includes('role:manage') && !b.permissions.includes('role:manage')) {
        const other = db.roles.some((x) => x !== r && mine.includes(x.key ?? '') && (x.permissions ?? []).includes('role:manage'));
        if (!other) return problem(409, 'conflict', 'You would lose the ability to manage roles', 'role.self_lockout');
      }
      r.permissions = b.permissions;
    }
    if (b.name !== undefined) r.name = b.name;
    if (b.description !== undefined) r.description = b.description;
    r.updated_at = nowIso();
    audit(db, ctx, 'role.update', 'roles', r.id ?? null, { permissions: r.permissions?.length ?? 0 });
    return reply(r);
  }, { override: true }),
  mockRoute('patch', '/tenants/{id}', ['tenant:write', 'tenant:create'], async ({ ctx, db, params, request, body, reply }) => {
    const t = db.tenants.find((x) => x.id === params.id && (ctx.platform || x.id === ctx.tenantId));
    if (!t) return notFound();
    if (stale(request, t)) return problem(412, 'precondition_failed', 'The organisation profile was changed by someone else', 'tenant.version_mismatch');
    const b = await body();
    if (b.gstin && !/^[0-3][0-9][A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(b.gstin)) return invalid('GSTIN is not valid');
    for (const k of ['name', 'legal_name', 'gstin', 'default_locale', 'billing_email', 'billing_address', 'state_code', 'timezone', 'settings'] as const) {
      if (b[k] !== undefined) (t as Record<string, unknown>)[k] = b[k];
    }
    t.updated_at = nowIso();
    audit(db, ctx, 'tenant.update', 'tenants', t.id ?? null, { fields: Object.keys(b) });
    return reply(t);
  }, { override: true }),

  // ---------------- audit ----------------
  mockRoute('get', '/audit-logs/{id}', ['audit:read', 'platform:ops'], ({ ctx, db, params, reply }) => {
    const a = findScoped(db.audit, ctx, params.id!);
    return a ? reply(a) : notFound();
  }),
];
