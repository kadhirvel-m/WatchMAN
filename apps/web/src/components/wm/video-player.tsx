'use client';
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Camera as CameraIcon, ChevronFirst, ChevronLast, Gauge, Maximize, Minimize, Pause, Play, RotateCcw, RotateCw, StepBack, StepForward } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { Severity } from '@/lib/api/types';
import { Tooltip } from '@/components/ds/tooltip';
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ds/menu';
import { useHlsSource } from './hls-video';
import { SimScene, type SceneKind } from './sim-scene';

export interface VideoMarker {
  id: string;
  /** seconds from the start of the clip */
  t: number;
  label: string;
  severity: Severity;
}

const RATES = [0.25, 0.5, 1, 1.5, 2, 4] as const;
const FRAME = 1 / 25;

export function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export interface VideoPlayerProps {
  /**
   * Signed clip or stream URL (MP4 or HLS .m3u8; HLS plays through hls.js where the browser lacks native HLS).
   * When absent — or when the stream cannot be played — the player runs the simulated scene (if given) or shows `fallback`.
   */
  src?: string | null | undefined;
  /** Live stream: low-latency HLS tuning (small buffer, stay near the live edge). */
  live?: boolean;
  /** Simulated source for mock mode / styleguide; clearly labelled as demo footage. */
  simulate?: { kind: SceneKind; seed: string; duration?: number; accent?: string } | undefined;
  markers?: VideoMarker[];
  /** Accessible name, e.g. "Clip of: Tray out for 14 min". */
  label: string;
  /** Burned-in style overlay: camera + site on the left, wall-clock on the right. */
  osd?: { title: string; subtitle?: string; clock?: (t: number) => string } | undefined;
  /** Shown in place of the picture when there is nothing to play (snapshot + notice). */
  fallback?: ReactNode;
  /** Chips over the top-left of the picture (e.g. "Demo footage"). */
  badges?: ReactNode;
  onError?: () => void;
  onTimeChange?: (t: number) => void;
  className?: string;
  autoFocus?: boolean;
}

/**
 * Evidence player: custom transport, scrub bar with event markers, playback speed, frame step,
 * snapshot, fullscreen. Keyboard (when focus is inside the player):
 * Space/K play · ←/→ ±5 s · ,/. frame step · [ / ] speed · M next marker · S snapshot · F fullscreen · Home/End.
 */
