import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { CaseNew } from '@/features/incidents/case-new';

export const generateMetadata = () => screenMetadata('incidentNew');

export default async function Page() {
  await requirePermission('incidents:write');
  return <CaseNew />;
}
