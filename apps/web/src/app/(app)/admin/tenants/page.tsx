import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { CustomersView } from '@/features/admin-customers/customers-view';

export const generateMetadata = () => screenMetadata('customers');

export default async function Page() {
  await requirePermission('admin:tenants');
  return <CustomersView />;
}
