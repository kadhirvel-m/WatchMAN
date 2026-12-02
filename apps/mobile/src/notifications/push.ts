/**
 * Push notifications: permission, Android channels, token registration with the
 * gateway (POST /devices/push-tokens) and safe deep-linking from taps.
 * Notification payloads are untrusted: only a validated alert id is used.
 */
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { AndroidImportance, AndroidNotificationVisibility } from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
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

/** Extracts a safe alert id from a notification payload, or null. */
export function alertIdFromNotification(data: unknown): string | null {
  const parsed = PushData.safeParse(data);
  return parsed.success ? parsed.data.alert_id : null;
}
