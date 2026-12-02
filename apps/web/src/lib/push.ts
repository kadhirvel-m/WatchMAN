'use client';
import { publicEnv } from '@/lib/env';
import { api } from '@/lib/api/client';
import type { Locale } from '@/lib/api/types';

export function pushSupported(): boolean {
  return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/**
 * Subscribes this browser to Web Push (VAPID, NEXT_PUBLIC_WM_VAPID_PUBLIC_KEY) and registers it with the
 * gateway: POST /push/subscriptions {platform: "webpush", token: endpoint, keys: {p256dh, auth}}.
 */
export async function enablePush(locale: Locale = 'en'): Promise<'granted' | 'denied' | 'unsupported' | 'unconfigured'> {
  if (!pushSupported()) return 'unsupported';
  const key = publicEnv.NEXT_PUBLIC_WM_VAPID_PUBLIC_KEY;
  if (!key) return 'unconfigured';
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return 'denied';
  const reg = await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(key) }));
  const json = sub.toJSON();
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!json.endpoint || !p256dh || !auth) return 'unsupported';
  await api.subscribePush({ platform: 'webpush', token: json.endpoint, keys: { p256dh, auth }, locale, os: 'web', device_label: navigator.userAgent.slice(0, 80) });
  return 'granted';
}

/** Unsubscribes this browser and revokes the gateway row (DELETE /push/subscriptions?token=). */
export async function disablePush(): Promise<void> {
  if (!pushSupported()) return;
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (!sub) return;
  await api.unsubscribePush(sub.endpoint).catch(() => undefined);
  await sub.unsubscribe();
}
