import { useQuery } from '@tanstack/react-query';
import { useCallback } from 'react';
import { FlatList, Pressable, StyleSheet, type ListRenderItem } from 'react-native';
import { useTranslation } from 'react-i18next';

import { getApi, type Job } from '@/api';
import { Button, EmptyState, ErrorView, Loading, T } from '@/components/ui';
import { formatIst } from '@/lib/time';
import { useQueueItems } from '@/technician/queueRuntime';
import { MIN_TOUCH, radius, spacing, useTheme } from '@/theme';

export function JobsList({ onOpen, onOpenQueue }: { onOpen: (jobId: string) => void; onOpenQueue: () => void }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const q = useQuery({ queryKey: ['jobs'], queryFn: () => getApi().listJobs() });
  const queued = useQueueItems();

  const renderItem = useCallback<ListRenderItem<Job>>(
    ({ item }) => {
      const pending = queued.some((x) => x.jobId === item.job_id);
      return (
        <Pressable
          onPress={() => onOpen(item.job_id)}
          accessibilityRole="button"
          accessibilityLabel={t('jobs.cardA11y', { kind: t(`jobs.kind.${item.kind}`), site: item.site_name, status: t(`jobs.status.${item.status}`) })}
          style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}
        >
          <T variant="caption" muted>{t(`jobs.kind.${item.kind}`)} · {t(`jobs.status.${item.status}`)}</T>
          <T style={styles.bold}>{item.site_name}</T>
          {item.address ? <T variant="caption" muted>{item.address}</T> : null}
          {item.scheduled_for ? <T variant="caption">{t('jobs.scheduled', { at: formatIst(item.scheduled_for) })}</T> : null}
          {pending ? <T variant="caption" style={{ color: colors.warning }}>{t('jobs.pendingUpload')}</T> : null}
        </Pressable>
      );
    },
    [queued, onOpen, t, colors],
  );

  if (q.isPending) return <Loading />;
  if (q.isError && !q.data) return <ErrorView error={q.error} onRetry={() => void q.refetch()} />;

  return (
    <FlatList
      data={q.data?.items ?? []}
      keyExtractor={(j) => j.job_id}
      renderItem={renderItem}
      contentContainerStyle={styles.list}
      onRefresh={() => void q.refetch()}
      refreshing={q.isRefetching}
      ListHeaderComponent={
        queued.length > 0 ? <Button variant="secondary" label={t('queue.openWithCount', { count: queued.length })} onPress={onOpenQueue} testID="open-queue" /> : undefined
      }
      ListEmptyComponent={<EmptyState title={t('jobs.empty')} />}
    />
  );
}

const styles = StyleSheet.create({
  list: { padding: spacing.lg, gap: spacing.md },
  card: { minHeight: MIN_TOUCH, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, padding: spacing.md, gap: spacing.xs },
  bold: { fontWeight: '600' },
});
