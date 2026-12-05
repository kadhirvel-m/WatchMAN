import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { AuditEntryView } from '@/features/org-audit/audit-entry-view';

export const generateMetadata = () => screenMetadata('auditEntry');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('audit:read');
  const { id } = await params;
  return <AuditEntryView id={id} />;
}
