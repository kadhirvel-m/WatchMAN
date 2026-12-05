import * as Haptics from 'expo-haptics';
import { Platform } from 'react-native';

import { useSettings } from '@/settings/store';

const on = () => useSettings.getState().haptics !== false;

/** Haptic vocabulary: tap (selection), confirm (success), warn (destructive / emergency), heavy (hold start). Respects the in-app toggle. */
export const haptic = {
  tap: () => on() && void Haptics.selectionAsync?.()?.catch?.(() => undefined),
  confirm: () => on() && void Haptics.notificationAsync?.(Haptics.NotificationFeedbackType?.Success)?.catch?.(() => undefined),
  warn: () => on() && void Haptics.notificationAsync?.(Haptics.NotificationFeedbackType?.Warning)?.catch?.(() => undefined),
  heavy: () => on() && void Haptics.impactAsync?.(Haptics.ImpactFeedbackStyle?.Heavy)?.catch?.(() => undefined),
};

/** Native driver is unavailable on web. */
export const NATIVE_DRIVER = Platform.OS !== 'web';
