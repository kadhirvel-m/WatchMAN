import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { AuditView } from '@/features/admin-audit/audit-view';

export const generateMetadata = () => screenMetadata('platformAudit');

export default async function Page() {
  await requirePermission('admin:audit');
  return <AuditView />;
}
