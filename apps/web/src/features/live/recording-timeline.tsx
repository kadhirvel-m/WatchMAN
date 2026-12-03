'use client';
/**
 * Recording timeline: the day (or any window) as a bar — recorded segments, gaps with their reason
 * (offline / paused / overwritten), and event ticks by severity — with an accessible slider to pick the moment.
 * Used by the camera page (live ↔ recorded) and /playback. Candidate for promotion to components/wm.
 */
import { useFormatter, useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { SEVERITY_META, asSeverity } from '@/components/wm/severity';
import type { Recordings } from '@/lib/api/platform';

export function RecordingTimeline({
  from,
  to,
  data,
  cursor,
  onSeek,
  label,
  loading,
  className,
}: {
  from: number;
  to: number;
  data: Recordings | undefined;
  cursor: number | null;
  onSeek: (ms: number) => void;
  label: string;
  loading?: boolean;
  className?: string;
}) {
  const t = useTranslations('monPlayback');
  const f = useFormatter();
  const span = Math.max(1, to - from);
  const pct = (ms: number) => `${Math.min(100, Math.max(0, ((ms - from) / span) * 100))}%`;
  const width = (a: number, b: number) => `${Math.max(0.2, ((Math.min(b, to) - Math.max(a, from)) / span) * 100)}%`;
  const ticks = Array.from({ length: 7 }, (_, i) => from + (span * i) / 6);
  const time = (ms: number) => f.dateTime(new Date(ms), { hour: '2-digit', minute: '2-digit', hour12: false });
  const recorded = (data?.segments ?? []).reduce((n, s) => n + Math.max(0, Math.min(Date.parse(s.end), to) - Math.max(Date.parse(s.start), from)), 0);
  const coverage = Math.round((recorded / span) * 100);
  return (
    <div className={cn('grid gap-1.5', className)} data-testid="recording-timeline">
      <div className="relative h-10 overflow-hidden rounded-lg border border-border bg-surface-2">
        {loading ? <div className="absolute inset-0 animate-pulse bg-muted/40" /> : null}
        {(data?.segments ?? []).map((s, i) => (
          <span key={`s${i}`} className="absolute inset-y-2 rounded-sm bg-success/55" style={{ insetInlineStart: pct(Date.parse(s.start)), width: width(Date.parse(s.start), Date.parse(s.end)) }} aria-hidden />
        ))}
        {(data?.gaps ?? []).map((g, i) => (
          <span
            key={`g${i}`}
            title={`${t(`gap.${g.reason}`)} · ${time(Date.parse(g.start))}–${time(Date.parse(g.end))}`}
            className={cn('absolute inset-y-1 rounded-sm bg-[repeating-linear-gradient(135deg,transparent_0_4px,var(--border-strong)_4px_6px)]', g.reason === 'offline' && 'bg-destructive/20')}
            style={{ insetInlineStart: pct(Date.parse(g.start)), width: width(Date.parse(g.start), Date.parse(g.end)) }}
            aria-hidden
          />
        ))}
        {(data?.events ?? []).map((e) => (
          <span key={e.id} className={cn('absolute top-0 h-3 w-0.5 rounded-full', SEVERITY_META[asSeverity(e.severity)].solid)} style={{ insetInlineStart: pct(Date.parse(e.at)) }} aria-hidden />
        ))}
        {cursor !== null ? <span className="pointer-events-none absolute inset-y-0 w-0.5 bg-primary shadow-[0_0_0_2px_var(--background)]" style={{ insetInlineStart: pct(cursor) }} aria-hidden /> : null}
        <input
          type="range"
          min={from}
          max={to}
          step={10_000}
          value={cursor ?? from}
          onChange={(e) => onSeek(Number(e.target.value))}
          aria-label={label}
          aria-valuetext={cursor !== null ? f.dateTime(new Date(cursor), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : undefined}
          className="absolute inset-0 size-full cursor-pointer opacity-0"
        />
      </div>
      <div className="flex justify-between text-2xs tabular text-faint" aria-hidden>
        {ticks.map((ms) => (
          <span key={ms}>{time(ms)}</span>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-success/55" aria-hidden />{t('legend.recorded', { pct: coverage })}</span>
        <span className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-[repeating-linear-gradient(135deg,transparent_0_2px,var(--border-strong)_2px_3px)]" aria-hidden />{t('legend.gap', { count: data?.gaps.length ?? 0 })}</span>
        <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-0.5 rounded-full bg-sev-high" aria-hidden />{t('legend.events', { count: data?.events.length ?? 0 })}</span>
        {data?.retention_days ? <span>{t('legend.retention', { days: data.retention_days })}</span> : null}
      </div>
    </div>
  );
}
