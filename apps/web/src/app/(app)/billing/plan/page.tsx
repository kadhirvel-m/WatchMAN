import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { PlanChangeView } from '@/features/org-billing/plan-change-view';

export const generateMetadata = () => screenMetadata('planChange');

export default async function Page() {
  await requirePermission('billing:retention');
  return <PlanChangeView />;
}
