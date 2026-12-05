'use client';
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'next-intl';
import { ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, Grid2x2, Grid3x3, LayoutGrid, Maximize2, Minimize2, Square, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { Camera, Severity } from '@/lib/api/types';
import { IconButton } from '@/components/ds/button';
import { SegmentedControl } from '@/components/ds/tabs';
import { CameraTile, OsdClock } from './camera-tile';

export type WallLayout = 1 | 4 | 9 | 16;
export const WALL_LAYOUTS: readonly WallLayout[] = [1, 4, 9, 16];
const cols: Record<WallLayout, string> = { 1: 'grid-cols-1', 4: 'grid-cols-2', 9: 'grid-cols-2 md:grid-cols-3', 16: 'grid-cols-2 md:grid-cols-4' };
const fsCols: Record<WallLayout, string> = { 1: 'grid-cols-1 grid-rows-1', 4: 'grid-cols-2 grid-rows-2', 9: 'grid-cols-3 grid-rows-3', 16: 'grid-cols-4 grid-rows-4' };

export type WallCamera = Pick<Camera, 'id' | 'name' | 'status' | 'status_reason' | 'kind' | 'channel' | 'last_frame_at' | 'site_id'>;

/** Applies a saved order (ids) to a camera list; unknown/new cameras keep their natural order at the end. */
export function applyOrder<C extends { id?: string | null }>(cameras: readonly C[], order: readonly string[]): C[] {
  const rank = new Map(order.map((id, i) => [id, i]));
  return [...cameras].sort((a, b) => (rank.get(a.id ?? '') ?? order.length + cameras.indexOf(a)) - (rank.get(b.id ?? '') ?? order.length + cameras.indexOf(b)));
}

export function moveItem<X>(list: readonly X[], from: number, to: number): X[] {
  const next = [...list];
  const [item] = next.splice(from, 1);
  if (item === undefined) return next;
  next.splice(Math.min(Math.max(to, 0), next.length), 0, item);
  return next;
}

export function LayoutSwitch({ value, onChange, label }: { value: WallLayout; onChange: (v: WallLayout) => void; label: string }) {
  const icons: Record<WallLayout, ReactNode> = { 1: <Square aria-hidden />, 4: <Grid2x2 aria-hidden />, 9: <Grid3x3 aria-hidden />, 16: <LayoutGrid aria-hidden /> };
  return (
    <SegmentedControl
      label={label}
      value={String(value) as '1' | '4' | '9' | '16'}
      onValueChange={(v) => onChange(Number(v) as WallLayout)}
      options={WALL_LAYOUTS.map((l) => ({ value: String(l) as '1' | '4' | '9' | '16', label: String(l), icon: icons[l] }))}
    />
  );
}

export interface LiveWallProps {
  cameras: readonly WallCamera[];
  layout: WallLayout;
  onLayoutChange?: (l: WallLayout) => void;
  /** Camera ids in display order (drag / keyboard rearrange writes it back). */
  order: readonly string[];
  onOrderChange?: (ids: string[]) => void;
  siteName: (siteId: string | null | undefined) => string;
  alerts?: ReadonlyMap<string, { severity: Severity; count: number }>;
  snapshots?: ReadonlyMap<string, string>;
  /** Playable live stream URLs by camera id (tiles with one play video; the rest show snapshots). */
  streams?: ReadonlyMap<string, string>;
  simulate?: boolean;
  mode?: 'live' | 'snapshot';
  /** Wall mode: fills the viewport on black with a minimal header (also requests native fullscreen). */
  fullscreen?: boolean;
  onFullscreenChange?: (on: boolean) => void;
  /** Title shown in wall mode. */
  title?: string;
  /** Extra chip(s) next to the title in wall mode (e.g. "Snapshot mode"). */
  notice?: ReactNode;
  onOpenCamera?: (id: string) => void;
  /** Static preview: no drag, no pager (dashboard). */
  preview?: boolean;
  className?: string;
}

/**
 * Camera wall: 1 / 4 / 9 / 16 layouts with paging, drag-to-rearrange (and Alt+←/→ on a focused tile),
 * per-tile alert flash, and a fullscreen wall mode that auto-cycles pages.
 */
export function LiveWall({ cameras, layout, onLayoutChange, order, onOrderChange, siteName, alerts, snapshots, streams, simulate, mode = 'snapshot', fullscreen, onFullscreenChange, title, notice, onOpenCamera, preview, className }: LiveWallProps) {
  const t = useTranslations('wm.wall');
  const root = useRef<HTMLDivElement>(null);
  const ordered = useMemo(() => applyOrder(cameras, order), [cameras, order]);
  const pages = Math.max(1, Math.ceil(ordered.length / layout));
  const [pageRaw, setPage] = useState(0);
  const page = Math.min(pageRaw, pages - 1);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const visible = ordered.slice(page * layout, page * layout + layout);
  const canArrange = Boolean(onOrderChange) && !preview;

  // native fullscreen follows the wall-mode flag when the browser allows it
  useEffect(() => {
    if (!onFullscreenChange) return;
    const el = root.current;
    if (fullscreen && el && !document.fullscreenElement) void el.requestFullscreen?.().catch(() => {});
    if (!fullscreen && document.fullscreenElement === el) void document.exitFullscreen().catch(() => {});
    const onFs = () => {
      if (!document.fullscreenElement && fullscreen) onFullscreenChange(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && fullscreen) onFullscreenChange(false);
    };
    document.addEventListener('fullscreenchange', onFs);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('fullscreenchange', onFs);
      window.removeEventListener('keydown', onKey);
    };
  }, [fullscreen, onFullscreenChange]);

  // auto-cycle pages in wall mode
  useEffect(() => {
    if (!fullscreen || pages < 2) return;
    const id = setInterval(() => setPage((p) => (p + 1) % pages), 20_000);
    return () => clearInterval(id);
  }, [fullscreen, pages]);

  const reorder = useCallback(
    (fromId: string, toId: string) => {
      if (!onOrderChange || fromId === toId) return;
      const ids = ordered.map((c) => c.id ?? '');
      const from = ids.indexOf(fromId);
      const to = ids.indexOf(toId);
      if (from < 0 || to < 0) return;
      onOrderChange(moveItem(ids, from, to));
      const cam = ordered[from];
      setStatus(t('moved', { name: cam?.name ?? '', position: to + 1 }));
    },
    [onOrderChange, ordered, t],
  );

  const nudge = (id: string, dir: 1 | -1) => {
    const ids = ordered.map((c) => c.id ?? '');
    const i = ids.indexOf(id);
    const target = ids[i + dir];
    if (target) reorder(id, target);
  };

  const dragProps = (id: string) =>
    canArrange
      ? {
          draggable: true,
          onDragStart: (e: DragEvent) => {
            setDragId(id);
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', id);
          },
          onDragEnd: () => {
            setDragId(null);
            setOverId(null);
          },
          onDragOver: (e: DragEvent) => {
            if (!dragId) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            if (overId !== id) setOverId(id);
          },
          onDrop: (e: DragEvent) => {
            e.preventDefault();
            const from = dragId ?? e.dataTransfer.getData('text/plain');
            if (from) reorder(from, id);
            setDragId(null);
            setOverId(null);
          },
        }
      : {};

  const grid = (
    <ul
      className={cn('grid min-h-0', fullscreen ? cn('h-full gap-1 p-1', fsCols[layout]) : cn(layout === 16 ? 'gap-1.5' : 'gap-2', cols[layout]))}
      aria-label={t('tiles', { page: page + 1, pages })}
      data-testid="live-wall-grid"
      data-layout={layout}
    >
      {visible.map((c) => {
        const id = c.id ?? '';
        return (
          <li
            key={id}
            data-testid="wall-tile"
            tabIndex={canArrange || onOpenCamera ? 0 : undefined}
            aria-label={`${c.name ?? ''} — ${siteName(c.site_id)}`}
            onKeyDown={(e) => {
              if (canArrange && e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
                e.preventDefault();
                nudge(id, e.key === 'ArrowRight' ? 1 : -1);
              } else if (onOpenCamera && e.key === 'Enter' && e.target === e.currentTarget) onOpenCamera(id);
            }}
            onDoubleClick={onOpenCamera ? () => onOpenCamera(id) : undefined}
            className={cn(
              'group/cell relative min-h-0 min-w-0 rounded-lg outline-none transition-[opacity,transform] duration-150 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background',
              canArrange && 'cursor-grab active:cursor-grabbing',
              dragId === id && 'scale-[0.97] opacity-40',
              overId === id && dragId !== id && 'ring-2 ring-primary ring-offset-2 ring-offset-background',
            )}
            {...dragProps(id)}
          >
            <CameraTile
              camera={c}
              siteName={siteName(c.site_id)}
              simulate={simulate}
              snapshotUrl={snapshots?.get(id)}
              streamUrl={streams?.get(id)}
              mode={mode}
              alert={alerts?.get(id)}
              dense={layout === 16 && !fullscreen}
              className={fullscreen ? 'aspect-auto h-full' : undefined}
              actions={
                canArrange && !fullscreen ? (
                  <>
                    <IconButton label={t('moveEarlier')} size="xs" variant="ghost" className="bg-black/55 text-white hover:bg-black/75 hover:text-white" onClick={() => nudge(id, -1)}>
                      <ArrowLeft aria-hidden className="rtl:rotate-180" />
                    </IconButton>
                    <IconButton label={t('moveLater')} size="xs" variant="ghost" className="bg-black/55 text-white hover:bg-black/75 hover:text-white" onClick={() => nudge(id, 1)}>
                      <ArrowRight aria-hidden className="rtl:rotate-180" />
                    </IconButton>
                  </>
                ) : undefined
              }
            />
          </li>
        );
      })}
      {!preview && !fullscreen
        ? Array.from({ length: Math.max(0, Math.min(layout, 4) - visible.length) }, (_, i) => (
            <li key={`empty${i}`} aria-hidden className="bg-grid aspect-video rounded-lg border border-dashed border-border" />
          ))
        : null}
    </ul>
  );

  const pager =
    pages > 1 ? (
      <div className="flex items-center gap-1">
        <IconButton label={t('prevPage')} size="sm" variant={fullscreen ? 'ghost' : 'outline'} className={fullscreen ? 'text-white/80 hover:bg-white/10 hover:text-white' : undefined} onClick={() => setPage((page - 1 + pages) % pages)}>
          <ChevronLeft aria-hidden className="rtl:rotate-180" />
        </IconButton>
        <span className={cn('tabular min-w-10 text-center text-xs', fullscreen ? 'text-white/70' : 'text-muted-foreground')}>
          {page + 1} / {pages}
        </span>
        <IconButton label={t('nextPage')} size="sm" variant={fullscreen ? 'ghost' : 'outline'} className={fullscreen ? 'text-white/80 hover:bg-white/10 hover:text-white' : undefined} onClick={() => setPage((page + 1) % pages)}>
          <ChevronRight aria-hidden className="rtl:rotate-180" />
        </IconButton>
      </div>
    ) : null;

  if (fullscreen) {
    // Portalled to <body>: page transitions use transforms, which would otherwise trap `position: fixed`.
    return createPortal(
      <div ref={root} data-testid="live-wall" data-fullscreen="true" className="dark fixed inset-0 z-[55] flex flex-col bg-black text-white">
        <div className="flex h-11 shrink-0 items-center gap-3 border-b border-white/10 bg-[#06090a] px-3">
          <span className="inline-flex h-5 items-center gap-1.5 rounded bg-white/10 px-1.5 text-[10px] font-bold tracking-wide">
            <span aria-hidden className="size-1.5 animate-blink rounded-full bg-[#4ad98a]" />
            {t('wallMode')}
          </span>
          <p className="min-w-0 truncate text-[13px] font-medium">{title}</p>
          {notice}
          <div className="ms-auto flex items-center gap-2">
            <OsdClock className="hidden text-xs text-white/70 sm:inline" />
            {pager}
            {onLayoutChange ? <LayoutSwitch value={layout} onChange={onLayoutChange} label={t('layout')} /> : null}
            <IconButton label={t('exitWall')} size="sm" variant="ghost" className="text-white/80 hover:bg-white/10 hover:text-white" onClick={() => onFullscreenChange?.(false)} shortcut="Esc">
              <Minimize2 aria-hidden />
            </IconButton>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-hidden">{grid}</div>
        <span className="sr-only" role="status" aria-live="polite">
          {status}
        </span>
      </div>,
      document.body,
    );
  }

  return (
    <div ref={root} data-testid="live-wall" className={cn('grid min-w-0 gap-2', className)}>
      {grid}
      {!preview && (pager || onFullscreenChange) ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-faint">{canArrange ? t('hint') : null}</p>
          <div className="flex items-center gap-2">
            {pager}
            {onFullscreenChange ? (
              <IconButton label={t('enterWall')} size="sm" variant="outline" onClick={() => onFullscreenChange(true)}>
                <Maximize2 aria-hidden />
              </IconButton>
            ) : null}
          </div>
        </div>
      ) : null}
      <span className="sr-only" role="status" aria-live="polite">
        {status}
      </span>
    </div>
  );
}

export function WallCloseButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <IconButton label={label} size="sm" variant="ghost" onClick={onClick}>
      <X aria-hidden />
    </IconButton>
  );
}
