import { Text as RNText, type TextProps, type TextStyle, type StyleProp } from 'react-native';

import { fontFamily, MONO, type Weight } from './fonts';
import { useTheme } from './theme';
import { size, type Palette } from './tokens';

export type Variant = 'display' | 'title' | 'h2' | 'h3' | 'body' | 'bodyStrong' | 'label' | 'caption' | 'eyebrow' | 'mono' | 'num' | 'numLg';
export type Tone = 'default' | 'muted' | 'faint' | 'primary' | 'gold' | 'danger' | 'success' | 'warning' | 'info' | 'onPrimary' | 'onDanger' | 'video';

const V: Record<Variant, { size: number; lh: number; w: Weight; track?: number; upper?: boolean; tabular?: boolean; mono?: boolean }> = {
  display: { size: size['3xl'], lh: 36, w: '700', track: -0.4 },
  title: { size: size['2xl'], lh: 30, w: '700', track: -0.3 },
  h2: { size: size.lg, lh: 24, w: '600', track: -0.1 },
  h3: { size: 15, lh: 21, w: '600' },
  body: { size: 15, lh: 22, w: '400' },
  bodyStrong: { size: 15, lh: 22, w: '600' },
  label: { size: 13, lh: 18, w: '500' },
  caption: { size: size.xs, lh: 16, w: '400' },
  eyebrow: { size: size['2xs'], lh: 16, w: '600', track: 0.7, upper: true },
  mono: { size: size.xs, lh: 16, w: '400', mono: true },
  num: { size: size['2xl'], lh: 30, w: '700', tabular: true, track: -0.3 },
  numLg: { size: size['4xl'], lh: 42, w: '700', tabular: true, track: -0.6 },
};

export function toneColor(c: Palette, tone: Tone): string {
  switch (tone) {
    case 'muted': return c.muted;
    case 'faint': return c.faint;
    case 'primary': return c.primary;
    case 'gold': return c.gold;
    case 'danger': return c.destructive;
    case 'success': return c.success;
    case 'warning': return c.warning;
    case 'info': return c.info;
    case 'onPrimary': return c.primaryForeground;
    case 'onDanger': return c.destructiveForeground;
    case 'video': return c.videoForeground;
    default: return c.foreground;
  }
}

export type WTextProps = TextProps & {
  variant?: Variant;
  tone?: Tone;
  color?: string;
  center?: boolean;
  weight?: Weight;
  style?: StyleProp<TextStyle>;
};

/**
 * Typography primitive. Tamil: no uppercase / letter-spacing (no case in Tamil script) and
 * ~25% more leading because Tamil glyphs are taller (mirrors `:lang(ta)` in globals.css).
 */
export function Text({ variant = 'body', tone = 'default', color, center, weight, style, ...rest }: WTextProps) {
  const { c, lang } = useTheme();
  const v = V[variant];
  const ta = lang === 'ta';
  const base: TextStyle = {
    color: color ?? toneColor(c, tone),
    fontSize: ta && v.size >= 20 ? v.size - 2 : v.size,
    lineHeight: Math.round(v.lh * (ta ? 1.25 : 1)),
    fontFamily: v.mono ? MONO : fontFamily(weight ?? v.w, lang),
    letterSpacing: ta ? 0 : (v.track ?? 0),
    ...(v.upper && !ta ? { textTransform: 'uppercase' } : null),
    ...(v.tabular ? { fontVariant: ['tabular-nums'] } : null),
    ...(center ? { textAlign: 'center' } : null),
  };
  return <RNText {...rest} style={[base, style]} />;
}
