import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { CapacityView } from '@/features/admin-ops/ops-views';

export const generateMetadata = () => screenMetadata('capacity');

export default async function Page() {
  await requirePermission('admin:health');
  return <CapacityView />;
}
