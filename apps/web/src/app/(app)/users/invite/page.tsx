import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { InviteView } from '@/features/org-users/invite-view';

export const generateMetadata = () => screenMetadata('userInvite');

export default async function Page() {
  await requirePermission('users:write');
  return <InviteView />;
}
