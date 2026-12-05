import type { ReactNode } from 'react';
import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface Crumb {
  label: string;
  href?: string;
}

export function Breadcrumbs({ items, label, className }: { items: Crumb[]; label: string; className?: string }) {
  return (
    <nav aria-label={label} className={cn('min-w-0', className)}>
      <ol className="flex min-w-0 items-center gap-1 text-xs text-faint">
        {items.map((c, i) => {
          const last = i === items.length - 1;
          return (
            <li key={`${c.label}${i}`} className={cn('flex items-center gap-1', last ? 'min-w-0' : 'shrink-0')}>
              {i > 0 ? <ChevronRight className="size-3 shrink-0 rtl:rotate-180" aria-hidden /> : null}
              {c.href && !last ? (
                <Link href={c.href} className="rounded-sm outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
                  {c.label}
                </Link>
              ) : (
                <span aria-current={last ? 'page' : undefined} className={cn('truncate', last && 'text-muted-foreground')}>
                  {c.label}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** Page title block: optional eyebrow/meta row, h1, description and right-aligned actions. */
export function PageHeader({ title, description, actions, meta, className }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; meta?: ReactNode; className?: string }) {
  return (
    <header className={cn('mb-5 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-y-1', className)}>
      <div className="flex min-w-0 flex-wrap items-end justify-between gap-x-4 gap-y-3">
        <h1 className="min-w-0 flex-1 basis-48 text-xl font-semibold leading-tight tracking-tight [overflow-wrap:anywhere] sm:text-[22px]">{title}</h1>
        {actions ? <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
      {description ? <p className="max-w-3xl text-[13px] text-muted-foreground">{description}</p> : null}
      {meta ? <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">{meta}</div> : null}
    </header>
  );
}
