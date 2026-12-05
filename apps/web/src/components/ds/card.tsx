import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** Surface container. Cards never nest: use `CardSection` dividers inside one card instead. */
export function Card({ className, interactive, ...props }: HTMLAttributes<HTMLDivElement> & { interactive?: boolean }) {
  return (
    <div
      className={cn(
        'min-w-0 rounded-xl border border-border bg-surface shadow-card',
        interactive && 'transition-[border-color,background-color] duration-150 hover:border-border-strong',
        className,
      )}
      {...props}
    />
  );
}

export function CardHeader({ title, description, actions, className, icon, as: Tag = 'h2' }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; className?: string; icon?: ReactNode; as?: 'h2' | 'h3' }) {
  return (
    <div className={cn('flex min-h-12 flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 pt-3', className)}>
      <div className="flex min-w-0 items-center gap-2">
        {icon ? <span aria-hidden className="flex text-faint [&_svg]:size-4">{icon}</span> : null}
        <div className="min-w-0">
          <Tag className="truncate text-[13px] font-semibold tracking-tight text-foreground">{title}</Tag>
          {description ? <p className="truncate text-xs text-faint">{description}</p> : null}
        </div>
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-1.5">{actions}</div> : null}
    </div>
  );
}

export function CardContent({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('p-4', className)} {...props} />;
}

export function CardFooter({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('flex items-center justify-between gap-2 border-t border-border-subtle px-4 py-2.5 text-xs text-faint', className)} {...props} />;
}
