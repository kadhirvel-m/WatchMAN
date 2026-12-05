'use client';
import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Inbox, Lock, RefreshCw, TriangleAlert, WifiOff } from 'lucide-react';
import { ApiError } from '@/lib/api/client';
import { cn } from '@/lib/utils';
import { Button } from './button';

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cn('animate-shimmer rounded-md bg-surface-2', className)} />;
}

/** Announces loading once; wrap skeleton layouts in it so screen readers get a single status. */
export function LoadingRegion({ label, children, className }: { label?: string; children: ReactNode; className?: string }) {
  const t = useTranslations('common');
  return (
    <div role="status" aria-busy="true" aria-live="polite" className={className}>
      <span className="sr-only">{label ?? t('loading')}</span>
      {children}
    </div>
  );
}

/** Page-shaped loading skeleton: title, subtitle, optional stat cards and a list of rows. */
export function PageSkeleton({ cards = 3, rows = 6, className }: { cards?: number; rows?: number; className?: string }) {
  return (
    <LoadingRegion className={cn('grid gap-4', className)}>
      <Skeleton className="h-7 w-full max-w-64" />
      <Skeleton className="h-4 w-full max-w-96" />
      {cards ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: cards }, (_, i) => (
            <Skeleton key={i} className="h-28" />
          ))}
        </div>
      ) : null}
      <div className="grid gap-2 rounded-lg border border-border bg-surface p-4">
        {Array.from({ length: rows }, (_, i) => (
          <Skeleton key={i} className="h-9 w-full" />
        ))}
      </div>
    </LoadingRegion>
  );
}

export function SkeletonRows({ rows = 4, className }: { rows?: number; className?: string }) {
  return (
    <LoadingRegion className={cn('grid gap-2', className)}>
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-11 w-full" />
      ))}
    </LoadingRegion>
  );
}

export function EmptyState({
  title,
  description,
  action,
  icon,
  compact,
  className,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  icon?: ReactNode;
  compact?: boolean;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-col items-center justify-center gap-1.5 px-6 text-center', compact ? 'py-6' : 'py-12', className)}>
      <div className="mb-1 grid size-10 place-items-center rounded-xl border border-border bg-surface-2 text-faint [&_svg]:size-5" aria-hidden>
        {icon ?? <Inbox />}
      </div>
      <p className="text-[13px] font-medium">{title}</p>
      {description ? <p className="max-w-sm text-xs text-muted-foreground">{description}</p> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}

export function errorKey(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 0) return err.problem.title === 'timeout' ? 'timeout' : 'network';
    if (err.status === 401) return 'unauthenticated';
    if (err.status === 403) return err.problem.title === 'read_only_impersonation' ? 'readOnly' : 'forbidden';
    if (err.status === 404) return 'notFound';
    if (err.status === 409 || err.status === 412) return 'conflict';
    if (err.status === 422) return 'validation';
    if (err.status === 429) return 'rateLimited';
    if (err.status >= 500) return 'server';
  }
  return 'generic';
}

export function useErrorMessage() {
  const t = useTranslations('errors');
  return (err: unknown) => t(errorKey(err));
}

/** Failure with a recovery path. 403 renders the permission-denied variant (no retry). */
export function ErrorState({ error, onRetry, compact, className }: { error: unknown; onRetry?: (() => void) | undefined; compact?: boolean; className?: string }) {
  const t = useTranslations('errors');
  const tc = useTranslations('common');
  const key = errorKey(error);
  const denied = key === 'forbidden' || key === 'readOnly';
  const offline = key === 'network';
  const detail = error instanceof ApiError && error.status >= 400 && error.status < 500 ? error.problem.detail : undefined;
  return (
    <div role="alert" className={cn('flex flex-col items-center justify-center gap-1.5 px-6 text-center', compact ? 'py-6' : 'py-12', className)}>
      <div
        aria-hidden
        className={cn('mb-1 grid size-10 place-items-center rounded-xl border [&_svg]:size-5', denied ? 'border-border bg-surface-2 text-faint' : 'border-destructive/25 bg-destructive-muted text-destructive')}
      >
        {denied ? <Lock /> : offline ? <WifiOff /> : <TriangleAlert />}
      </div>
      <p className="text-[13px] font-medium">{t(key)}</p>
      {denied ? <p className="max-w-sm text-xs text-muted-foreground">{t('forbiddenHint')}</p> : detail ? <p className="max-w-sm text-xs text-muted-foreground">{detail}</p> : null}
      {onRetry && !denied ? (
        <Button variant="secondary" size="sm" onClick={onRetry} className="mt-2">
          <RefreshCw aria-hidden />
          {tc('retry')}
        </Button>
      ) : null}
    </div>
  );
}

export function PermissionDenied({ compact, className }: { compact?: boolean; className?: string }) {
  const t = useTranslations('errors');
  return <EmptyState compact={compact} className={className} icon={<Lock />} title={t('forbidden')} description={t('forbiddenHint')} />;
}

interface QueryLike<T> {
  data: T | undefined;
  error: unknown;
  isPending: boolean;
  refetch: () => unknown;
}

/** Loading / error+retry / empty / data switch for a TanStack query, with a caller-shaped skeleton. */
export function QueryBoundary<T>({
  query,
  skeleton,
  empty,
  isEmpty,
  compact,
  children,
}: {
  query: QueryLike<T>;
  skeleton: ReactNode;
  empty?: ReactNode;
  isEmpty?: (d: T) => boolean;
  compact?: boolean;
  children: (data: T) => ReactNode;
}) {
  if (query.data === undefined) {
    if (query.isPending) return <>{skeleton}</>;
    return <ErrorState error={query.error} onRetry={() => void query.refetch()} compact={compact} />;
  }
  if (empty && (isEmpty ? isEmpty(query.data) : Array.isArray(query.data) && query.data.length === 0)) return <>{empty}</>;
  return <>{children(query.data)}</>;
}
