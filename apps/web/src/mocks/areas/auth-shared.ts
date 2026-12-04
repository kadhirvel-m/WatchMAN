/**
 * Mock gateway routes owned by the `auth-shared` area (docs/ui-rebuild/SCREENS.md).
 *
 * Add handlers here with `mockRoute(method, specPath, permission, fn)`; the path must be an operation of
 * contracts/openapi.yaml (typed), and src/mocks/contract.test.ts validates every response against it.
 * Do not edit src/mocks/handlers.ts or another area's file. To replace a core handler, pass
 * `{ override: true }` as the 5th argument. Helpers (scope, paginate, audit, problem…) come from ../kit.
 */
import { audit, invalid, mockRoute, nowIso, type RouteDef } from '../kit';
import { areaId } from './auth-shared.fixtures';
import { platformStore } from './platform';

export const handlers: RouteDef[] = [
  /**
   * GET /me with the profile fields PATCH /me stores (timezone, WhatsApp opt-out), so the profile screen shows what was
   * saved after a reload. Same body as the core handler otherwise.
   */
  mockRoute(
    'get',
    '/me',
    null,
    ({ ctx, db, reply }) => {
      const saved = platformStore(db).profile[ctx.me.user_id] ?? {};
      const profile = { ...ctx.me.profile, ...(saved.timezone ? { timezone: saved.timezone } : {}), ...(typeof saved.whatsapp_opted_out === 'boolean' ? { whatsapp_opted_out: saved.whatsapp_opted_out } : {}) };
      return reply({ ...ctx.me, profile });
    },
    { override: true },
  ),
  /** Help centre › contact support: opens a ticket for the active tenant with an SLA by priority. */
  mockRoute('post', '/support-tickets', 'support_ticket:create', async ({ ctx, db, body, reply }) => {
    const b = await body();
    const subject = typeof b.subject === 'string' ? b.subject.trim() : '';
    if (subject.length < 3 || subject.length > 300) return invalid('subject must be 3–300 characters');
    if (b.site_id && !db.sites.some((s) => s.id === b.site_id && s.tenant_id === ctx.tenantId)) return invalid('site_id is not a site of this tenant');
    const priority = b.priority ?? 'p3';
    const slaH = { p1: 2, p2: 8, p3: 24, p4: 72 }[priority] ?? 24;
    const now = Date.now();
    const ticket = {
      id: areaId(8150, ++db.seq),
      number: Math.max(1000, ...db.tickets.map((x) => x.number ?? 0)) + 1,
      tenant_id: ctx.tenantId,
      subject,
      category: b.category ?? 'general',
      priority,
      status: 'open',
      assignee_id: null,
      channel: b.channel ?? 'web',
      site_id: b.site_id ?? null,
      related_alert_id: b.related_alert_id ?? null,
      opened_by: ctx.user.id,
      created_at: nowIso(),
      updated_at: nowIso(),
      resolved_at: null,
      sla_due_at: new Date(now + slaH * 3_600_000).toISOString(),
    };
    db.tickets.unshift(ticket);
    audit(db, ctx, 'support_ticket.create', 'support_tickets', ticket.id, { priority });
    return reply(ticket, 201);
  }),
];
