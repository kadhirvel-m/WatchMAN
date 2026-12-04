import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { InvoiceDetail } from '@/features/admin-billing/invoice-detail';

export const generateMetadata = () => screenMetadata('invoiceAdmin');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('admin:billing');
  const { id } = await params;
  return <InvoiceDetail id={id} />;
}
