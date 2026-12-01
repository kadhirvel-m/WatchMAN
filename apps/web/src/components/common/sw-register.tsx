'use client';
import { useEffect } from 'react';

/** Registers the PWA service worker (offline shell + Web Push). Production only. */
export function SwRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch((err: unknown) => console.warn('sw_register_failed', String(err)));
  }, []);
  return null;
}
