/**
 * Push notifications: permission, Android channels, token registration with the
 * gateway (POST /devices/push-tokens) and safe deep-linking from taps.
 * Notification payloads are untrusted: only a validated alert id is used.
 */
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { AndroidImportance, AndroidNotificationVisibility } from 'expo-notifications';
import * as SecureStore from '@/platform/secureStore';
import { Platform } from 'react-native';
import { z } from 'zod';

import type { Api } from '@/api';
import { newId } from '@/lib/id';
import { reportError } from '@/telemetry/errorReporter';

const PUSH_TOKEN_KEY = 'wm.push.token';
export const CHANNELS = { critical: 'wm-critical', alerts: 'wm-alerts', general: 'wm-general' } as const;

let handlerSet = false;
export function configureNotificationHandler(): void {
  if (handlerSet) return;
  handlerSet = true;
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: true }),
  });
}

export async function ensureAndroidChannels(names: { critical: string; alerts: string; general: string }): Promise<void> {
  if (Platform.OS !== 'android') return;
  await Notifications.setNotificationChannelAsync(CHANNELS.critical, {
    name: names.critical,
    importance: AndroidImportance.MAX,
    vibrationPattern: [0, 500, 250, 500],
    lockscreenVisibility: AndroidNotificationVisibility.PUBLIC,
    bypassDnd: true,
    sound: 'default',
  });
  await Notifications.setNotificationChannelAsync(CHANNELS.alerts, { name: names.alerts, importance: AndroidImportance.HIGH, sound: 'default' });
  await Notifications.setNotificationChannelAsync(CHANNELS.general, { name: names.general, importance: AndroidImportance.DEFAULT });
}

/** A stable, random per-install id (not a hardware identifier). */
export async function installId(): Promise<string> {
  const key = 'wm.install.id';
  const existing = await SecureStore.getItemAsync(key);
  if (existing) return existing;
  const id = newId();
  await SecureStore.setItemAsync(key, id);
  return id;
}

export type RegisterResult = { status: 'registered'; token: string } | { status: 'denied' | 'unsupported' | 'failed' };

export async function registerForPush(api: Api, locale: 'en' | 'ta'): Promise<RegisterResult> {
  try {
    if (!Device.isDevice) return { status: 'unsupported' };
    const current = await Notifications.getPermissionsAsync();
    let granted = current.granted;
    if (!granted && current.canAskAgain) granted = (await Notifications.requestPermissionsAsync()).granted;
    if (!granted) return { status: 'denied' };

    const projectId = (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId;
    let token: string;
    let provider: 'expo' | 'fcm' | 'apns';
    if (projectId) {
      token = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
      provider = 'expo';
    } else {
      const d = await Notifications.getDevicePushTokenAsync();
      token = String(d.data);
      provider = Platform.OS === 'ios' ? 'apns' : 'fcm';
    }
    await SecureStore.setItemAsync(PUSH_TOKEN_KEY, token);
    await api.registerPushToken({
      token,
      provider,
      platform: Platform.OS === 'ios' ? 'ios' : 'android',
      device_id: await installId(),
      locale,
      app_version: Constants.expoConfig?.version ?? '0',
    });
    return { status: 'registered', token };
  } catch (e) {
    reportError(e, { where: 'push.register' });
    return { status: 'failed' };
  }
}

export async function unregisterPush(api: Api): Promise<void> {
  try {
    const token = await SecureStore.getItemAsync(PUSH_TOKEN_KEY);
    if (!token) return;
    await api.unregisterPushToken(token);
    await SecureStore.deleteItemAsync(PUSH_TOKEN_KEY);
  } catch (e) {
    reportError(e, { where: 'push.unregister' });
  }
}

const PushData = z.object({ alert_id: z.string().regex(/^[0-9A-Za-z-]{1,64}$/) });

/** Rich notification actions (iOS category / Android action buttons). Text comes from i18n. */
export const ALERT_CATEGORY = 'wm-alert';
export type PushAction = 'ack' | 'false_alarm' | 'escalate';
export async function ensureAlertCategory(labels: Record<PushAction, string>): Promise<void> {
  try {
    await Notifications.setNotificationCategoryAsync(ALERT_CATEGORY, [
      { identifier: 'ack', buttonTitle: labels.ack, options: { opensAppToForeground: false } },
      { identifier: 'false_alarm', buttonTitle: labels.false_alarm, options: { opensAppToForeground: false } },
      { identifier: 'escalate', buttonTitle: labels.escalate, options: { opensAppToForeground: true, isDestructive: true } },
    ]);
  } catch (e) {
    reportError(e, { where: 'push.category' });
  }
}

/** Taps and action buttons: calls back with a validated alert id and the chosen action (if any). */
export function subscribeToNotificationOpens(cb: (alertId: string, action: PushAction | null) => void): () => void {
  const handle = (r: Notifications.NotificationResponse | null) => {
    if (!r) return;
    const id = alertIdFromNotification(r.notification.request.content.data);
    if (!id) return;
    const a = r.actionIdentifier;
    cb(id, a === 'ack' || a === 'false_alarm' || a === 'escalate' ? a : null);
  };
  handle(Notifications.getLastNotificationResponse?.() ?? null);
  const sub = Notifications.addNotificationResponseReceivedListener(handle);
  return () => sub.remove();
}

/** Extracts a safe alert id from a notification payload, or null. */
export function alertIdFromNotification(data: unknown): string | null {
  const parsed = PushData.safeParse(data);
  return parsed.success ? parsed.data.alert_id : null;
}
