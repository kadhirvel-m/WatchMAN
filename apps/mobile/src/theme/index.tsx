/**
 * Design tokens. Direction: a calm, dense security-operations tool — neutral
 * slate surfaces, one brass accent (jewellery trade), and severity colours that
 * are always paired with a text label (never colour-only meaning). Contrast of
 * text on surfaces is >= 4.5:1 in both schemes.
 */
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useColorScheme } from 'react-native';

import type { Severity } from '@/api/types';
import { useSettings } from '@/settings/store';

export type Palette = {
  bg: string;
  surface: string;
  surfaceAlt: string;
  border: string;
  text: string;
  textMuted: string;
  accent: string;
  onAccent: string;
  danger: string;
  onDanger: string;
  success: string;
  warning: string;
  info: string;
  focus: string;
  severity: Record<Severity, { bg: string; fg: string }>;
};

const light: Palette = {
  bg: '#F4F5F7',
  surface: '#FFFFFF',
  surfaceAlt: '#E9ECF1',
  border: '#C9CED6',
  text: '#111827',
  textMuted: '#4B5563',
  accent: '#7A5A12',
  onAccent: '#FFFFFF',
  danger: '#B91C1C',
  onDanger: '#FFFFFF',
  success: '#166534',
  warning: '#92400E',
  info: '#1D4ED8',
  focus: '#2563EB',
  severity: {
    info: { bg: '#DBEAFE', fg: '#1E3A8A' },
    low: { bg: '#E0F2F1', fg: '#134E4A' },
    medium: { bg: '#FEF3C7', fg: '#78350F' },
    high: { bg: '#FFEDD5', fg: '#7C2D12' },
    critical: { bg: '#B91C1C', fg: '#FFFFFF' },
  },
};

const dark: Palette = {
  bg: '#0B0F14',
  surface: '#151B23',
  surfaceAlt: '#1F2730',
  border: '#33404D',
  text: '#F3F4F6',
  textMuted: '#A7B0BC',
  accent: '#E0B85A',
  onAccent: '#1A1306',
  danger: '#F87171',
  onDanger: '#1B0606',
  success: '#4ADE80',
  warning: '#FBBF24',
  info: '#93C5FD',
  focus: '#60A5FA',
  severity: {
    info: { bg: '#1E3A8A', fg: '#DBEAFE' },
    low: { bg: '#134E4A', fg: '#CCFBF1' },
    medium: { bg: '#78350F', fg: '#FEF3C7' },
    high: { bg: '#7C2D12', fg: '#FFEDD5' },
    critical: { bg: '#DC2626', fg: '#FFFFFF' },
  },
};

export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;
export const radius = { sm: 6, md: 10, lg: 16, pill: 999 } as const;
export const font = { xs: 12, sm: 14, md: 16, lg: 18, xl: 22, xxl: 28 } as const;
/** Native minimum touch target (WCAG 2.5.8 / platform HIG: 44pt). */
export const MIN_TOUCH = 44;

export type Theme = { scheme: 'light' | 'dark'; colors: Palette };

const ThemeContext = createContext<Theme>({ scheme: 'light', colors: light });

export function ThemeProvider({ children, forceScheme }: { children: ReactNode; forceScheme?: 'light' | 'dark' }) {
  const system = useColorScheme();
  const pref = useSettings((s) => s.theme);
  const scheme: 'light' | 'dark' = forceScheme ?? (pref === 'system' ? (system === 'dark' ? 'dark' : 'light') : pref);
  const value = useMemo<Theme>(() => ({ scheme, colors: scheme === 'dark' ? dark : light }), [scheme]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export const useTheme = () => useContext(ThemeContext);
export const palettes = { light, dark };
