import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { CommissionsView } from '@/features/admin-dealers/commissions-view';

export const generateMetadata = () => screenMetadata('commissionsAdmin');

export default async function Page() {
  await requirePermission('admin:billing');
  return <CommissionsView />;
}
