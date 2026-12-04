import { headers } from 'next/headers';
import { getTranslations } from 'next-intl/server';
import { MailOpen } from 'lucide-react';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { isMockMode } from '@/lib/env';
import { getAuthContext, getMe } from '@/lib/auth/session';
import { getPublicOnServer } from '@/lib/server/public-bff';
import { AuthFrame } from '@/features/auth-shared-kit/frames';
import { AuthHeading } from '@/features/auth-shared-kit/heading';
import type { PublicInvitation } from '@/features/auth-shared-public/public-api';
import { findInvite } from '@/features/auth-shared-signin/invite-fixtures';
import { toInvitePreview, unknownInvitePreview } from '@/features/auth-shared-signin/invite-preview';
import { InviteView } from '@/features/auth-shared-signin/invite-view';

export const generateMetadata = () => screenMetadata('inviteAccept');

/** GET /public/invitations/{token} on the server (visitor IP forwarded); 404 = invalid link, other errors = generic card. */
export default async function Page({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ th?: string | string[] }> }) {
  const { token } = await params;
  const { th } = await searchParams;
  const tokenHash = typeof th === 'string' && /^[A-Za-z0-9._~-]{6,512}$/.test(th) ? th : undefined;
  const t = await getTranslations('signIn.invite');
  const res = /^[A-Za-z0-9._~-]{6,512}$/.test(token) ? await getPublicOnServer<PublicInvitation>(['invitations', token], await headers()) : { ok: false as const, status: 404 };
  const preview = res.ok ? toInvitePreview(token, res.data) : res.status === 404 ? unknownInvitePreview(token) : null;
  const auth = await getAuthContext();
  const me = auth ? await getMe() : null;
  // Mock mode signs in as the invitation's demo account; anyone else signed in must switch account first.
  const demoEmail = isMockMode ? findInvite(token)?.demoEmail : undefined;
  // Real mode: a session without `th` is the invitee's own (GoTrue's /verify redirect); with `th` it may be someone else's.
  const otherAccount = isMockMode ? me?.user.email !== demoEmail : Boolean(tokenHash);
  const signedInAs = me && preview?.state === 'valid' && otherAccount ? { name: me.user.full_name, email: me.user.email } : null;
  return (
    <AuthFrame>
      <AuthHeading icon={<MailOpen />} title={t('title')} subtitle={t('subtitle')} />
      <InviteView token={token} tokenHash={tokenHash} preview={preview} signedInAs={signedInAs} />
    </AuthFrame>
  );
}
