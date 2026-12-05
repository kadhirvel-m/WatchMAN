import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { DunningView } from '@/features/admin-billing/dunning-view';

export const generateMetadata = () => screenMetadata('dunning');

export default async function Page() {
  await requirePermission('admin:billing');
  return <DunningView />;
}
