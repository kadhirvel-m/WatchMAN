import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { BillingExceptionDetail } from '@/features/billing-exceptions/billing-exception-detail';

export const generateMetadata = () => screenMetadata('billingException');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('reports:read');
  const { id } = await params;
  return <BillingExceptionDetail id={id} />;
}
