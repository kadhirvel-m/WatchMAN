import { StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useIsOnline } from '@/offline/network';
import { font, spacing, useTheme } from '@/theme';

/** Persistent banner shown while offline; screens keep rendering cached data underneath. */
export function OfflineBanner({ pendingCount = 0 }: { pendingCount?: number }) {
  const online = useIsOnline();
  const { t } = useTranslation();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  if (online) return null;
  return (
    <View
      style={[styles.bar, { backgroundColor: colors.warning, paddingTop: insets.top + spacing.xs }]}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      testID="offline-banner"
    >
      <Text style={[styles.text, { color: colors.bg }]}>
        {pendingCount > 0 ? t('offline.bannerWithQueue', { count: pendingCount }) : t('offline.banner')}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xs },
  text: { fontSize: font.sm, fontWeight: '600', textAlign: 'center' },
});
