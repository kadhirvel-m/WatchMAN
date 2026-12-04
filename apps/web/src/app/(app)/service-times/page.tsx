import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { ServiceTimesView } from '@/features/insights/service-times-view';

export const generateMetadata = () => screenMetadata('timeToGreet');

export default async function Page() {
  await requirePermission('reports:read');
  return <ServiceTimesView />;
}
