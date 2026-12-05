import type { ReactNode } from 'react';
import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Sparkline, type SparkTone } from './charts';
import { Skeleton } from './states';

export interface StatDelta {
  /** Signed change, already formatted (e.g. "+12%", "−8 s"). */
  text: string;
  direction: 'up' | 'down' | 'flat';
  /** Is this movement good news? Drives colour, independent of direction. */
  sentiment: 'good' | 'bad' | 'neutral';
  /** What it is compared with ("vs previous 7 days"). */
  basis: string;
}

/** KPI tile: label, headline value, delta vs a stated basis, and a sparkline. */
export function Stat({
  label,
  value,
  unit,
  delta,
  spark,
  sparkTone = 'brand',
  icon,
  hint,
  loading,
  className,
  emphasis,
}: {
  label: string;
  value: ReactNode;
  unit?: string;
  delta?: StatDelta | undefined;
  spark?: readonly number[] | undefined;
  sparkTone?: SparkTone;
  icon?: ReactNode;
  hint?: ReactNode;
  loading?: boolean;
  className?: string;
  /** Tints the value when the number itself is the alarm (e.g. open critical alerts). */
  emphasis?: 'danger' | 'warning' | 'good' | undefined;
}) {
  const DeltaIcon = delta?.direction === 'up' ? ArrowUpRight : delta?.direction === 'down' ? ArrowDownRight : Minus;
  return (
    <div className={cn('relative flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-surface p-4 shadow-card', className)}>
      <div className="flex items-center justify-between gap-2">
        <p className="truncate text-xs font-medium text-muted-foreground">{label}</p>
        {icon ? <span aria-hidden className="flex shrink-0 text-faint [&_svg]:size-4">{icon}</span> : null}
      </div>
      {loading ? (
        <>
          <Skeleton className="h-8 w-24 max-w-full" />
          <Skeleton className="h-4 w-32 max-w-full" />
        </>
      ) : (
        <>
          <div className="flex items-end justify-between gap-3">
            <p className="flex min-w-0 items-baseline gap-1">
              <span
                className={cn(
                  'tabular text-[28px] font-semibold leading-none tracking-tight',
                  emphasis === 'danger' && 'text-sev-critical',
                  emphasis === 'warning' && 'text-sev-high',
                  emphasis === 'good' && 'text-success',
                )}
              >
                {value}
              </span>
              {unit ? <span className="text-xs font-medium text-faint">{unit}</span> : null}
            </p>
            {spark && spark.length > 1 ? <Sparkline data={spark} tone={sparkTone} width={88} height={30} /> : null}
          </div>
          <div className="flex min-h-5 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            {delta ? (
              <span
                className={cn(
                  'tabular inline-flex items-center gap-0.5 rounded-md px-1 py-0.5 font-medium',
                  delta.sentiment === 'good' && 'bg-success-bg text-success',
                  delta.sentiment === 'bad' && 'bg-destructive-muted text-destructive',
                  delta.sentiment === 'neutral' && 'bg-surface-2 text-muted-foreground',
                )}
              >
                <DeltaIcon className="size-3" aria-hidden />
                {delta.text}
              </span>
            ) : null}
            <span className="min-w-0 truncate text-faint">{delta ? delta.basis : hint}</span>
          </div>
        </>
      )}
    </div>
  );
}
