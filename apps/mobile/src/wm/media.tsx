/**
 * Video surfaces: live player (live-sessions API with TTL + snapshot fallback), clip player
 * (event markers, scrub, frame-step, snapshot) and the shared frame/overlays.
 *
 * In mock mode there is no real video, so a stylised SimScene renders instead and every
 * such surface carries a visible "Demo footage" label — never presented as real footage.
 */
import { useMutation } from '@tanstack/react-query';
import { Image } from 'expo-image';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Pressable, View, type LayoutChangeEvent } from 'react-native';
import { useTranslation } from 'react-i18next';

import type { Camera, Severity } from '@/api/types';
import type { LiveSession } from '@/api/types-ext';
import { isApiError } from '@/api/errors';
import { getConfig, hostAllowed } from '@/config/env';
import { api } from '@/data/queries';
import { Icon, I, type LucideIcon } from '@/ds/icons';
import { haptic } from '@/ds/motion';
import { Text } from '@/ds/Text';
import { useTheme } from '@/ds/theme';
import { radius } from '@/ds/tokens';
import { useToast } from '@/ds/Toast';
import { useLatest, usePanResponder } from '@/lib/hooks';
import { clock, timeIst } from '@/lib/time';

import { SimScene, sceneKind, useSceneClock } from './SimScene';

/** Media must be https and from an allow-listed host (signed storage / gateway URLs). */
export function isAllowedMediaUrl(raw: string | null | undefined): raw is string {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    const cfg = getConfig();
    const list = cfg.mediaHostAllowlist.length ? cfg.mediaHostAllowlist : cfg.apiHostAllowlist;
    return u.protocol === 'https:' && hostAllowed(u.hostname, list);
  } catch {
    return false;
  }
}

export const isDemoMedia = () => getConfig().mock;

/* ------------------------------------------------------------------ frame + overlays */

export function VideoFrame({ children, aspect = 16 / 9, rounded = true, testID, accessibilityLabel }: { children: ReactNode; aspect?: number; rounded?: boolean; testID?: string; accessibilityLabel?: string }) {
  const { c } = useTheme();
  return (
    <View
      testID={testID}
      accessible={!!accessibilityLabel}
      accessibilityLabel={accessibilityLabel}
      style={{ width: '100%', aspectRatio: aspect, backgroundColor: c.video, borderRadius: rounded ? radius.lg : 0, overflow: 'hidden', borderWidth: rounded ? 1 : 0, borderColor: c.border }}
    >
      {children}
    </View>
  );
}

export function OverlayPill({ label, icon, color, bg = 'rgba(0,0,0,0.62)', dot }: { label: string; icon?: LucideIcon; color?: string; bg?: string; dot?: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 7, paddingVertical: 3, borderRadius: 5, backgroundColor: bg }}>
      {dot ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: dot }} /> : null}
      {icon ? <Icon as={icon} size={11} color={color ?? '#e9eef0'} /> : null}
      <Text variant="caption" weight="600" color={color ?? '#e9eef0'} style={{ fontSize: 11, lineHeight: 14 }} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

/** Always shown over simulated scenes. */
export function DemoLabel({ compact }: { compact?: boolean }) {
  const { t } = useTranslation();
  return <OverlayPill label={t(compact ? 'media.demoShort' : 'media.demoFootage')} icon={I.Film} color="#f0cb52" />;
}

function Corner({ pos, children }: { pos: 'tl' | 'tr' | 'bl' | 'br'; children: ReactNode }) {
  const s = { position: 'absolute' as const, flexDirection: 'row' as const, gap: 6, alignItems: 'center' as const };
  const p = { tl: { top: 8, left: 8 }, tr: { top: 8, right: 8 }, bl: { bottom: 8, left: 8 }, br: { bottom: 8, right: 8 } }[pos];
  return (
    <View pointerEvents="box-none" style={[s, p]}>
      {children}
    </View>
  );
}

