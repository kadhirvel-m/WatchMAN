import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { FlagsView } from '@/features/admin-flags/flags-view';

export const generateMetadata = () => screenMetadata('featureFlags');

export default async function Page() {
  await requirePermission('admin:flags');
  return <FlagsView />;
}
