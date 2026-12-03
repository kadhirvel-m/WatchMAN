import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { PaymentsView } from '@/features/org-billing/payments-view';

export const generateMetadata = () => screenMetadata('payments');

export default async function Page() {
  await requirePermission('billing:read');
  return <PaymentsView />;
}
