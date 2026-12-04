import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { ShieldPlus } from 'lucide-react';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { isMockMode } from '@/lib/env';
import { getAuthContext, getMe } from '@/lib/auth/session';
import { safeNext } from '@/lib/validation/auth';
import { AuthFrame } from '@/features/auth-shared-kit/frames';
import { AuthHeading } from '@/features/auth-shared-kit/heading';
import { MfaSetupView } from '@/features/auth-shared-signin/mfa-setup-view';

export const generateMetadata = () => screenMetadata('mfaSetup');

/** Needs a (pre-)session: aal1 right after password sign-in, or aal2 to replace an authenticator. */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const auth = await getAuthContext();
  if (!auth) redirect('/login?next=%2Fmfa%2Fsetup');
  const sp = await searchParams;
  const next = safeNext(typeof sp.next === 'string' ? sp.next : '/');
  const me = await getMe();
  let enrolled = auth.aal === 'aal2';
  if (!isMockMode && !enrolled) {
    const { createSupabaseServerClient } = await import('@/lib/supabase/server');
    const supabase = await createSupabaseServerClient();
    const { data } = await supabase.auth.mfa.listFactors();
    enrolled = Boolean(data?.totp.some((f) => f.status === 'verified'));
  }
  // A verified factor exists but this session has not passed it yet: challenge, do not re-enrol.
  if (enrolled && auth.aal !== 'aal2') redirect(`/mfa?next=${encodeURIComponent(next)}`);
  const t = await getTranslations('signIn.mfaSetup');
  return (
    <AuthFrame wide>
      <AuthHeading icon={<ShieldPlus />} title={t('title')} subtitle={t('subtitle')} />
      <MfaSetupView account={me?.user.email ?? me?.user.full_name ?? 'WatchMAN'} next={next} required={Boolean(me?.mfa_required)} enrolled={enrolled} />
    </AuthFrame>
  );
}
