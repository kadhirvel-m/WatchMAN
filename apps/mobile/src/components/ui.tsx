import { memo, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View, type StyleProp, type TextProps, type ViewStyle } from 'react-native';
import { useTranslation } from 'react-i18next';
import { SafeAreaView } from 'react-native-safe-area-context';

import { isApiError } from '@/api/errors';
import type { CameraStatus, Severity } from '@/api/types';
import { MIN_TOUCH, font, radius, spacing, useTheme } from '@/theme';

export function Screen({ children, scroll = false, testID }: { children: ReactNode; scroll?: boolean; testID?: string }) {
  const { colors } = useTheme();
  return (
    <SafeAreaView edges={['left', 'right']} style={[styles.screen, { backgroundColor: colors.bg }]} testID={testID}>
      {scroll ? children : <View style={styles.flex}>{children}</View>}
    </SafeAreaView>
  );
}

export function T({ variant = 'body', muted, style, ...rest }: TextProps & { variant?: 'title' | 'heading' | 'body' | 'caption'; muted?: boolean }) {
  const { colors } = useTheme();
  return (
    <Text
      maxFontSizeMultiplier={2}
      {...rest}
      accessibilityRole={variant === 'title' || variant === 'heading' ? 'header' : rest.accessibilityRole}
      style={[styles[variant], { color: muted ? colors.textMuted : colors.text }, style]}
    />
  );
}

type ButtonProps = {
  label: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
  disabled?: boolean;
  busy?: boolean;
  hint?: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
};

export function Button({ label, onPress, variant = 'primary', disabled, busy, hint, testID, style }: ButtonProps) {
  const { colors } = useTheme();
  const bg = { primary: colors.accent, secondary: colors.surfaceAlt, danger: colors.danger, ghost: 'transparent' }[variant];
  const fg = { primary: colors.onAccent, secondary: colors.text, danger: colors.onDanger, ghost: colors.accent }[variant];
  const isDisabled = !!disabled || !!busy;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ disabled: isDisabled, busy: !!busy }}
      disabled={isDisabled}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: bg, opacity: isDisabled ? 0.5 : pressed ? 0.85 : 1, borderColor: variant === 'secondary' ? colors.border : 'transparent' },
        style,
      ]}
    >
      {busy ? <ActivityIndicator color={fg} /> : <Text style={[styles.buttonText, { color: fg }]} maxFontSizeMultiplier={1.6}>{label}</Text>}
    </Pressable>
  );
}

export function Card({ children, style, testID }: { children: ReactNode; style?: StyleProp<ViewStyle>; testID?: string }) {
  const { colors } = useTheme();
  return <View testID={testID} style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }, style]}>{children}</View>;
}

export const SeverityBadge = memo(function SeverityBadge({ severity }: { severity: Severity }) {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const c = colors.severity[severity];
  return (
    <View style={[styles.pill, { backgroundColor: c.bg }]} accessibilityLabel={t('severity.label', { severity: t(`severity.${severity}`) })}>
      <Text style={[styles.pillText, { color: c.fg }]}>{t(`severity.${severity}`)}</Text>
    </View>
  );
});

export const CameraStatusPill = memo(function CameraStatusPill({ status }: { status: CameraStatus }) {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const color = status === 'online' ? colors.success : status === 'degraded' ? colors.warning : colors.danger;
  return (
    <View style={[styles.statusRow]} accessibilityLabel={t('cameras.statusLabel', { status: t(`cameraStatus.${status}`) })}>
      <View style={[styles.dot, { backgroundColor: color }]} />
      <Text style={{ color: colors.text, fontSize: font.sm }}>{t(`cameraStatus.${status}`)}</Text>
    </View>
  );
});

export function Loading({ label }: { label?: string }) {
  const { colors } = useTheme();
  const { t } = useTranslation();
  return (
    <View style={styles.center} accessibilityRole="progressbar" accessibilityLabel={label ?? t('common.loading')}>
      <ActivityIndicator color={colors.accent} size="large" />
    </View>
  );
}

export function EmptyState({ title, body, action }: { title: string; body?: string; action?: ReactNode }) {
  return (
    <View style={styles.center}>
      <T variant="heading" style={styles.centerText}>{title}</T>
      {body ? <T muted style={styles.centerText}>{body}</T> : null}
      {action}
    </View>
  );
}

export function ErrorView({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const { t } = useTranslation();
  const key = isApiError(error) ? error.i18nKey : 'errors.unknown';
  return (
    <View style={styles.center} accessibilityLiveRegion="polite">
      <T variant="heading" accessibilityRole="alert" style={styles.centerText}>{t('errors.title')}</T>
      <T muted style={styles.centerText}>{t(key, { defaultValue: t('errors.unknown') })}</T>
      {onRetry ? <Button label={t('common.retry')} onPress={onRetry} variant="secondary" /> : null}
    </View>
  );
}

export function Row({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.row, style]}>{children}</View>;
}

export function Divider() {
  const { colors } = useTheme();
  return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: colors.border }} />;
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  screen: { flex: 1 },
  title: { fontSize: font.xxl, fontWeight: '700' },
  heading: { fontSize: font.lg, fontWeight: '600' },
  body: { fontSize: font.md, lineHeight: 22 },
  caption: { fontSize: font.xs },
  button: {
    minHeight: MIN_TOUCH,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
  },
  buttonText: { fontSize: font.md, fontWeight: '600', textAlign: 'center' },
  card: { borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, padding: spacing.lg, gap: spacing.sm },
  pill: { borderRadius: radius.pill, paddingHorizontal: spacing.sm, paddingVertical: 2, alignSelf: 'flex-start' },
  pillText: { fontSize: font.xs, fontWeight: '700', textTransform: 'uppercase' },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  dot: { width: 10, height: 10, borderRadius: 5 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl, gap: spacing.md },
  centerText: { textAlign: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
});
