/**
 * Hold-to-confirm control for irreversible / emergency actions (PANIC / SOS).
 *
 * Touch: the user must keep pressing for `holdMs`; releasing early cancels.
 * Screen readers (cannot "hold"): the default activate action arms the button
 * and a second activation within `a11yWindowMs` confirms — a two-step confirm
 * that is equally deliberate without requiring a hold gesture (WCAG 2.5.1).
 */
import * as Haptics from 'expo-haptics';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, Pressable, StyleSheet, Text, View, type AccessibilityActionEvent } from 'react-native';

import { fontFamily } from '@/ds/fonts';
import { NATIVE_DRIVER } from '@/ds/motion';
import { useTheme } from '@/ds/theme';

type Props = {
  label: string;
  /** Shown while holding, receives seconds remaining. */
  holdingLabel: (secondsLeft: number) => string;
  hint: string;
  a11yArmedAnnouncement: string;
  onConfirm: () => void;
  holdMs?: number;
  a11yWindowMs?: number;
  disabled?: boolean;
  size?: number;
  testID?: string;
};

const TICK = 100;

export function HoldToConfirmButton({
  label,
  holdingLabel,
  hint,
  a11yArmedAnnouncement,
  onConfirm,
  holdMs = 3000,
  a11yWindowMs = 6000,
  disabled,
  size = 220,
  testID,
}: Props) {
  const { c, lang, reduceMotion } = useTheme();
  const colors = { danger: c.destructive, onDanger: c.destructiveForeground };
  const [elapsed, setElapsed] = useState<number | null>(null);
  const [armedUntil, setArmedUntil] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const [progress] = useState(() => new Animated.Value(0));

  const stop = useCallback(() => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
    setElapsed(null);
    progress.stopAnimation();
    progress.setValue(0);
  }, [progress]);

  useEffect(() => stop, [stop]);

  const fire = useCallback(() => {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => undefined);
    onConfirm();
  }, [onConfirm]);

  const onPressIn = useCallback(() => {
    if (disabled || timer.current) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => undefined);
    setElapsed(0);
    if (!reduceMotion) Animated.timing(progress, { toValue: 1, duration: holdMs, easing: Easing.linear, useNativeDriver: NATIVE_DRIVER }).start();
    const started = Date.now();
    let ticks = 0;
    timer.current = setInterval(() => {
      ticks++;
      // Use the larger of wall-clock and tick count so fake timers and real devices agree.
      const e = Math.max(Date.now() - started, ticks * TICK);
      if (e >= holdMs) {
        stop();
        fire();
      } else {
        setElapsed(e);
      }
    }, TICK);
  }, [disabled, holdMs, progress, stop, fire, reduceMotion]);

  const onPressOut = useCallback(() => {
    if (timer.current) stop();
  }, [stop]);

  const onAccessibilityAction = useCallback(
    (e: AccessibilityActionEvent) => {
      if (disabled || e.nativeEvent.actionName !== 'activate') return;
      const now = Date.now();
      if (armedUntil !== null && now <= armedUntil) {
        setArmedUntil(null);
        fire();
      } else {
        setArmedUntil(now + a11yWindowMs);
        AccessibilityInfo.announceForAccessibility(a11yArmedAnnouncement);
      }
    },
    [disabled, armedUntil, a11yWindowMs, a11yArmedAnnouncement, fire],
  );

  const holding = elapsed !== null;
  const secondsLeft = holding ? Math.max(1, Math.ceil((holdMs - elapsed) / 1000)) : 0;
  const scale = progress.interpolate({ inputRange: [0, 1], outputRange: [0.0001, 1] });

  return (
    <Pressable
      testID={testID}
      onPressIn={onPressIn}
      onPressOut={onPressOut}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ disabled: !!disabled, busy: holding }}
      accessibilityActions={[{ name: 'activate', label }]}
      onAccessibilityAction={onAccessibilityAction}
      style={[styles.outer, { width: size, height: size, borderRadius: size / 2, borderColor: colors.danger, opacity: disabled ? 0.5 : 1 }]}
    >
      <View style={[styles.inner, { borderRadius: size / 2, backgroundColor: colors.danger }]}>
        <Animated.View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, { borderRadius: size / 2, backgroundColor: colors.onDanger, opacity: 0.25, transform: [{ scale }] }]}
        />
        <Text style={[styles.label, { color: colors.onDanger, fontFamily: fontFamily('700', lang), lineHeight: lang === 'ta' ? 34 : 26 }]} maxFontSizeMultiplier={1.4} accessibilityLiveRegion="assertive">
          {holding ? holdingLabel(secondsLeft) : label}
        </Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  outer: { borderWidth: 6, padding: 6, alignSelf: 'center' },
  inner: { flex: 1, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  label: { fontSize: 20, textAlign: 'center', paddingHorizontal: 16 },
});
