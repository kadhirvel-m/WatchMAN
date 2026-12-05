/**
 * Expo app config. Build-time variables (never secrets — everything in the
 * bundle is public):
 *   WM_APP_VARIANT       development | preview | production (set by eas.json)
 *   WM_IOS_BUNDLE_ID / WM_ANDROID_PACKAGE  override identifiers
 *   EAS_PROJECT_ID       EAS project id (enables Expo push tokens + updates)
 *   WM_CERT_PINS         "host=PIN1|PIN2;host2=PIN3|PIN4" SPKI pins (optional)
 *   WM_CERT_PIN_EXPIRY   YYYY-MM-DD pin-set expiry for Android (optional)
 * Runtime (EXPO_PUBLIC_*) variables are documented in README.md.
 */
import type { ConfigContext, ExpoConfig } from 'expo/config';

import en from './src/i18n/locales/en.json';
import ta from './src/i18n/locales/ta.json';

type Variant = 'development' | 'preview' | 'production';
const variant = (process.env.WM_APP_VARIANT ?? 'development') as Variant;
const suffix = variant === 'production' ? '' : `.${variant === 'development' ? 'dev' : 'preview'}`;
const nameSuffix = variant === 'production' ? '' : variant === 'development' ? ' (Dev)' : ' (Preview)';
const iosBundleId = (process.env.WM_IOS_BUNDLE_ID ?? 'in.watchman.mobile') + suffix;
const androidPackage = (process.env.WM_ANDROID_PACKAGE ?? 'in.watchman.mobile') + suffix;
const projectId = process.env.EAS_PROJECT_ID;

if (variant === 'production' && process.env.EXPO_PUBLIC_WM_MOCK === '1') {
  throw new Error('Refusing to build production with EXPO_PUBLIC_WM_MOCK=1');
}

const nativePerm = (l: typeof en) => ({
  NSCameraUsageDescription: l.permissions.native.camera,
  NSPhotoLibraryUsageDescription: l.permissions.native.photos,
  NSMicrophoneUsageDescription: l.permissions.native.microphone,
  NSFaceIDUsageDescription: l.permissions.native.faceId,
});

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: `WatchMAN${nameSuffix}`,
  slug: 'watchman-mobile',
  scheme: 'watchman',
  version: '1.0.0',
  // Portrait UI; the camera screen unlocks landscape for fullscreen live view (expo-screen-orientation).
  orientation: 'default',
  userInterfaceStyle: 'automatic',
  runtimeVersion: { policy: 'appVersion' },
  ios: {
    bundleIdentifier: iosBundleId,
    supportsTablet: true,
    buildNumber: '1',
    config: { usesNonExemptEncryption: false },
    infoPlist: {
      ...nativePerm(en),
      CFBundleAllowMixedLocalizations: true,
      CFBundleLocalizations: ['en', 'ta'],
      NSAppTransportSecurity: { NSAllowsArbitraryLoads: false },
      UIBackgroundModes: ['remote-notification', 'audio'],
      UIRequiresFullScreen: false,
    },
    privacyManifests: {
      NSPrivacyAccessedAPITypes: [
        { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryUserDefaults', NSPrivacyAccessedAPITypeReasons: ['CA92.1'] },
      ],
    },
  },
  android: {
    package: androidPackage,
    versionCode: 1,
    allowBackup: false,
    permissions: ['android.permission.CAMERA', 'android.permission.RECORD_AUDIO', 'android.permission.USE_BIOMETRIC', 'android.permission.POST_NOTIFICATIONS', 'android.permission.VIBRATE'],
    blockedPermissions: [
      'android.permission.SYSTEM_ALERT_WINDOW',
      'android.permission.READ_PHONE_STATE',
      'android.permission.ACCESS_FINE_LOCATION',
      'android.permission.READ_EXTERNAL_STORAGE',
      'android.permission.WRITE_EXTERNAL_STORAGE',
      'android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK',
    ],
  },
  // Localized iOS permission prompts (Android runtime prompts are system-localized; in-app rationale is in src/i18n).
  locales: {
    en: { CFBundleDisplayName: 'WatchMAN', ...nativePerm(en) },
    ta: { CFBundleDisplayName: 'WatchMAN', ...nativePerm(ta) },
  },
  plugins: [
    'expo-router',
    'expo-secure-store',
    'expo-localization',
    'expo-font',
    'expo-screen-orientation',
    ['expo-local-authentication', { faceIDPermission: en.permissions.native.faceId }],
    ['expo-image-picker', { cameraPermission: en.permissions.native.camera, photosPermission: en.permissions.native.photos, microphonePermission: en.permissions.native.microphone }],
    ['expo-audio', { microphonePermission: en.permissions.native.microphone }],
    ['expo-video', { supportsBackgroundPlayback: false, supportsPictureInPicture: true }],
    ['expo-notifications', { defaultChannel: 'wm-alerts' }],
    ['./plugins/withCertificatePinning', { pins: process.env.WM_CERT_PINS ?? '', expiration: process.env.WM_CERT_PIN_EXPIRY }],
  ],
  experiments: { typedRoutes: false },
  extra: {
    variant,
    ...(projectId ? { eas: { projectId } } : {}),
  },
  ...(projectId ? { updates: { url: `https://u.expo.dev/${projectId}` } } : {}),
});
