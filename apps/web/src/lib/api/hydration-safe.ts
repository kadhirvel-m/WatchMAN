'use client';
import { useSyncExternalStore } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';

const noop = () => () => {};
/** False while React hydrates the calling component (server snapshot), true for every client render after. */
export function useHydrated(): boolean {
  return useSyncExternalStore(noop, () => true, () => false);
}

/**
 * Shared reference lists (sites, cameras) are fetched by the shell as soon as it hydrates. A page's Suspense
 * boundary (app/(app)/loading.tsx) can hydrate a moment later, when that cache is already filled; TanStack
 * Query returns cached data during hydration, so the page's first client render would differ from the server
 * HTML (React #418, and the whole page re-rendered from scratch). Until the caller has hydrated, report the
 * query exactly as the server saw it — pending, no data — then switch to the real result on the next render.
 */
export function useHydrationSafe<R extends UseQueryResult<unknown, unknown>>(q: R): R {
  const hydrated = useHydrated();
  if (hydrated || q.data === undefined) return q;
  return { ...q, data: undefined, status: 'pending', isPending: true, isLoading: true, isSuccess: false, isError: false, error: null } as R;
}
