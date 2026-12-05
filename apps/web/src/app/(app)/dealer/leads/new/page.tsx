import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { NewLeadPage } from '@/features/dealer-leads/lead-new';

export const generateMetadata = () => screenMetadata('dealerLeadNew');

export default async function Page() {
  await requirePermission('dealer:leads');
  return <NewLeadPage />;
}
