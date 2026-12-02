import { useQueries } from '@tanstack/react-query';
import { ScrollView, StyleSheet } from 'react-native';
import { useTranslation } from 'react-i18next';

import { getApi } from '@/api';
import { useAuth } from '@/auth/AuthProvider';
import { Card, EmptyState, ErrorView, Loading, Row, T } from '@/components/ui';
import { pickLocalized } from '@/i18n';
import { formatRelative } from '@/lib/time';
import { spacing, useTheme } from '@/theme';

export function SiteHealthScreen() {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const { me } = useAuth();
  const sites = me?.sites ?? [];
  const results = useQueries({
    queries: sites.map((s) => ({ queryKey: ['siteHealth', s.site_id], queryFn: () => getApi().siteHealth(s.site_id), refetchInterval: 60_000 })),
  });

  if (sites.length === 0) return <EmptyState title={t('common.noSite')} />;
  if (results.every((r) => r.isPending)) return <Loading />;

  return (
    <ScrollView contentContainerStyle={styles.body}>
      {results.map((r, i) => {
        const site = sites[i]!;
        if (r.isError && !r.data) return <ErrorView key={site.site_id} error={r.error} onRetry={() => void r.refetch()} />;
        if (!r.data) return <Loading key={site.site_id} />;
        const h = r.data;
        const color = h.status === 'healthy' ? colors.success : h.status === 'degraded' ? colors.warning : colors.danger;
        return (
          <Card key={site.site_id}>
            <Row style={styles.between}>
              <T variant="heading">{h.name}</T>
              <T style={{ color, fontWeight: '700' }}>{t(`health.status.${h.status}`)}</T>
            </Row>
            <T>{t('health.camerasOnline', { online: h.cameras_online, total: h.cameras_total })}</T>
            {h.upload_mbps != null ? (
              <T muted>
                {t('health.upload', { mbps: h.upload_mbps.toFixed(1) })}
                {h.upload_mbps < 0.6 * h.cameras_total ? ` — ${t('health.uploadLow')}` : ''}
              </T>
            ) : null}
            {h.last_heartbeat_at ? <T variant="caption" muted>{t('health.heartbeat', { when: formatRelative(h.last_heartbeat_at, t) })}</T> : null}
            {h.status === 'offline' ? <T style={{ color: colors.danger }}>{t('health.offlineHint')}</T> : null}
            {h.issues.map((iss) => (
              <T key={`${iss.code}-${iss.camera_id ?? ''}`} variant="caption">
                • {pickLocalized(iss.message, i18n.language)} ({formatRelative(iss.since, t)})
              </T>
            ))}
          </Card>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { padding: spacing.lg, gap: spacing.md },
  between: { justifyContent: 'space-between' },
});
