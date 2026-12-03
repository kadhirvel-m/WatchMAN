import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

const tones = {
  neutral: 'border-border-strong bg-surface-2 text-muted-foreground',
  brand: 'border-brand-line bg-accent text-primary',
  success: 'border-success/30 bg-success-bg text-success',
  warning: 'border-warning/30 bg-warning-bg text-warning',
  danger: 'border-destructive/30 bg-destructive-muted text-destructive',
  gold: 'border-gold/30 bg-gold-muted text-gold',
  info: 'border-info/30 bg-info-bg text-info',
} as const;
export type TimelineTone = keyof typeof tones;

export function Timeline({ children, className, label }: { children: ReactNode; className?: string; label?: string }) {
  return (
    <ol aria-label={label} className={cn('grid', className)}>
      {children}
    </ol>
  );
}

/** One entry: icon node on a rail, title, optional meta (time) and body. */
export function TimelineItem({ icon, tone = 'neutral', title, meta, children, last }: { icon: ReactNode; tone?: TimelineTone; title: ReactNode; meta?: ReactNode; children?: ReactNode; last?: boolean }) {
  return (
    <li className="relative flex gap-3 pb-4 last:pb-0">
      {last ? null : <span aria-hidden className="absolute bottom-0 start-[11px] top-6 w-px bg-border" />}
      <span aria-hidden className={cn('relative grid size-6 shrink-0 place-items-center rounded-full border [&_svg]:size-3', tones[tone])}>
        {icon}
      </span>
      <div className="grid min-w-0 flex-1 gap-0.5 pt-0.5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <p className="min-w-0 text-[13px] leading-5">{title}</p>
          {meta ? <span className="shrink-0 text-xs text-faint">{meta}</span> : null}
        </div>
        {children ? <div className="text-xs text-muted-foreground">{children}</div> : null}
      </div>
    </li>
  );
}
