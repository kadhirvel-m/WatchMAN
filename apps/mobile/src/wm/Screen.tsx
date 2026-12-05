/**
 * Screen scaffold: safe-area header (title, back, actions), the cross-cutting banner
 * stack (emergency, offline + queued, maintenance, read-only, stale) and a scroll body
 * with pull-to-refresh. Every screen in the app is built on this, so the hard states
 * look and behave the same everywhere.
 */
import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { RefreshControl, ScrollView, View, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import { IconButton } from '@/ds/Button';
import { I } from '@/ds/icons';
import { Text } from '@/ds/Text';
import { useTheme } from '@/ds/theme';

import { AppBanners } from './AppBanners';

export type ScreenProps = {
  title: string;
  subtitle?: string;
  /** Show a back button (stack screens). Pass a function to override navigation. */
  back?: boolean | (() => void);
  right?: ReactNode;
  children: ReactNode;
  scroll?: boolean;
  refreshing?: boolean;
  onRefresh?: () => void;
  testID?: string;
  padded?: boolean;
  /** Large title style for tab roots. */
  large?: boolean;
  footer?: ReactNode;
  banners?: boolean;
  /** Content above the scroll area (filters, segmented controls) that should not scroll away. */
  header?: ReactNode;
  contentStyle?: ViewStyle;
  /** Overline above a large title (e.g. tenant / site). */
  eyebrow?: string;
};

export function Screen({
  title, subtitle, back, right, children, scroll = true, refreshing, onRefresh, testID, padded = true, large, footer, banners = true, header, contentStyle, eyebrow,
}: ScreenProps) {
  const { c, compact } = useTheme();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const gutter = compact ? 12 : 16;
  const goBack = typeof back === 'function' ? back : () => (router.canGoBack() ? router.back() : router.replace('/'));

  const body = scroll ? (
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={[{ padding: padded ? gutter : 0, paddingBottom: (padded ? gutter : 0) + 24, gap: 16 }, contentStyle]}
      keyboardShouldPersistTaps="handled"
      refreshControl={onRefresh ? <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} tintColor={c.primary} colors={[c.primary]} /> : undefined}
    >
      {children}
    </ScrollView>
  ) : (
    <View style={[{ flex: 1, padding: padded ? gutter : 0 }, contentStyle]}>{children}</View>
  );

  return (
    <View style={{ flex: 1, backgroundColor: c.background }} testID={testID}>
      <View style={{ paddingTop: insets.top, backgroundColor: c.background, borderBottomWidth: large ? 0 : 1, borderBottomColor: c.borderSubtle }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: large ? 60 : 52, paddingHorizontal: back ? 4 : gutter, gap: 4 }}>
          {back ? <IconButton icon={I.ChevronLeft} label={t('common.back')} onPress={goBack} testID="back" /> : null}
          <View style={{ flex: 1, paddingVertical: 6 }}>
            {eyebrow ? <Text variant="eyebrow" tone="faint" numberOfLines={1}>{eyebrow}</Text> : null}
            <Text variant={large ? 'title' : 'h2'} numberOfLines={large ? 2 : 1} accessibilityRole="header">
              {title}
            </Text>
            {subtitle ? <Text variant="caption" tone="muted" numberOfLines={1}>{subtitle}</Text> : null}
          </View>
          {right ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2, paddingRight: back ? 4 : 0 }}>{right}</View> : null}
        </View>
      </View>
      {banners ? <AppBanners /> : null}
      {header ? <View style={{ paddingHorizontal: gutter, paddingTop: 8, paddingBottom: 4, gap: 8 }}>{header}</View> : null}
      {body}
      {footer ? (
        <View style={{ paddingHorizontal: gutter, paddingTop: 12, paddingBottom: Math.max(insets.bottom, 12), borderTopWidth: 1, borderTopColor: c.borderSubtle, backgroundColor: c.surface, gap: 8 }}>
          {footer}
        </View>
      ) : null}
    </View>
  );
}
