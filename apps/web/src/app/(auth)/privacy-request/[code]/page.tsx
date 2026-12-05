import { headers } from 'next/headers';
import { NextIntlClientProvider } from 'next-intl';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { messagesFor } from '@/messages';
import { getPublicOnServer } from '@/lib/server/public-bff';
import { PublicFrame } from '@/features/auth-shared-kit/frames';
import { toSignage, type PublicSignage } from '@/features/auth-shared-public/public-api';
import { PrivacyView } from '@/features/auth-shared-public/privacy-view';

export const generateMetadata = () => screenMetadata('privacyIntake');

/**
 * Tamil first: the form renders in Tamil unless ?lang=en, independent of the visitor's app locale. The CCTV notice
 * (business, site, purposes, retention, grievance contact) comes from GET /public/signage/{code}; 404 = unknown code,
 * other failures still show the form (the POST validates the code again).
 */
export default async function Page({ params, searchParams }: { params: Promise<{ code: string }>; searchParams: Promise<{ lang?: string | string[] }> }) {
  const { code: raw } = await params;
  const { lang: l } = await searchParams;
  const lang = l === 'en' ? 'en' : 'ta';
  const code = decodeURIComponent(raw).trim();
  const res = /^[A-Za-z0-9_-]{4,64}$/.test(code) ? await getPublicOnServer<PublicSignage>(['signage', code], await headers()) : { ok: false as const, status: 404 };
  const signage = res.ok ? toSignage(res.data) : null;
  return (
    <PublicFrame>
      <NextIntlClientProvider locale={lang} messages={messagesFor(lang)}>
        <PrivacyView code={signage?.code ?? code.toUpperCase()} lang={lang} signage={signage} unknown={!res.ok && res.status === 404} />
      </NextIntlClientProvider>
    </PublicFrame>
  );
}
