/**
 * Web: no native push. The web export of this app is a mock-mode demo; real browser users get
 * notifications from the Next.js panel (Web Push). Every function is a safe no-op.
 */
import type { Api } from '@/api';

export const CHANNELS = { critical: 'wm-critical', alerts: 'wm-alerts', general: 'wm-general' } as const;
export const ALERT_CATEGORY = 'wm-alert';
export type PushAction = 'ack' | 'false_alarm' | 'escalate';
export type RegisterResult = { status: 'registered'; token: string } | { status: 'denied' | 'unsupported' | 'failed' };

export function configureNotificationHandler(): void {}
export async function ensureAndroidChannels(_names: { critical: string; alerts: string; general: string }): Promise<void> {}
export async function ensureAlertCategory(_labels: Record<PushAction, string>): Promise<void> {}
export async function installId(): Promise<string> {
  return 'web';
}
export async function registerForPush(_api: Api, _locale: 'en' | 'ta'): Promise<RegisterResult> {
  return { status: 'unsupported' };
}
export async function unregisterPush(_api: Api): Promise<void> {}
export function alertIdFromNotification(data: unknown): string | null {
  const id = (data as { alert_id?: unknown } | null)?.alert_id;
  return typeof id === 'string' && /^[0-9A-Za-z-]{1,64}$/.test(id) ? id : null;
}
export function subscribeToNotificationOpens(_cb: (alertId: string, action: PushAction | null) => void): () => void {
  return () => undefined;
}
