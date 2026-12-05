import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { InvoicesView } from '@/features/org-billing/invoices-view';

export const generateMetadata = () => screenMetadata('invoices');

export default async function Page() {
  await requirePermission('billing:read');
  return <InvoicesView />;
}
