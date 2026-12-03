import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { CasesView } from '@/features/incidents/cases-view';

export const generateMetadata = () => screenMetadata('incidentCases');

export default async function Page() {
  await requirePermission('incidents:read');
  return <CasesView />;
}
