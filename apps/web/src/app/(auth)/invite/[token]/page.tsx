import { getTranslations } from 'next-intl/server';
import { MailOpen } from 'lucide-react';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { isMockMode } from '@/lib/env';
import { getAuthContext, getMe } from '@/lib/auth/session';
import { AuthFrame } from '@/features/auth-shared-kit/frames';
import { AuthHeading } from '@/features/auth-shared-kit/heading';
import { invitePreviewFor } from '@/features/auth-shared-signin/invite-fixtures';
import { InviteView } from '@/features/auth-shared-signin/invite-view';

export const generateMetadata = () => screenMetadata('inviteAccept');

export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const t = await getTranslations('signIn.invite');
  const preview = isMockMode ? invitePreviewFor(token) : null;
  const auth = await getAuthContext();
  const me = auth ? await getMe() : null;
  const signedInAs = me && preview?.state === 'valid' && me.user.email !== preview.demoEmail ? { name: me.user.full_name, email: me.user.email } : !isMockMode && me ? { name: me.user.full_name, email: me.user.email } : null;
  return (
    <AuthFrame>
      <AuthHeading icon={<MailOpen />} title={t('title')} subtitle={t('subtitle')} />
      <InviteView token={token} preview={preview} signedInAs={signedInAs} />
    </AuthFrame>
  );
}
