/* eslint-disable @typescript-eslint/no-require-imports */
import mockAsyncStorage from '@react-native-async-storage/async-storage/jest/async-storage-mock';

jest.mock('@react-native-async-storage/async-storage', () => mockAsyncStorage);
jest.mock('@react-native-community/netinfo', () => require('@react-native-community/netinfo/jest/netinfo-mock.js'));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

// In-memory SecureStore (Keychain/Keystore are not available in Jest).
jest.mock('expo-secure-store', () => {
  const store = new Map<string, string>();
  return {
    AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 'afterFirstUnlockThisDeviceOnly',
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'whenUnlockedThisDeviceOnly',
    getItemAsync: jest.fn(async (k: string) => store.get(k) ?? null),
    setItemAsync: jest.fn(async (k: string, v: string) => {
      store.set(k, v);
    }),
    deleteItemAsync: jest.fn(async (k: string) => {
      store.delete(k);
    }),
    __store: store,
  };
});

jest.mock('expo-local-authentication', () => ({
  hasHardwareAsync: jest.fn(async () => true),
  isEnrolledAsync: jest.fn(async () => true),
  authenticateAsync: jest.fn(async () => ({ success: true })),
}));

jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(async () => undefined),
  notificationAsync: jest.fn(async () => undefined),
  ImpactFeedbackStyle: { Heavy: 'heavy' },
  NotificationFeedbackType: { Warning: 'warning' },
}));

jest.mock('expo-image', () => {
  const { View } = require('react-native');
  return { Image: (props: Record<string, unknown>) => require('react').createElement(View, { ...props, testID: 'expo-image' }) };
});

jest.mock('expo-video', () => {
  const { View } = require('react-native');
  return {
    useVideoPlayer: jest.fn(() => ({ play: jest.fn(), pause: jest.fn() })),
    VideoView: (props: Record<string, unknown>) => require('react').createElement(View, { ...props, testID: 'video-view' }),
  };
});

jest.mock('expo-audio', () => ({
  RecordingPresets: { LOW_QUALITY: { extension: '.m4a' }, HIGH_QUALITY: { extension: '.m4a' } },
  requestRecordingPermissionsAsync: jest.fn(async () => ({ granted: true })),
  setAudioModeAsync: jest.fn(async () => undefined),
  useAudioRecorder: jest.fn(() => ({
    prepareToRecordAsync: jest.fn(async () => undefined),
    record: jest.fn(),
    stop: jest.fn(async () => undefined),
    getStatus: jest.fn(() => ({ durationMillis: 3000 })),
    uri: 'file:///voice.m4a',
  })),
  useAudioRecorderState: jest.fn(() => ({ isRecording: false, durationMillis: 0 })),
}));

jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  setNotificationChannelAsync: jest.fn(async () => undefined),
  getPermissionsAsync: jest.fn(async () => ({ granted: true, canAskAgain: true })),
  requestPermissionsAsync: jest.fn(async () => ({ granted: true })),
  getExpoPushTokenAsync: jest.fn(async () => ({ data: 'ExponentPushToken[test]' })),
  getDevicePushTokenAsync: jest.fn(async () => ({ data: 'device-token' })),
  getLastNotificationResponse: jest.fn(() => null),
  addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  AndroidImportance: { MAX: 5, HIGH: 4, DEFAULT: 3 },
  AndroidNotificationVisibility: { PUBLIC: 1 },
}));

jest.mock('expo-device', () => ({ isDevice: true }));

jest.mock('expo-image-picker', () => ({
  CameraType: { front: 'front', back: 'back' },
  requestCameraPermissionsAsync: jest.fn(async () => ({ granted: true })),
  requestMediaLibraryPermissionsAsync: jest.fn(async () => ({ granted: true })),
  launchCameraAsync: jest.fn(async () => ({ canceled: false, assets: [{ uri: 'file:///cam.jpg' }] })),
  launchImageLibraryAsync: jest.fn(async () => ({ canceled: false, assets: [{ uri: 'file:///lib.jpg' }] })),
}));

jest.mock('expo-file-system', () => ({
  Paths: { document: 'file:///doc' },
  Directory: jest.fn().mockImplementation(() => ({ create: jest.fn(), exists: false, delete: jest.fn() })),
  File: jest.fn().mockImplementation((...parts: unknown[]) => ({ uri: parts.join('/'), exists: false, copy: jest.fn(), delete: jest.fn() })),
}));

// expo-router: screens are rendered directly in tests; navigation calls are recorded.
jest.mock('expo-router', () => {
  const React = require('react');
  const params: Record<string, string> = {};
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), canGoBack: jest.fn(() => true), setParams: jest.fn() };
  const Pass = ({ children }: { children?: unknown }) => React.createElement(React.Fragment, null, children ?? null);
  const Stack = Object.assign(Pass, { Screen: () => null, Protected: Pass });
  const Tabs = Object.assign(Pass, { Screen: () => null });
  return {
    router,
    useRouter: () => router,
    useLocalSearchParams: () => params,
    useGlobalSearchParams: () => params,
    useSegments: () => [],
    usePathname: () => '/',
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mock: run focus effect once on mount
    useFocusEffect: (cb: () => void | (() => void)) => React.useEffect(cb, []),
    Redirect: () => null,
    Link: Pass,
    Stack,
    Tabs,
    __params: params,
  };
});

jest.mock('expo-screen-orientation', () => ({
  lockAsync: jest.fn(async () => undefined),
  unlockAsync: jest.fn(async () => undefined),
  OrientationLock: { PORTRAIT_UP: 1, LANDSCAPE: 2, DEFAULT: 0 },
}));

// Reanimated / worklets need native modules; the library ships Jest mocks.
jest.mock('react-native-worklets', () => require('react-native-worklets/lib/module/mock'));
jest.mock('react-native-reanimated', () => require('react-native-reanimated/mock'));
