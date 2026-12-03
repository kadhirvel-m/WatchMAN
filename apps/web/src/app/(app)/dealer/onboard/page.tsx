import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { DealerOnboard } from '@/features/dealer-onboard/onboard-wizard';

export const generateMetadata = () => screenMetadata('dealerOnboard');

export default async function Page() {
  await requirePermission('dealer:onboard');
  return <DealerOnboard />;
}
