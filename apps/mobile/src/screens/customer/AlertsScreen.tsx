/**
 * Alert inbox: status + severity filters, swipe actions with undo (via the outbox, so they
 * work offline), grouped incidents entry, day sections. Critical first within a day is NOT
 * applied — the list is strictly chronological so nothing "jumps"; severity is shown by shape.
 */
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { FlatList, RefreshControl, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import type { Alert, Severity } from '@/api/types';
import { useAlertAction } from '@/data/actions';
import { useAlerts, useThreads } from '@/data/queries';
import { IconButton } from '@/ds/Button';
import { Card } from '@/ds/Card';
import { Chip, ChipRow } from '@/ds/controls';
import { Icon, I, SEVERITY_ICON, SEVERITY_ORDER } from '@/ds/icons';
import { EmptyState, ErrorState, ListSkeleton } from '@/ds/states';
import { Text } from '@/ds/Text';
import { useTheme } from '@/ds/theme';
import { useNow } from '@/lib/hooks';
import { dayIst, istDate } from '@/lib/time';
import { AlertRow } from '@/wm/alerts';
import { useCan } from '@/wm/hooks';
import { Screen } from '@/wm/Screen';

type StatusFilter = 'open' | 'escalated' | 'closed' | 'all';
type Row = { kind: 'header'; key: string; label: string } | { kind: 'alert'; key: string; alert: Alert };

export function AlertsScreen() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const [status, setStatus] = useState<StatusFilter>('open');
  const [sev, setSev] = useState<Severity | null>(null);
  const q = useAlerts({ status: status === 'open' ? 'open' : 'all' });
  const threads = useThreads();
  const act = useAlertAction();
  const canAck = useCan('alerts:ack');
  const openThreads = (threads.data?.items ?? []).filter((x) => x.status === 'open');

  const now = useNow(60_000);
  const rows = useMemo<Row[]>(() => {
    const items = (q.data?.items ?? [])
      .filter((a) => (status === 'escalated' ? a.status === 'escalated' : status === 'closed' ? !['open', 'escalated'].includes(a.status) : true))
      .filter((a) => !sev || a.severity === sev);
    const out: Row[] = [];
    let last = '';
    const today = istDate(now);
    const yesterday = istDate(now, -1);
    for (const a of items) {
      const d = istDate(Date.parse(a.created_at));
      if (d !== last) {
        last = d;
        out.push({ kind: 'header', key: `h-${d}`, label: d === today ? t('time.today') : d === yesterday ? t('time.yesterday') : dayIst(a.created_at) });
      }
      out.push({ kind: 'alert', key: a.alert_id, alert: a });
    }
    return out;
  }, [q.data, status, sev, t, now]);

  const counts = useMemo(() => {
    const m: Partial<Record<Severity, number>> = {};
    for (const a of q.data?.items ?? []) m[a.severity] = (m[a.severity] ?? 0) + 1;
    return m;
  }, [q.data]);

  const header = (
    <View style={{ gap: 10, paddingBottom: 6 }}>
      <ChipRow>
        {(['open', 'escalated', 'closed', 'all'] as const).map((s) => (
          <Chip key={s} label={t(`alerts.filter.${s}`)} selected={status === s} onPress={() => setStatus(s)} testID={`filter-${s}`} />
        ))}
      </ChipRow>
      <ChipRow>
        {SEVERITY_ORDER.filter((s) => s !== 'info').map((s) => (
          <Chip key={s} label={t(`severity.${s}`)} icon={SEVERITY_ICON[s]} count={counts[s]} selected={sev === s} onPress={() => setSev(sev === s ? null : s)} testID={`sev-${s}`} />
        ))}
      </ChipRow>
      {openThreads.length ? (
        <Card onPress={() => router.push('/incidents')} padded={false} style={{ padding: 12 }} testID="incidents-entry" tone="primary">
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Icon as={I.MessageSquare} size={18} color={c.primary} />
            <View style={{ flex: 1 }}>
              <Text variant="label" weight="600">{t('incidents.entry', { count: openThreads.length })}</Text>
              <Text variant="caption" tone="muted">{t('incidents.entryBody')}</Text>
            </View>
            <Icon as={I.ChevronRight} size={18} color={c.faint} />
          </View>
        </Card>
      ) : null}
      {canAck && rows.length ? <Text variant="caption" tone="faint">{t('alerts.swipeHint')}</Text> : null}
    </View>
  );

  let body;
  if (q.data === undefined) {
    body = q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : <ListSkeleton rows={6} />;
  }

  return (
    <Screen
      large
      title={t('alerts.title')}
      testID="alerts"
      scroll={false}
      padded={false}
      right={
        <>
          <IconButton icon={I.Search} label={t('search.title')} onPress={() => router.push('/search')} />
          <IconButton icon={I.BellOff} label={t('snoozes.title')} onPress={() => router.push('/snoozes')} />
        </>
      }
    >
      {body ? (
        <View style={{ padding: 16, gap: 12 }}>
          {header}
          {body}
        </View>
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(r) => r.key}
          contentContainerStyle={{ padding: 16, paddingBottom: 32, gap: 8 }}
          ListHeaderComponent={header}
          refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => void q.refetch()} tintColor={c.primary} />}
          accessibilityLabel={t('alerts.listA11y', { count: rows.filter((r) => r.kind === 'alert').length })}
          ListEmptyComponent={
            <EmptyState
              icon={status === 'open' ? I.ShieldCheck : I.Bell}
              title={status === 'open' ? t('alerts.emptyOpen') : t('alerts.emptyAll')}
              body={t('alerts.emptyBody')}
              {...(status !== 'all' || sev ? { actionLabel: t('alerts.clearFilters'), onAction: () => { setStatus('all'); setSev(null); } } : {})}
            />
          }
          renderItem={({ item }) =>
            item.kind === 'header' ? (
              <Text variant="eyebrow" tone="faint" style={{ marginTop: 8 }} accessibilityRole="header">{item.label}</Text>
            ) : (
              <AlertRow alert={item.alert} canAct={canAck} onPress={() => router.push(`/alerts/${item.alert.alert_id}`)} onAction={(a) => void act(item.alert, a)} testID={`alert-${item.alert.alert_id}`} />
            )
          }
        />
      )}
    </Screen>
  );
}
