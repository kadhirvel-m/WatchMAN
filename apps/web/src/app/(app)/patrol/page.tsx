import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { PatrolView } from '@/features/operations/patrol-view';

export const generateMetadata = () => screenMetadata('patrolCompliance');

export default async function Page() {
  await requirePermission('events:read');
  return <PatrolView />;
}
