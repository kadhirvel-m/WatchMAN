import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { InvoiceDetailView } from '@/features/org-billing/invoice-detail-view';

export const generateMetadata = () => screenMetadata('invoiceDetail');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('billing:read');
  const { id } = await params;
  return <InvoiceDetailView id={id} />;
}
