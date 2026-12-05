import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { DlqView } from '@/features/admin-ops/ops-views';

export const generateMetadata = () => screenMetadata('dlqReplay');

export default async function Page() {
  await requirePermission('admin:health');
  return <DlqView />;
}
