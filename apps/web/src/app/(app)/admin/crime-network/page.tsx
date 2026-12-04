import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { CrimeModeration } from '@/features/admin-support/crime-moderation';

export const generateMetadata = () => screenMetadata('crimeModeration');

export default async function Page() {
  await requirePermission('admin:emergency');
  return <CrimeModeration />;
}
