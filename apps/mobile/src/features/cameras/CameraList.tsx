import { useQuery } from '@tanstack/react-query';
import { memo, useCallback, useState } from 'react';
import { FlatList, StyleSheet, View, type ListRenderItem } from 'react-native';
import { useTranslation } from 'react-i18next';

import { getApi, type Camera } from '@/api';
import { Snapshot } from '@/components/Media';
import { CameraStatusPill, EmptyState, ErrorView, Loading, T } from '@/components/ui';
import { formatRelative } from '@/lib/time';
import { useIsOnline } from '@/offline/network';
import { useSettings } from '@/settings/store';
import { radius, spacing, useTheme } from '@/theme';

export const SNAPSHOT_REFRESH_MS = 15_000;

/** Live snapshot: refreshed only while the screen is focused, the row is visible, and we are online (bandwidth). */
const CameraRow = memo(function CameraRow({ camera, live }: { camera: Camera; live: boolean }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const reachable = camera.status !== 'offline' && camera.status !== 'unreachable' && camera.status !== 'auth_failed';
  const snap = useQuery({
    queryKey: ['snapshot', camera.camera_id],
    queryFn: () => getApi().cameraSnapshot(camera.camera_id),
    enabled: live && reachable,
    refetchInterval: live && reachable ? SNAPSHOT_REFRESH_MS : false,
    staleTime: SNAPSHOT_REFRESH_MS,
    gcTime: 60_000,
    retry: false,
  });
  return (
    <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]} accessible={false}>
      <Snapshot url={reachable ? snap.data?.url : null} label={t('cameras.snapshotA11y', { name: camera.name })} />
      <View style={styles.meta}>
        <T style={styles.name} numberOfLines={1}>{camera.name}</T>
        <CameraStatusPill status={camera.status} />
      </View>
      {camera.reason ? <T variant="caption" muted>{t(`cameraReason.${camera.reason}`, { defaultValue: camera.reason })}</T> : null}
      <T variant="caption" muted>
        {snap.data ? t('cameras.updated', { when: formatRelative(snap.data.captured_at, t) }) : camera.last_frame_at ? t('cameras.lastFrame', { when: formatRelative(camera.last_frame_at, t) }) : ''}
      </T>
    </View>
  );
});

export function CameraList({ active = true }: { active?: boolean }) {
  const { t } = useTranslation();
  const online = useIsOnline();
  const siteId = useSettings((s) => s.activeSiteId);
  const q = useQuery({ queryKey: ['cameras', siteId], queryFn: () => getApi().listCameras(siteId ?? undefined), refetchInterval: active ? 30_000 : false });
  const [visible, setVisible] = useState<ReadonlySet<string>>(new Set());
  // FlatList requires a stable onViewableItemsChanged for its whole lifetime.
  const [onViewable] = useState(() => ({ viewableItems }: { viewableItems: { item: Camera }[] }) => {
    setVisible(new Set(viewableItems.map((v) => v.item.camera_id)));
  });
  const renderItem = useCallback<ListRenderItem<Camera>>(
    ({ item }) => <CameraRow camera={item} live={active && online && visible.has(item.camera_id)} />,
    [active, online, visible],
  );

  if (q.isPending) return <Loading />;
  if (q.isError && !q.data) return <ErrorView error={q.error} onRetry={() => void q.refetch()} />;
  const items = q.data?.items ?? [];
  const onlineCount = items.filter((c) => c.status === 'online').length;

  return (
    <FlatList
      data={items}
      keyExtractor={(c) => c.camera_id}
      renderItem={renderItem}
      extraData={visible}
      onViewableItemsChanged={onViewable}
      viewabilityConfig={{ itemVisiblePercentThreshold: 30 }}
      ListHeaderComponent={<T muted style={styles.header}>{t('cameras.summary', { online: onlineCount, total: items.length })}</T>}
      ListEmptyComponent={<EmptyState title={t('cameras.empty')} />}
      onRefresh={() => void q.refetch()}
      refreshing={q.isRefetching}
      contentContainerStyle={styles.list}
    />
  );
}

const styles = StyleSheet.create({
  list: { padding: spacing.lg, gap: spacing.md },
  header: { marginBottom: spacing.sm },
  card: { borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, padding: spacing.md, gap: spacing.xs },
  meta: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm },
  name: { flex: 1, fontWeight: '600' },
});
