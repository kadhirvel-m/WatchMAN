'use client';
import { useTranslations } from 'next-intl';
import { RefreshCw, TriangleAlert, X } from 'lucide-react';
import { ApiError } from '@/lib/api/client';
import { cn } from '@/lib/utils';
import { Button, IconButton } from '@/components/ds/button';

/** 409 / 412 from the gateway: someone else changed the resource (U8). */
export const isConflict = (e: unknown): e is ApiError => e instanceof ApiError && e.isConflict;

/**
 * "Changed by someone else" notice for an edit conflict (U8): the form keeps the user's input and the notice offers
 * to reload the latest version. Areas pass their own wording through `message` / `reloadLabel`.
 */
export function ConflictNotice({
  onReload,
  onDismiss,
  message,
  reloadLabel,
  className,
  testId = 'conflict-notice',
}: {
  onReload: () => void;
  onDismiss?: () => void;
  message?: React.ReactNode;
  reloadLabel?: string;
  className?: string;
  testId?: string;
}) {
  const t = useTranslations('common');
  return (
    <div role="alert" data-testid={testId} className={cn('flex flex-wrap items-center gap-3 rounded-lg border border-warning/30 bg-warning-bg px-3 py-2 text-[13px] text-warning', className)}>
      <TriangleAlert className="size-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">{message ?? t('conflictNotice')}</span>
      <Button size="xs" variant="secondary" onClick={onReload}>
        <RefreshCw aria-hidden />
        {reloadLabel ?? t('reloadLatest')}
      </Button>
      {onDismiss ? (
        <IconButton label={t('close')} size="xs" tooltip={false} className="text-warning hover:bg-warning/10 hover:text-warning" onClick={onDismiss}>
          <X aria-hidden />
        </IconButton>
      ) : null}
    </div>
  );
}
