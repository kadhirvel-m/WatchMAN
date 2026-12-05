import type { ReactNode } from 'react';
import { Pressable, View, type StyleProp, type ViewStyle } from 'react-native';

import { Text } from './Text';
import { useTheme } from './theme';
import { radius, shadow } from './tokens';

type Props = {
  children?: ReactNode;
  title?: string;
  subtitle?: string;
  right?: ReactNode;
  icon?: ReactNode;
  onPress?: () => void;
  accessibilityLabel?: string;
  padded?: boolean;
  tone?: 'default' | 'danger' | 'gold' | 'primary' | 'warning';
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

/** Surface card (mirrors web `Card`): hairline border, 10 px radius, card shadow in light mode. */
export function Card({ children, title, subtitle, right, icon, onPress, accessibilityLabel, padded = true, tone = 'default', style, testID }: Props) {
  const { c, scheme } = useTheme();
  const border = tone === 'danger' ? c.destructive : tone === 'gold' ? c.goldSolid : tone === 'primary' ? c.primary : tone === 'warning' ? c.warning : c.border;
  const body = (
    <>
      {title ? (
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10, marginBottom: children ? 12 : 0 }}>
          {icon}
          <View style={{ flex: 1 }}>
            <Text variant="h3" accessibilityRole="header">{title}</Text>
            {subtitle ? <Text variant="caption" tone="muted">{subtitle}</Text> : null}
          </View>
          {right}
        </View>
      ) : null}
      {children}
    </>
  );
  const s: StyleProp<ViewStyle> = [
    { backgroundColor: c.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: border, padding: padded ? 16 : 0, overflow: 'hidden' },
    scheme === 'light' ? shadow(1, 'light') : null,
    style,
  ];
  if (onPress) {
    return (
      <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? title} onPress={onPress} style={({ pressed }) => [s, pressed ? { opacity: 0.9 } : null]}>
        {body}
      </Pressable>
    );
  }
  return (
    <View testID={testID} style={s}>
      {body}
    </View>
  );
}

export function Divider({ inset = 0 }: { inset?: number }) {
  const { c } = useTheme();
  return <View style={{ height: 1, backgroundColor: c.borderSubtle, marginLeft: inset }} />;
}

/** Section header used between grouped cards (eyebrow + optional action). */
export function SectionHeader({ title, action, onAction }: { title: string; action?: string; onAction?: () => void }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 8, marginBottom: 8, paddingHorizontal: 2 }}>
      <Text variant="eyebrow" tone="faint" accessibilityRole="header" style={{ flex: 1 }}>{title}</Text>
      {action ? (
        <Pressable accessibilityRole="button" onPress={onAction} hitSlop={12}>
          <Text variant="label" tone="primary">{action}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