export function VideoPlayer({ src, live = false, simulate, markers = [], label, osd, fallback, badges, onError, onTimeChange, className, autoFocus }: VideoPlayerProps) {
  const t = useTranslations('wm.player');
  const root = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  // hls.js / native HLS / MP4; a stream that cannot be played drops to the fallback (snapshot) below.
  const failed = useHlsSource(video, src, { live, onFatal: onError });
  const hasVideo = Boolean(src) && !failed;
  const hasSim = !hasVideo && Boolean(simulate);
  const playable = hasVideo || hasSim;

  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(hasSim ? (simulate?.duration ?? 30) : 0);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState<number>(1);
  const [fullscreen, setFullscreen] = useState(false);
  const [portalEl, setPortalEl] = useState<HTMLElement | null>(null);
  const [announce, setAnnounce] = useState('');
  const timeRef = useRef(0);

  const commit = useCallback(
    (next: number) => {
      timeRef.current = next;
      setTime(next);
      onTimeChange?.(next);
    },
    [onTimeChange],
  );

  // simulated clock
  useEffect(() => {
    if (!hasSim || !playing) return;
    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      const next = timeRef.current + dt * rate;
      if (next >= duration) {
        commit(duration);
        setPlaying(false);
        return;
      }
      commit(next);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [hasSim, playing, rate, duration, commit]);

  useEffect(() => {
    if (video.current) video.current.playbackRate = rate;
  }, [rate, src]);

  useEffect(() => {
    const onFs = () => {
      const on = document.fullscreenElement === root.current;
      setFullscreen(on);
      setPortalEl(on ? root.current : null); // menus must render inside the fullscreen element
    };
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const seek = useCallback(
    (to: number) => {
      const next = Math.min(Math.max(to, 0), duration || 0);
      if (hasVideo && video.current) video.current.currentTime = next;
      commit(next);
    },
    [duration, hasVideo, commit],
  );

  const toggle = useCallback(() => {
    if (!playable) return;
    if (hasVideo && video.current) {
      if (video.current.paused) void video.current.play().catch(() => {});
      else video.current.pause();
      return;
    }
    setPlaying((p) => {
      if (!p && timeRef.current >= duration) commit(0);
      return !p;
    });
  }, [playable, hasVideo, duration, commit]);

  const step = useCallback(
    (dir: 1 | -1) => {
      if (hasVideo) video.current?.pause();
      else setPlaying(false);
      seek(timeRef.current + dir * FRAME);
    },
    [hasVideo, seek],
  );

  const changeRate = useCallback(
    (dir: 1 | -1) => {
      const i = RATES.indexOf(rate as (typeof RATES)[number]);
      const next = RATES[Math.min(Math.max(i + dir, 0), RATES.length - 1)] ?? 1;
      setRate(next);
      setAnnounce(t('speedIs', { rate: next }));
    },
    [rate, t],
  );

  const jumpMarker = useCallback(
    (dir: 1 | -1) => {
      const sorted = [...markers].sort((a, b) => a.t - b.t);
      const target = dir === 1 ? sorted.find((m) => m.t > timeRef.current + 0.05) : [...sorted].reverse().find((m) => m.t < timeRef.current - 0.25);
      if (target) {
        seek(target.t);
        setAnnounce(`${target.label} · ${formatClock(target.t)}`);
      }
    },
    [markers, seek],
  );

  const snapshot = useCallback(async () => {
    const name = `watchman-snapshot-${Math.round(timeRef.current * 1000)}.png`;
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 720;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    try {
      if (hasVideo && video.current) {
        ctx.drawImage(video.current, 0, 0, canvas.width, canvas.height);
      } else {
        const svg = stage.current?.querySelector('svg');
        if (!svg) return;
        // Bake the paused CSS-animation transforms into attributes so the frame survives serialisation.
        const clone = svg.cloneNode(true) as SVGSVGElement;
        const live = svg.querySelectorAll<SVGGElement>('.wm-sim-el');
        clone.querySelectorAll<SVGGElement>('.wm-sim-el').forEach((el, i) => {
          const src2 = live[i];
          const tf = src2 ? getComputedStyle(src2).transform : 'none';
          el.removeAttribute('style');
          if (tf && tf !== 'none') el.setAttribute('transform', tf);
        });
        clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
        clone.setAttribute('width', '1280');
        clone.setAttribute('height', '720');
        const img = new Image();
        img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(clone))}`;
        await img.decode();
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      }
      const a = document.createElement('a');
      a.href = canvas.toDataURL('image/png');
      a.download = name;
      a.click();
      setAnnounce(t('snapshotSaved'));
    } catch {
      setAnnounce(t('snapshotFailed'));
    }
  }, [hasVideo, t]);

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void root.current?.requestFullscreen?.().catch(() => {});
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = (e.target as HTMLElement).tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    const k = e.key;
    let handled = true;
    if (k === ' ' || k === 'k' || k === 'K') {
      // Let Space activate a focused button (other than the transport itself).
      if (k === ' ' && tag === 'BUTTON' && !(e.target as HTMLElement).dataset.transport) return;
      toggle();
    } else if (k === 'ArrowLeft') seek(timeRef.current - (e.shiftKey ? 1 : 5));
    else if (k === 'ArrowRight') seek(timeRef.current + (e.shiftKey ? 1 : 5));
    else if (k === ',') step(-1);
    else if (k === '.') step(1);
    else if (k === '[') changeRate(-1);
    else if (k === ']') changeRate(1);
    else if (k === 'm' || k === 'M') jumpMarker(e.shiftKey ? -1 : 1);
    else if (k === 's' || k === 'S') void snapshot();
    else if (k === 'f' || k === 'F') toggleFullscreen();
    else if (k === 'Home') seek(0);
    else if (k === 'End') seek(duration);
    else handled = false;
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const fromPointer = (e: PointerEvent<HTMLDivElement>) => {
    const r = track.current?.getBoundingClientRect();
    if (!r || !duration) return;
    const ratio = Math.min(Math.max((e.clientX - r.left) / r.width, 0), 1);
    seek((document.dir === 'rtl' ? 1 - ratio : ratio) * duration);
  };

  const pct = duration ? (time / duration) * 100 : 0;
  const btn =
    'grid size-8 shrink-0 place-items-center rounded-md text-white/80 outline-none transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#2fd1bd] disabled:pointer-events-none disabled:opacity-35 pointer-coarse:size-10 [&_svg]:size-4';

  return (
    <div
      ref={root}
      role="group"
      aria-label={label}
      tabIndex={0}
      autoFocus={autoFocus}
      onKeyDown={onKeyDown}
      data-testid="video-player"
      data-playing={playing}
      className={cn(
        'dark group/player relative isolate flex flex-col overflow-hidden rounded-xl bg-video text-video-foreground outline-none ring-1 ring-inset ring-white/10 focus-visible:ring-2 focus-visible:ring-primary',
        fullscreen && 'rounded-none',
        className,
      )}
    >
      <div ref={stage} className={cn('relative w-full overflow-hidden', fullscreen ? 'min-h-0 flex-1' : 'aspect-video')} onClick={playable ? toggle : undefined}>
        {hasVideo ? (
          <video
            ref={video}
            playsInline
            muted={live}
            autoPlay={live}
            preload="metadata"
            className="absolute inset-0 size-full bg-black object-contain"
            aria-label={label}
            onTimeUpdate={(e) => commit(e.currentTarget.currentTime)}
            onDurationChange={(e) => setDuration(Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0)}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => setPlaying(false)}
          >
            <track kind="captions" />
          </video>
        ) : hasSim && simulate ? (
          <SimScene kind={simulate.kind} seed={simulate.seed} time={time} accent={simulate.accent} className="absolute inset-0 size-full" />
        ) : (
          <div className="absolute inset-0">{fallback}</div>
        )}

        {playable || osd ? (
          <>
            <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-16 bg-gradient-to-b from-black/70 to-transparent" />
            <div className="pointer-events-none absolute inset-x-3 top-2.5 flex items-start justify-between gap-3">
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                {osd ? (
                  <p className="truncate font-mono text-[11px] leading-none text-white/85">
                    {osd.title}
                    {osd.subtitle ? <span className="text-white/50"> · {osd.subtitle}</span> : null}
                  </p>
                ) : null}
                {badges ? <div className="pointer-events-auto flex flex-wrap items-center gap-1">{badges}</div> : null}
              </div>
              {osd?.clock && playable ? <p className="tabular shrink-0 font-mono text-[11px] leading-none text-white/85">{osd.clock(time)}</p> : null}
            </div>
          </>
        ) : null}

        {playable && !playing ? (
          <span aria-hidden className="pointer-events-none absolute left-1/2 top-1/2 grid size-14 -translate-x-1/2 -translate-y-1/2 animate-pop place-items-center rounded-full bg-black/55 ring-1 ring-white/25 backdrop-blur-sm">
            <Play className="size-6 translate-x-0.5 fill-white text-white" />
          </span>
        ) : null}
      </div>

      {playable ? (
        <div className="relative z-10 grid gap-1 bg-[#0b1012] px-2 pb-1.5 pt-2 sm:px-3">
          <div className="relative h-6">
          <div
            ref={track}
            role="slider"
            tabIndex={0}
            aria-label={t('seek')}
            aria-valuemin={0}
            aria-valuemax={Math.round(duration)}
            aria-valuenow={Math.round(time)}
            aria-valuetext={t('position', { time: formatClock(time), duration: formatClock(duration) })}
            className="group/track absolute inset-0 cursor-pointer touch-none outline-none"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              fromPointer(e);
            }}
            onPointerMove={(e) => {
              if (e.buttons === 1) fromPointer(e);
            }}
          >
            <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-white/15 transition-[height] group-hover/track:h-1.5 group-focus-visible/track:h-1.5">
              <div className="h-full rounded-full bg-[#2fd1bd]" style={{ width: `${pct}%` }} />
            </div>
            <span
              aria-hidden
              className="pointer-events-none absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white opacity-0 shadow ring-2 ring-[#2fd1bd] transition-opacity group-hover/track:opacity-100 group-focus-visible/track:opacity-100"
              style={{ insetInlineStart: `${pct}%` }}
            />
          </div>
            {markers.map((m) => (
              <Tooltip key={m.id} content={`${m.label} · ${formatClock(m.t)}`}>
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={t('markerAt', { label: m.label, time: formatClock(m.t) })}
                  data-testid="video-marker"
                  onClick={() => seek(m.t)}
                  className="absolute top-1/2 z-10 h-3.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-[2px] ring-1 ring-black/50 transition-transform hover:scale-125"
                  style={{ insetInlineStart: `${duration ? (m.t / duration) * 100 : 0}%`, background: `var(--chart-${m.severity})` }}
                />
              </Tooltip>
            ))}
          </div>

          <div className="flex items-center gap-0.5">
            <Tooltip content={playing ? t('pause') : t('play')} shortcut="Space">
              <button type="button" data-transport="1" data-testid="player-toggle" className={cn(btn, 'bg-white/10 text-white')} onClick={toggle} aria-label={playing ? t('pause') : t('play')}>
                {playing ? <Pause className="fill-current" /> : <Play className="translate-x-px fill-current" />}
              </button>
            </Tooltip>
            <Tooltip content={t('back5')} shortcut="←">
              <button type="button" className={cn(btn, 'hidden sm:grid')} onClick={() => seek(timeRef.current - 5)} aria-label={t('back5')}>
                <RotateCcw />
              </button>
            </Tooltip>
            <Tooltip content={t('forward5')} shortcut="→">
              <button type="button" className={cn(btn, 'hidden sm:grid')} onClick={() => seek(timeRef.current + 5)} aria-label={t('forward5')}>
                <RotateCw />
              </button>
            </Tooltip>
            <span aria-hidden className="mx-1 hidden h-4 w-px bg-white/15 sm:block" />
            <Tooltip content={t('prevFrame')} shortcut=",">
              <button type="button" className={btn} onClick={() => step(-1)} aria-label={t('prevFrame')}>
                <StepBack />
              </button>
            </Tooltip>
            <Tooltip content={t('nextFrame')} shortcut=".">
              <button type="button" className={btn} onClick={() => step(1)} aria-label={t('nextFrame')}>
                <StepForward />
              </button>
            </Tooltip>
            {markers.length ? (
              <>
                <span aria-hidden className="mx-1 hidden h-4 w-px bg-white/15 sm:block" />
                <Tooltip content={t('prevMarker')} shortcut="⇧M">
                  <button type="button" className={cn(btn, 'hidden sm:grid')} onClick={() => jumpMarker(-1)} aria-label={t('prevMarker')}>
                    <ChevronFirst />
                  </button>
                </Tooltip>
                <Tooltip content={t('nextMarker')} shortcut="M">
                  <button type="button" className={cn(btn, 'hidden sm:grid')} onClick={() => jumpMarker(1)} aria-label={t('nextMarker')}>
                    <ChevronLast />
                  </button>
                </Tooltip>
              </>
            ) : null}
            <p className="tabular ms-1 min-w-0 truncate font-mono text-[11px] text-white/70 sm:ms-2" data-testid="player-time">
              <span className="text-white">{formatClock(time)}</span>
              <span className="mx-1 text-white/60" aria-hidden>/</span>
              {formatClock(duration)}
              <span className="ms-2 hidden text-white/60 md:inline">
                {t('frame', { n: Math.round(time * 25) })}
              </span>
            </p>
            <div className="ms-auto flex items-center gap-0.5">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" className={cn(btn, 'tabular flex w-auto items-center gap-1 px-2 font-mono text-[11px] pointer-coarse:w-auto')} data-testid="player-speed">
                    <Gauge aria-hidden />
                    <span className="sr-only">{t('speed')}: </span>
                    {rate}×
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent className="min-w-28" container={portalEl}>
                  <DropdownMenuLabel>{t('speed')}</DropdownMenuLabel>
                  <DropdownMenuRadioGroup value={String(rate)} onValueChange={(v) => setRate(Number(v))}>
                    {RATES.map((r) => (
                      <DropdownMenuRadioItem key={r} value={String(r)} className="tabular">
                        {r}×
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
              <Tooltip content={t('snapshot')} shortcut="S">
                <button type="button" className={cn(btn, 'hidden min-[400px]:grid')} onClick={() => void snapshot()} aria-label={t('snapshot')}>
                  <CameraIcon />
                </button>
              </Tooltip>
              <Tooltip content={fullscreen ? t('exitFullscreen') : t('fullscreen')} shortcut="F">
                <button type="button" className={btn} onClick={toggleFullscreen} aria-label={fullscreen ? t('exitFullscreen') : t('fullscreen')}>
                  {fullscreen ? <Minimize /> : <Maximize />}
                </button>
              </Tooltip>
            </div>
          </div>
        </div>
      ) : null}
      <span className="sr-only" role="status" aria-live="polite">
        {announce}
      </span>
    </div>
  );
}
