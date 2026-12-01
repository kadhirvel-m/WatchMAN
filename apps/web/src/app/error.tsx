'use client';
import { useEffect } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';

export default function RootError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useTranslations('errors');
  useEffect(() => {
    console.error(JSON.stringify({ level: 'error', msg: 'route_error', digest: error.digest }));
  }, [error]);
  return (
    <main className="grid min-h-dvh place-items-center p-6 text-center">
      <div role="alert" className="grid max-w-md justify-items-center gap-3">
        <h1 className="text-xl font-semibold">{t('generic')}</h1>
        {error.digest ? <p className="tabular text-xs text-muted-foreground">{t('reference', { id: error.digest })}</p> : null}
        <Button onClick={reset}>{t('tryAgain')}</Button>
      </div>
    </main>
  );
}
