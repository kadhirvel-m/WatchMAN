'use client';
import type { ReactNode } from 'react';
import { Progress as P } from 'radix-ui';
import { Check } from 'lucide-react';
import { cn } from '@/lib/utils';

const tones = { brand: 'bg-primary', success: 'bg-success', warning: 'bg-warning', danger: 'bg-destructive', gold: 'bg-gold-solid' } as const;

export function Progress({ value, max = 100, label, tone = 'brand', className, size = 'md' }: { value: number; max?: number; label: string; tone?: keyof typeof tones; className?: string; size?: 'sm' | 'md' }) {
  const pct = Math.max(0, Math.min(100, (value / max) * 100));
  return (
    <P.Root value={value} max={max} aria-label={label} className={cn('relative w-full overflow-hidden rounded-full bg-surface-3', size === 'sm' ? 'h-1' : 'h-1.5', className)}>
      <P.Indicator className={cn('h-full rounded-full transition-[width] duration-300 ease-out', tones[tone])} style={{ width: `${pct}%` }} />
    </P.Root>
  );
}

/** Proportional segments (e.g. camera fleet by status). Decorative: pair with a text legend. */
export function SegmentBar({ segments, className }: { segments: { key: string; value: number; className: string }[]; className?: string }) {
  const total = segments.reduce((s, x) => s + x.value, 0) || 1;
  return (
    <div aria-hidden className={cn('flex h-1.5 w-full gap-0.5 overflow-hidden rounded-full', className)}>
      {segments
        .filter((s) => s.value > 0)
        .map((s) => (
          <span key={s.key} className={cn('h-full rounded-full', s.className)} style={{ width: `${(s.value / total) * 100}%` }} />
        ))}
    </div>
  );
}

export interface Step {
  id: string;
  label: string;
  description?: ReactNode;
}

/** Linear stepper for wizards. `current` is the index of the active step. */
export function Stepper({ steps, current, label, orientation = 'horizontal' }: { steps: Step[]; current: number; label: string; orientation?: 'horizontal' | 'vertical' }) {
  return (
    <ol aria-label={label} className={cn('flex', orientation === 'vertical' ? 'flex-col gap-0' : 'flex-wrap items-start gap-x-2 gap-y-3')}>
      {steps.map((s, i) => {
        const state = i < current ? 'done' : i === current ? 'current' : 'todo';
        return (
          <li key={s.id} aria-current={state === 'current' ? 'step' : undefined} className={cn('flex min-w-0 gap-2', orientation === 'vertical' ? 'pb-4 last:pb-0' : 'flex-1 basis-28 items-center')}>
            <span className="flex flex-col items-center">
              <span
                className={cn(
                  'tabular grid size-6 shrink-0 place-items-center rounded-full border text-2xs font-semibold',
                  state === 'done' && 'border-primary bg-primary text-primary-foreground',
                  state === 'current' && 'border-primary bg-accent text-primary',
                  state === 'todo' && 'border-border-strong text-faint',
                )}
              >
                {state === 'done' ? <Check className="size-3" strokeWidth={3} aria-hidden /> : i + 1}
              </span>
              {orientation === 'vertical' && i < steps.length - 1 ? <span aria-hidden className={cn('mt-1 w-px flex-1', state === 'done' ? 'bg-primary' : 'bg-border')} /> : null}
            </span>
            <span className="grid min-w-0">
              <span className={cn('truncate text-xs font-medium', state === 'todo' ? 'text-faint' : 'text-foreground')}>{s.label}</span>
              {s.description ? <span className="text-xs text-faint">{s.description}</span> : null}
            </span>
            {orientation === 'horizontal' && i < steps.length - 1 ? <span aria-hidden className={cn('hidden h-px min-w-4 flex-1 sm:block', state === 'done' ? 'bg-primary' : 'bg-border')} /> : null}
          </li>
        );
      })}
    </ol>
  );
}
