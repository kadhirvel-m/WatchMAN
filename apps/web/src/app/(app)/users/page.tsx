import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { UsersView } from '@/features/org-users/users-view';

export const generateMetadata = () => screenMetadata('users');

export default async function Page() {
  await requirePermission('users:read');
  return <UsersView />;
}
