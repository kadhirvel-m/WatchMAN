'use client';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { LiveStatus } from '@/lib/realtime';

/** Tiny localStorage-backed store hook (SSR-safe; falls back to `initial` on the server). */
function createStored<V extends string>(key: string, initial: V) {
  const listeners = new Set<() => void>();
  const read = (): V => {
    try {
      return (window.localStorage.getItem(key) as V | null) ?? initial;
    } catch {
      return initial;
    }
  };
  const write = (v: V) => {
    try {
      window.localStorage.setItem(key, v);
    } catch {
      /* private mode: keep in memory only */
    }
    listeners.forEach((l) => l());
  };
  const subscribe = (cb: () => void) => {
    listeners.add(cb);
    window.addEventListener('storage', cb);
    return () => {
      listeners.delete(cb);
      window.removeEventListener('storage', cb);
    };
  };
  return { use: () => [useSyncExternalStore(subscribe, read, () => initial), write] as const };
}

const sidebarStore = createStored<'open' | 'collapsed'>('wm.sidebar', 'open');
const siteStore = createStored<string>('wm.site', '');

interface ShellValue {
  /** '' = all sites */
  siteId: string;
  setSiteId: (id: string) => void;
  collapsed: boolean;
  setCollapsed: (v: boolean) => void;
  openPalette: () => void;
  live: LiveStatus;
  /** Label for the last breadcrumb (detail pages set it). */
  crumb: string | null;
  setCrumb: (label: string | null) => void;
}

const ShellContext = createContext<ShellValue | null>(null);

export function ShellProvider({ children, live, openPalette }: { children: ReactNode; live: LiveStatus; openPalette: () => void }) {
  const [sidebar, setSidebar] = sidebarStore.use();
  const [siteId, setSiteId] = siteStore.use();
  const [crumb, setCrumb] = useState<string | null>(null);
  const setCollapsed = useCallback((v: boolean) => setSidebar(v ? 'collapsed' : 'open'), [setSidebar]);
  const value = useMemo<ShellValue>(
    () => ({ siteId, setSiteId, collapsed: sidebar === 'collapsed', setCollapsed, openPalette, live, crumb, setCrumb }),
    [siteId, setSiteId, sidebar, setCollapsed, openPalette, live, crumb],
  );
  return <ShellContext.Provider value={value}>{children}</ShellContext.Provider>;
}

const FALLBACK: ShellValue = { siteId: '', setSiteId: () => {}, collapsed: false, setCollapsed: () => {}, openPalette: () => {}, live: 'polling', crumb: null, setCrumb: () => {} };

/** Shell state (site scope, sidebar, palette). Safe outside the shell (tests, styleguide): returns inert defaults. */
export function useShell(): ShellValue {
  return useContext(ShellContext) ?? FALLBACK;
}

/** Detail pages call this to name the last breadcrumb (e.g. the alert title). */
export function useCrumb(label: string | null | undefined) {
  const { setCrumb } = useShell();
  useEffect(() => {
    setCrumb(label ?? null);
    return () => setCrumb(null);
  }, [label, setCrumb]);
}
