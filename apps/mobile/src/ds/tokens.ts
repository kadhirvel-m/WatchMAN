/**
 * WatchMAN mobile design tokens — a 1:1 mirror of the web tokens in
 * apps/web/src/app/globals.css (dark-first security-operations console:
 * ink-teal neutrals, one deep-teal signal colour, gold reserved for brand and
 * "needs a human" emphasis). Severity never relies on hue alone: every level has
 * its own glyph shape + text label, and the ramp is ordered by luminance.
 */
import type { Severity } from '@/api/types';

export type Palette = {
  background: string;
  surface: string;
  surface2: string;
  surface3: string;
  inset: string;
  overlay: string;
  border: string;
  borderSubtle: string;
  borderStrong: string;
  input: string;
  foreground: string;
  muted: string;
  faint: string;
  primary: string;
  primaryHover: string;
  primaryForeground: string;
  accent: string;
  brandLine: string;
  gold: string;
  goldSolid: string;
  goldForeground: string;
  goldMuted: string;
  ring: string;
  destructive: string;
  destructiveForeground: string;
  destructiveMuted: string;
  warning: string;
  warningBg: string;
  success: string;
  successBg: string;
  info: string;
  infoBg: string;
  sev: Record<Severity, string>;
  sevBg: Record<Severity, string>;
  chart: Record<Severity | 'c1' | 'c2' | 'c3' | 'c4' | 'c5' | 'grid' | 'axis', string>;
  video: string;
  videoForeground: string;
};

export const light: Palette = {
  background: '#f4f6f7',
  surface: '#ffffff',
  surface2: '#f3f5f6',
  surface3: '#e9edef',
  inset: '#eef1f3',
  overlay: 'rgba(15,23,28,0.45)',
  border: '#dfe5e8',
  borderSubtle: '#e9edf0',
  borderStrong: '#c3cdd3',
  input: '#c3cdd3',
  foreground: '#0d1518',
  muted: '#47555d',
  faint: '#5f6e77',
  primary: '#0b7268',
  primaryHover: '#095e56',
  primaryForeground: '#ffffff',
  accent: '#e2f3f0',
  brandLine: '#0b726833',
  gold: '#8a5e00',
  goldSolid: '#d8a531',
  goldForeground: '#2a1c00',
  goldMuted: '#fbf1d8',
  ring: '#0b7268',
  destructive: '#c21f3a',
  destructiveForeground: '#ffffff',
  destructiveMuted: '#fde8ec',
  warning: '#8a5a00',
  warningBg: '#fdf0cc',
  success: '#12703f',
  successBg: '#dff5e7',
  info: '#1a5fb8',
  infoBg: '#e2eefc',
  sev: { critical: '#c21f3a', high: '#a23d05', medium: '#85600a', low: '#1a5fb8', info: '#55646d' },
  sevBg: { critical: '#fde8ec', high: '#fdebdc', medium: '#fbf1d0', low: '#e2eefc', info: '#edf0f2' },
  chart: {
    critical: '#d92d4b', high: '#e8731f', medium: '#dba713', low: '#3f86de', info: '#8fa0ab',
    c1: '#0b8f82', c2: '#d8a531', c3: '#3f86de', c4: '#9a6adf', c5: '#e8731f', grid: '#e4e9ec', axis: '#5f6e77',
  },
  video: '#06090a',
  videoForeground: '#e9eef0',
};

export const dark: Palette = {
  background: '#080b0d',
  surface: '#0e1316',
  surface2: '#141a1e',
  surface3: '#1b2328',
  inset: '#06090a',
  overlay: 'rgba(2,4,5,0.66)',
  border: '#1f282e',
  borderSubtle: '#171e23',
  borderStrong: '#303d45',
  input: '#303d45',
  foreground: '#edf1f3',
  muted: '#a3b0b8',
  faint: '#7c8a93',
  primary: '#2fd1bd',
  primaryHover: '#5fe0d0',
  primaryForeground: '#03201c',
  accent: '#0f2a28',
  brandLine: '#2fd1bd40',
  gold: '#e6b955',
  goldSolid: '#e0ad3e',
  goldForeground: '#231700',
  goldMuted: '#2b2210',
  ring: '#2fd1bd',
  destructive: '#ff6b7d',
  destructiveForeground: '#2a0308',
  destructiveMuted: '#2c1217',
  warning: '#f2c14e',
  warningBg: '#2a2110',
  success: '#4ad98a',
  successBg: '#0e2a1b',
  info: '#72b3ff',
  infoBg: '#10233a',
  sev: { critical: '#ff6b7d', high: '#ff9d52', medium: '#f0cb52', low: '#72b3ff', info: '#98a6af' },
  sevBg: { critical: '#2c1217', high: '#2c1b0e', medium: '#29220d', low: '#10233a', info: '#1a2126' },
  chart: {
    critical: '#ff6b7d', high: '#ff9d52', medium: '#f0cb52', low: '#72b3ff', info: '#66747d',
    c1: '#2fd1bd', c2: '#e6b955', c3: '#72b3ff', c4: '#b79bff', c5: '#ff9d52', grid: '#1a2227', axis: '#7c8a93',
  },
  video: '#06090a',
  videoForeground: '#e9eef0',
};

/** 4-pt spacing scale. */
export const space = { 0: 0, 1: 4, 2: 8, 3: 12, 4: 16, 5: 20, 6: 24, 8: 32, 10: 40, 12: 48 } as const;
/** Radius mirrors --radius (10px) and its sm/md/xl steps. */
export const radius = { sm: 6, md: 8, lg: 10, xl: 14, pill: 999 } as const;
/** Type scale (px). Tamil glyphs are taller: line heights are relaxed by `leading()` for `ta`. */
export const size = { '2xs': 11, xs: 12, sm: 14, md: 16, lg: 18, xl: 20, '2xl': 24, '3xl': 30, '4xl': 36 } as const;
export const motion = { fast: 120, base: 180, slow: 320 } as const;
/** Platform HIG / WCAG 2.5.8 minimum touch target. */
export const MIN_TOUCH = 44;
/** Small-phone breakpoint (360 dp Android). */
export const SMALL_WIDTH = 370;

export function shadow(level: 1 | 2 | 3, scheme: 'light' | 'dark') {
  const a = scheme === 'dark' ? [0.5, 0.6, 0.75] : [0.05, 0.1, 0.22];
  const r = [2, 12, 44][level - 1]!;
  const y = [1, 4, 18][level - 1]!;
  return {
    shadowColor: '#000',
    shadowOpacity: a[level - 1]!,
    shadowRadius: r / 2,
    shadowOffset: { width: 0, height: y },
    elevation: level * 2,
  };
}
