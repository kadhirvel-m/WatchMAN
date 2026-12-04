import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { DealerCustomersList } from '@/features/dealer-customers/customers-view';

export const generateMetadata = () => screenMetadata('dealerCustomers');

export default async function Page() {
  await requirePermission('dealer:customers');
  return <DealerCustomersList />;
}
