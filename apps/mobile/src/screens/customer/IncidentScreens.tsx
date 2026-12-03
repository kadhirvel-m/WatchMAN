/**
 * Incident threads (BL-06): related alerts from one site/rule family are grouped so the owner
 * gets one WhatsApp thread and one acknowledgement, not twelve pings.
 */
import { router, useLocalSearchParams } from 'expo-router';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';

import type { AlertThread } from '@/api/types-ext';
import { useAlertAction, useQueuedAction } from '@/data/actions';
import { useAlerts, useThread, useThreads } from '@/data/queries';
import { Badge, SeverityPill } from '@/ds/Badge';
import { Button } from '@/ds/Button';
import { Card } from '@/ds/Card';
import { Icon, I, SEVERITY_ICON } from '@/ds/icons';
import { CardSkeleton, ErrorState } from '@/ds/states';
import { Text } from '@/ds/Text';
import { useTheme } from '@/ds/theme';
import { formatRelative, timeIst } from '@/lib/time';
import { AlertRow } from '@/wm/alerts';
import { ruleLabel, useLoc } from '@/wm/format';
import { useCan, useWriteGuard } from '@/wm/hooks';
import { QueryView } from '@/wm/QueryView';
import { Screen } from '@/wm/Screen';

function siteNameOf(thread: AlertThread, names: Map<string, string>) {
  return names.get(thread.site_id) ?? '';
}

export function IncidentsScreen() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const loc = useLoc();
  const q = useThreads();
  const alerts = useAlerts({ status: 'all' });
  const names = new Map((alerts.data?.items ?? []).map((a) => [a.site_id, a.site_name ?? '']));
  return (
    <Screen title={t('incidents.title')} back testID="incidents" onRefresh={() => void q.refetch()} refreshing={q.isRefetching}>
      <Text variant="body" tone="muted">{t('incidents.explain')}</Text>
      <QueryView q={q} isEmpty={(d) => d.items.length === 0} empty={{ icon: I.MessageSquare, title: t('incidents.empty'), body: t('incidents.emptyBody') }}>
        {(d) =>
          d.items.map((th) => (
            <Card key={th.id} onPress={() => router.push(`/incident/${th.id}`)} testID={`thread-${th.id}`} tone={th.status === 'open' && th.severity === 'critical' ? 'danger' : 'default'}>
              <View style={{ flexDirection: 'row', gap: 12 }}>
                <View style={{ width: 36, height: 36, borderRadius: 9, backgroundColor: c.sevBg[th.severity], alignItems: 'center', justifyContent: 'center' }}>
                  <Icon as={SEVERITY_ICON[th.severity]} size={18} color={c.sev[th.severity]} />
                </View>
                <View style={{ flex: 1, gap: 4 }}>
                  <Text variant="bodyStrong" numberOfLines={2}>{loc(th.title, ruleLabel(th.rule_family, t))}</Text>
                  <Text variant="caption" tone="muted">{[siteNameOf(th, names), t('incidents.span', { from: timeIst(th.first_alert_at), to: timeIst(th.last_alert_at) })].filter(Boolean).join(' · ')}</Text>
                  <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                    <Badge label={t('incidents.alerts', { count: th.alert_count })} icon={I.Layers} />
                    <Badge label={t(`incidents.status.${th.status}`)} tone={th.status === 'open' ? 'warning' : 'success'} />
                    {th.whatsapp_messages ? <Badge label={t('incidents.whatsapp', { count: th.whatsapp_messages })} icon={I.MessageSquare} tone="success" /> : null}
                  </View>
                </View>
              </View>
            </Card>
          ))
        }
      </QueryView>
    </Screen>
  );
}

export function IncidentDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t } = useTranslation();
  const loc = useLoc();
  const q = useThread(id ?? '');
  const alerts = useAlerts({ status: 'all' });
  const queue = useQueuedAction();
  const act = useAlertAction();
  const guard = useWriteGuard('alerts:ack');
  const canAck = useCan('alerts:ack');
  const th = q.data;
  if (!th) {
    return (
      <Screen title={t('incidents.title')} back testID="incident-detail">
        {q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : <CardSkeleton h={180} />}
      </Screen>
    );
  }
  const items = (alerts.data?.items ?? []).filter((a) => th.alert_ids.includes(a.alert_id));
  return (
    <Screen
      title={t('incidents.detailTitle')}
      subtitle={formatRelative(th.last_alert_at, t)}
      back
      testID="incident-detail"
      footer={
        th.status === 'open' ? (
          <>
            {guard ? <Text variant="caption" tone="muted">{guard}</Text> : null}
            <Button
              label={t('incidents.ackAll', { count: th.alert_count })}
              icon={I.CheckCheck}
              variant="primary"
              size="lg"
              full
              disabled={!!guard}
              onPress={() => void queue({ type: 'thread.ack', threadId: th.id }, t('incidents.acked'))}
              testID="thread-ack"
            />
          </>
        ) : undefined
      }
    >
      <View style={{ gap: 8 }}>
        <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
          <SeverityPill severity={th.severity} label={t(`severity.${th.severity}`)} />
          <Badge label={t(`incidents.status.${th.status}`)} tone={th.status === 'open' ? 'warning' : 'success'} />
        </View>
        <Text variant="title">{loc(th.title, ruleLabel(th.rule_family, t))}</Text>
        <Text variant="body" tone="muted">{t('incidents.summary', { count: th.alert_count, from: timeIst(th.first_alert_at), to: timeIst(th.last_alert_at) })}</Text>
        {th.acknowledged_at ? <Text variant="caption" tone="success">{t('incidents.ackedBy', { name: th.acknowledged_by ?? '—', time: timeIst(th.acknowledged_at) })}</Text> : null}
      </View>
      <Card title={t('incidents.whatsappTitle')} icon={<Icon as={I.MessageSquare} size={18} color="#25D366" />}>
        <Text variant="body" tone="muted">{t('incidents.whatsappBody', { count: th.whatsapp_messages })}</Text>
      </Card>
      <Text variant="eyebrow" tone="faint">{t('incidents.alertsInThread')}</Text>
      {items.map((a) => (
        <AlertRow key={a.alert_id} alert={a} canAct={canAck} onPress={() => router.push(`/alerts/${a.alert_id}`)} onAction={(x) => void act(a, x)} />
      ))}
    </Screen>
  );
}
