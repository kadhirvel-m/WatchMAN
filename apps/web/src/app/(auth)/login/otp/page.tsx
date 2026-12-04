import { getTranslations } from 'next-intl/server';
import { Smartphone } from 'lucide-react';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { safeNext } from '@/lib/validation/auth';
import { AuthFrame } from '@/features/auth-shared-kit/frames';
import { AuthHeading } from '@/features/auth-shared-kit/heading';
import { OtpView } from '@/features/auth-shared-signin/otp-view';

export const generateMetadata = () => screenMetadata('signInOtp');

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const t = await getTranslations('signIn.otp');
  return (
    <AuthFrame>
      <AuthHeading icon={<Smartphone />} title={t('title')} subtitle={t('subtitle')} />
      <OtpView next={safeNext(typeof sp.next === 'string' ? sp.next : '/')} />
    </AuthFrame>
  );
}
