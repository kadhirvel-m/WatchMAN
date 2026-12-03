import { useEffect, useRef, useState, type ComponentRef, type ReactNode, type Ref } from 'react';
import { Animated, Pressable, ScrollView, Switch as RNSwitch, TextInput, View, type TextInputProps } from 'react-native';

import { fontFamily } from './fonts';
import { Icon, I, type LucideIcon } from './icons';
import { haptic, NATIVE_DRIVER } from './motion';
import { Text } from './Text';
import { useTheme } from './theme';
import { MIN_TOUCH, radius } from './tokens';

/** Selectable filter chip (toggle button semantics). */
export function Chip({ label, selected, onPress, icon, count, testID }: { label: string; selected?: boolean; onPress?: () => void; icon?: LucideIcon; count?: number; testID?: string }) {
  const { c } = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ selected: !!selected }}
      accessibilityLabel={count !== undefined ? `${label}, ${count}` : label}
      onPress={() => {
        haptic.tap();
        onPress?.();
      }}
      style={{
        minHeight: 36,
        paddingHorizontal: 12,
        borderRadius: radius.pill,
        borderWidth: 1,
        borderColor: selected ? c.primary : c.border,
        backgroundColor: selected ? c.accent : c.surface,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
      }}
      hitSlop={4}
    >
      {icon ? <Icon as={icon} size={14} color={selected ? c.primary : c.muted} /> : null}
      <Text variant="label" color={selected ? c.primary : c.foreground} numberOfLines={1}>
        {label}
      </Text>
      {count !== undefined ? (
        <Text variant="caption" color={selected ? c.primary : c.faint} weight="600">
          {String(count)}
        </Text>
      ) : null}
    </Pressable>
  );
}

export function ChipRow({ children }: { children: ReactNode }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingVertical: 2, paddingRight: 16 }}>
      {children}
    </ScrollView>
  );
}