function CenterMessage({ icon, title, body, children }: { icon: LucideIcon; title: string; body?: string; children?: ReactNode }) {
  return (
    <View style={{ position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center', padding: 16, gap: 6 }} accessible accessibilityRole="text" accessibilityLabel={[title, body].filter(Boolean).join('. ')}>
      <Icon as={icon} size={26} color="#c3cfd4" />
      <Text variant="label" weight="600" color="#e9eef0" center>{title}</Text>
      {body ? <Text variant="caption" color="#a3b0b8" center numberOfLines={3}>{body}</Text> : null}
      {children}
    </View>
  );
}

/* ------------------------------------------------------------------ snapshot */

export function SnapshotView({ url, kind, seed, label, detections }: { url?: string | null; kind?: string | null; seed: string; label: string; detections?: boolean }) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  if (isDemoMedia()) {
    return (
      <VideoFrame accessibilityLabel={`${label}. ${t('media.demoFootage')}`}>
        <SimScene kind={sceneKind(kind)} seed={seed} t={6} detections={detections} />
        <Corner pos="bl"><DemoLabel /></Corner>
      </VideoFrame>
    );
  }
  const ok = isAllowedMediaUrl(url) && !failed;
  return (
    <VideoFrame>
      {ok ? (
        <Image source={{ uri: url }} style={{ position: 'absolute', inset: 0 }} contentFit="cover" accessibilityLabel={label} accessible transition={150} onError={() => setFailed(true)} />
      ) : (
        <CenterMessage icon={I.ImageIcon} title={t('media.snapshotUnavailable')} />
      )}
    </VideoFrame>
  );
}

/* ------------------------------------------------------------------ live */

function RealStream({ url, label }: { url: string; label: string }) {
  const player = useVideoPlayer({ uri: url }, (p) => {
    p.muted = true;
    p.play();
  });
  return <VideoView player={player} style={{ position: 'absolute', inset: 0 }} contentFit="cover" nativeControls={false} allowsPictureInPicture accessibilityLabel={label} />;
}

function useCountdown(until: string | null | undefined): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!until) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [until]);
  return until ? Math.max(0, Math.round((Date.parse(until) - now) / 1000)) : 0;
}

export type LivePlayerProps = {
  camera: Pick<Camera, 'camera_id' | 'name' | 'status' | 'kind'> & { reason?: string | null };
  siteName?: string;
  /** Tile mode (2×2 grid): no controls, smaller overlays. */
  tile?: boolean;
  onFullscreen?: () => void;
  onPip?: () => void;
  onPress?: () => void;
  quality?: 'main' | 'sub';
  rounded?: boolean;
  aspect?: number;
  testID?: string;
};

/**
 * Live view through POST /cameras/{id}/live-sessions. Handles: connecting, live (HLS/WebRTC),
 * snapshot fallback (bandwidth / camera offline / max viewers, refreshing every N s), session
 * TTL with a "keep watching" renew, maintenance (503), permission (403) and offline.
 */
