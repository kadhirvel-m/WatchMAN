import { ActivityIndicator, Pressable, View, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';

import { Icon, type LucideIcon } from './icons';
import { haptic } from './motion';
import { Text } from './Text';
import { useTheme } from './theme';
import { MIN_TOUCH, radius } from './tokens';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'destructive' | 'dangerOutline' | 'gold' | 'success';
type Props = Omit<PressableProps, 'style' | 'children'> & {
  label: string;
  variant?: ButtonVariant;
  size?: 'sm' | 'md' | 'lg';
  icon?: LucideIcon;
  iconRight?: LucideIcon;
  loading?: boolean;
  full?: boolean;
  style?: StyleProp<ViewStyle>;
  /** Fire a haptic on press (default: true for destructive/primary). */
  haptics?: boolean;
};

export function Button({ label, variant = 'secondary', size = 'md', icon, iconRight, loading, full, disabled, style, haptics, onPress, accessibilityLabel, ...rest }: Props) {
  const { c } = useTheme();
  const h = size === 'sm' ? 36 : size === 'lg' ? 52 : MIN_TOUCH;
  const pal = {
    primary: { bg: c.primary, fg: c.primaryForeground, border: c.primary },
    secondary: { bg: c.surface2, fg: c.foreground, border: c.border },
    ghost: { bg: 'transparent', fg: c.foreground, border: 'transparent' },
    destructive: { bg: c.destructive, fg: c.destructiveForeground, border: c.destructive },
    dangerOutline: { bg: 'transparent', fg: c.destructive, border: c.destructive },
    gold: { bg: c.goldSolid, fg: c.goldForeground, border: c.goldSolid },
    success: { bg: c.successBg, fg: c.success, border: c.success },
  }[variant];
  const off = disabled || loading;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: !!off, busy: !!loading }}
      disabled={off}
      hitSlop={size === 'sm' ? 4 : 0}
      onPress={(e) => {
        if (haptics ?? (variant === 'destructive' || variant === 'primary')) haptic.tap();
        onPress?.(e);
      }}
      style={({ pressed }) => [
        {
          minHeight: h,
          paddingHorizontal: size === 'sm' ? 12 : 16,
          borderRadius: radius.md,
          backgroundColor: pal.bg,
          borderWidth: 1,
          borderColor: pal.border,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 8,
          opacity: off ? 0.5 : pressed ? 0.85 : 1,
          alignSelf: full ? 'stretch' : 'auto',
        },
        style,
      ]}
      {...rest}
    >
      {loading ? <ActivityIndicator size="small" color={pal.fg} /> : icon ? <Icon as={icon} size={size === 'sm' ? 16 : 18} color={pal.fg} /> : null}
      <Text variant={size === 'sm' ? 'label' : 'bodyStrong'} color={pal.fg} numberOfLines={2} style={{ flexShrink: 1, textAlign: 'center' }}>
        {label}
      </Text>
      {iconRight ? <Icon as={iconRight} size={16} color={pal.fg} /> : null}
    </Pressable>
  );
}

export function IconButton({ icon, label, onPress, tone, badge, disabled, size = MIN_TOUCH, testID, filled }: { icon: LucideIcon; label: string; onPress?: () => void; tone?: string; badge?: number; disabled?: boolean; size?: number; testID?: string; filled?: boolean }) {
  const { c } = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={badge ? `${label} (${badge})` : label}
      disabled={disabled}
      onPress={() => {
        haptic.tap();
        onPress?.();
      }}
      hitSlop={6}
      style={({ pressed }) => ({
        width: size,
        height: size,
        borderRadius: size / 2,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: filled ? c.surface2 : pressed ? c.surface3 : 'transparent',
        borderWidth: filled ? 1 : 0,
        borderColor: c.border,
        opacity: disabled ? 0.4 : 1,
      })}
    >
      <Icon as={icon} size={20} color={tone ?? c.foreground} />
      {badge ? (
        <View style={{ position: 'absolute', top: 4, right: 4, minWidth: 18, height: 18, borderRadius: 9, backgroundColor: c.destructive, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 }}>
          <Text variant="caption" color={c.destructiveForeground} style={{ fontSize: 10, lineHeight: 14 }} weight="700">
            {badge > 99 ? '99+' : String(badge)}
          </Text>
        </View>
      ) : null}
    </Pressable>
  );
}
