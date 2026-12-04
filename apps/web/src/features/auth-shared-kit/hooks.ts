'use client';
import { useSyncExternalStore } from 'react';
import { SCREENS } from '@/lib/screens';
import type { PermissionRequirement } from '@/lib/rbac/check';

const subscribeOnline = (cb: () => void) => {
  window.addEventListener('online', cb);
  window.addEventListener('offline', cb);
  return () => {
    window.removeEventListener('online', cb);
    window.removeEventListener('offline', cb);
  };
};

/** Browser connectivity (true on the server and before hydration). Writes are disabled while false (U5). */
export function useOnline(): boolean {
  return useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true,
  );
}

const ROUTES = SCREENS.map((s) => ({ re: new RegExp(`^${s.route.replace(/\[[^\]]+\]/g, '[^/]+')}/?$`), perm: s.perm, specificity: s.route.split('/').length - (s.route.match(/\[/g) ?? []).length * 0.5 })).sort((a, b) => b.specificity - a.specificity);

/** Permission the screen behind an in-app path needs (null = any signed-in user, undefined = unknown path). */
export function permissionForPath(path: string): PermissionRequirement | null | undefined {
  const clean = path.split(/[?#]/)[0] ?? path;
  return ROUTES.find((r) => r.re.test(clean))?.perm;
}

/** Same-origin absolute path or null (never follows protocol-relative or external links). */
export function safePath(link: string | null | undefined): string | null {
  return link && link.startsWith('/') && !link.startsWith('//') ? link : null;
}

/** Local storage helpers that never throw (private windows, blocked storage). */
export const store = {
  get(key: string): string | null {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string) {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      /* storage blocked: preference lasts for this page only */
    }
  },
};
