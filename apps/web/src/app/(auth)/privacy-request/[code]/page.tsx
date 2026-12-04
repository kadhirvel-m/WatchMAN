import { NextIntlClientProvider } from 'next-intl';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { isMockMode } from '@/lib/env';
import { messagesFor } from '@/messages';
import { PublicFrame } from '@/features/auth-shared-kit/frames';
import { signageFor } from '@/features/auth-shared-public/public-api';
import { PrivacyView } from '@/features/auth-shared-public/privacy-view';

export const generateMetadata = () => screenMetadata('privacyIntake');

/** Tamil first: the form renders in Tamil unless ?lang=en, independent of the visitor's app locale. */
export default async function Page({ params, searchParams }: { params: Promise<{ code: string }>; searchParams: Promise<{ lang?: string | string[] }> }) {
  const { code } = await params;
  const { lang: l } = await searchParams;
  const lang = l === 'en' ? 'en' : 'ta';
  const signage = signageFor(decodeURIComponent(code));
  return (
    <PublicFrame>
      <NextIntlClientProvider locale={lang} messages={messagesFor(lang)}>
        <PrivacyView code={decodeURIComponent(code).toUpperCase()} lang={lang} signage={signage} unknown={isMockMode && !signage} />
      </NextIntlClientProvider>
    </PublicFrame>
  );
}
