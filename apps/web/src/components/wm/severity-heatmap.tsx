'use client';
import { useMemo } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import type { Severity } from '@/lib/api/types';
import { Tooltip } from '@/components/ds/tooltip';
import { Skeleton } from '@/components/ds/states';
import { SEVERITY_META, SEVERITY_ORDER, asSeverity } from './severity';

export interface HeatPoint {
  at: string | null | undefined;
  severity: string | null | undefined;
}

const IST_MIN = 330;
const dayKey = (ms: number) => Math.floor((ms + IST_MIN * 60_000) / 86_400_000);
const hourOf = (ms: number) => new Date(ms + IST_MIN * 60_000).getUTCHours();

interface Cell {
  count: number;
  by: Record<Severity, number>;
  worst: Severity | null;
}

/**
 * Hour × day heat-map (IST). Each cell is coloured by the worst severity seen in that hour and its
 * strength by volume, so a single critical at 02:00 stands out as much as a busy evening.
 * Rendered as a real table: headers for screen readers, a tooltip per cell for sighted users.
 */
export function SeverityHeatmap({ points, days = 7, now, loading, label, className }: { points: readonly HeatPoint[]; days?: number; now: number; loading?: boolean; label: string; className?: string }) {
  const f = useFormatter();
  const t = useTranslations('wm.heatmap');
  const ts = useTranslations('severity');
  const { rows, max } = useMemo(() => {
    const today = dayKey(now);
    const grid: Cell[][] = Array.from({ length: days }, () => Array.from({ length: 24 }, () => ({ count: 0, by: { critical: 0, high: 0, medium: 0, low: 0, info: 0 }, worst: null })));
    let peak = 0;
    for (const p of points) {
      if (!p.at) continue;
      const ms = Date.parse(p.at);
      const row = days - 1 - (today - dayKey(ms));
      if (row < 0 || row >= days) continue;
      const cell = grid[row]![hourOf(ms)]!;
      const sev = asSeverity(p.severity);
      cell.count += 1;
      cell.by[sev] += 1;
      if (!cell.worst || SEVERITY_META[sev].rank > SEVERITY_META[cell.worst].rank) cell.worst = sev;
      peak = Math.max(peak, cell.count);
    }
    return { rows: grid.map((cells, i) => ({ date: new Date((today - (days - 1 - i)) * 86_400_000 - IST_MIN * 60_000 + 12 * 3_600_000), cells })), max: peak };
  }, [points, days, now]);

  if (loading) return <Skeleton className={cn('h-[184px] w-full', className)} />;
  return (
    <div className={cn('min-w-0', className)}>
      <div className="scrollbar-thin relative overflow-x-auto">
        <table aria-label={label} className="w-full min-w-[420px] border-separate border-spacing-[2px] text-2xs">
          <thead>
            <tr>
              <td />
              {Array.from({ length: 24 }, (_, h) => (
                <th key={h} scope="col" className="tabular pb-0.5 text-center font-normal text-faint">
                  <span className={h % 3 === 0 ? undefined : 'sr-only'}>{String(h).padStart(2, '0')}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.date.toISOString()}>
                <th scope="row" className="w-9 whitespace-nowrap pe-1.5 text-start font-normal text-faint">
                  {f.dateTime(r.date, { weekday: 'short' })}
                </th>
                {r.cells.map((c, h) => {
                  const strength = c.count === 0 ? 0 : 0.3 + 0.7 * (c.count / Math.max(max, 1));
                  const text = c.count
                    ? `${f.dateTime(r.date, { weekday: 'long' })} ${String(h).padStart(2, '0')}:00 — ${t('alerts', { count: c.count })} (${SEVERITY_ORDER.filter((s) => c.by[s]).map((s) => `${c.by[s]} ${ts(s)}`).join(', ')})`
                    : `${f.dateTime(r.date, { weekday: 'long' })} ${String(h).padStart(2, '0')}:00 — ${t('none')}`;
                  return (
                    <td key={h} className="p-0">
                      <Tooltip content={text}>
                        <span
                          tabIndex={-1}
                          data-count={c.count}
                          className="block h-[26px] w-full min-w-2.5 rounded-[3px] bg-surface-2 outline-none ring-1 ring-inset ring-foreground/[0.04] transition-transform hover:scale-110 hover:ring-foreground/30"
                          style={c.worst ? { background: `color-mix(in srgb, var(--chart-${c.worst}) ${Math.round(strength * 100)}%, var(--surface-2))` } : undefined}
                        >
                          <span className="sr-only">{text}</span>
                        </span>
                      </Tooltip>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-2xs text-faint">
        <ul className="flex flex-wrap items-center gap-x-3 gap-y-1" aria-label={t('legend')}>
          {SEVERITY_ORDER.map((s) => (
            <li key={s} className="flex items-center gap-1">
              <span aria-hidden className="size-2 rounded-[3px]" style={{ background: `var(--chart-${s})` }} />
              {ts(s)}
            </li>
          ))}
        </ul>
        <p className="flex items-center gap-1.5">
          {t('fewer')}
          {[0.3, 0.55, 0.8, 1].map((o) => (
            <span key={o} aria-hidden className="size-2.5 rounded-[3px]" style={{ background: `color-mix(in srgb, var(--foreground) ${o * 55}%, var(--surface-2))` }} />
          ))}
          {t('more')}
        </p>
      </div>
    </div>
  );
}
