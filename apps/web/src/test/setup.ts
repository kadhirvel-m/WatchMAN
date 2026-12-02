import '@testing-library/jest-dom/vitest';
import { afterAll, afterEach, beforeAll, vi } from 'vitest';
import { cleanup } from '@testing-library/react';
import { server, resetTestDb, installRelativeFetch, takeContractViolations, watchContract } from './msw';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
  redirect: vi.fn(),
  notFound: vi.fn(),
}));

// jsdom gaps used by Radix / our components
class IO {
  observe() {}
  unobserve() {}
  disconnect() {}
}
Object.assign(globalThis, { IntersectionObserver: IO, ResizeObserver: IO });
if (!Element.prototype.hasPointerCapture) {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
}
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
  installRelativeFetch();
  watchContract();
});
afterEach(async () => {
  const violations = await takeContractViolations();
  if (violations.length) throw new Error(`Mock gateway responses violate contracts/openapi.yaml:\n${[...new Set(violations)].join('\n')}`);
  cleanup();
  server.resetHandlers();
  resetTestDb();
});
afterAll(() => server.close());
