import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { safeNext } from '@/lib/validation/auth';
import { isMockMode } from '@/lib/env';
import { AuthFrame } from '@/features/auth-shared-kit/frames';
import { AuthHeading } from '@/features/auth-shared-kit/heading';
import { LoginView } from '@/features/auth-shared-signin/login-view';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('auth'))('signInTitle') };
}

const REASONS = ['expired', 'revoked', 'reset', 'signedOut'] as const;

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const t = await getTranslations('auth');
  const next = safeNext(typeof sp.next === 'string' ? sp.next : '/');
  const reason =
    sp.error === 'link' || sp.error === 'session' ? sp.error : (REASONS as readonly string[]).includes(String(sp.reason)) ? (sp.reason as (typeof REASONS)[number]) : null;
  return (
    <AuthFrame>
      <AuthHeading title={t('signInTitle')} subtitle={t('signInSubtitle')} />
      <LoginView next={next} reason={reason} demo={isMockMode} />
    </AuthFrame>
  );
}
