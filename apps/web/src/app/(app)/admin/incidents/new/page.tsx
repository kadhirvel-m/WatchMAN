import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { IncidentNew } from '@/features/admin-incidents/incidents-view';

export const generateMetadata = () => screenMetadata('platformIncidentNew');

export default async function Page() {
  await requirePermission('admin:incidents');
  return <IncidentNew />;
}
