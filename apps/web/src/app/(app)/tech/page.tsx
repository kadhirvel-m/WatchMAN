import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { TechJobs } from '@/features/tech-jobs/jobs-view';

export const generateMetadata = () => screenMetadata('techJobs');

export default async function Page() {
  await requirePermission('tech:surveys');
  return <TechJobs />;
}
