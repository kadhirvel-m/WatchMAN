import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** Title block used by every sign-in step. */
export function AuthHeading({ icon, title, subtitle, tone = 'brand' }: { icon?: ReactNode; title: string; subtitle?: ReactNode; tone?: 'brand' | 'danger' | 'warning' | 'success' }) {
  const toneCls = { brand: 'border-brand-line bg-accent text-primary', danger: 'border-destructive/30 bg-destructive-muted text-destructive', warning: 'border-warning/30 bg-warning-bg text-warning', success: 'border-success/30 bg-success-bg text-success' }[tone];
  return (
    <div className="mb-6 grid gap-3">
      {icon ? <span aria-hidden className={cn('grid size-11 place-items-center rounded-xl border [&_svg]:size-5', toneCls)}>{icon}</span> : null}
      <div className="grid gap-1.5">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {subtitle ? <div className="text-sm leading-relaxed text-muted-foreground">{subtitle}</div> : null}
      </div>
    </div>
  );
}
