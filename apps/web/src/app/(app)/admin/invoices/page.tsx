import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { InvoicesView } from '@/features/admin-billing/invoices-view';

export const generateMetadata = () => screenMetadata('invoicing');

export default async function Page() {
  await requirePermission('admin:billing');
  return <InvoicesView />;
}
