import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { IncidentsView } from '@/features/admin-incidents/incidents-view';

export const generateMetadata = () => screenMetadata('platformIncidents');

export default async function Page() {
  await requirePermission('admin:incidents');
  return <IncidentsView />;
}
