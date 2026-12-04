import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { ReportsView } from '@/features/reports/reports-view';

export const generateMetadata = () => screenMetadata('reports');

export default async function Page() {
  await requirePermission('reports:read');
  return <ReportsView />;
}
