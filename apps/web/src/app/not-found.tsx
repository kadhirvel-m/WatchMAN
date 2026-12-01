import Link from 'next/link';
import { getTranslations } from 'next-intl/server';

export default async function NotFound() {
  const t = await getTranslations('errors');
  return (
    <main className="grid min-h-dvh place-items-center p-6 text-center">
      <div className="grid gap-3">
        <p className="tabular text-5xl font-semibold text-muted-foreground">404</p>
        <h1 className="text-xl font-semibold">{t('notFound')}</h1>
        <Link href="/" className="text-primary underline underline-offset-4">
          {t('goHome')}
        </Link>
      </div>
    </main>
  );
}
