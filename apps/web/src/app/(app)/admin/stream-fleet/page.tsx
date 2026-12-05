import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { StreamFleetView } from '@/features/admin-ops/ops-views';

export const generateMetadata = () => screenMetadata('streamFleet');

export default async function Page() {
  await requirePermission('admin:health');
  return <StreamFleetView />;
}
