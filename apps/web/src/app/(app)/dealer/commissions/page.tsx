import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { DealerCommissions } from '@/features/dealer-commissions/commissions-view';

export const generateMetadata = () => screenMetadata('dealerCommissions');

export default async function Page() {
  await requirePermission('dealer:commissions');
  return <DealerCommissions />;
}
