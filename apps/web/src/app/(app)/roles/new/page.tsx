import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { RoleNewView } from '@/features/org-roles/role-new-view';

export const generateMetadata = () => screenMetadata('roleNew');

export default async function Page() {
  await requirePermission('roles:manage');
  return <RoleNewView />;
}
