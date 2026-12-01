import { getTranslations } from 'next-intl/server';
import { WifiOff } from 'lucide-react';

export default async function Offline() {
  const t = await getTranslations('errors');
  return (
    <main className="grid min-h-dvh place-items-center p-6 text-center">
      <div className="grid max-w-md justify-items-center gap-3">
        <WifiOff className="size-8 text-muted-foreground" aria-hidden />
        <h1 className="text-xl font-semibold">{t('offline')}</h1>
        <p className="text-sm text-muted-foreground">{t('offlineHint')}</p>
      </div>
    </main>
  );
}
