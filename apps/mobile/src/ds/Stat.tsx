import { Pressable, View } from 'react-native';

import { Sparkline } from './charts';
import { Icon, I, type LucideIcon } from './icons';
import { Text } from './Text';
import { useTheme } from './theme';
import { radius } from './tokens';

/** KPI tile (mirrors web `Stat`): label, big number, optional suffix, delta chip and sparkline. */
export function Stat({ label, value, suffix, foot, trend, delta, deltaGood, icon, tone, onPress, testID }: { label: string; value: string; suffix?: string; foot?: string; trend?: number[]; delta?: string; deltaGood?: boolean; icon?: LucideIcon; tone?: string; onPress?: () => void; testID?: string }) {
  const { c } = useTheme();
  return (
    <Pressable
      testID={testID}
      accessible
      disabled={!onPress}
      onPress={onPress}
      accessibilityLabel={[label, value + (suffix ?? ''), delta, foot].filter(Boolean).join(', ')}
      {...(onPress ? { accessibilityRole: 'button' as const } : {})}
      style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1, flex: 1, minWidth: 140, backgroundColor: c.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: c.border, padding: 14, gap: 4 })}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Text variant="label" tone="muted" numberOfLines={1} style={{ flex: 1 }}>{label}</Text>
        {icon ? <Icon as={icon} size={15} color={c.faint} /> : null}
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: 6 }}>
        <Text variant="num" color={tone ?? c.foreground}>
          {value}
          {suffix ? <Text variant="label" tone="faint">{suffix}</Text> : null}
        </Text>
        {trend ? <Sparkline data={trend} color={tone ?? c.primary} width={64} height={24} /> : null}
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        {delta ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2, paddingHorizontal: 5, borderRadius: 4, backgroundColor: deltaGood ? c.successBg : c.destructiveMuted }}>
            <Icon as={deltaGood ? I.TrendingDown : I.TrendingUp} size={11} color={deltaGood ? c.success : c.destructive} />
            <Text variant="caption" color={deltaGood ? c.success : c.destructive} weight="600">{delta}</Text>
          </View>
        ) : null}
        {foot ? <Text variant="caption" tone="faint" numberOfLines={2} style={{ flexShrink: 1 }}>{foot}</Text> : null}
      </View>
    </Pressable>
  );
}
