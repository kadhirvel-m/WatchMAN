import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { RetentionView } from '@/features/admin-audit/retention-view';

export const generateMetadata = () => screenMetadata('retentionPolicies');

export default async function Page() {
  await requirePermission('admin:retention');
  return <RetentionView />;
}
