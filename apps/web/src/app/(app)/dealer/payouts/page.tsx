import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { DealerPayouts } from '@/features/dealer-commissions/payouts-view';

export const generateMetadata = () => screenMetadata('dealerPayouts');

export default async function Page() {
  await requirePermission('dealer:commissions');
  return <DealerPayouts />;
}
