/**
 * Mock gateway routes owned by the `auth-shared` area (docs/ui-rebuild/SCREENS.md).
 *
 * Add handlers here with `mockRoute(method, specPath, permission, fn)`; the path must be an operation of
 * contracts/openapi.yaml (typed), and src/mocks/contract.test.ts validates every response against it.
 * Do not edit src/mocks/handlers.ts or another area's file. To replace a core handler, pass
 * `{ override: true }` as the 5th argument. Helpers (scope, paginate, audit, problem…) come from ../kit.
 */
import { mockRoute, type RouteDef } from '../kit';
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
  // POST /support-tickets (help centre › contact support) is shared with org and dealer-tech: see ./shared.ts.
];
