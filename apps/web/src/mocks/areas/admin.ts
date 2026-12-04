/**
 * Mock gateway routes owned by the `admin` area (super-admin console, docs/ui-rebuild/SCREENS.md).
 *
 * Adds the spec operations the admin screens use that had no mock yet (plan / invoice / flag / incident / ticket
 * detail reads, invoice lines and drafts, ticket comments, rule-definition edits, retention policy create/delete)
 * and replaces a few core / platform handlers with richer or stricter versions (`{ override: true }`):
 * If-Match version checks (412) on plans and flags, and fuller WhatsApp / stream-fleet data.
 */
import type * as T from '@/lib/api/types';
import { asArray, asNumber, asRecord, asString, toJson } from '@/lib/api/json';
import { audit, byQuery, invalid, isUuid, mockRoute, newest, nextId, notFound, nowIso, paginate, problem, scope, type RouteDef } from '../kit';
import type { MockDb } from '../fixtures';
import { adminStore } from './admin.fixtures';


/**
 * Optimistic concurrency: the client sends the row's `updated_at` it last read as `If-Match` (a weak ETag);
 * a different value means someone else wrote in between (412).
 */
function ifMatchFails(request: Request, row: { updated_at?: string | null }): boolean {
  const h = request.headers.get('if-match');
  return h !== null && h !== '' && h !== (row.updated_at ?? '');
}
const conflict = () => problem(412, 'version_conflict', 'This record was changed by someone else. Reload and try again.');

