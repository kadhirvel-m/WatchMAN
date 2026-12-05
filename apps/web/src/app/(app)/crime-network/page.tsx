import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { CrimeNetworkView } from '@/features/watchlist/crime-network-view';

export const generateMetadata = () => screenMetadata('crimeNetwork');

export default async function Page() {
  await requirePermission('alerts:read');
  return <CrimeNetworkView />;
}
