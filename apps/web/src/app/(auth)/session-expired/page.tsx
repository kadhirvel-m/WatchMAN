import { getTranslations } from 'next-intl/server';
import { MonitorX, TimerOff } from 'lucide-react';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { getAuthContext } from '@/lib/auth/session';
import { safeNext } from '@/lib/validation/auth';
import { AuthFrame } from '@/features/auth-shared-kit/frames';
import { AuthHeading } from '@/features/auth-shared-kit/heading';
import { SessionExpiredView } from '@/features/auth-shared-signin/status-views';

export const generateMetadata = () => screenMetadata('sessionExpired');

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const reason = sp.reason === 'revoked' ? 'revoked' : sp.reason === 'idle' ? 'idle' : 'expired';
  const next = safeNext(typeof sp.next === 'string' ? sp.next : '/');
  const t = await getTranslations('signIn.expired');
  const auth = await getAuthContext();
  return (
    <AuthFrame>
      <AuthHeading icon={reason === 'revoked' ? <MonitorX /> : <TimerOff />} tone={reason === 'revoked' ? 'warning' : 'brand'} title={t(`title.${reason}`)} subtitle={t(`body.${reason}`)} />
      <SessionExpiredView next={next} reason={reason} stillSignedIn={Boolean(auth)} />
    </AuthFrame>
  );
}
