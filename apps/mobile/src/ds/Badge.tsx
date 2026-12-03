import { View } from 'react-native';

import type { Severity } from '@/api/types';

import { Icon, SEVERITY_ICON, type LucideIcon } from './icons';
import { Text } from './Text';
import { useTheme } from './theme';
import { radius } from './tokens';

export type BadgeTone = 'neutral' | 'primary' | 'gold' | 'danger' | 'warning' | 'success' | 'info' | 'solidDanger' | 'solidPrimary';

export function Badge({ label, tone = 'neutral', icon, accessibilityLabel, dot }: { label: string; tone?: BadgeTone; icon?: LucideIcon; accessibilityLabel?: string; dot?: boolean }) {
  const { c } = useTheme();
  const t = {
    neutral: { fg: c.muted, bg: c.surface2, bd: c.border },
    primary: { fg: c.primary, bg: c.accent, bd: c.brandLine },
    gold: { fg: c.gold, bg: c.goldMuted, bd: c.goldSolid + '66' },
    danger: { fg: c.destructive, bg: c.destructiveMuted, bd: c.destructive + '55' },
    warning: { fg: c.warning, bg: c.warningBg, bd: c.warning + '55' },
    success: { fg: c.success, bg: c.successBg, bd: c.success + '55' },
    info: { fg: c.info, bg: c.infoBg, bd: c.info + '55' },
    solidDanger: { fg: c.destructiveForeground, bg: c.destructive, bd: c.destructive },
    solidPrimary: { fg: c.primaryForeground, bg: c.primary, bd: c.primary },
  }[tone];
  return (
    <View
      accessible
      accessibilityLabel={accessibilityLabel ?? label}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 7, paddingVertical: 2, borderRadius: radius.pill, backgroundColor: t.bg, borderWidth: 1, borderColor: t.bd, alignSelf: 'flex-start' }}
    >
      {dot ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: t.fg }} /> : null}
      {icon ? <Icon as={icon} size={12} color={t.fg} strokeWidth={2.4} /> : null}
      <Text variant="caption" color={t.fg} weight="500" numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

/** Severity pill: glyph shape + label + tint (never colour-only). */
export function SeverityPill({ severity, label }: { severity: Severity; label: string }) {
  const { c } = useTheme();
  return (
    <View
      accessible
      accessibilityLabel={label}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 7, paddingVertical: 2, borderRadius: radius.pill, backgroundColor: c.sevBg[severity], borderWidth: 1, borderColor: c.sev[severity] + '59', alignSelf: 'flex-start' }}
    >
      <Icon as={SEVERITY_ICON[severity]} size={12} color={c.sev[severity]} strokeWidth={2.4} />
      <Text variant="caption" color={c.sev[severity]} weight="600" numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

export function StatusDot({ color, size = 8, pulse }: { color: string; size?: number; pulse?: boolean }) {
  return (
    <View style={{ width: size + (pulse ? 6 : 0), height: size + (pulse ? 6 : 0), borderRadius: size, backgroundColor: pulse ? color + '33' : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
      <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color }} />
    </View>
  );
}
