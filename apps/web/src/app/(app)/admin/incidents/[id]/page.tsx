import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { IncidentDetail } from '@/features/admin-incidents/incidents-view';

export const generateMetadata = () => screenMetadata('platformIncident');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('admin:incidents');
  const { id } = await params;
  return <IncidentDetail id={id} />;
}
