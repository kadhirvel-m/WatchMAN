/**
 * Client-only preferences (per device). Server-side notification preferences
 * (quiet hours, min severity) live in the gateway and are fetched with React Query.
 * Nothing secret is stored here (AsyncStorage is not encrypted).
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

export type Language = 'en' | 'ta';
export type ThemePref = 'system' | 'light' | 'dark';
export type ModePref = 'customer' | 'technician';
export type MotionPref = 'system' | 'on' | 'off';
export type LiveLayout = 'single' | 'grid';

export type SettingsState = {
  language: Language | null; // null = follow device
  theme: ThemePref;
  reduceMotion: MotionPref;
  haptics: boolean;
  biometricEnabled: boolean;
  lockAfterSeconds: number;
  activeSiteId: string | null;
  preferredMode: ModePref | null;
  onboarded: boolean;
  liveLayout: LiveLayout;
  /** Data saver: live view starts on the sub-stream and snapshots refresh slower. */
  dataSaver: boolean;
  hydrated: boolean;
  setLanguage: (l: Language | null) => void;
  setTheme: (t: ThemePref) => void;
  setReduceMotion: (m: MotionPref) => void;
  setHaptics: (b: boolean) => void;
  setBiometricEnabled: (b: boolean) => void;
  setActiveSiteId: (id: string | null) => void;
  setPreferredMode: (m: ModePref | null) => void;
  setOnboarded: (b: boolean) => void;
  setLiveLayout: (l: LiveLayout) => void;
  setDataSaver: (b: boolean) => void;
  reset: () => void;
};

const defaults = {
  language: null,
  theme: 'system' as ThemePref,
  reduceMotion: 'system' as MotionPref,
  haptics: true,
  biometricEnabled: false,
  lockAfterSeconds: 60,
  activeSiteId: null,
  preferredMode: null,
  onboarded: false,
  liveLayout: 'grid' as LiveLayout,
  dataSaver: false,
};

export const useSettings = create<SettingsState>()(
  persist(
    (set) => ({
      ...defaults,
      hydrated: false,
      setLanguage: (language) => set({ language }),
      setTheme: (theme) => set({ theme }),
      setReduceMotion: (reduceMotion) => set({ reduceMotion }),
      setHaptics: (haptics) => set({ haptics }),
      setBiometricEnabled: (biometricEnabled) => set({ biometricEnabled }),
      setActiveSiteId: (activeSiteId) => set({ activeSiteId }),
      setPreferredMode: (preferredMode) => set({ preferredMode }),
      setOnboarded: (onboarded) => set({ onboarded }),
      setLiveLayout: (liveLayout) => set({ liveLayout }),
      setDataSaver: (dataSaver) => set({ dataSaver }),
      reset: () => set({ ...defaults }),
    }),
    {
      name: 'wm.settings.v1',
      storage: createJSONStorage(() => AsyncStorage),
      partialize: ({ hydrated: _h, ...rest }) => {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(rest)) if (typeof v !== 'function') out[k] = v;
        return out as Partial<SettingsState>;
      },
      onRehydrateStorage: () => () => {
        useSettings.setState({ hydrated: true });
      },
    },
  ),
);
