import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { AuditLogView } from '@/features/org-audit/audit-view';

export const generateMetadata = () => screenMetadata('auditLog');

export default async function Page() {
  await requirePermission('audit:read');
  return <AuditLogView />;
}
