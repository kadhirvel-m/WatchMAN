import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { AccessEventsView } from '@/features/operations/access-events-view';

export const generateMetadata = () => screenMetadata('accessEvents');

export default async function Page() {
  await requirePermission('events:read');
  return <AccessEventsView />;
}
