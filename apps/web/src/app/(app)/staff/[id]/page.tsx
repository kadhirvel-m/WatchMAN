import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { StaffDetailView } from '@/features/org-staff/staff-detail-view';

export const generateMetadata = () => screenMetadata('staffDetail');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('staff:read');
  const { id } = await params;
  return <StaffDetailView id={id} />;
}