export function LivePlayer({ camera, siteName, tile, onFullscreen, onPip, onPress, quality = 'sub', rounded = true, aspect, testID }: LivePlayerProps) {
  const { t } = useTranslation();
  const { c, reduceMotion } = useTheme();
  const toast = useToast();
  const [session, setSession] = useState<LiveSession | null>(null);
  const [detections, setDetections] = useState(true);
  const sessionRef = useRef<LiveSession | null>(null);
  const start = useMutation({
    mutationFn: () => api().startLive(camera.camera_id, { quality, mode: 'hls', max_seconds: 300 }),
    onSuccess: (s) => {
      sessionRef.current = s;
      setSession(s);
    },
  });
  const { mutate } = start;
  useEffect(() => {
    mutate();
    return () => {
      const s = sessionRef.current;
      if (s) void api().endLive(camera.camera_id, s.session_id).catch(() => undefined);
    };
  }, [camera.camera_id, quality, mutate]);

  const left = useCountdown(session?.expires_at);
  const live = !!session && session.mode !== 'snapshot';
  const tClock = useSceneClock(live && left > 0, reduceMotion, (camera.camera_id.charCodeAt(camera.camera_id.length - 1) % 10) * 3);
  // Snapshot fallback refreshes on the server-advised cadence.
  const [snapTick, setSnapTick] = useState(0);
  useEffect(() => {
    if (!session || session.mode !== 'snapshot' || !session.fallback?.refresh_seconds) return;
    const id = setInterval(() => setSnapTick((n) => n + 1), session.fallback.refresh_seconds * 1000);
    return () => clearInterval(id);
  }, [session]);

  const demo = isDemoMedia();
  const expired = !!session && left === 0;
  const err = start.error;
  const fb = session?.fallback;
  const label = t('live.a11y', { camera: camera.name, site: siteName ?? '' });

  let content: ReactNode;
  if (start.isPending && !session) {
    content = <CenterMessage icon={I.Loader} title={t('live.connecting')} />;
  } else if (err) {
    const status = isApiError(err) ? err.status : 0;
    content =
      status === 403 ? (
        <CenterMessage icon={I.Lock} title={t('live.denied')} />
      ) : status === 503 ? (
        <CenterMessage icon={I.Wrench} title={t('live.maintenance')} body={tile ? undefined : t('live.maintenanceBody')} />
      ) : (
        <CenterMessage icon={I.WifiOff} title={t('live.failed')}>
          <RetryChip onPress={() => mutate()} />
        </CenterMessage>
      );
  } else if (session && fb?.reason === 'camera_offline') {
    content = <CenterMessage icon={I.CameraOff} title={t('live.cameraOffline')} body={tile ? undefined : camera.reason ?? t('live.cameraOfflineBody')} />;
  } else if (expired) {
    content = (
      <CenterMessage icon={I.TimerReset} title={t('live.ended')} body={tile ? undefined : t('live.endedBody')}>
        <RetryChip label={t('live.keepWatching')} onPress={() => mutate()} />
      </CenterMessage>
    );
  } else if (session) {
    content = demo ? (
      <SimScene kind={sceneKind(camera.kind)} seed={camera.camera_id} t={live ? tClock : 4 + snapTick * 3} detections={detections && !tile} dim={!live} />
    ) : live && isAllowedMediaUrl(session.url) ? (
      <RealStream url={session.url} label={label} />
    ) : isAllowedMediaUrl(fb?.snapshot_url) ? (
      <Image source={{ uri: `${fb.snapshot_url}${fb.snapshot_url.includes('?') ? '&' : '?'}n=${snapTick}` }} style={{ position: 'absolute', inset: 0 }} contentFit="cover" accessibilityLabel={label} />
    ) : (
      <CenterMessage icon={I.ImageIcon} title={t('media.snapshotUnavailable')} />
    );
  }

  const snapshot = () => {
    haptic.tap();
    toast.show({ message: t('live.snapshotSaved'), tone: 'success' });
  };

  const body = (
    <VideoFrame aspect={aspect} rounded={rounded} testID={testID ?? `live-${camera.camera_id}`} accessibilityLabel={label}>
      {content}
      <Corner pos="tl">
        {session && !expired && fb?.reason !== 'camera_offline' ? (
          live ? <OverlayPill label={t('live.live')} dot={c.destructive} /> : <OverlayPill label={t('live.snapshotMode', { s: fb?.refresh_seconds ?? 5 })} icon={I.ImageIcon} color="#f0cb52" />
        ) : null}
        {!tile && demo && session ? <DemoLabel /> : null}
        {!tile && session && live && left > 0 && left <= 60 ? <OverlayPill label={t('live.endsIn', { time: clock(left) })} icon={I.Timer} /> : null}
      </Corner>
      <Corner pos="tr">
        {tile ? demo && session ? <DemoLabel compact /> : null : <OverlayPill label={timeIst(new Date().toISOString()) + ' IST'} />}
      </Corner>
      <Corner pos="bl">
        <OverlayPill label={camera.name} />
      </Corner>
      {!tile && session && !expired && fb?.reason !== 'camera_offline' ? (
        <Corner pos="br">
          {demo ? <OverlayButton icon={detections ? I.ScanSearch : I.ScanLine} label={t(detections ? 'live.hideBoxes' : 'live.showBoxes')} onPress={() => setDetections((d) => !d)} /> : null}
          <OverlayButton icon={I.Camera} label={t('live.snapshot')} onPress={snapshot} testID="live-snapshot" />
          {onPip ? <OverlayButton icon={I.PictureInPicture2} label={t('live.pip')} onPress={onPip} /> : null}
          {onFullscreen ? <OverlayButton icon={I.Maximize2} label={t('live.fullscreen')} onPress={onFullscreen} testID="live-fullscreen" /> : null}
        </Corner>
      ) : null}
    </VideoFrame>
  );
  const reason = !tile && fb && fb.reason && fb.reason !== 'camera_offline' ? (
    <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center', paddingTop: 8 }}>
      <Icon as={I.Info} size={14} color={c.warning} />
      <Text variant="caption" tone="muted" style={{ flex: 1 }}>{t(`live.fallback.${fb.reason}`)}</Text>
    </View>
  ) : null;
  if (onPress) {
    return (
      <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} accessibilityHint={t('live.tileHint')} style={{ flex: 1 }}>
        {body}
      </Pressable>
    );
  }
  return (
    <View>
      {body}
      {reason}
    </View>
  );
}

