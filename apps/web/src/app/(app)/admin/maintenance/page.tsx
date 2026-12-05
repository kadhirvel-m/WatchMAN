import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { MaintenanceView } from '@/features/admin-ops/maintenance-view';

export const generateMetadata = () => screenMetadata('maintenanceAdmin');

export default async function Page() {
  await requirePermission('admin:maintenance');
  return <MaintenanceView />;
}
