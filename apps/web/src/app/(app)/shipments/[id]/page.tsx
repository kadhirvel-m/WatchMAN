import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { ShipmentDetail } from '@/features/logistics/shipments-view';

export const generateMetadata = () => screenMetadata('shipmentDetail');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('vehicles:read');
  const { id } = await params;
  return <ShipmentDetail id={id} />;
}
