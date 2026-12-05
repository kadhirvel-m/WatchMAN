'use client';
import { useFormatter, useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import type { Severity } from '@/lib/api/types';
import { Tooltip } from '@/components/ds/tooltip';
import { SEVERITY_META } from './severity';

export interface StripEvent {
  id: string;
  at: string;
  severity: Severity;
  label: string;
  /** The event the page is about: drawn taller with a ring. */
  active?: boolean;
}

/**
 * Horizontal time axis with severity-coloured event markers (same camera, around the alert).
 * Markers are buttons in time order; the active one carries aria-current.
 */
export function EventTimelineStrip({ events, from, to, onSelect, label, className, ticks = 6 }: { events: readonly StripEvent[]; from: number; to: number; onSelect?: (id: string) => void; label: string; className?: string; ticks?: number }) {
  const f = useFormatter();
  const t = useTranslations('wm.strip');
  const span = Math.max(to - from, 1);
  const pos = (ms: number) => Math.min(Math.max(((ms - from) / span) * 100, 0), 100);
  const sorted = [...events].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const multiDay = span > 26 * 3_600_000;
  return (
    <div className={cn('min-w-0', className)}>
      <div role="group" aria-label={label} className="relative h-12 rounded-lg border border-border bg-inset">
        <div aria-hidden className="absolute inset-x-3 top-1/2 h-px bg-border-strong" />
        <div className="absolute inset-x-3 inset-y-0">
          {Array.from({ length: ticks + 1 }, (_, i) => (
            <span key={i} aria-hidden className="absolute top-1/2 h-2 w-px -translate-y-1/2 bg-border-strong" style={{ insetInlineStart: `${(i / ticks) * 100}%` }} />
          ))}
          {sorted.map((e) => {
            const m = SEVERITY_META[e.severity];
            const when = f.dateTime(new Date(e.at), multiDay ? { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' } : { hour: '2-digit', minute: '2-digit' });
            return (
              <Tooltip key={e.id} content={`${e.label} · ${when}`}>
                <button
                  type="button"
                  data-testid="strip-marker"
                  aria-current={e.active ? 'true' : undefined}
                  aria-label={`${e.label}, ${when}${e.active ? ` (${t('thisAlert')})` : ''}`}
                  onClick={onSelect ? () => onSelect(e.id) : undefined}
                  className={cn(
                    'absolute top-1/2 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full outline-none transition-transform after:absolute after:-inset-x-1.5 after:-inset-y-2 hover:scale-y-125 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                    m.solid,
                    e.active ? 'z-10 h-8 w-2 ring-2 ring-foreground ring-offset-2 ring-offset-inset' : 'h-5 opacity-85',
                  )}
                  style={{ insetInlineStart: `${pos(Date.parse(e.at))}%` }}
                />
              </Tooltip>
            );
          })}
        </div>
      </div>
      <div aria-hidden className="tabular relative mx-3 mt-1 h-4 text-2xs text-faint">
        {Array.from({ length: ticks + 1 }, (_, i) => (
          <span key={i} className={cn('absolute whitespace-nowrap', i === 0 ? '' : i === ticks ? '-translate-x-full' : '-translate-x-1/2', i % 2 === 1 && 'hidden sm:inline')} style={{ insetInlineStart: `${(i / ticks) * 100}%` }}>
            {f.dateTime(new Date(from + (span * i) / ticks), multiDay ? { day: 'numeric', month: 'short' } : { hour: '2-digit', minute: '2-digit' })}
          </span>
        ))}
      </div>
    </div>
  );
}
