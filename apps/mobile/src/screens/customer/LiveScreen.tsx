/**
 * Live view: one camera large or a 2×2 grid, through the live-sessions API (each tile owns a
 * short-TTL session that is closed when it scrolls away). Offline/degraded cameras fall back
 * to refreshed snapshots with the reason shown. Data-saver forces the sub-stream.
 */
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import type { Camera } from '@/api/types';
import { useActiveSite, useCameras } from '@/data/queries';
import { IconButton } from '@/ds/Button';
import { Segmented } from '@/ds/controls';
import { Icon, I } from '@/ds/icons';
import { PermissionDenied } from '@/ds/states';
import { Text } from '@/ds/Text';
import { useTheme } from '@/ds/theme';
import { radius } from '@/ds/tokens';
import { useSettings } from '@/settings/store';
import { useCan } from '@/wm/hooks';
import { LivePlayer } from '@/wm/media';
import { QueryView, SiteSwitcher } from '@/wm/QueryView';
import { Screen } from '@/wm/Screen';

export function cameraStatusColor(c: ReturnType<typeof useTheme>['c'], s: Camera['status']) {
  return s === 'online' ? c.success : s === 'degraded' ? c.warning : s === 'tampered' ? c.destructive : c.faint;
}

export function LiveScreen() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const { site } = useActiveSite();
  const q = useCameras(site?.site_id);
  const layout = useSettings((s) => s.liveLayout);
  const setLayout = useSettings((s) => s.setLiveLayout);
  const dataSaver = useSettings((s) => s.dataSaver);
  const canLive = useCan('camera:live_view');
  const [selected, setSelected] = useState<string | null>(null);
  const [page, setPage] = useState(0);

  const cams = useMemo(() => q.data?.items ?? [], [q.data]);
  const current = cams.find((x) => x.camera_id === selected) ?? cams.find((x) => x.status === 'online') ?? cams[0];
  const pages = Math.max(1, Math.ceil(cams.length / 4));
  const gridCams = cams.slice(page * 4, page * 4 + 4);

  return (
    <Screen
      large
      title={t('live.title')}
      testID="live"
      right={
        <>
          <IconButton icon={I.Share2} label={t('share.title')} onPress={() => router.push('/share-live')} />
          <IconButton icon={I.History} label={t('playback.title')} onPress={() => router.push('/playback')} />
        </>
      }
      header={
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <SiteSwitcher />
          <View style={{ width: 180 }}>
            <Segmented
              value={layout}
              onChange={setLayout}
              options={[
                { value: 'single', label: t('live.single'), icon: I.Square },
                { value: 'grid', label: t('live.grid'), icon: I.Grid2x2 },
              ]}
              testID="layout"
            />
          </View>
        </View>
      }
    >
      {!canLive ? (
        <PermissionDenied body={t('live.deniedBody')} />
      ) : (
        <QueryView q={q} isEmpty={(d) => d.items.length === 0} empty={{ icon: I.CameraOff, title: t('live.noCameras'), body: t('live.noCamerasBody') }}>
          {() =>
            layout === 'grid' ? (
              <View style={{ gap: 10 }}>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }} testID="live-grid">
                  {gridCams.map((cam) => (
                    <View key={cam.camera_id} style={{ width: '49%', flexGrow: 1 }}>
                      <LivePlayer camera={cam} siteName={site?.name} tile quality="sub" onPress={() => router.push(`/camera/${cam.camera_id}`)} />
                    </View>
                  ))}
                </View>
                {pages > 1 ? (
                  <View style={{ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 12 }}>
                    <IconButton icon={I.ChevronLeft} label={t('common.previous')} disabled={page === 0} onPress={() => setPage(page - 1)} />
                    <Text variant="label" tone="muted">{t('live.page', { n: page + 1, total: pages })}</Text>
                    <IconButton icon={I.ChevronRight} label={t('common.next')} disabled={page >= pages - 1} onPress={() => setPage(page + 1)} />
                  </View>
                ) : null}
                <Text variant="caption" tone="faint" center>{t('live.gridHint')}</Text>
              </View>
            ) : current ? (
              <View style={{ gap: 12 }}>
                <LivePlayer
                  key={current.camera_id}
                  camera={current}
                  siteName={site?.name}
                  quality={dataSaver ? 'sub' : 'main'}
                  onFullscreen={() => router.push({ pathname: '/camera/[id]', params: { id: current.camera_id, fs: '1' } })}
                  onPip={() => router.push({ pathname: '/camera/[id]', params: { id: current.camera_id, pip: '1' } })}
                />
                <Text variant="eyebrow" tone="faint">{t('live.cameras', { count: cams.length })}</Text>
                <View style={{ gap: 6 }}>
                  {cams.map((cam) => {
                    const on = cam.camera_id === current.camera_id;
                    return (
                      <Pressable
                        key={cam.camera_id}
                        onPress={() => setSelected(cam.camera_id)}
                        accessibilityRole="button"
                        accessibilityState={{ selected: on }}
                        accessibilityLabel={`${cam.name}, ${t(`cameraStatus.${cam.status}`)}`}
                        testID={`cam-${cam.camera_id}`}
                        style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, paddingHorizontal: 12, borderRadius: radius.lg, borderWidth: 1, borderColor: on ? c.primary : c.border, backgroundColor: on ? c.accent : c.surface }}
                      >
                        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: cameraStatusColor(c, cam.status) }} />
                        <View style={{ flex: 1 }}>
                          <Text variant="label" weight="600">{cam.name}</Text>
                          <Text variant="caption" tone="muted">{[t(`cameraStatus.${cam.status}`), cam.resolution].filter(Boolean).join(' · ')}</Text>
                        </View>
                        {on ? <Icon as={I.Eye} size={16} color={c.primary} /> : <Icon as={I.Play} size={16} color={c.faint} />}
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            ) : null
          }
        </QueryView>
      )}
    </Screen>
  );
}
