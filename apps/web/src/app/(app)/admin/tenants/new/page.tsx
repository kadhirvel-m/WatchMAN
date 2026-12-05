import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { CustomerNew } from '@/features/admin-customers/customer-new';

export const generateMetadata = () => screenMetadata('customerNew');

export default async function Page() {
  await requirePermission('admin:tenants');
  return <CustomerNew />;
}
