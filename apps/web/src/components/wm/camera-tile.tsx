'use client';
import { useEffect, useState, type ReactNode } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { EyeOff, SignalMedium, TriangleAlert, VideoOff } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { Camera, Severity } from '@/lib/api/types';
import { Time } from '@/components/common/time';
import { HlsVideo } from './hls-video';
import { SEVERITY_META } from './severity';
import { SimScene, sceneKind } from './sim-scene';

export type TileState = 'online' | 'degraded' | 'offline' | 'tampered';
export function tileState(status: string | null | undefined): TileState {
  if (status === 'online') return 'online';
  if (status === 'degraded') return 'degraded';
  if (status === 'tampered') return 'tampered';
  return 'offline';
}

/** HH:MM:SS in IST, ticking once a second (burned-in style timestamp). */
export function OsdClock({ className }: { className?: string }) {
  const f = useFormatter();
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    const tick = () => setNow(new Date());
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <span className={cn('tabular font-mono', className)} suppressHydrationWarning>
      {now ? f.dateTime(now, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : '--:--:--'}
    </span>
  );
}

export interface CameraTileProps {
  camera: Pick<Camera, 'id' | 'name' | 'status' | 'status_reason' | 'kind' | 'channel' | 'last_frame_at'>;
  siteName?: string | undefined;
  /** Signed snapshot URL (real mode). In mock mode the tile renders a simulated scene instead. */
  snapshotUrl?: string | null | undefined;
  /** Signed live stream (HLS or MP4). Plays muted at the live edge; falls back to `snapshotUrl` if it cannot play. */
  streamUrl?: string | null | undefined;
  simulate?: boolean;
  /** 'live' shows the red LIVE chip; 'snapshot' shows the neutral "Snapshot" chip. */
  mode?: 'live' | 'snapshot';
  /** Open alert on this camera: flashes the frame in that severity and shows a count chip. */
  alert?: { severity: Severity; count: number } | undefined;
  /** Dense tiles (16-up) hide secondary text. */
  dense?: boolean;
  selected?: boolean;
  actions?: ReactNode;
  className?: string;
  children?: ReactNode;
}

