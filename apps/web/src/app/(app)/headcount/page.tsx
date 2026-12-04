import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { HeadcountView } from '@/features/insights/headcount-view';

export const generateMetadata = () => screenMetadata('headcount');

export default async function Page() {
  await requirePermission('reports:read');
  return <HeadcountView />;
}
