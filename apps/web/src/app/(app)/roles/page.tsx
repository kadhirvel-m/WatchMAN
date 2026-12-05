import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { RolesView } from '@/features/org-roles/roles-view';

export const generateMetadata = () => screenMetadata('roles');

export default async function Page() {
  await requirePermission('users:read');
  return <RolesView />;
}
