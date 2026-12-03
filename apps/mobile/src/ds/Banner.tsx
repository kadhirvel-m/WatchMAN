import { Pressable, View } from 'react-native';

import { Icon, type LucideIcon } from './icons';
import { Text } from './Text';
import { useTheme } from './theme';
import { radius } from './tokens';

export type BannerTone = 'info' | 'warning' | 'danger' | 'success' | 'gold' | 'neutral' | 'solidDanger';

/** Full-width status strip (offline, read-only, maintenance, emergency, stale, demo). */
export function Banner({ tone = 'info', icon, title, body, actionLabel, onAction, testID, inline }: { tone?: BannerTone; icon?: LucideIcon; title: string; body?: string; actionLabel?: string; onAction?: () => void; testID?: string; inline?: boolean }) {
  const { c } = useTheme();
  const t = {
    info: { fg: c.info, bg: c.infoBg },
    warning: { fg: c.warning, bg: c.warningBg },
    danger: { fg: c.destructive, bg: c.destructiveMuted },
    success: { fg: c.success, bg: c.successBg },
    gold: { fg: c.gold, bg: c.goldMuted },
    neutral: { fg: c.muted, bg: c.surface2 },
    solidDanger: { fg: c.destructiveForeground, bg: c.destructive },
  }[tone];
  return (
    <View
      testID={testID}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingHorizontal: 14,
        paddingVertical: 9,
        backgroundColor: t.bg,
        borderBottomWidth: inline ? 0 : 1,
        borderColor: t.fg + '33',
        ...(inline ? { borderRadius: radius.lg, borderWidth: 1 } : null),
      }}
    >
      {icon ? <Icon as={icon} size={16} color={t.fg} /> : null}
      <View style={{ flex: 1 }}>
        <Text variant="label" color={t.fg} weight="600">{title}</Text>
        {body ? <Text variant="caption" color={tone === 'solidDanger' ? t.fg : c.muted}>{body}</Text> : null}
      </View>
      {actionLabel && onAction ? (
        <Pressable accessibilityRole="button" onPress={onAction} hitSlop={10} style={{ minHeight: 32, justifyContent: 'center', paddingHorizontal: 10, borderRadius: radius.sm, borderWidth: 1, borderColor: t.fg + '66' }}>
          <Text variant="label" color={t.fg} weight="600">{actionLabel}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