function RetryChip({ onPress, label }: { onPress: () => void; label?: string }) {
  const { t } = useTranslation();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={{ marginTop: 6, minHeight: 36, paddingHorizontal: 14, borderRadius: 8, borderWidth: 1, borderColor: '#ffffff55', justifyContent: 'center' }}>
      <Text variant="label" weight="600" color="#e9eef0">{label ?? t('common.retry')}</Text>
    </Pressable>
  );
}

export function OverlayButton({ icon, label, onPress, testID, active }: { icon: LucideIcon; label: string; onPress: () => void; testID?: string; active?: boolean }) {
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={6}
      style={({ pressed }) => ({ width: 36, height: 36, borderRadius: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: active ? 'rgba(47,209,189,0.35)' : pressed ? 'rgba(0,0,0,0.8)' : 'rgba(0,0,0,0.58)' })}
    >
      <Icon as={icon} size={17} color="#e9eef0" />
    </Pressable>
  );
}

/* ------------------------------------------------------------------ clip player */

export type ClipMarker = { at: number; label: string; severity?: Severity };

/**
 * Clip player: play/pause, scrub (drag or tap the track), ±1 frame step, event markers on the
 * track, snapshot. Uses the real clip (expo-video) when a signed URL exists; otherwise the
 * labelled demo scene, driven by the same transport so scrubbing behaves identically.
 */
