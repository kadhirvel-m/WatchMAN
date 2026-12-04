'use client';
/**
 * Per-device conveniences in localStorage (remembered view, drafts, previews), read through
 * useSyncExternalStore so server render and first client render agree (null) and every reader updates
 * when any writer changes the key. Storage can be blocked or full: reads return null, writes return false.
 */
import { useSyncExternalStore } from 'react';

const EVENT = 'wm-local-storage';

export function subscribeStored(cb: () => void) {
  window.addEventListener('storage', cb);
  window.addEventListener(EVENT, cb);
  return () => {
    window.removeEventListener('storage', cb);
    window.removeEventListener(EVENT, cb);
  };
}

export function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Write (or remove with null); false when storage is blocked or over quota. */
export function writeStored(key: string, value: string | null): boolean {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  } finally {
    window.dispatchEvent(new Event(EVENT));
  }
}

/** Raw string at `key` (null on the server, when missing, or when storage is blocked). */
export function useStoredRaw(key: string | null): string | null {
  return useSyncExternalStore(subscribeStored, () => (key ? readStored(key) : null), () => null);
}
