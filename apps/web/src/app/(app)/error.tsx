'use client';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';

export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useTranslations('errors');
  return (
    <div role="alert" className="grid justify-items-center gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-10 text-center">
      <h2 className="text-lg font-semibold">{t('generic')}</h2>
      {error.digest ? <p className="tabular text-xs text-muted-foreground">{t('reference', { id: error.digest })}</p> : null}
      <Button onClick={reset}>{t('tryAgain')}</Button>
    </div>
  );
}
