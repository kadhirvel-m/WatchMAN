import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { ShipmentsView } from '@/features/logistics/shipments-view';

export const generateMetadata = () => screenMetadata('shipments');

export default async function Page() {
  await requirePermission('vehicles:read');
  return <ShipmentsView />;
}
