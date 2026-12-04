import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { StaffListView } from '@/features/org-staff/staff-list-view';

export const generateMetadata = () => screenMetadata('staff');

export default async function Page() {
  await requirePermission('staff:read');
  return <StaffListView />;
}
