import { useQuery } from '@tanstack/react-query';
import { ScrollView, StyleSheet } from 'react-native';
import { useTranslation } from 'react-i18next';

import { getApi } from '@/api';
import { Card, ErrorView, Loading, T } from '@/components/ui';
import { formatIst } from '@/lib/time';
import { spacing, useTheme } from '@/theme';

const STEPS = 8;

/**
 * WireGuard connector install steps. The enrollment code is short-lived and
 * single-use; the router fetches its own keys with it (no private key is ever
 * shown on or stored by the phone).
 */
export function ConnectorSteps({ jobId }: { jobId: string }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const q = useQuery({ queryKey: ['connector', jobId], queryFn: () => getApi().connectorProvisioning(jobId), refetchInterval: 15_000, gcTime: 0 });
  return (
    <ScrollView contentContainerStyle={styles.body}>
      <T variant="title">{t('connector.title')}</T>
      {q.isPending ? <Loading /> : null}
      {q.isError && !q.data ? <ErrorView error={q.error} onRetry={() => void q.refetch()} /> : null}
      {q.data ? (
        <Card>
          <T variant="heading">{t('connector.code')}</T>
          <T variant="title" selectable testID="enrollment-code">{q.data.enrollment_code}</T>
          <T variant="caption" muted>{t('connector.expires', { at: formatIst(q.data.enrollment_expires_at) })}</T>
          {q.data.device_model_hint ? <T>{t('connector.device', { model: q.data.device_model_hint })}</T> : null}
          <T style={{ fontWeight: '700', color: q.data.status === 'online' ? colors.success : colors.warning }} accessibilityLiveRegion="polite">
            {t(`connector.status.${q.data.status}`)}
          </T>
        </Card>
      ) : null}
      <Card>
        {Array.from({ length: STEPS }, (_, i) => (
          <T key={i}>{`${i + 1}. ${t(`connector.step${i + 1}`)}`}</T>
        ))}
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({ body: { padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl } });
