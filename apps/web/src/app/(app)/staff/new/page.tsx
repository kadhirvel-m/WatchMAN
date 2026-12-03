import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { StaffNewView } from '@/features/org-staff/staff-new-view';

export const generateMetadata = () => screenMetadata('staffNew');

export default async function Page() {
  await requirePermission('staff:write');
  return <StaffNewView />;
}
