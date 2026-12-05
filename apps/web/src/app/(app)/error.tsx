'use client';
import { useTranslations } from 'next-intl';
import { RefreshCw, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ds/button';

export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useTranslations('errors');
  return (
    <div role="alert" className="mx-auto grid max-w-md justify-items-center gap-2 rounded-xl border border-border bg-surface px-6 py-12 text-center shadow-card">
      <span aria-hidden className="mb-1 grid size-10 place-items-center rounded-xl border border-destructive/25 bg-destructive-muted text-destructive">
        <TriangleAlert className="size-5" />
      </span>
      <h2 className="text-sm font-semibold">{t('generic')}</h2>
      {error.digest ? <p className="tabular font-mono text-xs text-faint">{t('reference', { id: error.digest })}</p> : null}
      <Button variant="secondary" size="sm" onClick={reset} className="mt-2">
        <RefreshCw aria-hidden />
        {t('tryAgain')}
      </Button>
    </div>
  );
}