export const handlers: RouteDef[] = [
  // ---- plans ----------------------------------------------------------------------------------------------------
  mockRoute('patch', '/plans/{id}', 'plan:manage', async ({ ctx, db, params, request, body, reply }) => {
    const p = db.plans.find((x) => x.id === params.id);
    if (!p) return notFound();
    if (ifMatchFails(request, p)) return conflict();
    const b = await body();
    if (b.price_paise !== undefined) {
      if (!Number.isInteger(b.price_paise) || b.price_paise < 0) return invalid('price_paise must be a non-negative integer');
      p.price_paise = b.price_paise;
    }
    // Deactivating a plan in use only hides it from new sign-ups; existing subscriptions continue.
    if (b.active !== undefined) p.active = b.active;
    if (b.name !== undefined) p.name = toJson(b.name);
    if (b.description !== undefined) p.description = b.description;
    if (b.max_cameras !== undefined) p.max_cameras = b.max_cameras;
    if (b.features !== undefined) p.features = toJson(b.features);
    if (b.retention_days !== undefined) {
      if (b.retention_days !== null && ![30, 90, 365].includes(b.retention_days)) return invalid('retention_days must be 30, 90 or 365');
      p.retention_days = b.retention_days;
    }
    p.updated_at = nowIso();
    audit(db, ctx, 'plan.update', 'plans', p.id ?? null, { price_paise: p.price_paise, active: p.active, effective: 'next cycle' });
    return reply(p);
  }, { override: true }),

  // ---- invoices -------------------------------------------------------------------------------------------------
  mockRoute('get', '/invoice-lines', ['billing:read', 'plan:manage', 'billing:manage'], ({ ctx, db, query, reply }) => {
    const rows = scope(adminStore(db).invoiceLines, ctx, query, true);
    return reply(paginate(byQuery(rows, query, ['invoice_id']), query, 200));
  }),
  mockRoute('get', '/payments', ['billing:read', 'billing:manage'], ({ ctx, db, query, reply }) => {
    const rows = scope(db.payments, ctx, query, true);
    return reply(paginate([...byQuery(rows, query, ['invoice_id', 'status'])].sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? '')), query, 200));
  }),
  mockRoute('post', '/invoices', 'billing:manage', async ({ ctx, db, body, reply }) => {
    const b = await body();
    const tenant = db.tenants.find((t) => t.id === b.tenant_id);
    if (!tenant) return invalid('tenant_id must be an existing customer');
    const lines = asArray(b.lines).map(asRecord);
    if (!lines.length) return invalid('add at least one line');
    for (const l of lines) {
      if (asString(l.description).trim().length < 3) return invalid('every line needs a description');
      if (!Number.isInteger(l.quantity) || (l.quantity as number) < 1) return invalid('quantity must be a whole number ≥ 1');
      if (!Number.isInteger(l.unit_price_paise) || (l.unit_price_paise as number) < 0) return invalid('unit price must be ≥ 0');
    }
    const subtotal = lines.reduce((s, l) => s + (l.quantity as number) * (l.unit_price_paise as number) - (asNumber(l.discount_paise) ?? 0), 0);
    const inter = (tenant.state_code ?? '33') !== '33';
    const id = nextId(db, 503);
    const inv: T.Invoice = {
      id, tenant_id: tenant.id, subscription_id: b.subscription_id ?? db.subscriptions.find((s) => s.tenant_id === tenant.id)?.id ?? null, number: null, status: 'draft', currency: 'INR', gst_rate_bps: 1800,
      period_start: b.period_start ?? null, period_end: b.period_end ?? null, issue_date: null, due_date: null, subtotal_paise: subtotal, taxable_paise: subtotal, discount_paise: 0,
      cgst_paise: inter ? 0 : Math.round(subtotal * 0.09), sgst_paise: inter ? 0 : Math.round(subtotal * 0.09), igst_paise: inter ? Math.round(subtotal * 0.18) : 0, total_paise: Math.round(subtotal * 1.18), amount_paid_paise: 0,
      customer_legal_name: tenant.legal_name ?? tenant.name ?? '', customer_gstin: tenant.gstin ?? null, place_of_supply: tenant.state_code ?? '33', supplier_gstin: '33AACCW7788M1Z2', supplier_state_code: '33',
      reverse_charge: b.reverse_charge ?? false, notes: b.notes ?? null, created_at: nowIso(), updated_at: nowIso(),
    };
    db.invoices.push(inv);
    const store = adminStore(db);
    lines.forEach((l) => store.invoiceLines.push({ id: nextId(db, 512), invoice_id: id, tenant_id: tenant.id, description: asString(l.description), quantity: l.quantity as number, unit_price_paise: l.unit_price_paise as number, discount_paise: asNumber(l.discount_paise) ?? 0, amount_paise: (l.quantity as number) * (l.unit_price_paise as number), sac_code: asString(l.sac_code) || '998319', plan_id: isUuid(l.plan_id) ? l.plan_id : null, created_at: nowIso() }));
    audit(db, ctx, 'invoice.create', 'invoices', id, { tenant_id: tenant.id, total_paise: inv.total_paise });
    return reply(inv, 201);
  }),

  // ---- feature flags --------------------------------------------------------------------------------------------
  mockRoute('patch', '/feature-flags/{id}', 'feature_flag:manage', async ({ ctx, db, params, request, body, reply }) => {
    const f = db.flags.find((x) => x.id === params.id);
    if (!f) return notFound();
    if (ifMatchFails(request, f)) return conflict();
    const b = await body();
    if (b.rollout_percent !== undefined && (!Number.isInteger(b.rollout_percent) || b.rollout_percent < 0 || b.rollout_percent > 100)) return invalid('rollout_percent must be 0–100');
    if (b.enabled !== undefined) f.enabled = b.enabled;
    if (b.rollout_percent !== undefined) f.rollout_percent = b.rollout_percent;
    if (b.description !== undefined) f.description = b.description;
    if (b.expires_at !== undefined) f.expires_at = b.expires_at;
    if (b.is_kill_switch !== undefined) f.is_kill_switch = b.is_kill_switch;
    f.updated_at = nowIso();
    f.updated_by = ctx.user.id;
    audit(db, ctx, 'feature_flag.update', 'feature_flags', f.id ?? null, { key: f.key, enabled: f.enabled, rollout: f.rollout_percent, tenant_id: f.tenant_id });
    return reply(f);
  }, { override: true }),
  mockRoute('delete', '/feature-flags/{id}', 'feature_flag:manage', ({ ctx, db, params, reply }) => {
    const f = db.flags.find((x) => x.id === params.id);
    if (!f) return notFound();
    if (f.is_kill_switch && !f.tenant_id) return problem(409, 'conflict', 'global kill switches cannot be deleted; turn them off instead', 'flag.kill_switch');
    db.flags = db.flags.filter((x) => x.id !== f.id);
    audit(db, ctx, 'feature_flag.delete', 'feature_flags', f.id ?? null, { key: f.key, tenant_id: f.tenant_id });
    return reply(undefined, 204);
  }),

  // ---- rule catalog -----------------------------------------------------------------------------------------------
  mockRoute('patch', '/rule-definitions/{id}', 'feature_flag:manage', async ({ ctx, db, params, request, body, reply }) => {
    const r = db.ruleDefinitions.find((x) => x.id === params.id);
    if (!r) return notFound();
    const h = request.headers.get('if-match');
    if (h && h !== String(r.version ?? 1)) return conflict();
    const b = await body();
    if (b.default_cooldown_s !== undefined && (!Number.isInteger(b.default_cooldown_s) || b.default_cooldown_s < 0 || b.default_cooldown_s > 86_400)) return invalid('cooldown must be 0–86400 seconds');
    if (b.default_thresholds !== undefined) {
      const schema = asRecord(r.threshold_schema);
      for (const [k, v] of Object.entries(asRecord(b.default_thresholds))) {
        const s = asRecord(asRecord(schema.properties)[k] ?? schema[k]);
        const n = asNumber(v);
        if (n === null) return invalid(`threshold ${k} must be a number`);
        if (asNumber(s.minimum) !== null && n < (asNumber(s.minimum) as number)) return invalid(`threshold ${k} is below the minimum ${s.minimum}`);
        if (asNumber(s.maximum) !== null && n > (asNumber(s.maximum) as number)) return invalid(`threshold ${k} is above the maximum ${s.maximum}`);
      }
      r.default_thresholds = toJson(b.default_thresholds);
    }
    if (b.default_severity !== undefined) r.default_severity = b.default_severity;
    if (b.default_cooldown_s !== undefined) r.default_cooldown_s = b.default_cooldown_s;
    if (b.enabled !== undefined) r.enabled = b.enabled;
    r.version = (r.version ?? 1) + 1;
    r.updated_at = nowIso();
    audit(db, ctx, 'rule_definition.update', 'rule_definitions', r.id ?? null, { version: r.version });
    return reply(r);
  }),

  // ---- incidents --------------------------------------------------------------------------------------------------

  // ---- support tickets ---------------------------------------------------------------------------------------------
  mockRoute('get', '/support-ticket-comments', ['support_ticket:manage', 'support_ticket:read'], ({ ctx, db, query, reply }) => {
    const rows = scope(adminStore(db).ticketComments, ctx, query, true).filter((c) => ctx.platform || !c.internal);
    return reply(paginate([...byQuery(rows, query, ['ticket_id'])].sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? '')), query, 200));
  }),
  mockRoute('post', '/support-ticket-comments', ['support_ticket:manage', 'support_ticket:read'], async ({ ctx, db, body, reply }) => {
    const b = await body();
    const tk = scope(db.tickets, ctx, undefined, true).find((x) => x.id === b.ticket_id);
    if (!tk) return invalid('unknown ticket');
    const text = asString(b.body).trim();
    if (text.length < 2 || text.length > 5000) return invalid('comment must be 2–5000 characters');
    const c: T.Schemas['SupportTicketComments'] = { id: nextId(db, 511), ticket_id: tk.id, tenant_id: tk.tenant_id, author_id: ctx.user.id, body: text, internal: ctx.platform ? b.internal === true : false, attachment_keys: [], created_at: nowIso() };
    adminStore(db).ticketComments.push(c);
    tk.updated_at = nowIso();
    audit(db, ctx, c.internal ? 'support_ticket.internal_note' : 'support_ticket.reply', 'support_tickets', tk.id ?? null);
    return reply(c, 201);
  }),

  // ---- retention policies --------------------------------------------------------------------------------------------
  mockRoute('post', '/retention-policies', 'retention:manage', async ({ ctx, db, body, reply }) => {
    const b = await body();
    const days = asNumber(b.retention_days);
    if (!b.data_class) return invalid('data_class is required');
    if (days === null || !Number.isInteger(days) || days < 1 || days > 3650) return invalid('retention_days must be 1–3650');
    if (b.data_class === 'audit_logs' && days < 365) return invalid('audit logs are kept at least 365 days');
    const tenantId = ctx.platform ? (b.tenant_id ?? null) : ctx.tenantId;
    if (db.retentionPolicies.some((r) => r.data_class === b.data_class && (r.tenant_id ?? null) === tenantId)) return problem(409, 'conflict', 'a policy for this data class already exists in this scope', 'retention.duplicate');
    const r: T.RetentionPolicy = { id: nextId(db, 517), tenant_id: tenantId, data_class: b.data_class, retention_days: days, action: b.action ?? 'delete', enabled: b.enabled ?? true, updated_by: ctx.user.id, created_at: nowIso(), updated_at: nowIso() };
    db.retentionPolicies.push(r);
    audit(db, ctx, 'retention_policy.create', 'retention_policies', r.id ?? null, { data_class: r.data_class, days });
    return reply(r, 201);
  }),
  mockRoute('delete', '/retention-policies/{id}', 'retention:manage', ({ ctx, db, params, reply }) => {
    const r = scope(db.retentionPolicies, ctx, undefined, true).find((x) => x.id === params.id);
    if (!r) return notFound();
    if (r.data_class === 'audit_logs') return problem(409, 'conflict', 'the audit-log policy cannot be removed', 'retention.audit_required');
    db.retentionPolicies = db.retentionPolicies.filter((x) => x.id !== r.id);
    audit(db, ctx, 'retention_policy.delete', 'retention_policies', r.id ?? null, { data_class: r.data_class });
    return reply(undefined, 204);
  }),

];

/** Exposed for tests: the newest audit action recorded (cross-checks that admin writes are audited). */
export const latestAudit = (db: MockDb) => newest(db.audit, 'occurred_at')[0];
