import { getTranslations } from 'next-intl/server';
import { LockKeyhole } from 'lucide-react';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { AuthFrame } from '@/features/auth-shared-kit/frames';
import { AuthHeading } from '@/features/auth-shared-kit/heading';
import { LockedView } from '@/features/auth-shared-signin/status-views';

export const generateMetadata = () => screenMetadata('accountLocked');

/** The message never says whether the account exists (no enumeration); only the wait is shown. */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const raw = Number(typeof sp.retry === 'string' ? sp.retry : 900);
  const retryS = Number.isFinite(raw) ? Math.min(3600, Math.max(0, Math.round(raw))) : 900;
  const reason = sp.reason === 'mfa' ? 'mfa' : sp.reason === 'otp' ? 'otp' : 'login';
  const t = await getTranslations('signIn.locked');
  return (
    <AuthFrame>
      <AuthHeading icon={<LockKeyhole />} tone="danger" title={t('title')} subtitle={t(`body.${reason}`)} />
      <LockedView retryS={retryS} reason={reason} />
    </AuthFrame>
  );
}
