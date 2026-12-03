import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { CaseDetail } from '@/features/incidents/case-detail';

export const generateMetadata = () => screenMetadata('incidentCase');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('incidents:read');
  const { id } = await params;
  return <CaseDetail id={id} />;
}
