import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { PlanDetail } from '@/features/admin-plans/plans-view';

export const generateMetadata = () => screenMetadata('planDetail');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('admin:plans');
  const { id } = await params;
  return <PlanDetail id={id} />;
}
