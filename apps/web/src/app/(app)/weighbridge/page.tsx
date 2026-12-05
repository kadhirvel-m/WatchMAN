import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { WeighbridgeView } from '@/features/logistics/weighbridge-view';

export const generateMetadata = () => screenMetadata('weighbridge');

export default async function Page() {
  await requirePermission('vehicles:read');
  return <WeighbridgeView />;
}
