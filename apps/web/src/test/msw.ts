import { setupServer } from 'msw/node';
import { createHandlers, MOCK_HEADERS, MOCK_ROUTE_HEADER } from '@/mocks/handlers';
import { validateResponse } from './contract';
import { createMockDb, type MockDb } from '@/mocks/fixtures';

let db: MockDb = createMockDb();
export const getTestDb = () => db;
export const resetTestDb = () => {
  db = createMockDb();
  currentUser = DEFAULT_USER;
  currentViewAs = null;
};

export const DEFAULT_USER = '00000000-0000-4000-8009-000000000004'; // tenant_owner, Lakshmi Jewellers
let currentUser = DEFAULT_USER;
let currentViewAs: string | null = null;
/** Choose which fixture user (and optional view-as token) the mocked gateway authenticates requests as. */
export function actAs(userId: string, viewAsToken: string | null = null) {
  currentUser = userId;
  currentViewAs = viewAsToken;
}

/** Starts a read-only support view-as session in the test DB (as POST /admin/impersonations would) and returns its token. */
export function startTestViewAs(staffUserId: string, tenantId: string, targetUserId: string): string {
  const token = `va.test${crypto.randomUUID().replace(/-/g, '')}`;
  db.impersonations.push({ id: crypto.randomUUID(), token, actor_id: staffUserId, user_id: targetUserId, tenant_id: tenantId, expires_at: new Date(Date.now() + 30 * 60_000).toISOString(), ended: false });
  return token;
}

export const server = setupServer(...createHandlers(() => db));

/**
 * Every response produced by the mock gateway in any test is validated against contracts/openapi.yaml
 * (route + status declared, JSON body matches the response schema). Violations fail the test (setup.ts).
 */
const pending = new Set<Promise<void>>();
let violations: string[] = [];
export function watchContract() {
  server.events.on('response:mocked', ({ request, response }) => {
    const route = response.headers.get(MOCK_ROUTE_HEADER);
    if (!route) return; // a test-specific override (server.use), not the mock gateway
    const p = (async () => {
      if (route === 'none') {
        violations.push(`unmatched request: ${request.method} ${new URL(request.url).pathname}`);
        return;
      }
      const [method, path] = route.split(' ') as [string, string];
      const ct = response.headers.get('content-type') ?? '';
      const body: unknown = response.status === 204 ? undefined : ct.includes('json') ? await response.clone().json().catch(() => undefined) : undefined;
      violations.push(...validateResponse(method, path, response.status, body));
    })();
    pending.add(p);
    void p.finally(() => pending.delete(p));
  });
}
/** Returns (and clears) the contract violations recorded so far. */
export async function takeContractViolations(): Promise<string[]> {
  await Promise.all([...pending]);
  const out = violations;
  violations = [];
  return out;
}

/**
 * Node's fetch rejects relative URLs, while the app calls "/api/v1/...". After MSW patches fetch,
 * wrap it to resolve against the jsdom origin and attach the mock-auth headers the BFF would add.
 */
export function installRelativeFetch() {
  const inner = globalThis.fetch;
  globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw, 'http://localhost:3000');
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (!headers.has(MOCK_HEADERS.user)) headers.set(MOCK_HEADERS.user, currentUser);
    if (currentViewAs) headers.set(MOCK_HEADERS.viewAs, currentViewAs);
    return inner(url, { ...init, headers });
  };
}
