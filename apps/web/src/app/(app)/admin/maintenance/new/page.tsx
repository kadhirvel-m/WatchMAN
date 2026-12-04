import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { MaintenanceNew } from '@/features/admin-ops/maintenance-view';

export const generateMetadata = () => screenMetadata('maintenanceNew');

export default async function Page() {
  await requirePermission('admin:maintenance');
  return <MaintenanceNew />;
}
