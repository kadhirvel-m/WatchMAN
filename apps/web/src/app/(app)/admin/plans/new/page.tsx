import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { PlanNew } from '@/features/admin-plans/plans-view';

export const generateMetadata = () => screenMetadata('planNew');

export default async function Page() {
  await requirePermission('admin:plans');
  return <PlanNew />;
}
