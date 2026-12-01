import { setupServer } from 'msw/node';
import { createHandlers, MOCK_HEADERS } from '@/mocks/handlers';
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
/** Choose which fixture user (and optional view-as tenant) the mocked gateway authenticates requests as. */
export function actAs(userId: string, viewAs: string | null = null) {
  currentUser = userId;
  currentViewAs = viewAs;
}

export const server = setupServer(...createHandlers(() => db));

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
