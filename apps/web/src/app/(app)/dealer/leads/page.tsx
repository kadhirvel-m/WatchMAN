import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { DealerLeads } from '@/features/dealer-leads/leads-view';

export const generateMetadata = () => screenMetadata('dealerLeads');

export default async function Page() {
  await requirePermission('dealer:leads');
  return <DealerLeads />;
}
