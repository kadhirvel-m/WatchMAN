import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * Card section whose description wraps (the DS CardHeader truncates to one line, which clips long Tamil hints).
 * Candidate for promotion into components/ds/card.
 */
export function Section({ title, description, icon, actions, children, className, id, 'data-testid': testId }: { title: ReactNode; description?: ReactNode; icon?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; id?: string; 'data-testid'?: string }) {
  const headingId = id ? `${id}-title` : undefined;
  return (
    <section aria-labelledby={headingId} id={id} data-testid={testId} className={cn('rounded-xl border border-border bg-surface shadow-card', className)}>
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2 px-4 pb-1 pt-4 sm:px-5">
        <div className="flex min-w-0 flex-1 basis-60 items-start gap-2.5">
          {icon ? <span aria-hidden className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-lg bg-surface-2 text-primary [&_svg]:size-4">{icon}</span> : null}
          <div className="min-w-0">
            <h2 id={headingId} className="text-sm font-semibold tracking-tight">{title}</h2>
            {description ? <p className="mt-0.5 text-xs text-muted-foreground">{description}</p> : null}
          </div>
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
      <div className="p-4 sm:p-5">{children}</div>
    </section>
  );
}
