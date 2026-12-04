import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { BillingExceptionsView } from '@/features/billing-exceptions/billing-exceptions-view';

export const generateMetadata = () => screenMetadata('billingExceptions');

export default async function Page() {
  await requirePermission('reports:read');
  return <BillingExceptionsView />;
}
