'use client';
/** Small presentational pieces shared by the dealer and technician screens (candidates for components/wm). */
import type { ReactNode } from 'react';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { cn } from '@/lib/utils';

/** Two-column definition list that collapses to one column at 360 px. */
export function DefinitionList({ items, className }: { items: { label: string; value: ReactNode; wide?: boolean }[]; className?: string }) {
  return (
    <dl className={cn('grid grid-cols-1 gap-x-6 gap-y-3 text-[13px] sm:grid-cols-2', className)}>
      {items.map((i) => (
        <div key={i.label} className={cn('grid min-w-0 gap-0.5', i.wide && 'sm:col-span-2')}>
          <dt className="text-xs text-faint">{i.label}</dt>
          <dd className="min-w-0 break-words">{i.value ?? '—'}</dd>
        </div>
      ))}
    </dl>
  );
}

export function BackLink({ href, label }: { href: string; label: string }) {
  return (
    <Link href={href} className="mb-3 inline-flex items-center gap-1 rounded-sm text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
      <ArrowLeft className="size-3.5 rtl:rotate-180" aria-hidden /> {label}
    </Link>
  );
}

/** Horizontal labelled bar (funnel step, stock level, score). Decorative bar + text value. */
export function MeterRow({ label, value, max, display, tone = 'bg-primary', href }: { label: ReactNode; value: number; max: number; display: ReactNode; tone?: string; href?: string }) {
  const pct = max > 0 ? Math.max(2, Math.round((value / max) * 100)) : 0;
  const body = (
    <>
      <div className="flex items-baseline justify-between gap-3 text-[13px]">
        <span className="min-w-0 truncate">{label}</span>
        <span className="tabular shrink-0 text-muted-foreground">{display}</span>
      </div>
      <div aria-hidden className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-3">
        <span className={cn('block h-full rounded-full', tone)} style={{ width: `${value > 0 ? pct : 0}%` }} />
      </div>
    </>
  );
  return href ? (
    <Link href={href} className="block rounded-md px-1 py-1 outline-none hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-ring">
      {body}
    </Link>
  ) : (
    <div className="px-1 py-1">{body}</div>
  );
}

/** Masks all but the last 4 digits of a phone number (no PII in dealer lists). */
export const maskPhone = (e164: string | null | undefined) => (e164 ? `••••${e164.slice(-4)}` : null);

/** Scrollable, padded body for a DS SheetContent (the sheet itself is a fixed-height flex column). */
export function SheetBody({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('min-h-0 flex-1 overflow-y-auto overscroll-contain p-4', className)}>{children}</div>;
}
