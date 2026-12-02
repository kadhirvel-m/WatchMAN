import { FlatList, StyleSheet } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Button, Card, EmptyState, Row, T } from '@/components/ui';
import { formatIst } from '@/lib/time';
import { useIsOnline } from '@/offline/network';
import { getQueue, useQueueItems } from '@/technician/queueRuntime';
import { spacing, useTheme } from '@/theme';

export function QueueScreen() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const items = useQueueItems();
  const online = useIsOnline();
  return (
    <FlatList
      data={[...items]}
      keyExtractor={(i) => i.id}
      contentContainerStyle={styles.list}
      ListHeaderComponent={
        items.length ? <Button label={t('queue.syncNow')} disabled={!online} onPress={() => void getQueue().process({ force: true })} testID="sync-now" /> : undefined
      }
      ListEmptyComponent={<EmptyState title={t('queue.empty')} body={t('queue.emptyBody')} />}
      renderItem={({ item }) => (
        <Card>
          <T style={styles.bold}>{t('queue.item', { model: item.survey.dvr.model, photos: item.photos.length })}</T>
          <T variant="caption" muted>{formatIst(new Date(item.createdAt).toISOString())}</T>
          <T testID={`queue-status-${item.id}`} style={{ color: item.status === 'failed' ? colors.danger : colors.warning, fontWeight: '700' }}>
            {t(`queue.status.${item.status}`)}
          </T>
          <T variant="caption" muted>
            {t('queue.progress', { done: item.photos.filter((p) => p.storageKey).length, total: item.photos.length, attempts: item.attempts })}
          </T>
          {item.lastError ? <T variant="caption" muted>{t(`errors.${item.lastError}`, { defaultValue: item.lastError })}</T> : null}
          <Row>
            <Button label={t('common.retry')} variant="secondary" disabled={!online || item.status === 'sending'} onPress={() => void getQueue().retryNow(item.id)} style={styles.flex} />
            {item.status === 'failed' ? (
              <Button label={t('queue.discard')} variant="danger" onPress={() => void getQueue().discard(item.id)} style={styles.flex} />
            ) : null}
          </Row>
        </Card>
      )}
    />
  );
}

const styles = StyleSheet.create({ list: { padding: spacing.lg, gap: spacing.md }, bold: { fontWeight: '600' }, flex: { flex: 1 } });