/** One camera on the wall: media, status chip, name, last-frame age, and tamper / offline overlays. */
export function CameraTile({ camera, siteName, snapshotUrl, streamUrl, simulate, mode: modeProp = 'snapshot', alert, dense, selected, actions, className, children }: CameraTileProps) {
  const t = useTranslations('wm.camera');
  const ts = useTranslations('severity');
  const state = tileState(camera.status);
  const down = state === 'offline';
  const sev = alert ? SEVERITY_META[alert.severity] : null;
  const SevIcon = sev?.icon;
  const [streamFailed, setStreamFailed] = useState<string | null>(null);
  const streaming = Boolean(streamUrl) && !down && !simulate && streamFailed !== streamUrl;
  const mode = streaming ? 'live' : modeProp;
  const still =
    snapshotUrl && !down ? (
      // eslint-disable-next-line @next/next/no-img-element -- short-lived signed snapshot URL
      <img src={snapshotUrl} alt="" className="absolute inset-0 size-full object-cover" />
    ) : (
      <div className="bg-grid absolute inset-0 opacity-40" aria-hidden />
    );
  return (
    <div
      data-state={state}
      data-camera={camera.id}
      style={alert && (alert.severity === 'critical' || alert.severity === 'high') ? ({ '--flash': `var(--sev-${alert.severity})` } as React.CSSProperties) : undefined}
      className={cn(
        'dark group/tile relative isolate aspect-video min-w-0 overflow-hidden rounded-lg bg-video text-video-foreground ring-1 ring-inset ring-white/10',
        selected && 'ring-2 ring-primary',
        className,
      )}
    >
      {simulate ? (
        <SimScene kind={sceneKind(camera.kind)} seed={camera.id ?? ''} dim={down} detections={!down && !dense} accent={sev ? `var(--sev-${alert!.severity})` : '#2fd1bd'} className="absolute inset-0 size-full" />
      ) : streaming && streamUrl ? (
        <HlsVideo
          src={streamUrl}
          live
          muted
          autoPlay
          playsInline
          disablePictureInPicture
          poster={snapshotUrl ?? undefined}
          aria-hidden
          tabIndex={-1}
          className="absolute inset-0 size-full object-cover"
          fallback={still}
          onFatal={() => setStreamFailed(streamUrl)}
        />
      ) : (
        still
      )}

      {state === 'tampered' ? (
        <div aria-hidden className="absolute inset-0 bg-[repeating-linear-gradient(135deg,rgb(0_0_0/0.82)_0_14px,rgb(40_20_0/0.82)_14px_28px)] backdrop-blur-sm" />
      ) : null}
      {alert && (alert.severity === 'critical' || alert.severity === 'high') ? <div aria-hidden className="pointer-events-none absolute inset-0 z-10 animate-flash rounded-lg" /> : null}

      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-12 bg-gradient-to-b from-black/70 to-transparent" />
      <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-black/80 to-transparent" />

      <div className="absolute inset-x-2 top-2 z-20 flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          {state === 'online' || state === 'degraded' ? (
            mode === 'live' ? (
              <span className="inline-flex h-[18px] items-center gap-1 rounded bg-[#d11f3a] px-1.5 text-[10px] font-bold leading-none tracking-wide text-white">
                <span aria-hidden className="size-1.5 animate-blink rounded-full bg-white" />
                {t('live')}
              </span>
            ) : (
              <span className="inline-flex h-[18px] items-center gap-1 rounded bg-black/60 px-1.5 text-[10px] font-semibold leading-none text-white/90 ring-1 ring-inset ring-white/15 backdrop-blur">
                <span aria-hidden className="size-1.5 rounded-full bg-[#4ad98a]" />
                {t('snapshot')}
              </span>
            )
          ) : null}
          {state === 'degraded' ? (
            <span className="inline-flex h-[18px] items-center gap-1 rounded bg-[#f2c14e] px-1.5 text-[10px] font-semibold leading-none text-black">
              <SignalMedium className="size-3" aria-hidden />
              {t('degraded')}
            </span>
          ) : null}
          {alert && sev && SevIcon ? (
            <span className="inline-flex h-[18px] items-center gap-1 rounded px-1.5 text-[10px] font-bold leading-none text-black" style={{ background: `var(--chart-${alert.severity})` }}>
              <SevIcon className="size-3" strokeWidth={2.5} aria-hidden />
              {dense ? alert.count : t('openAlerts', { count: alert.count, severity: ts(alert.severity) })}
            </span>
          ) : null}
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity duration-150 focus-within:opacity-100 group-hover/tile:opacity-100 pointer-coarse:opacity-100">{actions}</div> : null}
      </div>

      {down || state === 'tampered' ? (
        <div className="absolute inset-0 z-10 grid place-content-center justify-items-center gap-1 px-3 text-center">
          <span className={cn('grid size-9 place-items-center rounded-full ring-1 ring-inset', down ? 'bg-white/10 text-white/80 ring-white/15' : 'bg-[#ff9d52]/20 text-[#ff9d52] ring-[#ff9d52]/40')} aria-hidden>
            {down ? <VideoOff className="size-4" /> : <EyeOff className="size-4" />}
          </span>
          <p className={cn('text-xs font-semibold', down ? 'text-white/90' : 'text-[#ffb37a]')}>
            {down ? t(camera.status === 'auth_failed' ? 'authFailed' : 'offline') : t('tampered')}
          </p>
          {!dense && camera.status_reason ? <p className="line-clamp-2 max-w-56 text-[11px] leading-snug text-white/65">{camera.status_reason}</p> : null}
          {down && camera.last_frame_at ? (
            <p className="text-[11px] text-white/55">
              {t('lastFrame')} <Time value={camera.last_frame_at} mode="relative" />
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="absolute inset-x-2 bottom-1.5 z-20 flex items-end justify-between gap-2">
        <div className="min-w-0">
          <p className={cn('truncate font-medium leading-tight text-white', dense ? 'text-[11px]' : 'text-xs')}>
            {camera.channel ? <span className="me-1 font-mono text-[10px] text-white/55">CH{String(camera.channel).padStart(2, '0')}</span> : null}
            {camera.name}
          </p>
          {!dense && siteName ? <p className="truncate text-[11px] leading-tight text-white/60">{siteName}</p> : null}
        </div>
        {state === 'online' || state === 'degraded' ? <OsdClock className={cn('shrink-0 text-white/75', dense ? 'hidden text-[10px] sm:inline' : 'text-[10px]')} /> : state === 'tampered' ? <TriangleAlert className="size-3.5 shrink-0 text-[#ff9d52]" aria-hidden /> : null}
      </div>
      {children}
    </div>
  );
}
