import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { BillingOverviewView } from '@/features/org-billing/overview-view';

export const generateMetadata = () => screenMetadata('billingOverview');

export default async function Page() {
  await requirePermission('billing:read');
  return <BillingOverviewView />;
}
