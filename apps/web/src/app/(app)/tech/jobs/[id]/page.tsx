import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { JobDetail } from '@/features/tech-jobs/job-detail';

export const generateMetadata = () => screenMetadata('techJob');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('tech:surveys');
  const { id } = await params;
  return <JobDetail id={id} />;
}
