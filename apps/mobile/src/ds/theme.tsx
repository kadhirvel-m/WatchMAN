import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Platform, useColorScheme, useWindowDimensions } from 'react-native';
import { useTranslation } from 'react-i18next';

import { useSettings } from '@/settings/store';

import { dark, light, SMALL_WIDTH, type Palette } from './tokens';

export type Scheme = 'light' | 'dark';
export type Theme = {
  scheme: Scheme;
  c: Palette;
  /** Active UI language: drives font family + Tamil line-height relaxation. */
  lang: 'en' | 'ta';
  reduceMotion: boolean;
  /** Narrow phone (≤ 360–370 dp): components tighten paddings and stack rows. */
  compact: boolean;
};

const ThemeContext = createContext<Theme>({ scheme: 'dark', c: dark, lang: 'en', reduceMotion: false, compact: false });

/** System "reduce motion" combined with the in-app override. */
export function useSystemReduceMotion(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isReduceMotionEnabled?.()
      .then((v) => alive && setOn(!!v))
      .catch(() => undefined);
    const sub = AccessibilityInfo.addEventListener?.('reduceMotionChanged', (v: boolean) => setOn(!!v));
    return () => {
      alive = false;
      sub?.remove?.();
    };
  }, []);
  return on;
}

/**
 * Dark is the default scheme (security operations), light is a first-class alternative.
 * `forceScheme` is used by tests and screenshots.
 */
export function ThemeProvider({ children, forceScheme }: { children: ReactNode; forceScheme?: Scheme }) {
  const system = useColorScheme();
  const pref = useSettings((s) => s.theme);
  const motionPref = useSettings((s) => s.reduceMotion);
  const sysReduce = useSystemReduceMotion();
  const { i18n } = useTranslation();
  const { width } = useWindowDimensions();
  const scheme: Scheme = forceScheme ?? (pref === 'system' ? (system === 'light' ? 'light' : 'dark') : pref);
  const lang = i18n.language === 'ta' ? 'ta' : 'en';
  const reduceMotion = motionPref === 'on' ? true : motionPref === 'off' ? false : sysReduce;
  const compact = width > 0 && width <= SMALL_WIDTH;
  const value = useMemo<Theme>(() => ({ scheme, c: scheme === 'dark' ? dark : light, lang, reduceMotion, compact }), [scheme, lang, reduceMotion, compact]);

  // Web: keep the document background in sync so overscroll never flashes white.
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    document.documentElement.style.backgroundColor = value.c.background;
    document.documentElement.style.colorScheme = scheme;
    document.documentElement.lang = lang;
  }, [value.c.background, scheme, lang]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export const useTheme = () => useContext(ThemeContext);
export const palettes = { light, dark };
