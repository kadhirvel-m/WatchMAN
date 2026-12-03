/**
 * Single camera: live player with fullscreen-landscape (orientation unlocked while open),
 * picture-in-picture, talk-down deterrence (pre-recorded warnings / siren), quick links to
 * playback, clips and camera health, and reconnect for offline cameras.
 */
import { useMutation } from '@tanstack/react-query';
import * as ScreenOrientation from 'expo-screen-orientation';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { Platform, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import { api, useCameras, useDeterrenceMessages } from '@/data/queries';
import { Badge } from '@/ds/Badge';
import { Banner } from '@/ds/Banner';
import { Button, IconButton } from '@/ds/Button';
import { Card } from '@/ds/Card';
import { Group, ListRow } from '@/ds/controls';
import { I } from '@/ds/icons';
import { haptic } from '@/ds/motion';
import { BottomSheet } from '@/ds/Sheet';
import { CardSkeleton, ErrorState } from '@/ds/states';
import { Text } from '@/ds/Text';
import { useTheme } from '@/ds/theme';
import { useToast } from '@/ds/Toast';
import { formatRelative } from '@/lib/time';
import { useLoc } from '@/wm/format';
import { useWriteGuard } from '@/wm/hooks';
import { LivePlayer } from '@/wm/media';
import { Screen } from '@/wm/Screen';

import { cameraStatusColor } from './LiveScreen';

async function lockLandscape(on: boolean) {
  try {
    if (on) await ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE);
    else await ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP);
  } catch {
    /* web / unsupported: the player still fills the screen */
  }
}

export function CameraScreen() {
  const { id, fs, pip } = useLocalSearchParams<{ id: string; fs?: string; pip?: string }>();
  const { t } = useTranslation();
  const { c } = useTheme();
  const loc = useLoc();
  const toast = useToast();
  const insets = useSafeAreaInsets();
  const q = useCameras();
  const cam = q.data?.items.find((x) => x.camera_id === id);
  const [full, setFull] = useState(fs === '1');
  const [talk, setTalk] = useState(false);
  const msgs = useDeterrenceMessages();
  const guardDeter = useWriteGuard('deterrence:trigger');

  useEffect(() => {
    void lockLandscape(full);
    return () => void lockLandscape(false);
  }, [full]);

  useEffect(() => {
    if (pip === '1') toast.show({ message: Platform.OS === 'web' ? t('live.pipWeb') : t('live.pipStarted') });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pip]);

  const reconnect = useMutation({
    mutationFn: () => api().reconnectCamera(id!),
    onSuccess: () => toast.show({ message: t('camera.reconnecting'), tone: 'success' }),
  });
  const deter = useMutation({
    mutationFn: (messageId: string) => api().triggerDeterrence(`out-${id!.slice(-4)}`, { message_id: messageId, reason: 'live_view_talk_down' }),
    onSuccess: () => {
      haptic.warn();
      setTalk(false);
      toast.show({ message: t('deterrence.playing'), tone: 'warning' });
    },
    onError: () => toast.show({ message: t('deterrence.failed'), tone: 'danger' }),
  });

  if (!cam) {
    return (
      <Screen title={t('camera.title')} back testID="camera">
        {q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : <CardSkeleton h={220} />}
      </Screen>
    );
  }

  if (full) {
    return (
      <View style={{ flex: 1, backgroundColor: '#000', justifyContent: 'center', paddingTop: insets.top, paddingBottom: insets.bottom }} testID="camera-fullscreen">
        <LivePlayer camera={cam} rounded={false} quality="main" onFullscreen={() => setFull(false)} />
        <View style={{ position: 'absolute', top: insets.top + 8, left: 8 }}>
          <IconButton icon={I.Minimize2} label={t('live.exitFullscreen')} onPress={() => setFull(false)} filled tone="#e9eef0" testID="exit-fullscreen" />
        </View>
      </View>
    );
  }

  return (
    <Screen title={cam.name} subtitle={t(`cameraStatus.${cam.status}`)} back testID="camera">
      <LivePlayer camera={cam} quality="main" onFullscreen={() => setFull(true)} onPip={() => toast.show({ message: Platform.OS === 'web' ? t('live.pipWeb') : t('live.pipStarted') })} />

      {cam.status !== 'online' ? (
        <Banner
          inline
          tone={cam.status === 'offline' || cam.status === 'tampered' ? 'danger' : 'warning'}
          icon={I.CameraOff}
          title={t(`camera.statusTitle.${cam.status}`)}
          body={cam.reason ?? undefined}
          actionLabel={cam.status === 'offline' ? t('camera.reconnect') : undefined}
          onAction={cam.status === 'offline' ? () => reconnect.mutate() : undefined}
        />
      ) : null}

      <Card>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <Badge label={t(`cameraStatus.${cam.status}`)} dot tone={cam.status === 'online' ? 'success' : cam.status === 'degraded' ? 'warning' : 'danger'} />
          {cam.resolution ? <Badge label={cam.resolution} /> : null}
          {cam.codec ? <Badge label={cam.codec.toUpperCase()} /> : null}
          {cam.channel ? <Badge label={t('camera.channel', { n: cam.channel })} /> : null}
          <Badge label={cam.analysed ? t('camera.aiOn') : t('camera.aiOff')} tone={cam.analysed ? 'primary' : 'neutral'} icon={I.Sparkles} />
        </View>
        {cam.last_frame_at ? <Text variant="caption" tone="muted" style={{ marginTop: 8 }}>{t('camera.lastFrame', { when: formatRelative(cam.last_frame_at, t) })}</Text> : null}
        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: cameraStatusColor(c, cam.status), position: 'absolute', right: 14, top: 14 }} />
      </Card>

      <Button label={t('deterrence.talkDown')} icon={cam.status === 'online' ? I.Volume2 : I.Volume2} variant="gold" size="lg" full onPress={() => setTalk(true)} disabled={!!guardDeter} testID="talk-down" />
      {guardDeter ? <Text variant="caption" tone="muted">{guardDeter}</Text> : null}

      <Group>
        <ListRow title={t('playback.title')} icon={I.History} onPress={() => router.push({ pathname: '/playback', params: { camera: cam.camera_id } })} />
        <ListRow title={t('clips.title')} icon={I.Film} onPress={() => router.push({ pathname: '/clips', params: { camera: cam.camera_id } })} />
        <ListRow title={t('quality.title')} icon={I.ScanLine} onPress={() => router.push('/quality')} />
        <ListRow title={t('share.title')} icon={I.Share2} onPress={() => router.push({ pathname: '/share-live', params: { camera: cam.camera_id } })} />
      </Group>

      <BottomSheet visible={talk} onClose={() => setTalk(false)} title={t('deterrence.title')} subtitle={t('deterrence.subtitle', { camera: cam.name })} testID="talk-sheet">
        {(msgs.data?.items ?? []).map((m) => (
          <Button key={m.id} label={loc(m.label)} icon={m.language === 'none' ? I.BellRing : I.Volume2} variant={m.language === 'none' ? 'destructive' : 'secondary'} full loading={deter.isPending && deter.variables === m.id} onPress={() => deter.mutate(m.id)} />
        ))}
        <Text variant="caption" tone="muted">{t('deterrence.note')}</Text>
      </BottomSheet>
    </Screen>
  );
}
