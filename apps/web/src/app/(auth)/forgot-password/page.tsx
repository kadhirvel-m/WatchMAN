import { getTranslations } from 'next-intl/server';
import { KeyRound } from 'lucide-react';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { AuthFrame } from '@/features/auth-shared-ui/frames';
import { AuthHeading } from '@/features/auth-shared-ui/heading';
import { ForgotPasswordView } from '@/features/auth-signin/recovery-views';

export const generateMetadata = () => screenMetadata('forgotPassword');

export default async function Page() {
  const t = await getTranslations('signIn.forgot');
  return (
    <AuthFrame>
      <AuthHeading icon={<KeyRound />} title={t('title')} subtitle={t('subtitle')} />
      <ForgotPasswordView />
    </AuthFrame>
  );
}
