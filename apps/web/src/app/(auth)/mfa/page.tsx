import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { ShieldCheck } from 'lucide-react';
import { isMockMode } from '@/lib/env';
import { getAuthContext } from '@/lib/auth/session';
import { safeNext } from '@/lib/validation/auth';
import { AuthFrame } from '@/features/auth-shared-kit/frames';
import { AuthHeading } from '@/features/auth-shared-kit/heading';
import { MfaView } from '@/features/auth-shared-signin/mfa-view';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('mfa'))('title') };
}

export default async function MfaPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const auth = await getAuthContext();
  if (!auth) redirect('/login');
  const sp = await searchParams;
  const next = safeNext(typeof sp.next === 'string' ? sp.next : '/');
  if (auth.aal === 'aal2') redirect(next);
  const t = await getTranslations('mfa');

  let factorId: string | null = null;
  if (isMockMode) factorId = 'mock-factor';
  else {
    const { createSupabaseServerClient } = await import('@/lib/supabase/server');
    const supabase = await createSupabaseServerClient();
    const { data } = await supabase.auth.mfa.listFactors();
    factorId = data?.totp.find((f) => f.status === 'verified')?.id ?? null;
  }
  // P07: no verified authenticator yet → enrolment is required before the panel opens.
  if (!factorId) redirect(`/mfa/setup?next=${encodeURIComponent(next)}`);

  return (
    <AuthFrame>
      <AuthHeading icon={<ShieldCheck />} title={t('title')} subtitle={t('challengeSubtitle')} />
      <MfaView factorId={factorId} next={next} />
    </AuthFrame>
  );
}
