import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { Customer360 } from '@/features/admin-customers/customer-360';

export const generateMetadata = () => screenMetadata('customer360');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('admin:tenants');
  const { id } = await params;
  return <Customer360 id={id} />;
}
