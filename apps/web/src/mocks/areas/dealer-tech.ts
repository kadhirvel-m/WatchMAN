/**
 * Mock gateway routes owned by the `dealer-tech` area (docs/ui-rebuild/SCREENS.md).
 *
 * Add handlers here with `mockRoute(method, specPath, permission, fn)`; the path must be an operation of
 * contracts/openapi.yaml (typed), and src/mocks/contract.test.ts validates every response against it.
 * Do not edit src/mocks/handlers.ts or another area's file. To replace a core handler, pass
 * `{ override: true }` as the 5th argument. Helpers (scope, paginate, audit, problem…) come from ../kit.
 */
import type { RouteDef } from '../kit';

export const handlers: RouteDef[] = [];
