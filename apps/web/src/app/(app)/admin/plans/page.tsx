import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { PlansView } from '@/features/admin-plans/plans-view';

export const generateMetadata = () => screenMetadata('plansAdmin');

export default async function Page() {
  await requirePermission('admin:plans');
  return <PlansView />;
}
