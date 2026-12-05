'use client';
import type { HTMLAttributes, ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';
import type { Severity } from '@/lib/api/types';
import { SEVERITY_META, asSeverity } from '@/components/wm/severity';

const badge = cva(
  'inline-flex max-w-full shrink-0 items-center gap-1 whitespace-nowrap rounded-full border font-medium leading-none [&_svg]:size-3 [&_svg]:shrink-0',
  {
    variants: {
      tone: {
        neutral: 'border-border bg-surface-2 text-muted-foreground',
        brand: 'border-brand-line bg-accent text-primary',
        gold: 'border-gold/30 bg-gold-muted text-gold',
        success: 'border-success/30 bg-success-bg text-success',
        warning: 'border-warning/30 bg-warning-bg text-warning',
        danger: 'border-destructive/30 bg-destructive-muted text-destructive',
        info: 'border-info/30 bg-info-bg text-info',
        outline: 'border-border-strong bg-transparent text-muted-foreground',
      },
      size: { sm: 'h-[18px] px-1.5 text-2xs', md: 'h-[22px] px-2 text-xs' },
    },
    defaultVariants: { tone: 'neutral', size: 'md' },
  },
);

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badge> {}

export function Badge({ className, tone, size, ...props }: BadgeProps) {
  return <span className={cn(badge({ tone, size }), className)} {...props} />;
}

/** Severity chip: glyph shape + label + colour (never colour alone). */
export function SeverityBadge({ severity, size = 'md', iconOnly, className }: { severity: Severity | string | null | undefined; size?: 'sm' | 'md'; iconOnly?: boolean; className?: string }) {
  const t = useTranslations('severity');
  const sev = asSeverity(severity);
  const m = SEVERITY_META[sev];
  const Icon = m.icon;
  if (iconOnly) {
    return (
      <span role="img" aria-label={t(sev)} title={t(sev)} className={cn('inline-grid size-5 shrink-0 place-items-center rounded-md', m.bg, m.text, className)}>
        <Icon className="size-3" aria-hidden strokeWidth={2.5} />
      </span>
    );
  }
  return (
    <span data-severity={sev} className={cn(badge({ size }), m.bg, m.text, m.border, className)}>
      <Icon aria-hidden strokeWidth={2.5} />
      {t(sev)}
    </span>
  );
}

const dotTone = {
  online: 'bg-success',
  ok: 'bg-success',
  degraded: 'bg-warning',
  warning: 'bg-warning',
  offline: 'bg-destructive',
  error: 'bg-destructive',
  tampered: 'bg-sev-high',
  idle: 'bg-faint',
  brand: 'bg-primary',
  info: 'bg-info',
} as const;
export type StatusTone = keyof typeof dotTone;

/** Small status dot; `pulse` adds a live ring. Pair with text — the dot alone is decorative. */
export function StatusDot({ tone, pulse, className, label }: { tone: StatusTone; pulse?: boolean; className?: string; label?: string }) {
  return (
    <span
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      style={pulse ? ({ '--pulse': `var(--${tone === 'online' || tone === 'ok' ? 'success' : tone === 'brand' ? 'primary' : 'sev-critical'})` } as React.CSSProperties) : undefined}
      className={cn('inline-block size-2 shrink-0 rounded-full', dotTone[tone], pulse && 'animate-live', className)}
    />
  );
}

export function CountBadge({ count, max = 99, className, children }: { count: number; max?: number; className?: string; children?: ReactNode }) {
  if (count <= 0) return <>{children}</>;
  return (
    <span className={cn('tabular inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-sev-critical px-1 text-[10px] font-semibold leading-none text-background', className)}>
      {count > max ? `${max}+` : count}
    </span>
  );
}
