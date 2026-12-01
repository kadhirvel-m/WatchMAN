'use client';
import { useTransition } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { Languages } from 'lucide-react';
import { setLocale } from '@/i18n/actions';
import { Button } from '@/components/ui/button';

export function LocaleToggle() {
  const locale = useLocale();
  const t = useTranslations('shell');
  const router = useRouter();
  const [pending, start] = useTransition();
  const next = locale === 'en' ? 'ta' : 'en';
  return (
    <Button
      variant="ghost"
      size="sm"
      disabled={pending}
      data-testid="locale-toggle"
      onClick={() =>
        start(async () => {
          await setLocale(next);
          router.refresh();
        })
      }
    >
      <Languages aria-hidden />
      <span className="sr-only">{t('switchLanguage')}: </span>
      <span lang={next}>{next === 'ta' ? 'தமிழ்' : 'English'}</span>
    </Button>
  );
}
