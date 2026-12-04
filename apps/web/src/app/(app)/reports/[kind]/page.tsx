import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { ReportDetail } from '@/features/reports/report-detail';

export const generateMetadata = () => screenMetadata('reportDetail');

export default async function Page({ params }: { params: Promise<{ kind: string }> }) {
  await requirePermission('reports:read');
  const { kind } = await params;
  return <ReportDetail kind={kind} />;
}
