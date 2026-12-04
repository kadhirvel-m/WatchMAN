import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { VehiclesView } from '@/features/logistics/vehicles-view';

export const generateMetadata = () => screenMetadata('vehicleLog');

export default async function Page() {
  await requirePermission('vehicles:read');
  return <VehiclesView />;
}
