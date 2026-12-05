'use client';
import { useSyncExternalStore, type ReactNode } from 'react';

const noop = () => () => {};
/** False on the server and during hydration, true afterwards. */
export function useHydrated(): boolean {
  return useSyncExternalStore(noop, () => true, () => false);
}

/**
 * Renders `fallback` on the server and while hydrating, then the children. Views driven by
 * client-fetched data use it so the server HTML (skeleton) always matches the first client render,
 * even when a query has already resolved by the time the segment hydrates.
 */
export function ClientOnly({ children, fallback = null }: { children: ReactNode; fallback?: ReactNode }) {
  return <>{useHydrated() ? children : fallback}</>;
}
