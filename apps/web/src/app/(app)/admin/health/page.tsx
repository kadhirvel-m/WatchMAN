import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { HealthView } from '@/features/admin-ops/health-view';

export const generateMetadata = () => screenMetadata('systemHealth');

export default async function Page() {
  await requirePermission('admin:health');
  return <HealthView />;
}
