import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { DealerOverview } from '@/features/dealer-overview/overview-view';

export const generateMetadata = () => screenMetadata('dealerOverview');

export default async function Page() {
  await requirePermission('dealer:customers');
  return <DealerOverview />;
}
