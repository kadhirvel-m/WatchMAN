import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { CustomerDetail } from '@/features/dealer-customers/customer-detail';

export const generateMetadata = () => screenMetadata('dealerCustomer');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('dealer:customers');
  const { id } = await params;
  return <CustomerDetail id={id} />;
}
