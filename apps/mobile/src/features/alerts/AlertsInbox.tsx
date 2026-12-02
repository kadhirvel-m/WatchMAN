import { useCallback, useMemo, useState } from 'react';
import { FlatList, StyleSheet, View, type ListRenderItem } from 'react-native';
import { useTranslation } from 'react-i18next';

import type { Alert } from '@/api';
import { Button, EmptyState, ErrorView, Loading, Row } from '@/components/ui';
import { spacing } from '@/theme';

import { AlertCard } from './AlertCard';
import { useAlerts, type AlertFilter } from './hooks';

export function AlertsInbox({ onOpen }: { onOpen: (alertId: string) => void }) {
  const { t } = useTranslation();
  const [filter, setFilter] = useState<AlertFilter>('open');
  const q = useAlerts(filter);
  const items = useMemo(() => q.data?.pages.flatMap((p) => p.items) ?? [], [q.data]);
  const renderItem = useCallback<ListRenderItem<Alert>>(({ item }) => <AlertCard alert={item} onPress={onOpen} />, [onOpen]);

  const header = (
    <Row style={styles.filters}>
      <Button
        label={t('alerts.filterOpen')}
        variant={filter === 'open' ? 'primary' : 'secondary'}
        onPress={() => setFilter('open')}
        testID="filter-open"
        style={styles.flex}
      />
      <Button
        label={t('alerts.filterAll')}
        variant={filter === 'all' ? 'primary' : 'secondary'}
        onPress={() => setFilter('all')}
        testID="filter-all"
        style={styles.flex}
      />
    </Row>
  );

  if (q.isPending) return <Loading />;
  if (q.isError && items.length === 0) return <ErrorView error={q.error} onRetry={() => void q.refetch()} />;

  return (
    <View style={styles.flex}>
      <FlatList
        data={items}
        keyExtractor={(a) => a.alert_id}
        renderItem={renderItem}
        ListHeaderComponent={header}
        ListEmptyComponent={<EmptyState title={t(filter === 'open' ? 'alerts.emptyOpen' : 'alerts.emptyAll')} body={t('alerts.emptyBody')} />}
        onRefresh={() => void q.refetch()}
        refreshing={q.isRefetching && !q.isFetchingNextPage}
        onEndReached={() => q.hasNextPage && !q.isFetchingNextPage && void q.fetchNextPage()}
        onEndReachedThreshold={0.4}
        initialNumToRender={10}
        windowSize={7}
        contentContainerStyle={styles.list}
        accessibilityLabel={t('alerts.listA11y', { count: items.length })}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  filters: { paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  list: { paddingBottom: spacing.xxl },
});