/** Segmented control (radio group semantics). */
export function Segmented<T extends string>({ value, onChange, options, testID }: { value: T; onChange: (v: T) => void; options: { value: T; label: string; icon?: LucideIcon }[]; testID?: string }) {
  const { c } = useTheme();
  return (
    <View testID={testID} accessibilityRole="radiogroup" style={{ flexDirection: 'row', backgroundColor: c.surface2, borderRadius: radius.md, padding: 3, borderWidth: 1, borderColor: c.border }}>
      {options.map((o) => {
        const sel = o.value === value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="radio"
            accessibilityState={{ selected: sel, checked: sel }}
            accessibilityLabel={o.label}
            onPress={() => {
              haptic.tap();
              onChange(o.value);
            }}
            style={{ flex: 1, minHeight: 36, borderRadius: radius.sm, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 6, backgroundColor: sel ? c.surface : 'transparent', borderWidth: sel ? 1 : 0, borderColor: c.borderStrong, paddingHorizontal: 6 }}
          >
            {o.icon ? <Icon as={o.icon} size={14} color={sel ? c.foreground : c.muted} /> : null}
            <Text variant="label" color={sel ? c.foreground : c.muted} numberOfLines={1} weight={sel ? '600' : '500'}>
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Settings / navigation row. */
export function ListRow({
  title, subtitle, icon, iconColor, right, value, onPress, chevron, destructive, testID, accessibilityHint, disabled, leading,
}: {
  title: string; subtitle?: string; icon?: LucideIcon; iconColor?: string; right?: ReactNode; value?: string; onPress?: () => void; chevron?: boolean; destructive?: boolean; testID?: string; accessibilityHint?: string; disabled?: boolean; leading?: ReactNode;
}) {
  const { c } = useTheme();
  const content = (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, paddingVertical: 10, paddingHorizontal: 14, opacity: disabled ? 0.5 : 1 }}>
      {leading}
      {icon ? (
        <View style={{ width: 32, height: 32, borderRadius: 8, backgroundColor: destructive ? c.destructiveMuted : c.surface2, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: c.borderSubtle }}>
          <Icon as={icon} size={17} color={iconColor ?? (destructive ? c.destructive : c.muted)} />
        </View>
      ) : null}
      <View style={{ flex: 1 }}>
        <Text variant="body" tone={destructive ? 'danger' : 'default'} weight="500">{title}</Text>
        {subtitle ? <Text variant="caption" tone="muted">{subtitle}</Text> : null}
      </View>
      {value ? <Text variant="label" tone="muted" numberOfLines={1} style={{ maxWidth: '40%' }}>{value}</Text> : null}
      {right}
      {chevron || (onPress && chevron !== false && !right) ? <Icon as={I.ChevronRight} size={18} color={c.faint} /> : null}
    </View>
  );
  if (!onPress) return <View testID={testID}>{content}</View>;
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={value ? `${title}, ${value}` : title} accessibilityHint={accessibilityHint ?? subtitle} disabled={disabled} onPress={onPress} style={({ pressed }) => ({ backgroundColor: pressed ? c.surface2 : 'transparent' })}>
      {content}
    </Pressable>
  );
}

/** Grouped list container (iOS-style inset group). */
export function Group({ children, title, footer }: { children: ReactNode; title?: string; footer?: string }) {
  const { c } = useTheme();
  const items = (Array.isArray(children) ? children : [children]).filter(Boolean);
  return (
    <View style={{ marginBottom: 20 }}>
      {title ? <Text variant="eyebrow" tone="faint" accessibilityRole="header" style={{ marginBottom: 8, marginLeft: 4 }}>{title}</Text> : null}
      <View style={{ backgroundColor: c.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: c.border, overflow: 'hidden' }}>
        {items.map((child, i) => (
          <View key={i} style={i > 0 ? { borderTopWidth: 1, borderTopColor: c.borderSubtle } : null}>
            {child}
          </View>
        ))}
      </View>
      {footer ? <Text variant="caption" tone="faint" style={{ marginTop: 6, marginHorizontal: 4 }}>{footer}</Text> : null}
    </View>
  );
}

export function SwitchRow({ title, subtitle, value, onValueChange, disabled, icon, testID }: { title: string; subtitle?: string; value: boolean; onValueChange: (v: boolean) => void; disabled?: boolean; icon?: LucideIcon; testID?: string }) {
  const { c } = useTheme();
  return (
    <ListRow
      title={title}
      {...(subtitle ? { subtitle } : {})}
      {...(icon ? { icon } : {})}
      disabled={!!disabled}
      right={
        <RNSwitch
          testID={testID}
          accessibilityLabel={title}
          {...(subtitle ? { accessibilityHint: subtitle } : {})}
          value={value}
          disabled={disabled}
          onValueChange={(v) => {
            haptic.tap();
            onValueChange(v);
          }}
          trackColor={{ true: c.primary, false: c.borderStrong }}
          thumbColor="#f4f7f8"
          ios_backgroundColor={c.borderStrong}
        />
      }
    />
  );
}

export type InputRef = ComponentRef<typeof TextInput>;
export function TextField({ label, hint, error, icon, right, style, multiline, ref, ...rest }: TextInputProps & { label: string; hint?: string; error?: string | null; icon?: LucideIcon; right?: ReactNode; ref?: Ref<InputRef> }) {
  const { c, lang } = useTheme();
  const [focus, setFocus] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      <Text variant="label" weight="600">{label}</Text>
      <View
        style={{
          flexDirection: 'row',
          alignItems: multiline ? 'flex-start' : 'center',
          gap: 8,
          minHeight: multiline ? 96 : MIN_TOUCH + 4,
          borderRadius: radius.md,
          borderWidth: focus ? 2 : 1,
          borderColor: error ? c.destructive : focus ? c.ring : c.input,
          backgroundColor: c.surface,
          paddingHorizontal: focus ? 11 : 12,
          paddingVertical: multiline ? 10 : 0,
        }}
      >
        {icon ? <Icon as={icon} size={18} color={c.faint} /> : null}
        <TextInput
          ref={ref}
          accessibilityLabel={label}
          {...(hint ? { accessibilityHint: hint } : {})}
          placeholderTextColor={c.faint}
          selectionColor={c.primary}
          multiline={multiline}
          onFocus={(e) => {
            setFocus(true);
            rest.onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocus(false);
            rest.onBlur?.(e);
          }}
          style={[{ flex: 1, color: c.foreground, fontSize: 16, fontFamily: fontFamily('400', lang), minHeight: multiline ? 76 : 44, textAlignVertical: multiline ? 'top' : 'center' }, style]}
          {...rest}
        />
        {right}
      </View>
      {error ? (
        <Text variant="caption" tone="danger" accessibilityLiveRegion="polite" accessibilityRole="alert">{error}</Text>
      ) : hint ? (
        <Text variant="caption" tone="faint">{hint}</Text>
      ) : null}
    </View>
  );
}

/** Six-box OTP input backed by one hidden TextInput (SMS autofill works). */
export function OtpInput({ value, onChange, length = 6, label, error, testID }: { value: string; onChange: (v: string) => void; length?: number; label: string; error?: string | null; testID?: string }) {
  const { c } = useTheme();
  const ref = useRef<InputRef>(null);
  return (
    <View style={{ gap: 8 }}>
      <Pressable onPress={() => ref.current?.focus()} accessible={false} style={{ flexDirection: 'row', gap: 8, justifyContent: 'space-between' }}>
        {Array.from({ length }, (_, i) => {
          const ch = value[i] ?? '';
          const active = i === Math.min(value.length, length - 1);
          return (
            <View key={i} style={{ flex: 1, maxWidth: 52, aspectRatio: 0.86, borderRadius: radius.md, borderWidth: active ? 2 : 1, borderColor: error ? c.destructive : active ? c.ring : c.input, backgroundColor: c.surface, alignItems: 'center', justifyContent: 'center' }}>
              <Text variant="num">{ch}</Text>
            </View>
          );
        })}
      </Pressable>
      <TextInput
        ref={ref}
        testID={testID}
        accessibilityLabel={label}
        value={value}
        onChangeText={(v) => onChange(v.replace(/\D/g, '').slice(0, length))}
        keyboardType="number-pad"
        textContentType="oneTimeCode"
        autoComplete="sms-otp"
        maxLength={length}
        autoFocus
        style={{ position: 'absolute', opacity: 0.01, height: 1, width: 1 }}
      />
      {error ? <Text variant="caption" tone="danger" accessibilityRole="alert">{error}</Text> : null}
    </View>
  );
}

export function ProgressBar({ value, color, height = 6, label }: { value: number; color?: string; height?: number; label?: string }) {
  const { c } = useTheme();
  const v = Math.max(0, Math.min(1, value));
  return (
    <View accessible={!!label} accessibilityRole="progressbar" accessibilityLabel={label} accessibilityValue={{ min: 0, max: 100, now: Math.round(v * 100) }} style={{ height, borderRadius: height, backgroundColor: c.surface3, overflow: 'hidden' }}>
      <View style={{ width: `${v * 100}%`, height, borderRadius: height, backgroundColor: color ?? c.primary }} />
    </View>
  );
}

export function Avatar({ name, size = 32, tone }: { name: string; size?: number; tone?: 'gold' | 'primary' | 'neutral' }) {
  const { c } = useTheme();
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? '')
    .join('');
  const bg = tone === 'primary' ? c.accent : tone === 'neutral' ? c.surface3 : c.goldMuted;
  const fg = tone === 'primary' ? c.primary : tone === 'neutral' ? c.muted : c.gold;
  return (
    <View accessible={false} style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: bg, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: fg + '55' }}>
      <Text variant="caption" color={fg} weight="700" style={{ fontSize: size * 0.36, lineHeight: size * 0.5 }}>
        {initials}
      </Text>
    </View>
  );
}

/** Pulsing placeholder block. Static when reduce-motion is on. */
export function Skeleton({ w = '100%', h = 14, r = 6, style }: { w?: number | `${number}%`; h?: number; r?: number; style?: object }) {
  const { c, reduceMotion } = useTheme();
  const [o] = useState(() => new Animated.Value(0.55));
  useEffect(() => {
    if (reduceMotion) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(o, { toValue: 1, duration: 650, useNativeDriver: NATIVE_DRIVER }),
        Animated.timing(o, { toValue: 0.55, duration: 650, useNativeDriver: NATIVE_DRIVER }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [o, reduceMotion]);
  return <Animated.View style={[{ width: w, height: h, borderRadius: r, backgroundColor: c.surface3, opacity: o }, style]} />;
}
