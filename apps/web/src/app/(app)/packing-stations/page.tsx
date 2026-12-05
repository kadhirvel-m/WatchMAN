import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { PackingStationsView } from '@/features/configure-devices/bl';

export const generateMetadata = () => screenMetadata('packingStations');

export default async function Page() {
  await requirePermission('cameras:read');
  return <PackingStationsView />;
}
