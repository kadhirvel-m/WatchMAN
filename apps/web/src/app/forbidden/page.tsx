import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Lock } from 'lucide-react';

export default async function Forbidden() {
  const t = await getTranslations('errors');
  return (
    <main className="grid min-h-dvh place-items-center p-6 text-center">
      <div className="grid max-w-md justify-items-center gap-3">
        <Lock className="size-8 text-muted-foreground" aria-hidden />
        <h1 className="text-xl font-semibold">{t('forbidden')}</h1>
        <p className="text-sm text-muted-foreground">{t('forbiddenHint')}</p>
        <Link href="/" className="text-primary underline underline-offset-4">
          {t('goHome')}
        </Link>
      </div>
    </main>
  );
}
