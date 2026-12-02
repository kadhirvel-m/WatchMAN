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

export type SettingsState = {
  language: Language | null; // null = follow device
  theme: ThemePref;
  biometricEnabled: boolean;
  lockAfterSeconds: number;
  activeSiteId: string | null;
  preferredMode: ModePref | null;
  hydrated: boolean;
  setLanguage: (l: Language) => void;
  setTheme: (t: ThemePref) => void;
  setBiometricEnabled: (b: boolean) => void;
  setActiveSiteId: (id: string | null) => void;
  setPreferredMode: (m: ModePref | null) => void;
  reset: () => void;
};

const defaults = {
  language: null,
  theme: 'system' as ThemePref,
  biometricEnabled: false,
  lockAfterSeconds: 60,
  activeSiteId: null,
  preferredMode: null,
};

export const useSettings = create<SettingsState>()(
  persist(
    (set) => ({
      ...defaults,
      hydrated: false,
      setLanguage: (language) => set({ language }),
      setTheme: (theme) => set({ theme }),
      setBiometricEnabled: (biometricEnabled) => set({ biometricEnabled }),
      setActiveSiteId: (activeSiteId) => set({ activeSiteId }),
      setPreferredMode: (preferredMode) => set({ preferredMode }),
      reset: () => set({ ...defaults }),
    }),
    {
      name: 'wm.settings.v1',
      storage: createJSONStorage(() => AsyncStorage),
      partialize: ({ language, theme, biometricEnabled, lockAfterSeconds, activeSiteId, preferredMode }) => ({
        language,
        theme,
        biometricEnabled,
        lockAfterSeconds,
        activeSiteId,
        preferredMode,
      }),
      onRehydrateStorage: () => () => {
        useSettings.setState({ hydrated: true });
      },
    },
  ),
);
