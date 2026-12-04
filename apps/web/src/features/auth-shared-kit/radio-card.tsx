'use client';
import type { ReactNode } from 'react';
import { RadioGroup as R } from 'radix-ui';
import { cn } from '@/lib/utils';

/** A large selectable card for a Radix/DS RadioGroup (language, theme, business type, connection method). */
export function RadioCard({ value, title, hint, icon, lang, badge, className, disabled }: { value: string; title: string; hint?: string | undefined; icon?: ReactNode; lang?: string; badge?: ReactNode; className?: string; disabled?: boolean }) {
  return (
    <R.Item
      value={value}
      disabled={disabled}
      className={cn(
        'group flex min-w-0 items-start gap-3 rounded-xl border border-border bg-surface p-3 text-start outline-none transition-colors hover:border-border-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-60 data-[state=checked]:border-primary data-[state=checked]:bg-accent',
        className,
      )}
    >
      {icon ? <span aria-hidden className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg bg-surface-2 text-muted-foreground group-data-[state=checked]:bg-primary/15 group-data-[state=checked]:text-foreground [&_svg]:size-4">{icon}</span> : null}
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="flex flex-wrap items-center gap-2 text-[13px] font-medium text-foreground" lang={lang}>
          {title}
          {badge}
        </span>
        {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
      </span>
      <span aria-hidden className="mt-1 grid size-4 shrink-0 place-items-center rounded-full border border-border-strong group-data-[state=checked]:border-primary">
        <span className="size-2 rounded-full bg-primary opacity-0 group-data-[state=checked]:opacity-100" />
      </span>
    </R.Item>
  );
}
