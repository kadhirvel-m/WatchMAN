import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { isMockMode } from '@/lib/env';
import { getAuthContext } from '@/lib/auth/session';
import { safeNext } from '@/lib/validation/auth';
import { MfaForm } from './mfa-form';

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

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{factorId ? t('challengeSubtitle') : t('enrollSubtitle')}</p>
      </div>
      <MfaForm factorId={factorId} next={next} />
    </div>
  );
}
