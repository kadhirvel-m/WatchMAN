import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { LinkIcon, LockKeyhole } from 'lucide-react';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { Button } from '@/components/ds/button';
import { isMockMode } from '@/lib/env';
import { getAuthContext, getMe } from '@/lib/auth/session';
import { AuthFrame } from '@/features/auth-shared-kit/frames';
import { AuthHeading } from '@/features/auth-shared-kit/heading';
import { ResetPasswordView } from '@/features/auth-shared-signin/recovery-views';

export const generateMetadata = () => screenMetadata('resetPassword');

/**
 * Reached from the recovery email through /auth/callback, which turns the one-time link into a recovery
 * session. Without that session the link was expired or already used. Mock mode: `?token=demo` stands in
 * for a fresh recovery link (`?token=used` shows the expired state).
 */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const t = await getTranslations('signIn.reset');
  const auth = await getAuthContext();
  const valid = Boolean(auth) || (isMockMode && sp.token === 'demo');
  const me = auth ? await getMe() : null;
  return (
    <AuthFrame>
      {valid ? (
        <>
          <AuthHeading icon={<LockKeyhole />} title={t('title')} subtitle={t('subtitle')} />
          <ResetPasswordView email={me?.user.email ?? (isMockMode && !auth ? 'owner@lakshmijewellers.in' : null)} hasSession={Boolean(auth)} />
        </>
      ) : (
        <div data-testid="reset-expired">
          <AuthHeading icon={<LinkIcon />} tone="warning" title={t('expiredTitle')} subtitle={t('expiredBody')} />
          <div className="grid gap-2">
            <Button asChild size="lg" className="h-11">
              <Link href="/forgot-password">{t('newLink')}</Link>
            </Button>
            <Button asChild variant="ghost">
              <Link href="/login">{t('backToSignIn')}</Link>
            </Button>
          </div>
        </div>
      )}
    </AuthFrame>
  );
}
