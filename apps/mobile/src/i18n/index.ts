import { getLocales } from 'expo-localization';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';

import en from './locales/en.json';
import ta from './locales/ta.json';

export const SUPPORTED_LANGUAGES = ['en', 'ta'] as const;
export type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number];

export const resources = { en: { translation: en }, ta: { translation: ta } } as const;

export function deviceLanguage(): SupportedLanguage {
  try {
    const code = getLocales()[0]?.languageCode ?? 'en';
    return code === 'ta' ? 'ta' : 'en';
  } catch {
    return 'en';
  }
}

let initialised = false;
export function initI18n(lng: SupportedLanguage = deviceLanguage()): typeof i18n {
  if (!initialised) {
    initialised = true;
    // eslint-disable-next-line import/no-named-as-default-member
    void i18n.use(initReactI18next).init({
      resources,
      lng,
      fallbackLng: 'en',
      supportedLngs: [...SUPPORTED_LANGUAGES],
      interpolation: { escapeValue: false }, // React Native renders text, no HTML injection
      returnNull: false,
      initAsync: false,
    });
  } else if (i18n.language !== lng) {
    // eslint-disable-next-line import/no-named-as-default-member
    void i18n.changeLanguage(lng);
  }
  return i18n;
}

/** Picks the localized variant of a {en, ta?} server string. */
export function pickLocalized(v: { en: string; ta?: string | undefined }, lng: string): string {
  return lng === 'ta' && v.ta ? v.ta : v.en;
}

export { i18n };