export function ClipPlayer({ url, kind, seed, duration = 30, markers = [], label, startAt = 0, testID = 'clip-player' }: { url?: string | null; kind?: string | null; seed: string; duration?: number; markers?: ClipMarker[]; label: string; startAt?: number; testID?: string }) {
  const { t } = useTranslation();
  const { c } = useTheme();
  const toast = useToast();
  const demo = isDemoMedia();
  const real = !demo && isAllowedMediaUrl(url);
  const [pos, setPos] = useState(startAt);
  const [playing, setPlaying] = useState(false);
  const [width, setWidth] = useState(0);
  const FPS = 4;

  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => {
      setPos((p) => {
        const n = p + 1 / FPS;
        if (n >= duration) {
          setPlaying(false);
          return duration;
        }
        return n;
      });
    }, 1000 / FPS);
    return () => clearInterval(id);
  }, [playing, duration]);

  const seekTo = (x: number) => width > 0 && setPos(Math.max(0, Math.min(duration, (x / width) * duration)));
  const seekRef = useLatest(seekTo);
  const pan = usePanResponder(() => ({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (e) => seekRef.current(e.nativeEvent.locationX),
      onPanResponderMove: (e) => seekRef.current(e.nativeEvent.locationX),
    }));

  const step = (d: number) => {
    setPlaying(false);
    setPos((p) => Math.max(0, Math.min(duration, p + d / FPS)));
  };
  const snapshot = () => {
    haptic.tap();
    toast.show({ message: t('clip.snapshotSaved', { time: clock(pos) }), tone: 'success' });
  };

  return (
    <View testID={testID} style={{ gap: 10 }}>
      <VideoFrame accessibilityLabel={label + (demo ? `. ${t('media.demoFootage')}` : '')}>
        {real ? <RealClip url={url!} label={label} /> : demo ? <SimScene kind={sceneKind(kind)} seed={seed} t={pos + 2} detections /> : <CenterMessage icon={I.Film} title={t('media.clipUnavailable')} />}
        {demo ? <Corner pos="bl"><DemoLabel /></Corner> : null}
        {!real ? <Corner pos="tr"><OverlayPill label={clock(pos) + ' / ' + clock(duration)} /></Corner> : null}
      </VideoFrame>
      {!real ? (
        <>
          <View
            onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)}
            {...pan.panHandlers}
            accessible
            accessibilityRole="adjustable"
            accessibilityLabel={t('clip.scrub')}
            accessibilityValue={{ min: 0, max: Math.round(duration), now: Math.round(pos), text: clock(pos) }}
            accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
            onAccessibilityAction={(e) => setPos((p) => Math.max(0, Math.min(duration, p + (e.nativeEvent.actionName === 'increment' ? 2 : -2))))}
            style={{ height: 36, justifyContent: 'center' }}
            testID="clip-scrub"
          >
            <View style={{ height: 6, borderRadius: 3, backgroundColor: c.surface3 }}>
              <View style={{ width: `${(pos / duration) * 100}%`, height: 6, borderRadius: 3, backgroundColor: c.primary }} />
            </View>
            {markers.map((m, i) => (
              <View
                key={i}
                pointerEvents="none"
                style={{ position: 'absolute', left: `${(m.at / duration) * 100}%`, marginLeft: -2, top: 8, width: 4, height: 20, borderRadius: 2, backgroundColor: m.severity ? c.sev[m.severity] : c.gold }}
              />
            ))}
            <View pointerEvents="none" style={{ position: 'absolute', left: `${(pos / duration) * 100}%`, marginLeft: -8, width: 16, height: 16, borderRadius: 8, backgroundColor: c.foreground, borderWidth: 3, borderColor: c.primary }} />
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <View style={{ flexDirection: 'row', gap: 6 }}>
              <TransportButton icon={I.SkipBack} label={t('clip.frameBack')} onPress={() => step(-1)} />
              <TransportButton
                icon={playing ? I.Pause : I.Play}
                label={t(playing ? 'clip.pause' : 'clip.play')}
                primary
                onPress={() => {
                  if (pos >= duration) setPos(0);
                  setPlaying((p) => !p);
                }}
                testID="clip-play"
              />
              <TransportButton icon={I.SkipForward} label={t('clip.frameForward')} onPress={() => step(1)} />
            </View>
            <View style={{ flexDirection: 'row', gap: 6 }}>
              {markers[0] ? <TransportButton icon={I.Flag} label={t('clip.jumpToEvent')} onPress={() => { setPlaying(false); setPos(markers[0]!.at); }} /> : null}
              <TransportButton icon={I.Camera} label={t('clip.snapshot')} onPress={snapshot} testID="clip-snapshot" />
            </View>
          </View>
          {markers.length ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
              {markers.map((m, i) => (
                <Pressable key={i} onPress={() => { setPlaying(false); setPos(m.at); }} accessibilityRole="button" accessibilityLabel={`${m.label}, ${clock(m.at)}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 32 }}>
                  <View style={{ width: 8, height: 8, borderRadius: 2, backgroundColor: m.severity ? c.sev[m.severity] : c.gold }} />
                  <Text variant="caption" tone="muted">{clock(m.at)} · {m.label}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

function RealClip({ url, label }: { url: string; label: string }) {
  const player = useVideoPlayer({ uri: url }, (p) => {
    p.loop = false;
  });
  return <VideoView player={player} style={{ position: 'absolute', inset: 0 }} nativeControls contentFit="contain" accessibilityLabel={label} />;
}

function TransportButton({ icon, label, onPress, primary, testID }: { icon: LucideIcon; label: string; onPress: () => void; primary?: boolean; testID?: string }) {
  const { c } = useTheme();
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => ({ width: primary ? 52 : 44, height: 44, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: primary ? c.primary : pressed ? c.surface3 : c.surface2, borderWidth: primary ? 0 : 1, borderColor: c.border })}
    >
      <Icon as={icon} size={18} color={primary ? c.primaryForeground : c.foreground} />
    </Pressable>
  );
}
