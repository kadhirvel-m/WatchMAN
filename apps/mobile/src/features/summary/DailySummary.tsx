import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import { useTranslation } from 'react-i18next';

import { getApi } from '@/api';
import { Button, Card, ErrorView, Loading, Row, T } from '@/components/ui';
import { pickLocalized } from '@/i18n';
import { formatIst, istDate } from '@/lib/time';
import { useSettings } from '@/settings/store';
import { spacing } from '@/theme';

export function DailySummaryScreen({ onOpenAlert }: { onOpenAlert: (id: string) => void }) {
  const { t, i18n } = useTranslation();
  const siteId = useSettings((s) => s.activeSiteId);
  const [offset, setOffset] = useState(-1); // yesterday by default (summary is produced after close)
  const [now] = useState(() => Date.now());
  const date = istDate(now, offset);
  const q = useQuery({ queryKey: ['summary', siteId, date], queryFn: () => getApi().dailySummary({ site_id: siteId ?? undefined, date }) });

  return (
    <ScrollView contentContainerStyle={styles.body}>
      <Row>
        <Button label={t('summary.yesterday')} variant={offset === -1 ? 'primary' : 'secondary'} onPress={() => setOffset(-1)} style={styles.flex} />
        <Button label={t('summary.today')} variant={offset === 0 ? 'primary' : 'secondary'} onPress={() => setOffset(0)} style={styles.flex} />
      </Row>
      {q.isPending ? <Loading /> : null}
      {q.isError && !q.data ? <ErrorView error={q.error} onRetry={() => void q.refetch()} /> : null}
      {q.data ? (
        <>
          <T variant="title">{t('summary.title', { date: q.data.date })}</T>
          <T>{pickLocalized(q.data.text, i18n.language)}</T>
          <Card>
            <T>{t('summary.alerts', { count: q.data.stats.alerts_total })}</T>
            <T>{t('summary.critical', { count: q.data.stats.critical })}</T>
            <T>{t('summary.acknowledged', { count: q.data.stats.acknowledged })}</T>
            <T>{t('summary.falseAlarms', { count: q.data.stats.false_alarms })}</T>
            {q.data.stats.camera_uptime_pct != null ? <T>{t('summary.uptime', { pct: q.data.stats.camera_uptime_pct.toFixed(1) })}</T> : null}
          </Card>
          {q.data.highlights.length ? <T variant="heading">{t('summary.highlights')}</T> : null}
          {q.data.highlights.map((h) => (
            <Button key={h.alert_id} variant="secondary" label={`${pickLocalized(h.title, i18n.language)} · ${formatIst(h.at)}`} onPress={() => onOpenAlert(h.alert_id)} />
          ))}
        </>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({ body: { padding: spacing.lg, gap: spacing.md }, flex: { flex: 1 } });
