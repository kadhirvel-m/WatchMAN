import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { DealersView } from '@/features/admin-dealers/dealers-view';

export const generateMetadata = () => screenMetadata('dealersAdmin');

export default async function Page() {
  await requirePermission('admin:dealers');
  return <DealersView />;
}
