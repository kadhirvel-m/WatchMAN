import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { EventsView } from '@/features/events/events-view';

export const generateMetadata = () => screenMetadata('eventSearch');

export default async function Page() {
  await requirePermission('events:read');
  return <EventsView />;
}
