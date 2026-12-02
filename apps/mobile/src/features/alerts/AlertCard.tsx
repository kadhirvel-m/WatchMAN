import { memo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import type { Alert } from '@/api';
import { SeverityBadge, T } from '@/components/ui';
import { pickLocalized } from '@/i18n';
import { formatRelative } from '@/lib/time';
import { MIN_TOUCH, radius, spacing, useTheme } from '@/theme';

type Props = { alert: Alert; onPress: (id: string) => void };

export const AlertCard = memo(function AlertCard({ alert, onPress }: Props) {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const title = pickLocalized(alert.title, i18n.language);
  const where = [alert.site_name, alert.camera_name].filter(Boolean).join(' · ');
  const when = formatRelative(alert.created_at, t);
  const status = t(`alertStatus.${alert.status}`);
  const isOpen = alert.status === 'open';
  return (
    <Pressable
      onPress={() => onPress(alert.alert_id)}
      accessibilityRole="button"
      accessibilityLabel={t('alerts.cardA11y', { severity: t(`severity.${alert.severity}`), title, where, when, status })}
      accessibilityHint={t('alerts.cardHint')}
      style={({ pressed }) => [
        styles.card,
        {
          backgroundColor: colors.surface,
          borderColor: alert.severity === 'critical' && isOpen ? colors.danger : colors.border,
          borderLeftWidth: isOpen ? 4 : StyleSheet.hairlineWidth,
          opacity: pressed ? 0.85 : 1,
        },
      ]}
    >
      <View style={styles.top}>
        <SeverityBadge severity={alert.severity} />
        <T variant="caption" muted>{when}</T>
      </View>
      <T style={styles.title} numberOfLines={2}>{title}</T>
      {where ? <T variant="caption" muted numberOfLines={1}>{where}</T> : null}
      <View style={styles.top}>
        <T variant="caption" style={{ color: isOpen ? colors.danger : colors.success, fontWeight: '700' }}>{status}</T>
        {alert.verification_status === 'unverified' ? <T variant="caption" muted>{t('alerts.unverified')}</T> : null}
      </View>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  card: { minHeight: MIN_TOUCH, borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, padding: spacing.md, gap: spacing.xs, marginHorizontal: spacing.lg, marginVertical: spacing.xs },
  top: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  title: { fontWeight: '600' },
});
