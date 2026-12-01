'use client';
import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { AlertTriangle, Inbox, Lock, RefreshCw } from 'lucide-react';
import { ApiError } from '@/lib/api/client';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

export function LoadingState({ rows = 4, className, label }: { rows?: number; className?: string; label?: string }) {
  const t = useTranslations('common');
  return (
    <div role="status" aria-live="polite" className={cn('grid gap-2', className)}>
      <span className="sr-only">{label ?? t('loading')}</span>
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-12 w-full" />
      ))}
    </div>
  );
}

export function EmptyState({ title, description, action, icon }: { title: string; description?: string; action?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed bg-surface px-6 py-10 text-center">
      <div className="grid size-10 place-items-center rounded-full bg-surface-2 text-muted-foreground [&_svg]:size-5" aria-hidden>
        {icon ?? <Inbox />}
      </div>
      <p className="font-medium">{title}</p>
      {description ? <p className="max-w-md text-sm text-muted-foreground">{description}</p> : null}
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
    if (err.status === 409) return 'conflict';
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

export function ErrorState({ error, onRetry, compact }: { error: unknown; onRetry?: () => void; compact?: boolean }) {
  const t = useTranslations('errors');
  const tc = useTranslations('common');
  const key = errorKey(error);
  const detail = error instanceof ApiError && error.status >= 400 && error.status < 500 ? error.problem.detail : undefined;
  return (
    <div role="alert" className={cn('flex flex-col items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-6 text-center', compact ? 'py-4' : 'py-10')}>
      {key === 'forbidden' ? <Lock className="size-5 text-destructive" aria-hidden /> : <AlertTriangle className="size-5 text-destructive" aria-hidden />}
      <p className="font-medium">{t(key)}</p>
      {detail ? <p className="text-sm text-muted-foreground">{detail}</p> : null}
      {onRetry && key !== 'forbidden' ? (
        <Button variant="outline" size="sm" onClick={onRetry}>
          <RefreshCw aria-hidden />
          {tc('retry')}
        </Button>
      ) : null}
    </div>
  );
}

interface QueryLike<T> {
  data: T | undefined;
  error: unknown;
  isPending: boolean;
  refetch: () => unknown;
}

/** Standard loading / error / empty / data switch for a TanStack query. */
export function QueryView<T>({
  query,
  empty,
  isEmpty,
  rows,
  children,
}: {
  query: QueryLike<T>;
  empty?: ReactNode;
  isEmpty?: (d: T) => boolean;
  rows?: number;
  children: (data: T) => ReactNode;
}) {
  if (query.isPending) return <LoadingState rows={rows} />;
  if (query.error || query.data === undefined) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (empty && (isEmpty ? isEmpty(query.data) : Array.isArray(query.data) && query.data.length === 0)) return <>{empty}</>;
  return <>{children(query.data)}</>;
}
