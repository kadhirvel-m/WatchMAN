import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { BranchesView } from '@/features/insights/branches-view';

export const generateMetadata = () => screenMetadata('branchLeague');

export default async function Page() {
  await requirePermission('reports:read');
  return <BranchesView />;
}
