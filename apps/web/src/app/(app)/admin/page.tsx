import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { OverviewView } from '@/features/admin-overview/overview-view';

export const generateMetadata = () => screenMetadata('adminOverview');

export default async function Page() {
  await requirePermission('admin:overview');
  return <OverviewView />;
}
