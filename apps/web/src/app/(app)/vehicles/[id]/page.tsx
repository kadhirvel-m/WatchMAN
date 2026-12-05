import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { VehicleVisit } from '@/features/logistics/vehicle-visit';

export const generateMetadata = () => screenMetadata('vehicleVisit');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('vehicles:read');
  const { id } = await params;
  return <VehicleVisit id={id} />;
}
