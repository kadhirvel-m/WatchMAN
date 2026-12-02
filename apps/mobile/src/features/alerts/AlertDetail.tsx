import { useQuery } from '@tanstack/react-query';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { getApi, type AckAction } from '@/api';
import { useAuth } from '@/auth/AuthProvider';
import { hasPermission } from '@/auth/roles';
import { ClipPlayer, Snapshot } from '@/components/Media';
import { Button, Card, ErrorView, Loading, SeverityBadge, T } from '@/components/ui';
import { pickLocalized } from '@/i18n';
import { formatIst } from '@/lib/time';
import { useIsOnline } from '@/offline/network';
import { spacing, useTheme } from '@/theme';

import { useAckAlert, useAlert } from './hooks';

const ACTIONS: { action: AckAction; variant: 'primary' | 'secondary' | 'danger' }[] = [
  { action: 'ack', variant: 'primary' },
  { action: 'real_incident', variant: 'danger' },
  { action: 'false_alarm', variant: 'secondary' },
];

export function AlertDetail({ alertId }: { alertId: string }) {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const { me } = useAuth();
  const online = useIsOnline();
  const q = useAlert(alertId);
  const ack = useAckAlert(alertId);
  const clipId = q.data?.clip_url ? null : (q.data?.clip_id ?? null);
  const clip = useQuery({ queryKey: ['clipUrl', clipId], queryFn: () => getApi().clipUrl(clipId!), enabled: !!clipId, staleTime: 60_000, gcTime: 120_000 });
  const needSnapshot = !q.data?.snapshot_url && !!q.data?.snapshot_key;
  const snapshot = useQuery({
    queryKey: ['alertSnapshot', alertId],
    queryFn: () => getApi().alertSnapshotUrl(alertId),
    enabled: needSnapshot && online,
    staleTime: 4 * 60_000,
    gcTime: 5 * 60_000,
    retry: false,
  });

  if (q.isPending) return <Loading />;
  if (!q.data) return <ErrorView error={q.error} onRetry={() => void q.refetch()} />;
  const a = q.data;
  const title = pickLocalized(a.title, i18n.language);
  const canAck = hasPermission(me, 'alerts:ack');
  const decided = a.status !== 'open' && a.status !== 'escalated';

  return (
    <ScrollView contentContainerStyle={styles.body} testID="alert-detail">
      <View style={styles.row}>
        <SeverityBadge severity={a.severity} />
        <T variant="caption" muted>{formatIst(a.created_at)}</T>
      </View>
      <T variant="title">{title}</T>
      <T>{pickLocalized(a.body, i18n.language)}</T>
      <T muted>{[a.site_name, a.camera_name].filter(Boolean).join(' · ')}</T>
      {a.verification_status === 'unverified' ? (
        <T style={{ color: colors.warning }}>{t('alerts.unverifiedLong')}</T>
      ) : null}

      <T variant="heading">{t('alerts.clip')}</T>
      {a.clip_status === 'pending' ? <T muted>{t('alerts.clipPending')}</T> : <ClipPlayer url={a.clip_url ?? clip.data?.url} label={t('alerts.clipA11y', { title })} />}
      {a.clip_sha256 ? <T variant="caption" muted selectable>{t('alerts.evidenceHash', { hash: a.clip_sha256.slice(0, 16) })}</T> : null}

      <T variant="heading">{t('alerts.snapshot')}</T>
      <Snapshot url={a.snapshot_url ?? snapshot.data?.url} label={t('alerts.snapshotA11y', { title })} />

      <Card>
        <T variant="heading">{t('alerts.status')}</T>
        <T testID="alert-status" accessibilityLiveRegion="polite">{t(`alertStatus.${a.status}`)}</T>
        {a.acked_by_name ? <T muted>{t('alerts.ackedBy', { name: a.acked_by_name, at: formatIst(a.acked_at) })}</T> : null}
      </Card>

      {canAck ? (
        <View style={styles.actions}>
          {!online ? <T muted>{t('alerts.offlineActions')}</T> : null}
          {ACTIONS.map(({ action, variant }) => (
            <Button
              key={action}
              label={t(`alerts.action.${action}`)}
              hint={t(`alerts.actionHint.${action}`)}
              variant={variant}
              disabled={!online || decided || ack.isPending}
              busy={ack.isPending && ack.variables === action}
              onPress={() => ack.mutate(action)}
              testID={`ack-${action}`}
            />
          ))}
          {ack.isError ? (
            <T accessibilityRole="alert" style={{ color: colors.danger }}>
              {t('alerts.ackFailed')}
            </T>
          ) : null}
        </View>
      ) : (
        <T muted>{t('alerts.readOnly')}</T>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  actions: { gap: spacing.sm },
});
