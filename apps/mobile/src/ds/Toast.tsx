import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Animated, Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Icon, I } from './icons';
import { NATIVE_DRIVER } from './motion';
import { Text } from './Text';
import { useTheme } from './theme';
import { radius, shadow } from './tokens';

export type ToastInput = { message: string; tone?: 'neutral' | 'success' | 'danger' | 'warning'; actionLabel?: string; onAction?: () => void; durationMs?: number; onDismiss?: () => void };
type Ctx = { show: (t: ToastInput) => void; dismiss: () => void };
const ToastContext = createContext<Ctx>({ show: () => undefined, dismiss: () => undefined });

/** Snackbar with optional action (used for "Undo" after swipe actions). Announced to screen readers. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<(ToastInput & { id: number }) | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const counter = useRef(0);
  const dismiss = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setToast((cur) => {
      cur?.onDismiss?.();
      return null;
    });
  }, []);
  const show = useCallback(
    (t: ToastInput) => {
      if (timer.current) clearTimeout(timer.current);
      setToast((cur) => {
        cur?.onDismiss?.();
        counter.current += 1;
        return { ...t, id: counter.current };
      });
      AccessibilityInfo.announceForAccessibility?.(t.actionLabel ? `${t.message}. ${t.actionLabel}` : t.message);
      timer.current = setTimeout(dismiss, t.durationMs ?? (t.actionLabel ? 5000 : 3000));
    },
    [dismiss],
  );
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const value = useMemo(() => ({ show, dismiss }), [show, dismiss]);
  return (
    <ToastContext.Provider value={value}>
      {children}
      {toast ? <ToastView key={toast.id} toast={toast} onClose={dismiss} /> : null}
    </ToastContext.Provider>
  );
}

function ToastView({ toast, onClose }: { toast: ToastInput; onClose: () => void }) {
  const { c, scheme, reduceMotion } = useTheme();
  const insets = useSafeAreaInsets();
  const [a] = useState(() => new Animated.Value(reduceMotion ? 1 : 0));
  useEffect(() => {
    if (!reduceMotion) Animated.timing(a, { toValue: 1, duration: 180, useNativeDriver: NATIVE_DRIVER }).start();
  }, [a, reduceMotion]);
  const fg = toast.tone === 'danger' ? c.destructive : toast.tone === 'success' ? c.success : toast.tone === 'warning' ? c.warning : c.foreground;
  return (
    <Animated.View
      pointerEvents="box-none"
      style={{ position: 'absolute', left: 12, right: 12, bottom: insets.bottom + 76, opacity: a, transform: [{ translateY: a.interpolate({ inputRange: [0, 1], outputRange: [12, 0] }) }] }}
    >
      <View testID="toast" accessibilityRole="alert" style={[{ flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: c.surface3, borderRadius: radius.lg, borderWidth: 1, borderColor: c.borderStrong, paddingLeft: 14, paddingRight: 6, minHeight: 52 }, shadow(3, scheme)]}>
        <Icon as={toast.tone === 'danger' ? I.CircleAlert : toast.tone === 'warning' ? I.TriangleAlert : I.CircleCheck} size={18} color={fg} />
        <Text variant="label" style={{ flex: 1 }} weight="500">{toast.message}</Text>
        {toast.actionLabel ? (
          <Pressable
            testID="toast-action"
            accessibilityRole="button"
            onPress={() => {
              toast.onAction?.();
              onClose();
            }}
            style={{ minHeight: 40, paddingHorizontal: 12, justifyContent: 'center', borderRadius: radius.sm }}
          >
            <Text variant="label" tone="primary" weight="700">{toast.actionLabel}</Text>
          </Pressable>
        ) : null}
      </View>
    </Animated.View>
  );
}

export const useToast = () => useContext(ToastContext);
